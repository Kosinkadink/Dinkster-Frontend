import { batch, createSignal, onCleanup, untrack } from 'solid-js'

export const LOADING_DELAY_MS = 200
export const LOADING_MINIMUM_MS = 300

export interface PageReadKey {
  readonly owner: object
  readonly key: string
}

export type PageRead<T> = (() => Promise<T>) & {
  readonly retained?: PageReadKey
  readonly cacheable?: (value: T) => boolean
  readonly complete?: (value: T) => boolean
}

const retained = new WeakMap<
  object,
  Map<
    string,
    {
      answer?: { value: unknown }
      request: object
      pending?: Promise<unknown>
      retainOnFailure?: true
    }
  >
>()

/** Keep unchanged decoded rows and branches without mutating a retained answer. */
function keepEqual(previous: unknown, next: unknown): unknown {
  if (Object.is(previous, next)) return previous
  if (Array.isArray(previous) && Array.isArray(next)) {
    const key = ['id', 'sessionId', 'path', 'address', 'pack'].find(
      (candidate) =>
        previous.some(
          (row) => row && typeof row === 'object' && candidate in row,
        ),
    )
    const byKey = new Map(
      previous.flatMap((row) =>
        key !== undefined && row && typeof row === 'object' && key in row
          ? [[row[key], row] as const]
          : [],
      ),
    )
    const rows = next.map((row, index) =>
      keepEqual(
        key !== undefined && row && typeof row === 'object' && key in row
          ? byKey.get(row[key])
          : previous[index],
        row,
      ),
    )
    return rows.length === previous.length &&
      rows.every((row, index) => row === previous[index])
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
    const entries = Object.entries(after).map(
      ([key, value]) => [key, keepEqual(before[key], value)] as const,
    )
    return Object.keys(before).length === entries.length &&
      entries.every(
        ([key, value]) => Object.hasOwn(before, key) && value === before[key],
      )
      ? previous
      : Object.fromEntries(entries)
  }
  return next
}

/** Identity includes the connection's principal and all arguments deciding the answer. */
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
  return Object.assign(read, {
    retained: { owner, key },
    ...(cacheable ? { cacheable } : {}),
  })
}

/** Inspect a complete observation without starting its revalidation. */
export function retainedPageValue<T>(
  read: PageRead<T> | { readonly retained: PageReadKey },
): T | undefined {
  const key = read.retained
  return key === undefined
    ? undefined
    : (retained.get(key.owner)?.get(key.key)?.answer?.value as T | undefined)
}

/** Publish a complete derived answer through the same cache as asynchronous reads. */
export function retainPageValue<T>(key: PageReadKey, value: T): void {
  let values = retained.get(key.owner)
  if (!values) retained.set(key.owner, (values = new Map()))
  let entry = values.get(key.key)
  if (!entry) values.set(key.key, (entry = { request: {} }))
  entry.answer = { value: keepEqual(entry.answer?.value, value) }
  entry.retainOnFailure = true
}

/** Share decoded entity answers and concurrent reads, without grouping their consumers. */
export function sharedPageRead<T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
  complete?: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey } {
  return Object.assign(
    retainedPageRead(owner, key, () => {
      let values = retained.get(owner)
      if (!values) retained.set(owner, (values = new Map()))
      let entry = values.get(key)
      if (!entry) values.set(key, (entry = { request: {} }))
      entry.retainOnFailure = true
      if (entry.pending) return entry.pending as Promise<T>
      const current = entry
      const pending = read()
      void pending.then(
        (value) => {
          if (
            retained.get(owner)?.get(key) === current &&
            complete?.(value) !== false
          )
            retainPageValue({ owner, key }, value)
          if (current.pending === pending) delete current.pending
        },
        () => {
          if (current.pending === pending) delete current.pending
        },
      )
      current.pending = pending
      return pending
    }),
    complete === undefined ? {} : { complete },
  )
}

/** Retire in-flight reads; same-scope refreshes can keep completed display answers. */
export function invalidatePageReads(
  owner: object,
  retainAnswers = false,
): void {
  const answers = new Map<
    string,
    { answer: { value: unknown }; request: object; retainOnFailure: true }
  >()
  for (const [key, entry] of retained.get(owner) ?? []) {
    entry.request = {}
    if (retainAnswers && entry.answer !== undefined)
      answers.set(key, {
        answer: entry.answer,
        request: {},
        retainOnFailure: true,
      })
  }
  retained.delete(owner)
  if (answers.size > 0) retained.set(owner, answers)
}

export class PageLoadError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message)
    this.name = 'PageLoadError'
  }
}

/** The read resolves only after all facts deciding the page have arrived. */
export function createPageLoad<T>(initial?: T) {
  const [result, setResult] = createSignal<{ value: T } | undefined>(
    initial === undefined ? undefined : { value: initial },
  )
  const [error, setError] = createSignal<Error>()
  const [pending, setPending] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  let generation = 0
  let shownAt: number | undefined
  let identity: PageReadKey | undefined
  const [kept, setKept] = createSignal(initial !== undefined)
  let cancel = () => {}
  onCleanup(() => {
    generation++
    cancel()
  })

  const load = async (
    read: PageRead<T>,
    options: {
      retainValue?: boolean | 'until-loading'
      cache?: PageReadKey
      cacheable?: (value: T) => boolean
      loading?: boolean
    } = {},
  ): Promise<void> => {
    const current = ++generation
    cancel()
    const key = options.cache ?? read.retained
    const changed = key?.owner !== identity?.owner || key?.key !== identity?.key
    identity = key
    const request = {}
    let entry:
      | { answer?: { value: unknown }; request: object; retainOnFailure?: true }
      | undefined
    if (key !== undefined) {
      let values = retained.get(key.owner)
      if (!values) retained.set(key.owner, (values = new Map()))
      entry = values.get(key.key)
      if (!entry) values.set(key.key, (entry = { request }))
      entry.request = request
    }
    const cached = entry?.answer as { value: T } | undefined
    if (changed) shownAt = undefined
    let revealTimer: ReturnType<typeof setTimeout> | undefined
    let finishWait = () => {}
    const loadingTimer = setTimeout(() => {
      if (options.loading === false || untrack(error)) return
      batch(() => {
        if (options.retainValue === 'until-loading' && cached === undefined)
          setResult(undefined)
        if (!result()) {
          shownAt ??= performance.now()
          setLoading(true)
        }
      })
    }, LOADING_DELAY_MS)
    cancel = () => {
      clearTimeout(loadingTimer)
      clearTimeout(revealTimer)
      finishWait()
      if (
        key !== undefined &&
        entry?.request === request &&
        entry.answer === undefined
      )
        retained.get(key.owner)?.delete(key.key)
    }
    batch(() => {
      if (changed || options.retainValue === false) {
        setResult(cached)
        setLoading(false)
        setKept(cached !== undefined)
      } else if (!untrack(result) && cached) {
        setResult(cached)
        setKept(true)
      }
      setPending(true)
      if (changed) setError(undefined)
    })
    let next: { value: T } | undefined
    let failure: Error | undefined
    try {
      next = { value: await read() }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error))
    }
    if (current !== generation) return
    // An incomplete observation is not a replacement for the same-scope answer.
    if (next && read.complete?.(next.value) === false) return
    clearTimeout(loadingTimer)
    if (shownAt !== undefined) {
      const remaining = LOADING_MINIMUM_MS - (performance.now() - shownAt)
      if (remaining > 0)
        await new Promise<void>((resolve) => {
          finishWait = resolve
          revealTimer = setTimeout(resolve, remaining)
        })
    }
    if (current !== generation) return
    shownAt = undefined
    // Another mounted reader may have completed a newer read of this same list.
    if (
      entry !== undefined &&
      entry.request !== request &&
      entry.answer !== cached &&
      entry.answer !== undefined
    ) {
      next = entry.answer as { value: T }
      failure = undefined
    }
    batch(() => {
      if (next) {
        if (key !== undefined)
          next = {
            value: keepEqual(
              entry?.answer
                ? entry.answer.value
                : changed
                  ? undefined
                  : untrack(result)?.value,
              next.value,
            ) as T,
          }
        if (
          entry?.request === request &&
          (options.cacheable ?? read.cacheable)?.(next.value) !== false
        ) {
          entry.answer = next
        } else if (key !== undefined && entry?.request === request) {
          retained.get(key.owner)?.delete(key.key)
        }
        setResult(next)
      } else if (key !== undefined) {
        if (
          entry?.request === request &&
          (!entry.retainOnFailure || entry.answer === undefined)
        )
          retained.get(key.owner)?.delete(key.key)
        if (
          options.retainValue === false ||
          options.retainValue === 'until-loading'
        )
          setResult(undefined)
      } else if (options.retainValue === 'until-loading') setResult(undefined)
      setError(failure)
      setLoading(false)
      setPending(false)
    })
  }
  return { value: () => result()?.value, error, pending, loading, kept, load }
}
