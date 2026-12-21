/**
 * Framework-free versioned ResourceStore and serialized mutation queue.
 *
 * Holds ETag/epoch-validated query entries, deduplicates concurrent reads per
 * `(owner, key)`, preserves structural reference identity across refreshes
 * (`keepResourceEqual`), and notifies key watchers on invalidation.
 */

export const LOADING_DELAY_MS = 200
export const LOADING_MINIMUM_MS = 300

export interface PageReadKey {
  readonly owner: object
  readonly key: string
}

export type PageRead<T> = (() => Promise<T>) & {
  readonly retained?: PageReadKey
  readonly versioned?: true
  /** A mounted page load reads again when this key is invalidated. */
  readonly live?: true
  readonly cacheable?: (value: T) => boolean
  readonly complete?: (value: T) => boolean
  /** Discard the held answer after a failed refresh, even when invalidation retained it. */
  readonly retainOnFailure?: false
}

export interface VersionedReadContext<T> {
  readonly previousValue: T | undefined
  readonly etag: string | undefined
  readonly version: string | number | undefined
  readonly ifNoneMatchHeaders: Readonly<Record<string, string>>
}

export type VersionedReadOutcome<T> =
  | {
      readonly kind: 'fresh'
      readonly value: T
      readonly etag?: string | undefined
      readonly version?: string | number | undefined
    }
  | {
      readonly kind: 'not-modified'
      readonly etag?: string | undefined
      readonly version?: string | number | undefined
    }

export interface StoreEntrySnapshot {
  readonly value: unknown
  readonly etag: string | undefined
  readonly version: string | number | undefined
  readonly valid: boolean
}

export interface RetainedResourceEntry {
  answer?: { value: unknown }
  etag?: string | undefined
  version?: string | number | undefined
  valid?: boolean
  versioned?: true
  generation: number
  request: object
  pending?: Promise<unknown>
  pendingGeneration?: number
  refreshAfterPending?: boolean
  retainOnFailure?: true
}

/** Keep unchanged decoded rows and branches without mutating a retained answer. */
export function keepResourceEqual(previous: unknown, next: unknown): unknown {
  if (Object.is(previous, next)) return previous
  if (Array.isArray(previous) && Array.isArray(next)) {
    const key = ['id', 'sessionId', 'path', 'address', 'pack'].find((candidate) =>
      previous.some((row) => row && typeof row === 'object' && candidate in row),
    )
    const byKey = new Map(
      previous.flatMap((row) =>
        key !== undefined && row && typeof row === 'object' && key in row
          ? [[(row as Record<string, unknown>)[key], row] as const]
          : [],
      ),
    )
    const rows = next.map((row, index) =>
      keepResourceEqual(
        key !== undefined && row && typeof row === 'object' && key in row
          ? byKey.get((row as Record<string, unknown>)[key])
          : previous[index],
        row,
      ),
    )
    return rows.length === previous.length && rows.every((row, index) => row === previous[index])
      ? previous
      : rows
  }
  if (
    previous &&
    next &&
    typeof previous === 'object' &&
    typeof next === 'object' &&
    Object.getPrototypeOf(previous) === Object.prototype &&
    Object.getPrototypeOf(next) === Object.prototype
  ) {
    const before = previous as Record<string, unknown>
    const after = next as Record<string, unknown>
    const nonPlainLeaf = Object.values(after).some(
      (value) => typeof value === 'function' || value instanceof Map || value instanceof Set,
    )
    if (nonPlainLeaf) {
      const afterKeys = Object.keys(after)
      return Object.keys(before).length === afterKeys.length &&
        afterKeys.every((k) => Object.hasOwn(before, k) && Object.is(before[k], after[k]))
        ? previous
        : next
    }
    const entries = Object.entries(after).map(
      ([k, value]) => [k, keepResourceEqual(before[k], value)] as const,
    )
    return Object.keys(before).length === entries.length &&
      entries.every(([k, value]) => Object.hasOwn(before, k) && value === before[k])
      ? previous
      : Object.fromEntries(entries)
  }
  return next
}

const MAX_IDLE_KEYS = 256

export class ResourceStore {
  private readonly retained = new WeakMap<object, Map<string, RetainedResourceEntry>>()
  private readonly watchers = new WeakMap<object, Map<string, Set<() => void>>>()
  private readonly idle = new WeakMap<object, Set<string>>()

  private updateIdle(owner: object, key: string): void {
    let keys = this.idle.get(owner)
    keys?.delete(key)
    const entry = this.getEntry(owner, key)
    if (!entry || entry.pending || this.watchers.get(owner)?.has(key)) return
    if (!keys) this.idle.set(owner, (keys = new Set()))
    keys.add(key)
    if (keys.size > MAX_IDLE_KEYS) this.deleteEntry(owner, keys.values().next().value!)
  }

  getEntry(owner: object, key: string): RetainedResourceEntry | undefined {
    return this.retained.get(owner)?.get(key)
  }

  ensureEntry(owner: object, key: string, request: object = {}): RetainedResourceEntry {
    let values = this.retained.get(owner)
    if (!values) this.retained.set(owner, (values = new Map()))
    let entry = values.get(key)
    if (!entry) values.set(key, (entry = { request, generation: 0 }))
    this.updateIdle(owner, key)
    return entry
  }

  deleteEntry(owner: object, key: string): void {
    const values = this.retained.get(owner)
    if (!values) return
    values.delete(key)
    this.idle.get(owner)?.delete(key)
    if (values.size === 0) this.retained.delete(owner)
  }

  private notifyWatchers(owner: object, key: string): void {
    const keyWatchers = this.watchers.get(owner)?.get(key)
    if (!keyWatchers || keyWatchers.size === 0) return
    for (const listener of [...keyWatchers]) listener()
  }

  subscribeKey(owner: object, key: string, listener: () => void): () => void {
    let byKey = this.watchers.get(owner)
    if (!byKey) this.watchers.set(owner, (byKey = new Map()))
    let listeners = byKey.get(key)
    if (!listeners) byKey.set(key, (listeners = new Set()))
    listeners.add(listener)
    this.idle.get(owner)?.delete(key)
    return () => {
      if (listeners.delete(listener) && listeners.size === 0) {
        byKey.delete(key)
        this.updateIdle(owner, key)
      }
    }
  }

  retainedRead<T>(
    owner: object,
    key: string,
    read: () => Promise<T>,
  ): (() => Promise<T>) & { readonly retained: PageReadKey }
  retainedRead<T>(
    owner: object,
    key: string,
    read: () => Promise<T>,
    cacheable: (value: T) => boolean,
  ): PageRead<T> & { readonly retained: PageReadKey }
  retainedRead<T>(
    owner: object,
    key: string,
    read: () => Promise<T>,
    cacheable?: (value: T) => boolean,
  ): PageRead<T> {
    return Object.assign(read, {
      retained: { owner, key },
      ...(cacheable ? { cacheable } : {}),
    })
  }

  retainedValue<T>(read: PageRead<T> | { readonly retained: PageReadKey }): T | undefined {
    const key = read.retained
    return key === undefined
      ? undefined
      : (this.retained.get(key.owner)?.get(key.key)?.answer?.value as T | undefined)
  }

  retainValue<T>(key: PageReadKey, value: T): void {
    const entry = this.ensureEntry(key.owner, key.key)
    entry.answer = { value: keepResourceEqual(entry.answer?.value, value) }
    entry.retainOnFailure = true
  }

  seedValue<T>(
    key: PageReadKey,
    value: T,
    meta?: {
      readonly etag?: string | undefined
      readonly version?: string | number | undefined
      readonly valid?: boolean
    },
  ): T {
    const entry = this.ensureEntry(key.owner, key.key)
    const kept = keepResourceEqual(entry.answer?.value, value) as T
    entry.answer = { value: kept }
    entry.versioned = true
    entry.retainOnFailure = true
    if (meta !== undefined && 'etag' in meta) entry.etag = meta.etag
    if (meta !== undefined && 'version' in meta) entry.version = meta.version
    entry.valid = meta?.valid ?? true
    return kept
  }

  *inspectEntries(owner: object): IterableIterator<readonly [string, StoreEntrySnapshot]> {
    for (const [key, entry] of this.retained.get(owner) ?? []) {
      yield [
        key,
        {
          value: entry.answer?.value,
          etag: entry.etag,
          version: entry.version,
          valid: entry.valid === true && entry.answer !== undefined,
        },
      ] as const
    }
  }

  versionedRead<T>(
    owner: object,
    key: string,
    read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
  ): (() => Promise<T>) & { readonly retained: PageReadKey; readonly versioned: true }
  versionedRead<T>(
    owner: object,
    key: string,
    read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
    complete: (value: T) => boolean,
  ): PageRead<T> & { readonly retained: PageReadKey; readonly versioned: true }
  versionedRead<T>(
    owner: object,
    key: string,
    read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
    complete?: (value: T) => boolean,
  ): PageRead<T> & { readonly retained: PageReadKey; readonly versioned: true } {
    const execute = (): Promise<T> => {
      const entry = this.ensureEntry(owner, key)
      entry.versioned = true
      entry.retainOnFailure = true
      if (entry.valid === true && entry.answer !== undefined) {
        return Promise.resolve(entry.answer.value as T)
      }
      if (entry.pending !== undefined && entry.pendingGeneration === entry.generation) {
        return entry.pending as Promise<T>
      }
      const current = entry
      const startGeneration = current.generation
      const previousEtag = current.etag
      const context: VersionedReadContext<T> = {
        previousValue: current.answer?.value as T | undefined,
        etag: previousEtag,
        version: current.version,
        ifNoneMatchHeaders: previousEtag !== undefined ? { 'If-None-Match': previousEtag } : {},
      }
      const pending = (async (): Promise<T> => {
        const outcome = await read(context)
        const active = this.retained.get(owner)?.get(key) === current
        const unmodifiedGeneration = active && current.generation === startGeneration
        if (outcome.kind === 'not-modified') {
          if (current.answer === undefined) {
            throw new Error('Conditional read answered not-modified without a held value')
          }
          if (unmodifiedGeneration) {
            if (outcome.etag !== undefined) current.etag = outcome.etag
            if (outcome.version !== undefined) current.version = outcome.version
            current.valid = true
          }
          return current.answer.value as T
        }
        const nextValue = keepResourceEqual(current.answer?.value, outcome.value) as T
        if (unmodifiedGeneration && complete?.(nextValue) !== false) {
          current.answer = { value: nextValue }
          current.etag = outcome.etag
          current.version = outcome.version
          current.retainOnFailure = true
          current.valid = true
        }
        return nextValue
      })().finally(() => this.finishRead(owner, key, current, pending))
      current.pending = pending
      this.idle.get(owner)?.delete(key)
      current.pendingGeneration = startGeneration
      return pending
    }
    return Object.assign(execute, {
      retained: { owner, key },
      versioned: true as const,
      ...(complete === undefined ? {} : { complete }),
    })
  }

  private finishRead(
    owner: object,
    key: string,
    entry: RetainedResourceEntry,
    pending: Promise<unknown>,
  ) {
    if (entry.pending !== pending) return
    delete entry.pending
    delete entry.pendingGeneration
    this.updateIdle(owner, key)
    if (entry.refreshAfterPending && this.getEntry(owner, key) === entry) {
      delete entry.refreshAfterPending
      entry.generation += 1
      entry.valid = false
      this.notifyWatchers(owner, key)
    }
  }

  sharedRead<T>(
    owner: object,
    key: string,
    read: () => Promise<T>,
    complete?: (value: T) => boolean,
  ): PageRead<T> & { readonly retained: PageReadKey } {
    return Object.assign(
      this.retainedRead(owner, key, () => {
        const entry = this.ensureEntry(owner, key)
        entry.retainOnFailure = true
        if (entry.pending) return entry.pending as Promise<T>
        const pending = read()
        const finish = () => this.finishRead(owner, key, entry, pending)
        void pending.then(
          (value) => {
            if (
              entry.pending === pending &&
              this.getEntry(owner, key) === entry &&
              complete?.(value) !== false
            ) {
              this.retainValue({ owner, key }, value)
            }
            finish()
          },
          finish,
        )
        entry.pending = pending
        this.idle.get(owner)?.delete(key)
        return pending
      }),
      complete === undefined ? {} : { complete },
    )
  }

  invalidateKeys(
    owner: object,
    match?: (key: string, entry: StoreEntrySnapshot) => boolean,
    options?: {
      readonly dropValues?: boolean
      readonly clearVersion?: boolean
      readonly keepInFlight?: boolean
      readonly notify?: boolean
      readonly retainOnFailure?: boolean
    },
  ): void {
    const values = this.retained.get(owner)
    if (!values) return
    const invalidatedKeys: string[] = []
    for (const [key, entry] of [...values.entries()]) {
      const snapshot: StoreEntrySnapshot = {
        value: entry.answer?.value,
        etag: entry.etag,
        version: entry.version,
        valid: entry.valid === true && entry.answer !== undefined,
      }
      if (match && !match(key, snapshot)) continue
      if (options?.keepInFlight === true && !options.dropValues && entry.pending !== undefined) {
        entry.refreshAfterPending = true
        continue
      }
      entry.generation += 1
      entry.request = {}
      delete entry.pending
      delete entry.pendingGeneration
      delete entry.refreshAfterPending
      if (options?.dropValues) {
        values.delete(key)
      } else {
        entry.valid = false
        if (options?.clearVersion) delete entry.version
        if (options?.retainOnFailure && entry.answer !== undefined) entry.retainOnFailure = true
      }
      this.updateIdle(owner, key)
      invalidatedKeys.push(key)
    }
    if (values.size === 0) this.retained.delete(owner)
    if (options?.notify !== false) {
      for (const key of invalidatedKeys) this.notifyWatchers(owner, key)
    }
  }

  invalidateAll(owner: object, retainAnswers = false): void {
    const values = this.retained.get(owner)
    const answers = new Map<string, RetainedResourceEntry>()
    const invalidatedKeys: string[] = []
    for (const [key, entry] of values ?? []) {
      entry.generation += 1
      entry.request = {}
      delete entry.pending
      delete entry.pendingGeneration
      invalidatedKeys.push(key)
      if (retainAnswers && entry.answer !== undefined) {
        answers.set(key, {
          answer: entry.answer,
          ...(entry.etag !== undefined ? { etag: entry.etag } : {}),
          ...(entry.version !== undefined ? { version: entry.version } : {}),
          ...(entry.versioned ? { versioned: true, valid: false } : {}),
          generation: entry.generation,
          request: {},
          retainOnFailure: true,
        })
      }
    }
    this.retained.delete(owner)
    this.idle.delete(owner)
    if (answers.size > 0) this.retained.set(owner, answers)
    for (const key of answers.keys()) this.updateIdle(owner, key)
    for (const key of invalidatedKeys) this.notifyWatchers(owner, key)
  }
}

export function createResourceStore(): ResourceStore {
  return new ResourceStore()
}

export const defaultResourceStore = new ResourceStore()

export const subscribeStoreKey = (
  owner: object,
  key: string,
  listener: () => void,
): (() => void) => defaultResourceStore.subscribeKey(owner, key, listener)

export function retainedPageRead<T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
): (() => Promise<T>) & { readonly retained: PageReadKey }
export function retainedPageRead<T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
  cacheable: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey }
export function retainedPageRead<T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
  cacheable?: (value: T) => boolean,
): PageRead<T> {
  return cacheable === undefined
    ? defaultResourceStore.retainedRead(owner, key, read)
    : defaultResourceStore.retainedRead(owner, key, read, cacheable)
}

export const retainedPageValue = <T>(
  read: PageRead<T> | { readonly retained: PageReadKey },
): T | undefined => defaultResourceStore.retainedValue(read)

export const retainPageValue = <T>(key: PageReadKey, value: T): void =>
  defaultResourceStore.retainValue(key, value)

export const seedStoreValue = <T>(
  key: PageReadKey,
  value: T,
  meta?: {
    readonly etag?: string | undefined
    readonly version?: string | number | undefined
    readonly valid?: boolean
  },
): T => defaultResourceStore.seedValue(key, value, meta)

export const inspectStoreEntries = (
  owner: object,
): IterableIterator<readonly [string, StoreEntrySnapshot]> =>
  defaultResourceStore.inspectEntries(owner)

export function versionedPageRead<T>(
  owner: object,
  key: string,
  read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
): (() => Promise<T>) & { readonly retained: PageReadKey; readonly versioned: true }
export function versionedPageRead<T>(
  owner: object,
  key: string,
  read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
  complete: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey; readonly versioned: true }
export function versionedPageRead<T>(
  owner: object,
  key: string,
  read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
  complete?: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey; readonly versioned: true } {
  return complete === undefined
    ? defaultResourceStore.versionedRead(owner, key, read)
    : defaultResourceStore.versionedRead(owner, key, read, complete)
}

export const sharedPageRead = <T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
  complete?: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey } =>
  defaultResourceStore.sharedRead(owner, key, read, complete)

export const invalidateStoreKeys = (
  owner: object,
  match?: (key: string, entry: StoreEntrySnapshot) => boolean,
  options?: {
    readonly dropValues?: boolean
    readonly clearVersion?: boolean
    readonly keepInFlight?: boolean
    readonly notify?: boolean
    readonly retainOnFailure?: boolean
  },
): void => defaultResourceStore.invalidateKeys(owner, match, options)

export const invalidatePageReads = (owner: object, retainAnswers = false): void =>
  defaultResourceStore.invalidateAll(owner, retainAnswers)

export interface SerialMutationQueue {
  /** Enqueue `task` strictly after any in-flight or queued task; errors do not wedge subsequent tasks. */
  run<T>(task: () => Promise<T>): Promise<T>
  /** Number of currently running + queued tasks. */
  pendingCount(): number
}

/**
 * Shared serialized mutation helper for revision-guarded writes (e.g. `409`
 * settings/mount/model-provider mutations) so panels do not hand-roll bespoke
 * promise chains that can wedge on rejection or drift across concurrent edits.
 */
export function createSerialMutation(): SerialMutationQueue {
  let tail: Promise<void> = Promise.resolve()
  let count = 0
  return {
    pendingCount: () => count,
    run<T>(task: () => Promise<T>): Promise<T> {
      count += 1
      const next = tail.then(task)
      tail = next.then(
        () => undefined,
        () => undefined,
      )
      return next.finally(() => {
        count -= 1
      })
    },
  }
}
