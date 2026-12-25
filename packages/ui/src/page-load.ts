import { batch, createSignal, onCleanup, untrack } from 'solid-js'
import {
  defaultResourceStore,
  inspectStoreEntries,
  invalidatePageReads,
  invalidateStoreKeys,
  keepResourceEqual,
  LOADING_DELAY_MS,
  LOADING_MINIMUM_MS,
  retainedPageRead,
  retainedPageValue,
  retainPageValue,
  seedStoreValue,
  sharedPageRead,
  subscribeStoreKey,
  versionedPageRead,
  type PageRead,
  type PageReadKey,
  type RetainedResourceEntry,
  type StoreEntrySnapshot,
  type VersionedReadContext,
  type VersionedReadOutcome,
} from '@dinkster/core'

export {
  inspectStoreEntries,
  invalidatePageReads,
  invalidateStoreKeys,
  LOADING_DELAY_MS,
  LOADING_MINIMUM_MS,
  retainedPageRead,
  retainedPageValue,
  retainPageValue,
  seedStoreValue,
  sharedPageRead,
  subscribeStoreKey,
  versionedPageRead,
  type PageRead,
  type PageReadKey,
  type StoreEntrySnapshot,
  type VersionedReadContext,
  type VersionedReadOutcome,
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
  let stopWatcher: (() => void) | undefined
  // A watched key reads again with the newest read given for it, so a reload
  // never runs a closure an earlier load already retired.
  let watched: (() => void) | undefined
  let disposed = false
  const [kept, setKept] = createSignal(initial !== undefined)
  let cancel = () => {}
  onCleanup(() => {
    disposed = true
    generation++
    stopWatcher?.()
    stopWatcher = undefined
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
    if (changed) {
      stopWatcher?.()
      stopWatcher = undefined
    }
    watched = () => void load(read, { ...options, loading: false })
    if (
      (read.versioned === true || read.live === true) &&
      key !== undefined &&
      stopWatcher === undefined &&
      !disposed
    ) {
      let scheduled = false
      const watchedKey = key
      stopWatcher = subscribeStoreKey(watchedKey.owner, watchedKey.key, () => {
        if (scheduled || disposed) return
        scheduled = true
        queueMicrotask(() => {
          scheduled = false
          if (
            disposed ||
            identity?.owner !== watchedKey.owner ||
            identity?.key !== watchedKey.key
          ) {
            return
          }
          const currentEntry = defaultResourceStore.getEntry(watchedKey.owner, watchedKey.key)
          if (currentEntry?.valid === true && currentEntry.answer !== undefined) return
          watched?.()
        })
      })
    }
    const request = {}
    let entry: RetainedResourceEntry | undefined
    if (key !== undefined) {
      entry = defaultResourceStore.ensureEntry(key.owner, key.key, request)
      if (read.versioned === true) entry.versioned = true
      entry.request = request
    }
    if (
      key !== undefined &&
      entry?.versioned === true &&
      entry.valid === true &&
      entry.answer !== undefined
    ) {
      const validAnswer = entry.answer as { value: T }
      if (changed) shownAt = undefined
      cancel = () => {}
      batch(() => {
        setResult(validAnswer)
        setError(undefined)
        setLoading(false)
        setPending(false)
        setKept(true)
      })
      return
    }
    const cached = entry?.answer as { value: T } | undefined
    if (changed) shownAt = undefined
    let revealTimer: ReturnType<typeof setTimeout> | undefined
    let finishWait = () => {}
    const loadingTimer = setTimeout(() => {
      if (options.loading === false || untrack(error)) return
      batch(() => {
        if (options.retainValue === 'until-loading' && cached === undefined) setResult(undefined)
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
        entry.answer === undefined &&
        entry.pending === undefined
      ) {
        defaultResourceStore.deleteEntry(key.owner, key.key)
      }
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
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err))
    }
    if (current !== generation) return
    // An incomplete observation is not a replacement for the same-scope answer.
    if (next && read.complete?.(next.value) === false) return
    clearTimeout(loadingTimer)
    if (shownAt !== undefined) {
      const remaining = LOADING_MINIMUM_MS - (performance.now() - shownAt)
      if (remaining > 0) {
        await new Promise<void>((resolve) => {
          finishWait = resolve
          revealTimer = setTimeout(resolve, remaining)
        })
      }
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
        if (key !== undefined) {
          next = {
            value: keepResourceEqual(
              entry?.answer ? entry.answer.value : changed ? undefined : untrack(result)?.value,
              next.value,
            ) as T,
          }
        }
        if (
          entry?.request === request &&
          (options.cacheable ?? read.cacheable)?.(next.value) !== false
        ) {
          entry.answer = next
        } else if (key !== undefined && entry?.request === request) {
          defaultResourceStore.deleteEntry(key.owner, key.key)
        }
        setResult(next)
      } else if (key !== undefined) {
        if (
          entry?.request === request &&
          (read.retainOnFailure === false || !entry.retainOnFailure || entry.answer === undefined)
        ) {
          defaultResourceStore.deleteEntry(key.owner, key.key)
        }
        if (options.retainValue === false || options.retainValue === 'until-loading') {
          setResult(undefined)
        }
      } else if (options.retainValue === 'until-loading') {
        setResult(undefined)
      }
      setError(failure)
      setLoading(false)
      setPending(false)
    })
  }
  return { value: () => result()?.value, error, pending, loading, kept, load }
}
