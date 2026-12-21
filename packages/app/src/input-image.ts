import { RequestFailure, requestWithDeadline, type DinksterConnection } from '@dinkster/client'
import type { AppState, Tab } from './app-state.js'

interface Read {
  readonly controller: AbortController
  readonly result: Promise<Blob | undefined>
  readers: number
}

const pending = new WeakMap<Tab, Map<string, Read>>()
const ids = new WeakMap<object, number>()
let nextId = 0

export function imageScope(connection: DinksterConnection): string {
  const lifetime = connection.assetLifetime ?? connection
  if (!ids.has(lifetime)) ids.set(lifetime, ++nextId)
  return `${ids.get(lifetime)}:${connection.principalGeneration.get()}`
}

/** A connection owns one project. Only concurrent consumers of this revision
 * share the original; no-store bytes leave the table as soon as the body settles. */
export function inputImage(app: AppState, tab: Tab | undefined, digest: string) {
  if (!tab) return
  const backend = app.backendForTab(tab)
  if (backend.protocol !== 'dinkster') return
  const connection = backend.connection
  const scope = imageScope(connection)
  const current = () => app.backendForTab(tab).connection === connection && imageScope(connection) === scope
  const load = async (signal?: AbortSignal) => {
    signal?.throwIfAborted()
    if (!current()) throw new DOMException('Obsolete image', 'AbortError')
    const key = `${scope}:${tab.store.revision}:${digest}`
    const reads = pending.get(tab) ?? new Map<string, Read>()
    pending.set(tab, reads)
    let read = reads.get(key)
    if (!read) {
      const controller = new AbortController()
      const result = connection.fetchAssetBlob(digest, controller.signal).finally(() => {
        if (reads.get(key)?.controller === controller) reads.delete(key)
      })
      read = { controller, result, readers: 0 }
      reads.set(key, read)
    }
    try {
      const blob = await requestWithDeadline(reader => {
        read.readers++
        // A replacement in the same turn must not join an abandoned request.
        reader.addEventListener('abort', () => {
          if (--read.readers === 0 && reads.get(key) === read) {
            reads.delete(key)
            read.controller.abort(reader.reason)
          }
        }, { once: true })
        return read.result
      }, undefined, signal)
      if (!current()) throw new DOMException('Obsolete image', 'AbortError')
      if (!blob) throw new RequestFailure('GET', connection.assetUrl(digest), 404)
      return blob
    } catch (cause) {
      signal?.throwIfAborted()
      const status = cause instanceof RequestFailure ? cause.status : undefined
      throw Object.assign(new Error('Input image unavailable', { cause }), {
        retryable: status === undefined || status >= 500 || status === 408 || status === 429,
      })
    }
  }
  const thumbnail = async (signal: AbortSignal) => {
    if (!current()) throw new DOMException('Obsolete thumbnail', 'AbortError')
    const blob = await connection.fetchAssetBlob(digest, signal, 'thumbnail')
    if (!current()) throw new DOMException('Obsolete thumbnail', 'AbortError')
    if (!blob) throw new RequestFailure('GET', connection.assetUrl(digest), 404)
    return blob
  }
  return { scope, current, load, thumbnail }
}
