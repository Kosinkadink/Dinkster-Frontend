import { createContext, createMemo, createSignal, onCleanup, Show, useContext } from 'solid-js'
import { Portal } from 'solid-js/web'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import type { NodePreview } from '@dinkster/canvas'
import { fetchMediaBlob } from '@dinkster/client'
import type { MenuActionItem, MenuItem } from '@dinkster/core'
import { createActionFailure, ProductCascadingMenu, ProductIconButton, type ProductMenuItem } from '@dinkster/ui'
import type { Backend } from './app-state.js'
import { dataChanged } from './data-invalidation.js'
import { useAppMessage } from './locale.js'
import { openSavedFile, savePreview } from './PreviewDownload.js'

export type ShowAsset = (digest: string, name: string) => void
export type PictureMenu = (x: number, y: number, preview: NodePreview) => void
export const MediaLibrary = createContext<{ backend: () => Backend; showAsset: ShowAsset }>()
type FileSource = NonNullable<NodePreview['download']>
export interface Target {
  download?: NodePreview['download']
  video?: boolean
  audio?: boolean
  inAssets?: boolean
  open?: (() => void) | undefined
  tab?: (() => void) | undefined
  management?: (() => () => readonly ProductMenuItem[]) | undefined
  current?: () => boolean
  frame?: {
    pixels: CanvasImageSource; width: number; height: number
    index?: number | undefined; time: number; preview: boolean
    original?: (signal: AbortSignal) => Promise<Blob | undefined>
  }
  rate?: number | undefined
  change?: ((value: number) => void) | undefined
}
type Anchor = { x: number; y: number; focus: HTMLElement }
export const PlayerMenu = createContext<ReturnType<typeof createPreviewMenu>>()

export function menuKey(event: KeyboardEvent) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export function freezePicture(pixels: CanvasImageSource, width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.drawImage(pixels, 0, 0, width, height)
  return () => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(), 'image/png'))
}

async function picturePng(file: FileSource, signal: AbortSignal) {
  const blob = file.load ? await file.load(signal) : (await fetchMediaBlob(file.src, { signal })).blob
  if (blob.type === 'image/png') return blob
  const image = await createImageBitmap(blob)
  try { return await freezePicture(image, image.width, image.height)() } finally { image.close() }
}

export function createPreviewMenu(showAsset?: ShowAsset, selection?: () => Target) {
  const library = useContext(MediaLibrary)
  const message = useAppMessage()
  const failure = createActionFailure()
  const [target, setTarget] = createSignal<Target & Anchor>()
  const close = () => setTarget(undefined)
  let player: (() => Target) | undefined
  let work: AbortController | undefined
  onCleanup(() => work?.abort())
  const open = (input: Target & Anchor) => {
    work?.abort()
    work = new AbortController()
    failure.clear()
    setTarget(input)
  }
  const trigger = (event: MouseEvent | KeyboardEvent, focus = event.currentTarget as HTMLElement, item?: Target) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'click' && target()?.focus === focus) { close(); focus.focus({ preventScroll: true }); return }
    const bounds = focus.getBoundingClientRect()
    const pointer = event instanceof MouseEvent && event.type === 'contextmenu'
    const selected = item ?? { ...player?.(), ...selection?.() }
    open({ ...selected, focus, x: pointer ? event.clientX : bounds.left + bounds.width / 2,
      y: pointer ? event.clientY : bounds.bottom })
  }
  const More = () => <ProductIconButton icon={Ellipsis} label={message('assets.more')}
    aria-haspopup="menu" aria-expanded={!!target()}
    onPointerDown={event => {
      // Keep focusout from dismissing the menu before the same click toggles it.
      if (event.button === 0 && target()?.focus === event.currentTarget) event.preventDefault()
    }}
    onClick={event => trigger(event)} onKeyDown={event => { if (menuKey(event)) trigger(event) }} />
  const menu = () => <>
    <failure.Notice />
    <Show when={target()} keyed>{item => {
      const file = item.download
      const authority = file?.authority
      const controller = work!
      const signal = authority ? AbortSignal.any([authority, controller.signal]) : controller.signal
      if (signal.aborted) return null
      const outside = (event: PointerEvent) => {
        if (!(event.target instanceof Element && (event.target.closest('.context-menu-cascade') || item.focus.closest('button')?.contains(event.target)))) close()
      }
      signal.addEventListener('abort', close, { once: true })
      document.addEventListener('pointerdown', outside, true)
      document.addEventListener('fullscreenchange', close)
      onCleanup(() => {
        signal.removeEventListener('abort', close)
        document.removeEventListener('pointerdown', outside, true)
        document.removeEventListener('fullscreenchange', close)
      })
      const backend = library?.backend()
      const frame = item.frame
      const frozen = frame && freezePicture(frame.pixels, frame.width, frame.height)
      const png = async () => {
        const original = await frame?.original?.(signal).catch(() => undefined)
        signal.throwIfAborted()
        return original ?? frozen!()
      }
      const stem = file?.digest && file.name.replace(/\.[^.]+$/, '') || message('media.video')
      const name = frame && `${stem}-frame-${frame.index === undefined ? `${frame.time.toFixed(6)}s` : String(frame.index + 1).padStart(6, '0')}.png`
      const copy = (load: Promise<Blob>) => navigator.clipboard.write([new ClipboardItem({ 'image/png': load.then(blob => {
        signal.throwIfAborted()
        return blob
      }) })])
      const entries: { item: MenuItem; sep: boolean }[] = []
      const actions = new Map<string, () => unknown>()
      const action = (id: string, label: string, disabled = false): MenuActionItem => ({ id, label, disabled, action: { kind: 'host', action: id } })
      const add = (id: string, label: string, invoke: (() => unknown) | undefined, sep = false, disabled = false) => {
        if (!invoke) return
        actions.set(id, invoke)
        entries.push({ item: action(id, label, disabled), sep: sep && entries.length > 0 })
      }
      add('viewer', message('media.viewer'), item.open)
      add('tab', message('media.tab'), item.tab)
      const noCopy = typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write
      if (file) {
        if (!item.audio) add('browser', message('preview.openTab'), () => openSavedFile(file.src,
          item.video && file.mediaType !== 'image/gif' ? 'video/' : 'image/', file.load, authority, signal))
        add('download', message(item.audio ? 'viewer.download' : item.video ? file.previewOnly ? 'media.editedVideo' : 'media.downloadVideo'
          : file.previewOnly ? 'media.editedImage' : 'media.downloadImage'), () => savePreview(file, signal), true)
        if (!item.video && !item.audio) add('copy', message('preview.copyPicture'), () => copy(picturePng(file, signal)), false, noCopy)
      }
      if (frame && name) {
        add('save', message(frame.preview ? 'media.savePreview' : 'media.saveFrame'), backend && (async () => {
          const blob = await png()
          signal.throwIfAborted()
          if (backend !== library?.backend()) return
          const asset = await backend.connection.uploadMediaAsset(new File([blob], name, { type: blob.type }),
            { scope: 'local', kind: 'media/image', mediaType: blob.type, name, signal })
          if (signal.aborted) return
          dataChanged(backend.connection, 'mount-entries', 'asset-selections', 'asset-folders')
          library.showAsset(asset.digest, asset.name ?? name)
        }), true)
        add('copy', message(frame.preview ? 'media.copyPreview' : 'preview.copyFrame'), () => copy(png()), false, noCopy)
        add('png', message(frame.preview ? 'media.pngPreview' : 'media.png'), () => savePreview({ src: '', name, load: png }, signal))
      }
      if (item.rate !== undefined) {
        const label = (rate: number) => message(item.video ? 'preview.multiplier' : 'preview.perSecond', { rate })
        const rates = item.video ? [0.25, 0.5, 1, 1.5, 2] : [1, 6, 12, 24, 30, 60]
        if (!rates.includes(item.rate)) rates.push(item.rate)
        entries.push({ sep: true, item: { id: 'speed', label: message('preview.playSpeed'), hint: label(item.rate), disabled: !item.change,
          children: rates.sort((a, b) => a - b).map(rate => ({ ...action(String(rate), label(rate)), checked: rate === item.rate })) } })
      }
      const reveal = showAsset ?? library?.showAsset
      if (file?.digest && reveal && !item.inAssets) add('assets', message(file.previewOnly ? 'media.original' : 'preview.showAssets'), () => reveal(file.digest!, file.name), true)
      const management = item.management?.()
      const rows = createMemo(() => [...entries, ...(management?.() ?? []).map((row, index) => ({
        sep: index === 0 && entries.length > 0,
        item: { ...action(`manage${index}`, row.label, row.disabled),
          ...(row.intent === 'remove' && { intent: 'remove' as const }),
          ...(row.disabledReason && { disabledReason: row.disabledReason }) },
      }))])
      const invoke = async (id: string) => {
        if (signal.aborted || item.current?.() === false) return
        try {
          const run = id.startsWith('manage') ? management?.()[Number(id.slice(6))]?.onSelect : actions.get(id)
          if (run) await run()
          else item.change?.(Number(id))
        } catch {
          if (!controller.signal.aborted) failure.show(item.focus, message(id === 'browser' ? 'media.openFailed' : id === 'copy' ? 'viewer.copyFailed' : 'request.downloadFailed'))
        }
      }
      const mount = document.fullscreenElement ?? item.focus.closest('dialog, [data-tooltip-root]') ?? document.body
      return <Portal mount={mount}><ProductCascadingMenu anchor={item} entries={rows()}
        onClose={reason => { close(); if (reason === 'escape') item.focus.focus({ preventScroll: true }) }}
        onInvoke={({ id }) => { close(); item.focus.focus({ preventScroll: true }); void invoke(id) }} /></Portal>
    }}</Show>
  </>
  return { open, trigger, More, isOpen: () => !!target(), menu,
    bind(read: () => Target) { player = read; onCleanup(() => { player = undefined }) },
    reset() { work?.abort(); close() } }
}
