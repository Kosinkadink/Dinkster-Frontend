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
    for (let i = 0; i < digests.length; i += 256) {
      const batch = digests.slice(i, i + 256)
      const result = await requestWithDeadline(s => this.routes.access(batch, s), undefined, signal)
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
      for (let i = 0; i < digests.length; i += 256) {
        const batch = digests.slice(i, i + 256)
        // A stalled check must not keep protected content alive indefinitely.
        const allowed = await requestWithDeadline(signal => this.routes.access(batch, signal),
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
