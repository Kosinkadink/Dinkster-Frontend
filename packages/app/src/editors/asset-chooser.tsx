import { formatMediaDimensions } from '../media-dimensions.js'
/**
 * The columns of the chooser dialog: the places at the left, and at the right
 * what is picked. The middle column is the shared control bar with the shared
 * cards and rows, drawn by the picker itself.
 */

import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import { formatByteSize, type CollectionEntry } from '@dinkster/core'
import type { AssetView } from '../asset-view.js'
import { defaultTokens } from '@dinkster/canvas'
import { ProductDisclosure, ProductPanel, ProductResizeHandle, ProductScrollbar } from '@dinkster/ui'
import Folder from 'lucide-solid/icons/folder'
import GripVertical from 'lucide-solid/icons/grip-vertical'
import X from 'lucide-solid/icons/x'
import { FileName } from '../FileName.js'
import { mediaClock, mediaFrameRate } from '../AssetMedia.js'
import { MediaInfo } from '../MediaInfo.js'
import { Icon } from '../Icon.js'
import { ProductButton } from '../ProductControls.js'
import { useAppMessage, useModelKindLabel } from '../locale.js'
import { assetEntryKindOf, assetItemOf } from '../asset-browser/collection-adapter.js'
import { AssetFolderRows, type AssetFolderRow } from '../asset-browser/control-bar.js'
import { assetFamilyOf, AssetPicture, createAssetPreview, type AssetPreview } from '../asset-browser/asset-tiles.js'
import { assetAgeLabel } from '../asset-browser/presentation.js'
import { safeLocalStorage } from '../collections.js'
import { ShellResizeHandle } from '../ShellChrome.js'

const WIDTHS_KEY = 'dinkster.assetChooser.widths.v1'
const PREVIEW_HEIGHT_KEY = 'dinkster.assetChooser.previewHeight.v1'
const FOLDERS_MIN = 128
const FILES_MIN = 384
const PICKED_MIN = 192
const GAPS_WIDTH = 16

function storedWidths(): readonly number[] {
  try {
    const value: unknown = JSON.parse(safeLocalStorage()?.getItem(WIDTHS_KEY) ?? 'null')
    if (Array.isArray(value) && value.length === 2 && value.every((width) => typeof width === 'number' && Number.isFinite(width))) return value
  } catch { /* Keep usable defaults when browser storage is unavailable. */ }
  return []
}
const [chooserWidths, setChooserWidths] = createSignal(storedWidths())

function storedPreviewHeight(): number | undefined {
  try {
    const height = Number(safeLocalStorage()?.getItem(PREVIEW_HEIGHT_KEY))
    if (Number.isFinite(height) && height >= defaultTokens.previewMinHeight) return height
  } catch { /* Keep the picture's natural size when browser storage is unavailable. */ }
  return undefined
}
const [chooserPreviewHeight, setChooserPreviewHeight] = createSignal(storedPreviewHeight())

const defaultWidths = (models: boolean) => [176, models ? 300 : 256] as const

export function AssetChooserResetSpacing(props: { readonly models: boolean; readonly disabled?: boolean }) {
  const message = useAppMessage()
  const changed = () => chooserPreviewHeight() !== undefined ||
    chooserWidths().some((width, index) => width !== defaultWidths(props.models)[index])
  return <Show when={changed()}>
    <ProductButton size="compact" disabled={props.disabled} onClick={() => {
      setChooserWidths([])
      setChooserPreviewHeight(undefined)
      try {
        safeLocalStorage()?.removeItem(WIDTHS_KEY)
        safeLocalStorage()?.removeItem(PREVIEW_HEIGHT_KEY)
      } catch { /* Keep the defaults for this session. */ }
    }}>{message('assets.chooser.resetSpacing')}</ProductButton>
  </Show>
}

export function AssetChooserPicture(props: { readonly resizable: boolean; readonly children: JSX.Element }) {
  const message = useAppMessage()
  let element!: HTMLDivElement
  createEffect(() => {
    element.style.setProperty('--asset-preview-min-height', `${defaultTokens.previewMinHeight}px`)
    element.style.height = props.resizable && chooserPreviewHeight() !== undefined ? `${chooserPreviewHeight()}px` : ''
  })
  return <div ref={element} class="asset-chooser-picture" data-resizable={props.resizable}
    data-resized={props.resizable && chooserPreviewHeight() !== undefined}>
    {props.children}
    <ProductResizeHandle target={() => element} axis="vertical" disabled={!props.resizable}
      label={message('common.resize', { label: message('assets.details.title') })}
      onResize={({ height }) => {
        setChooserPreviewHeight(height)
        try { safeLocalStorage()?.setItem(PREVIEW_HEIGHT_KEY, String(height)) } catch { /* Keep the height for this session. */ }
      }} />
  </div>
}

/** Shared browser preferences, constrained to leave a file column when the dialog shrinks. */
export function AssetChooserColumns(props: {
  readonly connected: boolean
  readonly models: boolean
  readonly folders: JSX.Element
  readonly files: JSX.Element
  readonly picked: JSX.Element
}) {
  const message = useAppMessage()
  let element!: HTMLDivElement
  let stopDrag: (() => void) | undefined
  const [width, setWidth] = createSignal(0)
  const [narrow, setNarrow] = createSignal(false)
  const stacked = () => narrow() || width() < FOLDERS_MIN + FILES_MIN + PICKED_MIN + GAPS_WIDTH
  const widths = createMemo(() => {
    const defaults = defaultWidths(props.models)
    const folders = Math.max(FOLDERS_MIN, chooserWidths()[0] ?? defaults[0])
    const picked = Math.max(PICKED_MIN, chooserWidths()[1] ?? defaults[1])
    const extra = folders + picked - FOLDERS_MIN - PICKED_MIN
    const room = Math.max(0, width() - GAPS_WIDTH - FILES_MIN - FOLDERS_MIN - PICKED_MIN)
    const scale = extra > room ? room / extra : 1
    return [FOLDERS_MIN + (folders - FOLDERS_MIN) * scale, PICKED_MIN + (picked - PICKED_MIN) * scale] as const
  })
  const maximum = (side: 0 | 1) => Math.max(side === 0 ? FOLDERS_MIN : PICKED_MIN,
    width() - GAPS_WIDTH - FILES_MIN - widths()[side === 0 ? 1 : 0])
  const save = () => {
    try { safeLocalStorage()?.setItem(WIDTHS_KEY, JSON.stringify(chooserWidths())) } catch { /* Keep the widths for this session. */ }
  }
  const resize = (side: 0 | 1, value: number) => {
    const next = [...widths()]
    next[side] = Math.max(side === 0 ? FOLDERS_MIN : PICKED_MIN, Math.min(maximum(side), value))
    setChooserWidths(next)
  }
  const beginDrag = (side: 0 | 1, down: PointerEvent) => {
    down.preventDefault()
    stopDrag?.()
    const start = widths()[side]
    const move = (event: PointerEvent) => {
      if (event.pointerId !== down.pointerId || stacked()) return
      resize(side, start + (event.clientX - down.clientX) * (side === 0 ? 1 : -1))
    }
    const dispose = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      stopDrag = undefined
    }
    const up = (event: PointerEvent) => { if (event.pointerId === down.pointerId) { dispose(); save() } }
    const cancel = (event: PointerEvent) => { if (event.pointerId === down.pointerId) dispose() }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    stopDrag = dispose
  }
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(entry.contentRect.width) })
    observer.observe(element)
    const media = matchMedia('(max-width: 760px)')
    const changed = () => setNarrow(media.matches)
    changed()
    media.addEventListener('change', changed)
    onCleanup(() => { observer.disconnect(); media.removeEventListener('change', changed) })
  })
  onCleanup(() => stopDrag?.())
  createEffect(() => {
    element.style.setProperty('--asset-folders-width', `${widths()[0]}px`)
    element.style.setProperty('--asset-picked-width', `${widths()[1]}px`)
  })
  const Handle = (handle: { readonly side: 0 | 1 }) => <ShellResizeHandle
    region={handle.side === 0 ? 'left' : 'right'}
    label={message('common.resize', { label: message(handle.side === 0 ? 'assets.folders.label' : 'assets.details.title') })}
    testId={handle.side === 0 ? 'asset-folders-resize' : 'asset-details-resize'}
    value={widths()[handle.side]} min={handle.side === 0 ? FOLDERS_MIN : PICKED_MIN} max={maximum(handle.side)}
    onPointerDown={(event) => beginDrag(handle.side, event)} onResize={(value) => { resize(handle.side, value); save() }} />
  return <div ref={element} class="asset-chooser-columns" data-connected={props.connected} data-stacked={stacked()}>
    <Show when={props.connected}><ProductPanel>{props.folders}</ProductPanel></Show>
    <Show when={props.connected && !stacked()}><Handle side={0} /></Show>
    <ProductPanel>{props.files}</ProductPanel>
    <Show when={props.connected && !stacked()}><Handle side={1} /></Show>
    <Show when={props.connected}><ProductPanel>{props.picked}</ProductPanel></Show>
  </div>
}

export interface ChooserPlace {
  readonly id: string
  readonly label: string
  readonly icon: LucideIcon
}

/**
 * "All", then every place. The open place is filled, with the folders that
 * lead to the open folder under it and the open folder's own folders under
 * those, each a step further in. Pressing the open place again goes back to
 * its top.
 */
export function ChooserPlaces(props: {
  readonly label: string
  readonly places: readonly ChooserPlace[]
  readonly selectedId: string
  /** The open folder inside the open place, '/' between its names; '' at the top. */
  readonly folder: string
  /** The folders of the open folder. */
  readonly folders: readonly AssetFolderRow[]
  readonly status?: JSX.Element
  readonly onSelect: (id: string) => void
  readonly onFolder: (path: string) => void
  readonly onOpenFolder: (id: string) => void
}) {
  const message = useAppMessage()
  const path = () => props.folder.split('/').filter(Boolean)
  /** The folder at `index` along the open path, with the rest a step further in; past the end, the open folder's own folders. */
  const Trail = (level: { readonly index: number }): JSX.Element => <Show when={level.index < path().length} fallback={
    <div class="asset-chooser-subfolders">
      <AssetFolderRows rows={props.folders} icon={Folder} label={message('assets.folders.label')}
        heightKey="chooser" scope={JSON.stringify([props.selectedId, props.folder])}
        onOpen={props.onOpenFolder} />
    </div>
  }>
    <ProductButton class="asset-chooser-place" variant="ghost" size="compact" data-testid="asset-chooser-folder"
      data-open={level.index === path().length - 1 ? '' : undefined}
      onClick={() => props.onFolder(path().slice(0, level.index + 1).join('/'))}>
      <Icon icon={Folder} />
      <span class="asset-chooser-place-name">{path()[level.index]}</span>
    </ProductButton>
    <div class="asset-chooser-nest"><Trail index={level.index + 1} /></div>
  </Show>
  return <><nav class="asset-chooser-places" aria-label={props.label} data-testid="asset-chooser-places">
    <For each={props.places}>{(place) => {
      const open = () => place.id === props.selectedId
      return <>
        <ProductButton class="asset-chooser-place" variant="ghost" size="compact" data-testid="asset-chooser-place"
          data-open={open() && path().length === 0 ? '' : undefined} aria-current={open() ? 'location' : undefined}
          onClick={() => props.onSelect(place.id)}>
          <Icon icon={place.icon} />
          <span class="asset-chooser-place-name">{place.label}</span>
        </ProductButton>
        <Show when={open()}><div class="asset-chooser-nest"><Trail index={0} /></div></Show>
      </>
    }}</For>
    <Show when={props.status}><div class="asset-chooser-places-status">{props.status}</div></Show>
  </nav><ProductScrollbar /></>
}

const join = (facts: readonly (string | undefined)[]): string => facts.filter((fact) => fact !== undefined && fact !== '').join(', ')

/** The two lines of facts under a picked file's name: what kind of thing it is, then its size and age. */
function pickedFacts(entry: CollectionEntry, preview: AssetPreview | undefined, measured: { readonly width: number; readonly height: number } | undefined,
  typeLabel: (kind: string) => string, message: ReturnType<typeof useAppMessage>, duration?: number, fps?: number): readonly string[] {
  const family = assetFamilyOf(entry)
  const item = assetItemOf(entry)
  const width = measured?.width ?? preview?.width
  const height = measured?.height ?? preview?.height
  const pixels = width !== undefined && height !== undefined ? formatMediaDimensions(width, height) : undefined
  const kind = assetEntryKindOf(entry)
  const first = family === 'image' ? pixels ?? ''
    : family === 'video' || family === 'audio' ? join([pixels, duration ? mediaClock(duration) : undefined, fps ? mediaFrameRate(fps, message) : undefined])
      : family === 'text' && preview?.lineCount !== undefined ? message('assets.fact.lines', { count: preview.lineCount })
        : family === 'model' && kind?.startsWith('model/') && kind !== 'model/other' ? typeLabel(kind) : ''
  const second = join([item?.size !== undefined ? formatByteSize(item.size) : undefined,
    item?.modifiedAt !== undefined ? assetAgeLabel(item.modifiedAt) : undefined])
  return [first, second].filter((line) => line !== '')
}

/**
 * One picked file: its picture larger (or the player, for a video or a
 * sound), its name, two lines of facts, location and file information.
 */
export function PickedFile(props: {
  readonly entry: CollectionEntry
  readonly assetAccess: (digest: string) => AssetView | undefined
  /** The picture or player; absent draws the shared picture (first lines, or the kind's icon). */
  readonly picture?: JSX.Element
  readonly measured?: { readonly width: number; readonly height: number } | undefined
  readonly video?: { duration?: number; fps?: number } | undefined
  /** "Imports" or "Inputs / faces". */
  readonly place?: string | undefined
  readonly path?: string | undefined
  readonly children?: JSX.Element
}) {
  const message = useAppMessage()
  const typeLabel = useModelKindLabel('singular')
  const [element, setElement] = createSignal<Element>()
  // The selected video player already owns the authorized poster and file facts.
  const preview = createAssetPreview(() => props.entry, (digest) => props.assetAccess(digest), () => assetFamilyOf(props.entry) === 'video' ? undefined : element())
  const duration = () => props.video?.duration ?? preview()?.duration
  const facts = () => pickedFacts(props.entry, preview(), props.measured, typeLabel, message, duration(), props.video?.fps)
  return <div ref={setElement} class="asset-chooser-picked-file" data-testid="asset-picked-file" data-family={assetFamilyOf(props.entry)}>
    <AssetChooserPicture resizable={['image', 'video', 'model3d'].includes(assetFamilyOf(props.entry))}>
      <Show when={props.picture} fallback={<AssetPicture entry={props.entry} preview={preview()} place="card" />}>{props.picture}</Show>
    </AssetChooserPicture>
    <header class="asset-section-heading">
      <h3 class="asset-chooser-name"><FileName value={props.entry.title} /></h3>
      <Show when={assetItemOf(props.entry)}>{item => <MediaInfo name={item().name} mediaType={item().mediaType ?? ''}
        dimensions={props.measured ?? preview()} duration={duration()} fps={props.video?.fps} size={item().size}
        place={props.place} path={props.path} digest={item().digest} />}</Show>
    </header>
    <For each={facts()}>{(line) => <p class="asset-chooser-fact" data-testid="asset-picked-fact">{line}</p>}</For>
    <Show when={props.place}>{(place) => <p class="asset-chooser-fact" data-testid="asset-picked-place">{message('assets.chooser.in', { place: place() })}</p>}</Show>
    {props.children}
  </div>
}

/**
 * Several picked files, in the order they are used: a grip, a small picture,
 * the name and a cross each. Dragging a row by its grip, or pressing the
 * arrow keys on the grip, moves it.
 */
export function PickedList(props: {
  readonly entries: readonly CollectionEntry[]
  readonly assetAccess: (digest: string) => AssetView | undefined
  readonly onMove: (from: number, to: number) => void
  readonly onRemove: (index: number) => void
}) {
  const message = useAppMessage()
  const [dragged, setDragged] = createSignal<number>()
  const [over, setOver] = createSignal<number>()
  let list: HTMLOListElement | undefined
  const focusGrip = (index: number) => queueMicrotask(() => list?.querySelectorAll<HTMLElement>('.asset-chooser-grip')[index]?.focus())
  return <div class="asset-chooser-picked-list" data-testid="asset-multi-selection">
    <h3 class="asset-chooser-name">{message('assets.chooser.selected', { count: props.entries.length })}</h3>
    <ol ref={list} class="asset-chooser-order" aria-label={message('assets.chooser.order')}>
      <For each={props.entries}>{(entry, index) => {
        const [element, setElement] = createSignal<Element>()
        const preview = createAssetPreview(() => entry, (digest) => props.assetAccess(digest), element)
        return <li ref={setElement} class="asset-chooser-order-row" data-testid="asset-chip"
          data-dragging={dragged() === index() ? '' : undefined} data-over={over() === index() && dragged() !== index() ? '' : undefined}
          onDragOver={(event) => { if (dragged() === undefined) return; event.preventDefault(); setOver(index()) }}
          onDrop={(event) => {
            event.preventDefault()
            const from = dragged()
            setDragged(undefined); setOver(undefined)
            if (from !== undefined && from !== index()) props.onMove(from, index())
          }}>
          <ProductButton class="asset-chooser-grip" variant="ghost" size="compact" icon={GripVertical} draggable="true"
            aria-label={message('assets.chooser.move', { name: entry.title })} aria-describedby={undefined}
            onDragStart={(event) => {
              setDragged(index())
              event.dataTransfer?.setData('text/plain', entry.title)
              if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
            }}
            onDragEnd={() => { setDragged(undefined); setOver(undefined) }}
            onKeyDown={(event) => {
              const to = event.key === 'ArrowUp' ? index() - 1 : event.key === 'ArrowDown' ? index() + 1 : undefined
              if (to === undefined || to < 0 || to >= props.entries.length) return
              event.preventDefault()
              props.onMove(index(), to)
              focusGrip(to)
            }} />
          <AssetPicture entry={entry} preview={preview()} place="row" />
          <FileName class="asset-chooser-order-name" value={entry.title} />
          <ProductButton class="asset-chooser-remove" variant="ghost" size="compact" icon={X}
            aria-label={message('assets.chooser.remove', { name: entry.title })} onClick={() => props.onRemove(index())} />
        </li>
      }}</For>
    </ol>
  </div>
}

/** A picked model version: name, type, version and size, where it is, and Details. */
export function PickedModel(props: {
  readonly name: string
  readonly type: string
  /** The version's name and its size, as one line. */
  readonly version: string
  readonly place?: string | undefined
  /** Keep the place line's height reserved while the readable folder name is still loading. */
  readonly reservePlace?: boolean
  readonly facts: readonly { readonly label: string; readonly value: JSX.Element }[]
}) {
  const message = useAppMessage()
  return <div class="asset-chooser-picked-file" data-testid="asset-picked-model">
    <h3 class="asset-chooser-name">{props.name}</h3>
    <p class="asset-chooser-fact">{props.type}</p>
    <Show when={props.version}><p class="asset-chooser-fact">{props.version}</p></Show>
    <Show when={props.place !== undefined || props.reservePlace}>
      <p class="asset-chooser-fact" aria-hidden={props.place === undefined ? 'true' : undefined}>
        {props.place !== undefined ? message('assets.chooser.in', { place: props.place }) : '\u00a0'}
      </p>
    </Show>
    <div class="asset-chooser-details">
      <ProductDisclosure title={message('assets.details.title')}>
        <dl class="asset-chooser-facts">
          <For each={props.facts}>{(fact) => <div><dt>{fact.label}</dt><dd>{fact.value}</dd></div>}</For>
        </dl>
      </ProductDisclosure>
    </div>
  </div>
}

/** "checkpoint" from "Checkpoint", so a type reads as one word in a sentence; "LoRA" and "VAE" stay as they are. */
export function typeWord(label: string): string {
  const first = label.split(' ', 1)[0]!
  return /^\p{Lu}\p{Ll}+$/u.test(first) ? label.charAt(0).toLocaleLowerCase() + label.slice(1) : label
}
