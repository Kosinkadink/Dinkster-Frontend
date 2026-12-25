import { uuidv4 } from '@dinkster/core'
import type { FetchLike } from './connection-contract.js'

const sources = new Map<
  string,
  (port: MessagePort, range: string | null) => Promise<void>
>()

function receive(event: MessageEvent) {
  const port = event.ports[0]
  if (
    !port ||
    event.source !== navigator.serviceWorker.controller ||
    typeof event.data?.video !== 'string'
  )
    return
  const serve = sources.get(event.data.video)
  if (serve) void serve(port, event.data.range)
  else port.postMessage(null)
}

async function activate(workers: ServiceWorkerContainer) {
  // Some browsers support workers but cannot transfer response streams.
  const probe = new ReadableStream({
    start(controller) {
      controller.close()
    },
  })
  structuredClone(probe, { transfer: [probe] })
  const script = new URL('/video-worker.js', location.origin).href
  if (workers.controller) return workers.controller.scriptURL === script
  const existing = await workers.getRegistration('/')
  if (
    existing &&
    (existing.active ?? existing.waiting ?? existing.installing)?.scriptURL !==
      script
  )
    return false
  await workers.register(script)
  if (!workers.controller) {
    await new Promise<void>((resolve) => {
      const done = () => {
        workers.removeEventListener('controllerchange', done)
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, 3000)
      workers.addEventListener('controllerchange', done)
    })
  }
  return navigator.serviceWorker.controller?.scriptURL === script
}

/** A native video cannot attach the page's authorization headers. Keep its
 * opaque handle local to this document and re-authorize every browser read. */
export async function bridgeVideo(
  url: string,
  mime: string,
  transport: FetchLike,
  signal?: AbortSignal,
) {
  if (
    typeof navigator === 'undefined' ||
    !navigator.serviceWorker ||
    typeof MessageChannel === 'undefined'
  )
    return
  const workers = navigator.serviceWorker
  const active = await activate(workers).catch(() => false)
  signal?.throwIfAborted()
  if (!active) return
  const src = new URL(`/.dinkster-video/${uuidv4()}`, location.origin).href
  const lifetime = new AbortController()
  const dispose = () => {
    lifetime.abort()
    sources.delete(src)
    signal?.removeEventListener('abort', dispose)
  }
  signal?.addEventListener('abort', dispose, { once: true })
  workers.addEventListener('message', receive)
  sources.set(src, async (port, range) => {
    const request = new AbortController()
    port.onmessage = () => request.abort()
    const read = AbortSignal.any([lifetime.signal, request.signal])
    try {
      const response = await transport(url, {
        signal: read,
        cache: 'no-store',
        redirect: 'error',
        ...(range === null ? {} : { headers: { Range: range } }),
      })
      const { status, body } = response
      if (status === 401 || status === 403 || status === 404) dispose()
      if (
        read.aborted ||
        response.redirected ||
        ![200, 206, 416].includes(status)
      ) {
        await body?.cancel()
        port.postMessage(null)
        return
      }
      const headers: Record<string, string> = {
        'Cache-Control': 'no-store',
        'Content-Type': response.headers.get('Content-Type') ?? mime,
      }
      for (const name of ['Content-Length', 'Content-Range', 'Accept-Ranges']) {
        const value = response.headers.get(name)
        if (value !== null) headers[name] = value
      }
      port.postMessage({ body, status, headers }, body ? [body] : [])
    } catch {
      request.abort()
      port.postMessage(null)
    } finally {
      port.close()
    }
  })
  return { src, mime, dispose }
}
