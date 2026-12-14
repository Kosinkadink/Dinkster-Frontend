import { batch, createSignal, onCleanup, untrack } from "solid-js";

export const LOADING_DELAY_MS = 200;
export const LOADING_MINIMUM_MS = 300;

export interface PageReadKey {
  readonly owner: object;
  readonly key: string;
}

export type PageRead<T> = (() => Promise<T>) & {
  readonly retained?: PageReadKey;
  readonly versioned?: true;
  readonly cacheable?: (value: T) => boolean;
  readonly complete?: (value: T) => boolean;
};

export interface VersionedReadContext<T> {
  readonly previousValue: T | undefined;
  readonly etag: string | undefined;
  readonly version: string | number | undefined;
  readonly ifNoneMatchHeaders: Readonly<Record<string, string>>;
}

export type VersionedReadOutcome<T> =
  | {
      readonly kind: "fresh";
      readonly value: T;
      readonly etag?: string | undefined;
      readonly version?: string | number | undefined;
    }
  | {
      readonly kind: "not-modified";
      readonly etag?: string | undefined;
      readonly version?: string | number | undefined;
    };

export interface StoreEntrySnapshot {
  readonly value: unknown;
  readonly etag: string | undefined;
  readonly version: string | number | undefined;
  readonly valid: boolean;
}

interface RetainedEntry {
  answer?: { value: unknown };
  etag?: string | undefined;
  version?: string | number | undefined;
  valid?: boolean;
  versioned?: true;
  generation: number;
  request: object;
  pending?: Promise<unknown>;
  pendingGeneration?: number;
  refreshAfterPending?: boolean;
  retainOnFailure?: true;
}

const retained = new WeakMap<object, Map<string, RetainedEntry>>();
const watchers = new WeakMap<object, Map<string, Set<() => void>>>();

function notifyStoreWatchers(owner: object, key: string): void {
  const keyWatchers = watchers.get(owner)?.get(key);
  if (!keyWatchers || keyWatchers.size === 0) return;
  for (const listener of [...keyWatchers]) listener();
}

export function subscribeStoreKey(
  owner: object,
  key: string,
  listener: () => void,
): () => void {
  let byKey = watchers.get(owner);
  if (!byKey) watchers.set(owner, (byKey = new Map()));
  let listeners = byKey.get(key);
  if (!listeners) byKey.set(key, (listeners = new Set()));
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) byKey.delete(key);
  };
}

/** Keep unchanged decoded rows and branches without mutating a retained answer. */
function keepEqual(previous: unknown, next: unknown): unknown {
  if (Object.is(previous, next)) return previous;
  if (Array.isArray(previous) && Array.isArray(next)) {
    const key = ["id", "sessionId", "path", "address", "pack"].find(
      (candidate) =>
        previous.some(
          (row) => row && typeof row === "object" && candidate in row,
        ),
    );
    const byKey = new Map(
      previous.flatMap((row) =>
        key !== undefined && row && typeof row === "object" && key in row
          ? [[row[key], row] as const]
          : [],
      ),
    );
    const rows = next.map((row, index) =>
      keepEqual(
        key !== undefined && row && typeof row === "object" && key in row
          ? byKey.get(row[key])
          : previous[index],
        row,
      ),
    );
    return rows.length === previous.length &&
      rows.every((row, index) => row === previous[index])
      ? previous
      : rows;
  }
  if (
    previous &&
    next &&
    typeof previous === "object" &&
    typeof next === "object" &&
    Object.getPrototypeOf(previous) === Object.prototype &&
    Object.getPrototypeOf(next) === Object.prototype
  ) {
    const before = previous as Record<string, unknown>;
    const after = next as Record<string, unknown>;
    const nonPlainLeaf = Object.values(after).some(
      (value) =>
        typeof value === "function" ||
        value instanceof Map ||
        value instanceof Set,
    );
    if (nonPlainLeaf) {
      const afterKeys = Object.keys(after);
      return Object.keys(before).length === afterKeys.length &&
        afterKeys.every(
          (key) =>
            Object.hasOwn(before, key) && Object.is(before[key], after[key]),
        )
        ? previous
        : next;
    }
    const entries = Object.entries(after).map(
      ([key, value]) => [key, keepEqual(before[key], value)] as const,
    );
    return Object.keys(before).length === entries.length &&
      entries.every(
        ([key, value]) => Object.hasOwn(before, key) && value === before[key],
      )
      ? previous
      : Object.fromEntries(entries);
  }
  return next;
}

/** Identity includes the connection's principal and all arguments deciding the answer. */
export function retainedPageRead<T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
): (() => Promise<T>) & { readonly retained: PageReadKey };
export function retainedPageRead<T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
  cacheable: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey };
export function retainedPageRead<T>(
  owner: object,
  key: string,
  read: () => Promise<T>,
  cacheable?: (value: T) => boolean,
): PageRead<T> {
  return Object.assign(read, {
    retained: { owner, key },
    ...(cacheable ? { cacheable } : {}),
  });
}

/** Inspect a complete observation without starting its revalidation. */
export function retainedPageValue<T>(
  read: PageRead<T> | { readonly retained: PageReadKey },
): T | undefined {
  const key = read.retained;
  return key === undefined
    ? undefined
    : (retained.get(key.owner)?.get(key.key)?.answer?.value as T | undefined);
}

/** Publish a complete derived answer through the same cache as asynchronous reads. */
export function retainPageValue<T>(key: PageReadKey, value: T): void {
  let values = retained.get(key.owner);
  if (!values) retained.set(key.owner, (values = new Map()));
  let entry = values.get(key.key);
  if (!entry) values.set(key.key, (entry = { request: {}, generation: 0 }));
  entry.answer = { value: keepEqual(entry.answer?.value, value) };
  entry.retainOnFailure = true;
}

/** Seed or update a versioned store entry directly from a known fresh value. */
export function seedStoreValue<T>(
  key: PageReadKey,
  value: T,
  meta?: {
    readonly etag?: string | undefined;
    readonly version?: string | number | undefined;
    readonly valid?: boolean;
  },
): T {
  let values = retained.get(key.owner);
  if (!values) retained.set(key.owner, (values = new Map()));
  let entry = values.get(key.key);
  if (!entry) values.set(key.key, (entry = { request: {}, generation: 0 }));
  const kept = keepEqual(entry.answer?.value, value) as T;
  entry.answer = { value: kept };
  entry.versioned = true;
  entry.retainOnFailure = true;
  if (meta !== undefined && "etag" in meta) entry.etag = meta.etag;
  if (meta !== undefined && "version" in meta) entry.version = meta.version;
  entry.valid = meta?.valid ?? true;
  return kept;
}

/** Inspect all entries currently held under one store owner. */
export function* inspectStoreEntries(
  owner: object,
): IterableIterator<readonly [string, StoreEntrySnapshot]> {
  for (const [key, entry] of retained.get(owner) ?? []) {
    yield [
      key,
      {
        value: entry.answer?.value,
        etag: entry.etag,
        version: entry.version,
        valid: entry.valid === true && entry.answer !== undefined,
      },
    ] as const;
  }
}

/**
 * Read versioned data from the shared store: returns from memory while valid,
 * coalesces concurrent requests, and passes held ETag/version for conditional
 * revalidation when missing or invalidated.
 */
export function versionedPageRead<T>(
  owner: object,
  key: string,
  read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
): (() => Promise<T>) & {
  readonly retained: PageReadKey;
  readonly versioned: true;
};
export function versionedPageRead<T>(
  owner: object,
  key: string,
  read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
  complete: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey; readonly versioned: true };
export function versionedPageRead<T>(
  owner: object,
  key: string,
  read: (context: VersionedReadContext<T>) => Promise<VersionedReadOutcome<T>>,
  complete?: (value: T) => boolean,
): PageRead<T> & { readonly retained: PageReadKey; readonly versioned: true } {
  const execute = (): Promise<T> => {
    let values = retained.get(owner);
    if (!values) retained.set(owner, (values = new Map()));
    let entry = values.get(key);
    if (!entry) values.set(key, (entry = { request: {}, generation: 0 }));
    entry.versioned = true;
    entry.retainOnFailure = true;
    if (entry.valid === true && entry.answer !== undefined) {
      return Promise.resolve(entry.answer.value as T);
    }
    if (
      entry.pending !== undefined &&
      entry.pendingGeneration === entry.generation
    ) {
      return entry.pending as Promise<T>;
    }
    const current = entry;
    const startGeneration = current.generation;
    const previousEtag = current.etag;
    const context: VersionedReadContext<T> = {
      previousValue: current.answer?.value as T | undefined,
      etag: previousEtag,
      version: current.version,
      ifNoneMatchHeaders:
        previousEtag !== undefined ? { "If-None-Match": previousEtag } : {},
    };
    const pending = (async (): Promise<T> => {
      const outcome = await read(context);
      const active = retained.get(owner)?.get(key) === current;
      const unmodifiedGeneration =
        active && current.generation === startGeneration;
      if (outcome.kind === "not-modified") {
        if (current.answer === undefined) {
          throw new Error(
            "Conditional read answered not-modified without a held value",
          );
        }
        if (active) {
          if (outcome.etag !== undefined) current.etag = outcome.etag;
          if (outcome.version !== undefined) current.version = outcome.version;
          if (unmodifiedGeneration) current.valid = true;
        }
        return current.answer.value as T;
      }
      const nextValue = keepEqual(current.answer?.value, outcome.value) as T;
      if (active && complete?.(nextValue) !== false) {
        current.answer = { value: nextValue };
        current.etag = outcome.etag;
        current.version = outcome.version;
        current.retainOnFailure = true;
        if (unmodifiedGeneration) current.valid = true;
      }
      return nextValue;
    })().finally(() => {
      if (current.pending === pending) {
        delete current.pending;
        delete current.pendingGeneration;
        if (current.refreshAfterPending === true) {
          delete current.refreshAfterPending;
          if (retained.get(owner)?.get(key) === current) {
            current.generation += 1;
            current.valid = false;
            notifyStoreWatchers(owner, key);
          }
        }
      }
    });
    current.pending = pending;
    current.pendingGeneration = startGeneration;
    return pending;
  };
  return Object.assign(execute, {
    retained: { owner, key },
    versioned: true as const,
    ...(complete === undefined ? {} : { complete }),
  });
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
      let values = retained.get(owner);
      if (!values) retained.set(owner, (values = new Map()));
      let entry = values.get(key);
      if (!entry) values.set(key, (entry = { request: {}, generation: 0 }));
      entry.retainOnFailure = true;
      if (entry.pending) return entry.pending as Promise<T>;
      const current = entry;
      const pending = read();
      void pending.then(
        (value) => {
          if (
            retained.get(owner)?.get(key) === current &&
            complete?.(value) !== false
          )
            retainPageValue({ owner, key }, value);
          if (current.pending === pending) delete current.pending;
        },
        () => {
          if (current.pending === pending) delete current.pending;
        },
      );
      current.pending = pending;
      return pending;
    }),
    complete === undefined ? {} : { complete },
  );
}

/** Mark matching store entries invalid (preserving held values and ETags unless dropValues is set). */
export function invalidateStoreKeys(
  owner: object,
  match?: (key: string, entry: StoreEntrySnapshot) => boolean,
  options?: {
    readonly dropValues?: boolean;
    readonly clearVersion?: boolean;
    readonly keepInFlight?: boolean;
    readonly notify?: boolean;
  },
): void {
  const values = retained.get(owner);
  if (!values) return;
  const invalidatedKeys: string[] = [];
  for (const [key, entry] of [...values.entries()]) {
    const snapshot: StoreEntrySnapshot = {
      value: entry.answer?.value,
      etag: entry.etag,
      version: entry.version,
      valid: entry.valid === true && entry.answer !== undefined,
    };
    if (match && !match(key, snapshot)) continue;
    if (
      options?.keepInFlight === true &&
      !options.dropValues &&
      entry.pending !== undefined
    ) {
      entry.refreshAfterPending = true;
      continue;
    }
    entry.generation += 1;
    entry.request = {};
    delete entry.pending;
    delete entry.pendingGeneration;
    delete entry.refreshAfterPending;
    if (options?.dropValues) {
      values.delete(key);
    } else {
      entry.valid = false;
      if (options?.clearVersion) delete entry.version;
    }
    invalidatedKeys.push(key);
  }
  if (values.size === 0) retained.delete(owner);
  if (options?.notify !== false) {
    for (const key of invalidatedKeys) notifyStoreWatchers(owner, key);
  }
}

/** Retire in-flight reads; same-scope refreshes can keep completed display answers. */
export function invalidatePageReads(
  owner: object,
  retainAnswers = false,
): void {
  const values = retained.get(owner);
  const answers = new Map<string, RetainedEntry>();
  const invalidatedKeys: string[] = [];
  for (const [key, entry] of values ?? []) {
    entry.generation += 1;
    entry.request = {};
    delete entry.pending;
    delete entry.pendingGeneration;
    invalidatedKeys.push(key);
    if (retainAnswers && entry.answer !== undefined) {
      answers.set(key, {
        answer: entry.answer,
        ...(entry.etag !== undefined ? { etag: entry.etag } : {}),
        ...(entry.version !== undefined ? { version: entry.version } : {}),
        ...(entry.versioned ? { versioned: true, valid: false } : {}),
        generation: entry.generation,
        request: {},
        retainOnFailure: true,
      });
    }
  }
  retained.delete(owner);
  if (answers.size > 0) retained.set(owner, answers);
  for (const key of invalidatedKeys) notifyStoreWatchers(owner, key);
}

export class PageLoadError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = "PageLoadError";
  }
}

/** The read resolves only after all facts deciding the page have arrived. */
export function createPageLoad<T>(initial?: T) {
  const [result, setResult] = createSignal<{ value: T } | undefined>(
    initial === undefined ? undefined : { value: initial },
  );
  const [error, setError] = createSignal<Error>();
  const [pending, setPending] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  let generation = 0;
  let shownAt: number | undefined;
  let identity: PageReadKey | undefined;
  let stopWatcher: (() => void) | undefined;
  let disposed = false;
  const [kept, setKept] = createSignal(initial !== undefined);
  let cancel = () => {};
  onCleanup(() => {
    disposed = true;
    generation++;
    stopWatcher?.();
    stopWatcher = undefined;
    cancel();
  });

  const load = async (
    read: PageRead<T>,
    options: {
      retainValue?: boolean | "until-loading";
      cache?: PageReadKey;
      cacheable?: (value: T) => boolean;
      loading?: boolean;
    } = {},
  ): Promise<void> => {
    const current = ++generation;
    cancel();
    const key = options.cache ?? read.retained;
    const changed =
      key?.owner !== identity?.owner || key?.key !== identity?.key;
    identity = key;
    if (changed) {
      stopWatcher?.();
      stopWatcher = undefined;
    }
    if (
      read.versioned === true &&
      key !== undefined &&
      stopWatcher === undefined &&
      !disposed
    ) {
      let scheduled = false;
      const watchedKey = key;
      stopWatcher = subscribeStoreKey(watchedKey.owner, watchedKey.key, () => {
        if (scheduled || disposed) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (
            disposed ||
            identity?.owner !== watchedKey.owner ||
            identity?.key !== watchedKey.key
          )
            return;
          const currentEntry = retained
            .get(watchedKey.owner)
            ?.get(watchedKey.key);
          if (currentEntry?.valid === true && currentEntry.answer !== undefined)
            return;
          void load(read, { ...options, loading: false });
        });
      });
    }
    const request = {};
    let entry: RetainedEntry | undefined;
    if (key !== undefined) {
      let values = retained.get(key.owner);
      if (!values) retained.set(key.owner, (values = new Map()));
      entry = values.get(key.key);
      if (!entry) values.set(key.key, (entry = { request, generation: 0 }));
      if (read.versioned === true) entry.versioned = true;
      entry.request = request;
    }
    if (
      key !== undefined &&
      entry?.versioned === true &&
      entry.valid === true &&
      entry.answer !== undefined
    ) {
      const validAnswer = entry.answer as { value: T };
      if (changed) shownAt = undefined;
      cancel = () => {};
      batch(() => {
        setResult(validAnswer);
        setError(undefined);
        setLoading(false);
        setPending(false);
        setKept(true);
      });
      return;
    }
    const cached = entry?.answer as { value: T } | undefined;
    if (changed) shownAt = undefined;
    let revealTimer: ReturnType<typeof setTimeout> | undefined;
    let finishWait = () => {};
    const loadingTimer = setTimeout(() => {
      if (options.loading === false || untrack(error)) return;
      batch(() => {
        if (options.retainValue === "until-loading" && cached === undefined)
          setResult(undefined);
        if (!result()) {
          shownAt ??= performance.now();
          setLoading(true);
        }
      });
    }, LOADING_DELAY_MS);
    cancel = () => {
      clearTimeout(loadingTimer);
      clearTimeout(revealTimer);
      finishWait();
      if (
        key !== undefined &&
        entry?.request === request &&
        entry.answer === undefined &&
        entry.pending === undefined
      )
        retained.get(key.owner)?.delete(key.key);
    };
    batch(() => {
      if (changed || options.retainValue === false) {
        setResult(cached);
        setLoading(false);
        setKept(cached !== undefined);
      } else if (!untrack(result) && cached) {
        setResult(cached);
        setKept(true);
      }
      setPending(true);
      if (changed) setError(undefined);
    });
    let next: { value: T } | undefined;
    let failure: Error | undefined;
    try {
      next = { value: await read() };
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    if (current !== generation) return;
    // An incomplete observation is not a replacement for the same-scope answer.
    if (next && read.complete?.(next.value) === false) return;
    clearTimeout(loadingTimer);
    if (shownAt !== undefined) {
      const remaining = LOADING_MINIMUM_MS - (performance.now() - shownAt);
      if (remaining > 0)
        await new Promise<void>((resolve) => {
          finishWait = resolve;
          revealTimer = setTimeout(resolve, remaining);
        });
    }
    if (current !== generation) return;
    shownAt = undefined;
    // Another mounted reader may have completed a newer read of this same list.
    if (
      entry !== undefined &&
      entry.request !== request &&
      entry.answer !== cached &&
      entry.answer !== undefined
    ) {
      next = entry.answer as { value: T };
      failure = undefined;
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
          };
        if (
          entry?.request === request &&
          (options.cacheable ?? read.cacheable)?.(next.value) !== false
        ) {
          entry.answer = next;
        } else if (key !== undefined && entry?.request === request) {
          retained.get(key.owner)?.delete(key.key);
        }
        setResult(next);
      } else if (key !== undefined) {
        if (
          entry?.request === request &&
          (!entry.retainOnFailure || entry.answer === undefined)
        )
          retained.get(key.owner)?.delete(key.key);
        if (
          options.retainValue === false ||
          options.retainValue === "until-loading"
        )
          setResult(undefined);
      } else if (options.retainValue === "until-loading") setResult(undefined);
      setError(failure);
      setLoading(false);
      setPending(false);
    });
  };
  return { value: () => result()?.value, error, pending, loading, kept, load };
}
