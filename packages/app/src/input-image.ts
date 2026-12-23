import { RequestFailure, requestWithDeadline, type ExecutionState } from '@dinkster/client'
import type { AppState, Tab } from './app-state.js'
import { assetView } from './asset-content.js'
import type { FileFactsMode } from './file-facts.js'

export async function previewFileFacts(app: AppState, tab: Tab | undefined, digest: string, ref?: ExecutionState['ref'], mode: FileFactsMode = 'file') {
  const backend = ref ? app.backendFor(ref.connection) : tab && app.backendForTab(tab)
  if (backend?.protocol !== 'dinkster' || (ref && backend.connection !== app.executionConnection(ref))) return
  return backend.fileFacts.picture(digest, mode)
}

/** The connection shares concurrent bodies. A tab can change its target while decoding. */
export function inputImage(app: AppState, tab: Tab | undefined, digest: string) {
  if (!tab) return
  const backend = app.backendForTab(tab)
  if (backend.protocol !== 'dinkster') return
  const view = assetView(backend.connection, digest)
  if (!view) return
  const current = () => app.backendForTab(tab).connection === backend.connection && view.current()
  const load = async (signal?: AbortSignal, rendition: 'bytes' | 'thumbnail' = 'bytes') => {
    signal?.throwIfAborted()
    if (!current()) throw new DOMException('Obsolete image', 'AbortError')
    try {
      const blob = await requestWithDeadline(reader => view.blob(reader, rendition), undefined, signal)
      if (!current()) throw new DOMException('Obsolete image', 'AbortError')
      if (!blob) throw new RequestFailure('GET', view.url, 404)
      return blob
    } catch (cause) {
      signal?.throwIfAborted()
      const status = cause instanceof RequestFailure ? cause.status : undefined
      throw Object.assign(new Error('Input image unavailable', { cause }), {
        retryable: status === undefined || status >= 500 || status === 408 || status === 429,
      })
    }
  }
  return { scope: view.key, authority: view.signal, current, load, thumbnail: (signal: AbortSignal) => load(signal, 'thumbnail') }
}
