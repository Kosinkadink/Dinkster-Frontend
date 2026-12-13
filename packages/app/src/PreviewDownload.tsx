import { Show, createEffect, createSignal, on, onCleanup } from 'solid-js'
import type { NodePreview } from '@dinkster/canvas'
import { desktopSaveBridge } from './desktop-bridge.js'
import { requestFetch, requestFailure } from '@dinkster/client'
import { failureMessage } from './request-failure.js'
import { createActionFailure, ProductIcon } from '@dinkster/ui'
import type { LucideIcon } from 'lucide-solid'

export function PreviewDownload(props: {
  readonly download: NonNullable<NodePreview['download']>
  readonly class?: string
  readonly label: string
  readonly testId?: string
  /** Draws only this icon; the label becomes the name and tooltip. */
  readonly icon?: LucideIcon
}) {
  let request: AbortController | undefined
  let url: string | undefined
  const [busy, setBusy] = createSignal(false)
  const failure = createActionFailure()
  const release = () => {
    request?.abort()
    if (url) URL.revokeObjectURL(url)
    url = undefined
  }
  createEffect(on(() => props.download, () => { release(); setBusy(false); failure.clear() }))
  onCleanup(release)
  const save = async (event: MouseEvent) => {
    const download = props.download
    const native = desktopSaveBridge()
    if (!download.load && !native) return
    event.preventDefault()
    if (busy()) return
    const anchor = event.currentTarget as HTMLAnchorElement
    failure.clear()
    release()
    const controller = new AbortController()
    request = controller
    setBusy(true)
    try {
      const blob = download.load ? await download.load(controller.signal) : await (async () => {
        const response = await requestFetch(fetch)(download.src, { signal: controller.signal })
        if (!response.ok) throw await requestFailure(response)
        return response.blob()
      })()
      if (controller.signal.aborted) return
      if (native) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        if (!controller.signal.aborted) await native.saveFile(bytes, download.name)
        return
      }
      url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url; link.download = download.name
      document.body.append(link)
      link.click(); link.remove()
    } catch (cause) {
      if (!controller.signal.aborted) {
        const reason = failureMessage(cause, 'The download could not be completed.')
        failure.show(anchor, reason)
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const link = () => <a class={`dinkster-button${props.class ? ` ${props.class}` : ''}`} data-fill="outline" data-role="neutral" data-testid={props.testId} href={props.download.src} download={props.download.name}
      data-download-error={failure.visible() ? '' : undefined}
      data-icon-only={props.icon === undefined ? undefined : ''}
      aria-label={props.icon === undefined ? undefined : busy() ? 'Downloading...' : props.label}
      data-tooltip-label={props.icon === undefined || failure.visible() ? undefined : props.label}
      aria-busy={busy() ? 'true' : undefined}
      aria-disabled={busy()} onClick={(event) => void save(event)}>
      <Show when={props.icon} fallback={busy() ? 'Downloading...' : props.label}>{(icon) => <ProductIcon icon={icon()} />}</Show>
    </a>
  return <>
    {link()}
    <failure.Notice />
  </>
}
