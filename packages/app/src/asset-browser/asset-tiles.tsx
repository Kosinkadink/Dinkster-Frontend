/**
 * The one card (grid) and one row (list) every assets surface draws a file
 * with. Only the picture and the facts change from kind to kind; the
 * picture loads once the file comes into view, from the engine's small
 * thumbnail where it has one, and is shared by every card and row that
 * shows the same file.
 */

import { children, createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch, type JSX } from 'solid-js'
import { formatByteSize, t, type CollectionEntry, type ReadonlySignal } from '@dinkster/core'
import {
  assetRenditionUrl,
  createMediaPreviewStore,
  fetchAssetTextPreview,
  fetchAssetThumbnail,
  type MediaPreviewStore,
} from '@dinkster/client'
import { LOADING_DELAY_MS, ProductImage } from '@dinkster/ui'
import AudioLines from 'lucide-solid/icons/audio-lines'
import Box from 'lucide-solid/icons/box'
import Check from 'lucide-solid/icons/check'
import File from 'lucide-solid/icons/file'
import FileText from 'lucide-solid/icons/file-text'
import Film from 'lucide-solid/icons/film'
import Grid3x3 from 'lucide-solid/icons/grid-3x3'
import ImageIcon from 'lucide-solid/icons/image'
import Layers from 'lucide-solid/icons/layers'
import type { LucideIcon } from 'lucide-solid'
import { FileName } from '../FileName.js'
import { Icon } from '../Icon.js'
import { useAppMessage, useModelKindLabel } from '../locale.js'
import { activeProjectId } from '../projects.js'
import { useSignal } from '../solid-adapter.js'
import { assetEntryKindOf, assetItemOf } from './collection-adapter.js'
import { AssetModifiedTime } from './presentation.js'

export type AssetFamily = 'image' | 'video' | 'audio' | 'model' | 'model3d' | 'text' | 'latent' | 'file'

/** What a file is drawn as. A mask is an image. */
export function assetFamilyOf(entry: CollectionEntry): AssetFamily {
  const kind = assetEntryKindOf(entry) ?? ''
  const mediaType = assetItemOf(entry)?.mediaType ?? ''
  if (kind === 'media/image' || kind === 'image' || mediaType.startsWith('image/')) return 'image'
  if (kind === 'media/video' || kind === 'video' || mediaType.startsWith('video/')) return 'video'
  if (kind === 'media/audio' || kind === 'audio' || mediaType.startsWith('audio/')) return 'audio'
  if (kind === 'media/model3d' || kind === 'model3d') return 'model3d'
  if (kind === 'data/latent') return 'latent'
  if (kind === 'document/text' || mediaType.startsWith('text/')) return 'text'
  if (kind === 'model' || kind.startsWith('model/')) return 'model'
  return 'file'
}

export const ASSET_FAMILY_ICONS: Readonly<Record<AssetFamily, LucideIcon>> = {
  image: ImageIcon, video: Film, audio: AudioLines, model: Layers, model3d: Box, text: FileText, latent: Grid3x3, file: File,
}

/** What the engine's thumbnail and the file's first lines say about it. */
export interface AssetPreview {
  /** An object URL of the picture: a thumbnail, a first frame or a 3D render. */
  readonly picture?: string
  readonly width?: number
  readonly height?: number
  /** Length in seconds. */
  readonly duration?: number
  /** Loudness from 0 to 1, left to right. */
  readonly peaks?: readonly number[]
  readonly lines?: readonly string[]
  readonly lineCount?: number
}

const TEXT_PREVIEW_LINES = 8
const PREVIEW_CACHE_SIZE = 400

const defaultPreviewStore = createMediaPreviewStore<AssetPreview>(PREVIEW_CACHE_SIZE)
const previewStores = new WeakMap<object, { generation: number | undefined; store: MediaPreviewStore<AssetPreview> }>()

function currentPreviewStore(principal: ReadonlySignal<number> | undefined, generation: number | undefined): MediaPreviewStore<AssetPreview> {
  const owner = principal ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined)
  if (owner === undefined) return defaultPreviewStore
  let current = previewStores.get(owner)
  if (current === undefined || current.generation !== generation) {
    current?.store.clear()
    current = { generation, store: createMediaPreviewStore<AssetPreview>(PREVIEW_CACHE_SIZE) }
    previewStores.set(owner, current)
  }
  return current.store
}

async function loadPreview(entry: CollectionEntry, family: AssetFamily, assetUrl: (digest: string) => string, signal: AbortSignal): Promise<AssetPreview> {
  const item = assetItemOf(entry)
  const digest = item?.digest
  if (family === 'model3d' && entry.thumbRender !== undefined) return { picture: await entry.thumbRender(signal) }
  if (digest === undefined || (item?.availability !== undefined && item.availability !== 'available')) return {}
  if (family === 'image' || family === 'video' || family === 'audio') {
    const thumb = await fetchAssetThumbnail(assetRenditionUrl(assetUrl(digest), 'thumbnail'), family, { signal })
    if (family === 'audio') {
      return {
        ...(thumb.duration !== undefined ? { duration: thumb.duration } : {}),
        ...(thumb.peaks !== undefined ? { peaks: thumb.peaks } : {}),
      }
    }
    signal.throwIfAborted()
    const picture = thumb.blob !== undefined ? URL.createObjectURL(thumb.blob) : undefined
    return {
      ...(picture !== undefined ? { picture } : {}),
      ...(thumb.width !== undefined ? { width: thumb.width } : {}),
      ...(thumb.height !== undefined ? { height: thumb.height } : {}),
      ...(thumb.duration !== undefined ? { duration: thumb.duration } : {}),
    }
  }
  if (family === 'text') {
    const textPreview = await fetchAssetTextPreview(assetUrl(digest), {
      maxLines: TEXT_PREVIEW_LINES,
      knownSize: item?.size,
      signal,
    })
    return {
      lines: textPreview.lines,
      ...(textPreview.lineCount !== undefined ? { lineCount: textPreview.lineCount } : {}),
    }
  }
  return {}
}

let visibility: IntersectionObserver | undefined
const watchers = new Map<Element, (visible: boolean) => void>()

/** Becomes true once the element nears the visible part of its scroller, and stays true. */
function createSeen(element: () => Element | undefined): () => boolean {
  const [seen, setSeen] = createSignal(false)
  createEffect(() => {
    const target = element()
    if (target === undefined || seen()) return
    visibility ??= new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) watchers.get(entry.target)?.(true)
    }, { rootMargin: '200px' })
    watchers.set(target, setSeen)
    visibility.observe(target)
    onCleanup(() => {
      watchers.delete(target)
      visibility?.unobserve(target)
    })
  })
  return seen
}

/** Loads a file's preview once it comes into view. */
export function createAssetPreview(entry: () => CollectionEntry, assetUrl: (digest: string) => string, element: () => Element | undefined,
  principal?: () => ReadonlySignal<number> | undefined): () => AssetPreview | undefined {
  const seen = createSeen(element)
  const [preview, setPreview] = createSignal<AssetPreview>()
  const authority = createMemo(() => {
    const owner = principal?.()
    return { owner, generation: owner === undefined ? () => undefined : useSignal(owner) }
  })
  const rendition = createMemo(() => {
    const current = entry()
    const family = assetFamilyOf(current)
    const item = assetItemOf(current)
    const { owner, generation } = authority()
    const revision = generation()
    const url = family === 'model' || family === 'latent' || family === 'file' ? '' : assetUrl(item?.digest ?? '')
    // File aliases can have different modification times for the same digest bytes.
    const key = JSON.stringify([activeProjectId(), revision, url, item?.digest ?? current.id,
      family, item?.mediaType, item?.availability, item?.size])
    return { current, family, key, owner, revision }
  }, undefined, { equals: (before, after) => before.key === after.key && before.owner === after.owner })
  createEffect(() => {
    const { current, family, key, owner, revision } = rendition()
    setPreview(undefined)
    if (!seen() || family === 'model' || family === 'latent' || family === 'file') return
    const store = currentPreviewStore(owner, revision)
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let release: (() => void) | undefined
    const acquire = (): void => {
      release?.()
      const held = store.acquire(key, (signal) => loadPreview(current, family, assetUrl, signal))
      release = held.release
      setPreview(held.value)
      held.promise.then((value) => { if (live) setPreview(value) }, () => {
        if (!live) return
        setPreview({})
        const retryAt = held.retryAt
        if (retryAt !== undefined) timer = setTimeout(acquire, Math.max(0, retryAt - Date.now()))
      })
    }
    acquire()
    onCleanup(() => { live = false; if (timer !== undefined) clearTimeout(timer); release?.() })
  })
  return preview
}

/** 0:08, 1:12, or 1:02:03 for an hour or more. */
export function formatAssetLength(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  const minutes = Math.floor(whole / 60) % 60
  const hours = Math.floor(whole / 3600)
  const rest = `${String(whole % 60).padStart(2, '0')}`
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}

/** "Checkpoint" for model/checkpoint; the plain word "Model" when the type is unknown. */
function modelType(kind: string | undefined, typeLabel: (kind: string) => string, fallback: string): string {
  return kind?.startsWith('model/') && kind !== 'model/other' ? typeLabel(kind) : fallback
}

/** The facts under a file's name: one on a card, a few on a row. Joined with commas. */
export function assetFacts(entry: CollectionEntry, preview: AssetPreview | undefined, place: 'card' | 'row', modelLabel: string, typeLabel: (kind: string) => string, lineLabel: (count: number) => string): string {
  const family = assetFamilyOf(entry)
  const item = assetItemOf(entry)
  const size = item?.size !== undefined ? formatByteSize(item.size) : undefined
  const pixels = preview?.width !== undefined && preview.height !== undefined ? t('assets.selection.dimensions', { width: String(preview.width), height: String(preview.height) }) : undefined
  const length = preview?.duration !== undefined ? formatAssetLength(preview.duration) : undefined
  const facts = family === 'image' ? [pixels]
    : family === 'video' ? [pixels, length]
      : family === 'audio' ? place === 'card' ? [length] : [length, size]
        : family === 'model' ? [modelType(assetEntryKindOf(entry), typeLabel, modelLabel), size]
          : family === 'text' ? [preview?.lineCount !== undefined ? lineLabel(preview.lineCount) : size]
            : [size]
  return facts.filter((fact): fact is string => fact !== undefined).join(', ')
}

/** Loudness bars from peaks between 0 and 1, spread over `bars` bars. */
export function Waveform(props: { readonly peaks: readonly number[] | undefined; readonly bars: number }) {
  const bars = () => {
    const peaks = props.peaks ?? []
    return Array.from({ length: props.bars }, (_, index) => {
      if (peaks.length === 0) return 0.04
      const from = Math.floor(index * peaks.length / props.bars)
      const to = Math.max(from + 1, Math.floor((index + 1) * peaks.length / props.bars))
      return Math.max(0.04, ...peaks.slice(from, to))
    })
  }
  return <svg class="asset-waveform" viewBox={`0 0 ${props.bars * 3} 32`} preserveAspectRatio="none" aria-hidden="true">
    {bars().map((value, index) => <rect x={index * 3 + 0.7} y={16 - value * 15} width={1.6} height={Math.max(1.2, value * 30)} rx={0.8} />)}
  </svg>
}

/** The picture of a file: the image, a first frame, a waveform, its first lines, or its kind's icon. */
export function AssetPicture(props: { readonly entry: CollectionEntry; readonly preview: AssetPreview | undefined; readonly place: 'card' | 'row' }) {
  const family = () => assetFamilyOf(props.entry)
  const [placeholder, setPlaceholder] = createSignal(false)
  createEffect(() => {
    const pending = props.preview === undefined && !['model', 'latent', 'file'].includes(family())
    setPlaceholder(!pending)
    if (!pending) return
    const timer = setTimeout(() => setPlaceholder(true), LOADING_DELAY_MS)
    onCleanup(() => clearTimeout(timer))
  })
  return <span class="asset-picture" data-family={family()} data-place={props.place} data-pending={!placeholder() ? '' : undefined} aria-hidden="true">
    <Switch fallback={<Show when={placeholder()}><Icon icon={ASSET_FAMILY_ICONS[family()]} /></Show>}>
      <Match when={props.preview?.picture}>
        {(url) => <ProductImage src={url()} alt="" loading="eager" fallback={<Icon icon={ASSET_FAMILY_ICONS[family()]} />} />}
      </Match>
      <Match when={family() === 'audio' && placeholder()}>
        <Waveform peaks={props.preview?.peaks} bars={props.place === 'card' ? 32 : 14} />
      </Match>
      <Match when={family() === 'text' ? props.preview?.lines : undefined}>
        {(lines) => <span class="asset-picture-lines">{lines().join('\n')}</span>}
      </Match>
    </Switch>
    <Show when={props.place === 'card' && family() === 'video' && props.preview?.duration !== undefined}>
      <span class="asset-picture-length">{formatAssetLength(props.preview!.duration!)}</span>
    </Show>
  </span>
}

/** The disc on a picked card: a check, or the file's place in a field that takes several. */
function PickedMark(props: { readonly picked: true | number }) {
  return <span class="asset-picked-mark" aria-hidden="true">
    <Show when={props.picked === true} fallback={props.picked}><Icon icon={Check} /></Show>
  </span>
}

interface AssetTileProps {
  readonly entry: CollectionEntry
  readonly assetUrl: (digest: string) => string
  readonly principal?: ReadonlySignal<number> | undefined
  /** Picked: a check, or the file's place among several picked files. */
  readonly picked?: true | number | undefined
  /** Drawn after the facts, such as a play mark or a menu. */
  readonly children?: JSX.Element
}

function useFacts(props: AssetTileProps, preview: () => AssetPreview | undefined, place: 'card' | 'row') {
  const message = useAppMessage()
  const typeLabel = useModelKindLabel('singular')
  return () => assetFacts(props.entry, preview(), place, message('assets.kind.model'), typeLabel, (count) => message('assets.fact.lines', { count }))
}

/**
 * A grid card: the picture, the name on one line, and one fact. No box
 * around it. `pictureOnly` leaves out the name and the fact; the caller then
 * names the card.
 */
export function AssetCard(props: AssetTileProps & { readonly pictureOnly?: boolean }) {
  const [element, setElement] = createSignal<Element>()
  const preview = createAssetPreview(() => props.entry, props.assetUrl, element, () => props.principal)
  const facts = useFacts(props, preview, 'card')
  return <div class="asset-card" data-picked={props.picked !== undefined ? '' : undefined}>
    <span ref={setElement} class="asset-card-picture">
      <AssetPicture entry={props.entry} preview={preview()} place="card" />
      <Show when={props.picked}>{(picked) => <PickedMark picked={picked()} />}</Show>
    </span>
    <Show when={props.pictureOnly !== true}>
      <span class="asset-card-name" data-tooltip-label={props.entry.title} data-tooltip-visible-label>{props.entry.title}</span>
      <span class="asset-card-fact">{facts()}</span>
    </Show>
    {props.children}
  </div>
}

/**
 * A list row: a small picture, the name, its facts under it in plain text,
 * and its age at the right. A caller drawing something that is not a file,
 * such as a workflow, gives its own `picture` (drawn where a model's icon
 * sits) and its own `facts`.
 */
export function AssetRow(props: AssetTileProps & {
  readonly picture?: JSX.Element
  readonly facts?: string
  /** Shown in place of the file name, such as an item's own name or its rename field. */
  readonly name?: JSX.Element
}) {
  const [element, setElement] = createSignal<Element>()
  const preview = createAssetPreview(() => props.entry, props.assetUrl, element, () => props.principal)
  const fileFacts = useFacts(props, preview, 'row')
  const facts = () => props.facts ?? fileFacts()
  // Each read of a JSX prop draws it again, so the picture and name are drawn once here.
  const picture = children(() => props.picture)
  const name = children(() => props.name)
  const modified = () => assetItemOf(props.entry)?.modifiedAt
  return <div ref={setElement} class="asset-row" data-picked={props.picked !== undefined ? '' : undefined}>
    <Show when={picture() !== undefined} fallback={<AssetPicture entry={props.entry} preview={preview()} place="row" />}>
      <span class="asset-picture" data-family="item" data-place="row" aria-hidden="true">{picture()}</span>
    </Show>
    <span class="asset-row-text">
      <Show when={name()} fallback={<FileName class="asset-row-name" value={props.entry.title} />}>{name()}</Show>
      <Show when={facts()}><span class="asset-row-facts">{facts()}</span></Show>
    </span>
    <Show when={modified() !== undefined}><AssetModifiedTime value={modified()!} /></Show>
    {props.children}
  </div>
}
