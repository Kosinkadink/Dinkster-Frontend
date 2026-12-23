import { createSignal, onCleanup, Show } from 'solid-js'
import { Portal } from 'solid-js/web'
import type { NodePreview } from '@dinkster/canvas'
import { fetchMediaBlob } from '@dinkster/client'
import type { MenuActionItem, MenuItem } from '@dinkster/core'
import { createActionFailure, ProductCascadingMenu } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { openSavedFile, savePreview } from './PreviewDownload.js'

export type ShowAsset = (digest: string, name: string) => void
export type PictureMenu = (x: number, y: number, preview: NodePreview) => void

interface Target {
  readonly x: number
  readonly y: number
  readonly focus: HTMLElement
  readonly src: string
  readonly download: NonNullable<NodePreview['download']>
  readonly pixels: CanvasImageSource
  readonly width: number
  readonly height: number
  readonly video?: boolean
  readonly originalFrame?: { time: number; load(signal: AbortSignal): Promise<{ src: string; dispose(): void }> }
  readonly rate?: number | undefined
  readonly change?: ((value: number) => void) | undefined
}

async function originalFramePng(frame: NonNullable<Target['originalFrame']>): Promise<Blob> {
  const signal = AbortSignal.timeout(30000)
  const source = await frame.load(signal)
  const video = document.createElement('video')
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      video.onerror = reject
      video.onloadedmetadata = () => { video.currentTime = frame.time }
      video.onseeked = () => resolve()
      video.src = source.src
    })
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')!.drawImage(video, 0, 0)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(), 'image/png'))
  } finally {
    video.removeAttribute('src'); video.load(); source.dispose()
  }
}

export function menuKey(event: KeyboardEvent) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export const previewAction = (id: string, label: string, disabled = false): MenuActionItem => ({
  id, label, disabled, action: { kind: 'host', action: id },
})

export function MediaMenu(props: {
  target: Pick<Target, 'x' | 'y' | 'focus' | 'download'>
  rows: MenuItem[]
  close: () => void
  invoke: (id: string) => void
}) {
  const { target, close } = props
  const authority = target.download.authority
  if (authority?.aborted) return null
  const outside = (event: PointerEvent) => {
    if (!(event.target instanceof Element && event.target.closest('.context-menu-cascade'))) close()
  }
  authority?.addEventListener('abort', close, { once: true })
  document.addEventListener('pointerdown', outside, true)
  onCleanup(() => {
    authority?.removeEventListener('abort', close)
    document.removeEventListener('pointerdown', outside, true)
  })
  return <Portal><ProductCascadingMenu anchor={target} entries={props.rows.map((item) => ({ item, sep: item.id === 'speed' }))}
    onClose={(reason) => { close(); if (reason === 'escape') target.focus.focus({ preventScroll: true }) }}
    onInvoke={({ id }) => {
      close()
      target.focus.focus({ preventScroll: true })
      if (!authority?.aborted) props.invoke(id)
    }} /></Portal>
}

export function createPreviewMenu(showAsset: ShowAsset | undefined) {
  const message = useAppMessage()
  const failure = createActionFailure()
  const [target, setTarget] = createSignal<Target>()
  const close = () => setTarget(undefined)
  const menu = () => <>
    <failure.Notice />
    <Show when={target()} keyed>{(item) => {
      const authority = item.download.authority
      if (authority?.aborted) return null
      // Freeze pixels before another video presentation or frame seek can replace them.
      const canvas = document.createElement('canvas')
      canvas.width = item.width
      canvas.height = item.height
      canvas.getContext('2d')!.drawImage(item.pixels, 0, 0, item.width, item.height)
      const copy = async () => {
        // A compact canvas picture still owns its full-resolution PNG.
        const png = item.originalFrame ? originalFramePng(item.originalFrame)
          : !item.video && item.download.mediaType === 'image/png' && item.src.startsWith('blob:')
          ? fetchMediaBlob(item.src).then(result => result.blob)
          : new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(), 'image/png'))
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png.then(blob => {
          authority?.throwIfAborted()
          return blob
        }) })])
      }
      const action = previewAction
      const rateLabel = (rate: number) => item.video ? message('preview.multiplier', { rate }) : message('preview.perSecond', { rate })
      const rows: MenuItem[] = [
        action('open', message('preview.openTab')),
        action('download', message('preview.download')),
        action('copy', message(item.video ? 'preview.copyFrame' : 'preview.copyPicture'),
          typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write),
        action('assets', message('preview.showAssets'), !showAsset || !item.download.digest),
      ]
      if (item.rate !== undefined) {
        const rates = item.video ? [0.25, 0.5, 1, 1.5, 2] : [1, 6, 12, 24, 30, 60]
        if (!rates.includes(item.rate)) rates.push(item.rate)
        rows.push({ id: 'speed', label: message('preview.playSpeed'), hint: rateLabel(item.rate), disabled: !item.change,
          children: rates.sort((a, b) => a - b).map((rate) => ({ ...action(String(rate), rateLabel(rate)), checked: rate === item.rate })) })
      }
      return <MediaMenu target={item} rows={rows} close={close} invoke={(id) => {
          switch (id) {
            case 'open': void openSavedFile(item.src, item.download.mediaType, item.download.load, item.download.authority); break
            case 'download': void savePreview(item.download, new AbortController().signal)
              .catch(() => failure.show(item.focus, message('request.downloadFailed'))); break
            case 'copy': void copy().catch(() => failure.show(item.focus, message('viewer.copyFailed'))); break
            case 'assets': showAsset?.(item.download.digest!, item.download.name); break
            default: item.change?.(Number(id))
          }
        }} />
    }}</Show>
  </>
  return { open: setTarget, isOpen: () => target() !== undefined, menu }
}
