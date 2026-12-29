import { createSignal, type ReadonlySignal } from '@dinkster/core'
import { requestWithDeadline } from './request-deadline.js'
import type { FetchLike } from './connection-contract.js'
import { bindAsset, type AssetsRoutes } from './routes/assets.js'

let serial = 0

function grant() {
  const key = `asset:${++serial}`
  const controller = new AbortController()
  return {
    key, controller,
    bind: (url: string, transport?: FetchLike) => bindAsset(url, key, controller.signal, transport),
  }
}

type Grant = ReturnType<typeof grant>

function entry() {
  return createSignal<Grant | undefined>(grant())
}

/** Trash belongs to the local library even when the editor reads project assets. */
function* accessBatches(digests: readonly string[]) {
  const local: string[] = []
  const implicit: string[] = []
  for (const digest of digests) (digest.startsWith('trash:') ? local : implicit).push(digest)
  for (const keys of [implicit, local]) {
    for (let i = 0; i < keys.length; i += 256) {
      yield { batch: keys.slice(i, i + 256), scope: keys === local ? 'local' as const : undefined }
    }
  }
}

/** A connection fixes the engine and project. Only a change in read authority
 * retires a displayed rendition. Folder and socket lifetimes own requests. */
export class AssetAuthority {
  private readonly entries = new Map<string, ReturnType<typeof entry>>()
  private readonly changes = createSignal(0)
  readonly revision: ReadonlySignal<number> = this.changes
  private check: AbortController | undefined
  private owner = new AbortController()

  get principalSignal() { return this.owner.signal }

  constructor(private readonly routes: AssetsRoutes) {}

  observe(digest: string): ReadonlySignal<Grant | undefined> {
    let value = this.entries.get(digest)
    if (!value) {
      value = entry()
      this.entries.set(digest, value)
    }
    return value
  }

  reset() {
    this.suspend()
    this.owner.abort()
    this.owner = new AbortController()
    const old = [...this.entries.values()]
    this.entries.clear()
    for (const value of old) {
      value.get()?.controller.abort()
      value.set(undefined)
    }
    this.changes.update(n => n + 1)
  }

  suspend() {
    this.check?.abort()
    this.check = undefined
  }

  async checkSaved(digests: readonly string[]) {
    const signal = this.principalSignal
    const allowed = new Set<string>()
    for (const { batch, scope } of accessBatches(digests)) {
      const result = await requestWithDeadline(s => this.routes.access(batch, s, scope), undefined, signal)
      for (const digest of result) allowed.add(digest)
    }
    signal.throwIfAborted()
    return allowed
  }

  refresh(onlyDenied = false) {
    if (!this.entries.size || (onlyDenied && this.check)) return
    this.suspend()
    const check = this.check = new AbortController()
    queueMicrotask(async () => {
      if (check.signal.aborted) return
      const digests = [...this.entries.keys()].filter(d => !onlyDenied || !this.entries.get(d)?.get())
      for (const { batch, scope } of accessBatches(digests)) {
        // A stalled check must not keep protected content alive indefinitely.
        const allowed = await requestWithDeadline(signal => this.routes.access(batch, signal, scope),
          undefined, check.signal).catch(() => undefined)
        if (check.signal.aborted) return
        let changed = false
        for (const digest of batch) {
          if (check.signal.aborted) return
          const value = this.entries.get(digest)!
          const previous = value.get()
          if (!!previous === !!allowed?.has(digest)) continue
          previous?.controller.abort()
          value.set(previous ? undefined : grant())
          changed = true
        }
        if (changed) this.changes.update(n => n + 1)
      }
      if (this.check === check) this.check = undefined
    })
  }
}
