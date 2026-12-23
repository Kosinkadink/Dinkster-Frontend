import { Show, createEffect, createSignal, on, onCleanup } from 'solid-js'
import type { NodePreview } from '@dinkster/canvas'
import { desktopSaveBridge } from './desktop-bridge.js'
import { fetchMediaBlob } from '@dinkster/client'
import { failureMessage } from './request-failure.js'
import { createActionFailure, ProductIcon } from '@dinkster/ui'
import type { LucideIcon } from 'lucide-solid'
import { useAppMessage } from './locale.js'

// Open during the click. Give the tab its own typed URL so paging the preview cannot revoke it.
export async function openSavedFile(url: string, mediaType?: string, load?: (signal: AbortSignal) => Promise<Blob>, accessSignal?: AbortSignal) {
  const tab = window.open('', '_blank')
  if (!tab) return
  tab.opener = null
  let objectUrl: string | undefined
  let watch: ReturnType<typeof setInterval> | undefined
  const release = () => {
    if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    clearInterval(watch)
    accessSignal?.removeEventListener('abort', revoke)
  }
  const revoke = () => { release(); tab.close() }
  accessSignal?.addEventListener('abort', revoke, { once: true })
  try {
    accessSignal?.throwIfAborted()
    const signal = accessSignal ?? new AbortController().signal
    const blob = load ? await load(signal) : (await fetchMediaBlob(url, { ...(mediaType ? { mediaType } : {}), signal })).blob
    if (tab.closed || accessSignal?.aborted) { release(); return }
    const text = mediaType?.split(';')[0] === 'text/plain'
    objectUrl = URL.createObjectURL(text ? blob.slice(0, blob.size, 'text/plain;charset=utf-8') : blob)
    tab.location.href = objectUrl
    watch = setInterval(() => {
      if (!tab.closed) return
      release()
    }, 5000)
  } catch {
    if (accessSignal) { revoke(); return }
    if (!tab.closed) tab.location.href = url
  }
}

export async function savePreview(download: NonNullable<NodePreview['download']>, signal: AbortSignal) {
  if (download.authority) signal = AbortSignal.any([signal, download.authority])
  if (signal.aborted) return
  const native = desktopSaveBridge()
  const blob = download.load
    ? await download.load(signal)
    : (await fetchMediaBlob(download.src, { signal, useRequestFailure: true })).blob
  if (signal.aborted) return
  if (native) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (!signal.aborted) await native.saveFile(bytes, download.name)
    return
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url; link.download = download.name
  document.body.append(link)
  link.click(); link.remove()
  const release = () => {
    signal.removeEventListener('abort', release)
    clearTimeout(timer)
    URL.revokeObjectURL(url)
  }
  const timer = setTimeout(release, 0)
  signal.addEventListener('abort', release, { once: true })
}

export function createPreviewDownload(file: () => NodePreview['download']) {
  const message = useAppMessage()
  let request: AbortController | undefined
  const [busy, setBusy] = createSignal(false)
  const failure = createActionFailure()
  const release = () => {
    request?.abort()
  }
  createEffect(on(file, () => { release(); setBusy(false); failure.clear() }))
  onCleanup(release)
  const save = async (anchor: HTMLElement) => {
    const download = file()
    if (!download || busy()) return
    failure.clear()
    release()
    const controller = new AbortController()
    request = controller
    setBusy(true)
    try {
      await savePreview(download, controller.signal)
    } catch (cause) {
      if (!controller.signal.aborted && !download.authority?.aborted) {
        const reason = failureMessage(cause, message('request.downloadFailed'))
        failure.show(anchor, reason)
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return { busy, failure, save }
}

export function PreviewDownload(props: {
  readonly download: NonNullable<NodePreview['download']>
  readonly class?: string
  readonly label: string
  readonly testId?: string
  /** Draws only this icon; the label becomes the name and tooltip. */
  readonly icon?: LucideIcon
}) {
  const message = useAppMessage()
  const { busy, failure, save } = createPreviewDownload(() => props.download)
  const click = (event: MouseEvent) => {
    if (!props.download.load && !desktopSaveBridge()) return
    event.preventDefault()
    void save(event.currentTarget as HTMLAnchorElement)
  }
  const link = () => <a class={`dinkster-button${props.class ? ` ${props.class}` : ''}`} data-fill="outline" data-role="neutral" data-testid={props.testId} href={props.download.src} download={props.download.name}
      data-download-error={failure.visible() ? '' : undefined}
      data-icon-only={props.icon === undefined ? undefined : ''}
      aria-label={props.icon === undefined ? undefined : busy() ? message('preview.downloading') : props.label}
      data-tooltip-label={props.icon === undefined || failure.visible() ? undefined : props.label}
      aria-busy={busy() ? 'true' : undefined}
      aria-disabled={busy()} onClick={click}>
      <Show when={props.icon} fallback={busy() ? message('preview.downloading') : props.label}>{(icon) => <ProductIcon icon={icon()} />}</Show>
    </a>
  return <>
    {link()}
    <failure.Notice />
  </>
}
