import { formatMediaDimensions, mediaDimensions } from './media-dimensions.js'
import { batch, createEffect, createMemo, createSignal as createSolidSignal, For, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js'
import { productGeometry } from '@dinkster/ui'
import { assetRenditionUrl, fetchMediaBlob, type ConnectionStatus, type DinksterConnection, type ExecutionState, type SchemaRegistry, type ThumbnailSize } from '@dinkster/client'
import { savedAssetViews } from './asset-content.js'
import { documentIdentityOf, documentResolver, t } from '@dinkster/core'
import { COMPARISON_A, COMPARISON_B } from '@dinkster/core/display-tokens'
import AudioLines from 'lucide-solid/icons/audio-lines'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Columns2 from 'lucide-solid/icons/columns-2'
import Film from 'lucide-solid/icons/film'
import FolderOpen from 'lucide-solid/icons/folder-open'
import GitCompare from 'lucide-solid/icons/git-compare'
import ImageIcon from 'lucide-solid/icons/image'
import { MediaInfo } from './MediaInfo.js'
import SquareSplitHorizontal from 'lucide-solid/icons/square-split-horizontal'
import X from 'lucide-solid/icons/x'
import type { LucideIcon } from 'lucide-solid'
import { trackControlKey, wheelZoomFactor, type NodePreview } from '@dinkster/canvas'
import { resolveNodeOccurrence } from './problem-display.js'
import { ProductModalSurface as ModalSurface } from '@dinkster/ui'
import { executedImageLabel, isPlayableMedia, type ExecutedImage, type ExecutedImageBatch } from './executed-image-inventory.js'
import { VideoPreview } from './VideoPreview.js'
import { AudioTransport } from './AudioTransport.js'
import { createAssetAudioPreferences } from './media-audio-preferences.js'
import { VideoPlaybackMemory, fileVideoInspection, fileVideoSource, type VideoInspection, type VideoNodePreview } from './video-preview.js'
import { useAppMessage } from './locale.js'
import { ProductButton } from './ProductControls.js'
import { ProductNotice } from './ProductForm.js'
import { AssetMotion, mediaClock, mediaFormat } from './AssetMedia.js'
import { createPreviewMenu, menuKey, PlayerMenu } from './PreviewMenu.js'
import { ProductButton as SharedProductButton, ProductIcon, ProductIconButton, ProductImage, ProductImageUnavailable, ProductMenu, ProductScrollbar } from '@dinkster/ui'
import { desktopFileBridge } from './desktop-bridge.js'
import { activeProjectId } from './projects.js'
import { readScopedJsonArray, writeScopedJsonArray } from './scoped-browser-storage.js'
import { failureMessage } from './request-failure.js'
import type { PageTabDescriptor } from './page-tabs.js'
import type { WorkflowTabItem } from './WorkflowTabs.js'

export interface ExecutionOutputProvenance {
  readonly backendId: string
  readonly backendLabel: string
  readonly backendAvailable: boolean
  readonly showBackend: boolean
  /** Undefined or empty when the run does not say; Details then leaves the fact out. */
  readonly workflowName: string | undefined
  /** The title of the node that made a result, when the run's document can name it. */
  nodeTitle(runtimeId: string): string | undefined
}

export function executionOutputProvenance(
  execution: Pick<ExecutionState, 'ref' | 'workflowName' | 'artifact'>,
  backend: {
    readonly label: string
    readonly connection: { readonly status: { get(): ConnectionStatus } }
    readonly registry?: { get(): SchemaRegistry | undefined }
  } | undefined,
  showBackend = false,
): ExecutionOutputProvenance {
  const artifact = execution.artifact
  const snapshot = artifact?.snapshot
  return {
    backendId: String(execution.ref.connection),
    backendLabel: backend?.label ?? t('viewer.removedMachine'),
    backendAvailable: backend?.connection.status.get() === 'connected',
    showBackend,
    workflowName: execution.workflowName ?? (snapshot && snapshot.graphs[snapshot.root]?.name),
    nodeTitle(runtimeId) {
      const identity = documentIdentityOf(runtimeId, artifact?.provenance.toSource)
      const occurrence = snapshot && identity ? resolveNodeOccurrence(snapshot, identity.occurrence) : undefined
      const node = snapshot && occurrence ? snapshot.graphs[occurrence.graphId]?.nodes[occurrence.nodeId] : undefined
      const registry = backend?.registry?.get()
      return node?.title || (node && snapshot && registry ? documentResolver(snapshot, registry.resolve)(node.type)?.displayName : undefined) || undefined
    },
  }
}

/** The engine's facts for a saved file, by digest: size, frame count, frame rate and length. */
export type ViewerVideoFacts = (digest: string) => Promise<Partial<Record<'width' | 'height' | 'frames' | 'fps' | 'duration', number>> | undefined>

export function viewerVideoFacts(source: { videoPreview: ViewerVideoFacts } | undefined): ViewerVideoFacts | undefined {
  return source?.videoPreview.bind(source)
}

const clamp = (value: number, count: number): number => Math.max(0, Math.min(Math.trunc(value), Math.max(0, count - 1)))

/** Each mounted tile owns its request and URL; unmounting cancels and releases both. */
export function ViewerImage(props: {
  readonly image: ExecutedImage
  readonly place?: 'run' | 'collection'
  readonly thumbnail?: ThumbnailSize | undefined
  readonly dragSource?: string
  readonly alt: string
  readonly fit?: boolean
  /** Draws the transparency checker behind the picture. */
  readonly checker?: boolean
  /** The picture's size and position, where the viewer places it. */
  readonly placement?: { readonly width: string; readonly height: string; readonly left: string; readonly top: string } | undefined
  readonly onLoad?: (element: HTMLImageElement) => void
  readonly onError: (message?: string) => void
}) {
  const message = useAppMessage()
  const [url, setUrl] = createSolidSignal(props.image.load === undefined && props.image.asset === undefined ? props.image.url : '')
  const [color, setColor] = createSolidSignal<string>()
  const [ready, setReady] = createSolidSignal(false)
  createEffect(() => {
    const image = props.image
    // A fresh copy of the same item keeps its loaded picture: the img stays and fires no second load.
    if (image.load === undefined && image.asset === undefined) {
      if (image.url !== untrack(url)) { setReady(false); setUrl(image.url) }
      return
    }
    setReady(false)
    const controller = new AbortController()
    let ownedUrl: string | undefined
    setUrl('')
    setColor(undefined)
    const revoke = () => {
      controller.abort(); setUrl(''); setReady(false)
      if (ownedUrl !== undefined) { URL.revokeObjectURL(ownedUrl); ownedUrl = undefined }
    }
    image.asset?.signal.addEventListener('abort', revoke, { once: true })
    if (image.asset?.signal.aborted) revoke()
    const load = async () => {
      if (controller.signal.aborted) return
      const result = image.asset !== undefined
        ? await image.asset.blob(controller.signal, props.thumbnail || image.mediaType.startsWith('video/') ? 'thumbnail' : 'bytes').then(async (blob) => blob
          ? { available: true as const, bytes: await blob.arrayBuffer(), mime: !blob.type || blob.type === 'application/octet-stream' ? image.mediaType : blob.type }
          : undefined)
        : await image.load?.(controller.signal, props.thumbnail)
      if (controller.signal.aborted || image.asset?.current() === false) return
      if (result === undefined) { props.onError(); return }
      if (!result.available) { props.onError(`${result.reason}: ${result.error}`); return }
      if (!result.mime.startsWith('image/') || result.bytes.byteLength > 64 * 1024 * 1024) {
        props.onError('Image rendition exceeds the preview budget or is not an image.')
        return
      }
      ownedUrl = URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
      setColor('colorTransform' in result ? result.colorTransform : undefined)
      setUrl(ownedUrl)
    }
    void load().catch((error: unknown) => {
      if (!controller.signal.aborted) props.onError(failureMessage(error, message('request.imageUnavailable')))
    })
    onCleanup(() => {
      controller.abort()
      image.asset?.signal.removeEventListener('abort', revoke)
      if (ownedUrl !== undefined) URL.revokeObjectURL(ownedUrl)
    })
  })
  return <>
    <Show when={!ready()}><span class="output-image-pending" aria-hidden="true" /></Show>
    <Show when={url()}>
      <ProductImage place={props.place ?? 'viewer'} src={url()} alt={props.alt} fit={props.fit} checker={props.checker} placement={props.placement}
        loading="eager" draggable dragSource={props.dragSource ?? (props.thumbnail ? props.image.url : undefined)} fallback={<></>}
        onLoad={(event) => { setReady(true); props.onLoad?.(event.currentTarget) }} onError={() => props.onError()} />
    </Show>
    <Show when={color()}>{(label) => <span class="output-preview-color">{message('preview.displayColor', { color: label() })}</span>}</Show>
  </>
}

/**
 * A video or a sound in the viewer, with the player a node preview uses. An
 * item a node already plays is played as it is; otherwise its bytes are read
 * and typed by the recorded media type, since the engine serves them untyped.
 */
function ViewerMedia(props: {
  readonly item: ExecutedImage
  readonly videoPlayback: VideoPlaybackMemory
  readonly initialIndex?: number | undefined
  readonly onDimensions: (dimensions: { width: number; height: number }) => void
  readonly onDuration: (seconds: number) => void
  readonly onFrameRate: (fps: number) => void
  readonly onError: (message?: string) => void
  readonly onDownload: (download: NodePreview['download']) => void
  readonly onInspectionChange: (inspection: VideoInspection | undefined) => void
  readonly videoFacts?: ViewerVideoFacts | undefined
}) {
  const message = useAppMessage()
  const kind = () => props.item.mediaType.startsWith('video/') ? 'video' as const : 'audio' as const
  const audioPreferences = createAssetAudioPreferences()
  const [media, setMedia] = createSolidSignal<NodePreview>()
  createEffect(() => {
    const item = props.item
    if (item.media !== undefined) {
      const lease = item.media.sourceLease
      if (lease) {
        const revoke = () => props.onError()
        if (lease.authority?.aborted) { revoke(); return }
        onCleanup(lease.retain())
        lease.authority?.addEventListener('abort', revoke, { once: true })
        onCleanup(() => lease.authority?.removeEventListener('abort', revoke))
      }
      const fps = (item.media as VideoNodePreview).videoInspection?.fps
      if (fps !== undefined) props.onFrameRate(fps)
      setMedia(item.media)
      return
    }
    setMedia(undefined)
    const controller = new AbortController()
    let ownedUrl: string | undefined
    const revoke = () => {
      controller.abort(); setMedia(undefined)
      if (ownedUrl !== undefined) { URL.revokeObjectURL(ownedUrl); ownedUrl = undefined }
    }
    item.asset?.signal.addEventListener('abort', revoke, { once: true })
    if (item.asset?.signal.aborted) revoke()
    // Facts describe the file; frame pictures carry its exact decoded positions.
    const facts = kind() === 'video' && item.digest !== undefined && props.videoFacts !== undefined
      ? props.videoFacts(item.digest).catch(() => undefined)
      : Promise.resolve(undefined)
    void (async () => {
      const known = await facts
      const videoInspection = fileVideoInspection(known,
        kind() === 'video' && item.digest !== undefined ? {
          url: assetRenditionUrl(item.url, 'video'),
          ...(item.asset?.transport && { fetch: item.asset.transport }),
          ...(item.asset && { signal: item.asset.signal }),
        } : undefined)
      if (controller.signal.aborted) return
      if (known?.fps !== undefined) props.onFrameRate(known.fps)
      if (kind() === 'video' && item.digest !== undefined) {
        const current: VideoNodePreview = { kind: 'video', mime: item.mediaType, src: item.url,
          videoSource: fileVideoSource(item.url, item.mediaType, item.asset?.transport, item.asset?.signal),
          download: viewerFileDownload(item, item.name ?? item.digest),
          ...(videoInspection === undefined ? {} : { videoInspection }) }
        setMedia(current)
        return
      }
      const blob = item.asset !== undefined ? await item.asset.blob(controller.signal) : (await fetchMediaBlob(item.url, {
        signal: controller.signal, mediaType: item.mediaType,
        errorMessage: (status) => `Media unavailable: ${status}`,
      })).blob
      if (controller.signal.aborted || item.asset?.current() === false || !blob) return
      ownedUrl = URL.createObjectURL(blob)
      setMedia({ kind: kind(), mime: item.mediaType, src: ownedUrl, ...(videoInspection === undefined ? {} : { videoInspection }) } as VideoNodePreview)
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) props.onError(failureMessage(error, message('request.mediaUnavailable')))
    })
    onCleanup(() => {
      controller.abort()
      item.asset?.signal.removeEventListener('abort', revoke)
      if (ownedUrl !== undefined) URL.revokeObjectURL(ownedUrl)
    })
  })
  return <Show when={media()} keyed fallback={<span class="output-image-pending" aria-hidden="true" />}>
    {(current) => <Show when={kind() === 'video'} fallback={<AudioTransport media={current} audioPreferences={audioPreferences} interactive decodeWaveform={current.audio === undefined} onDuration={props.onDuration} />}>
      <VideoPreview media={current} audioPreferences={audioPreferences} playback={props.videoPlayback.for(props.item.key)} initialIndex={props.initialIndex} autoplay={false} onDimensions={props.onDimensions} onDuration={props.onDuration} onDownload={props.onDownload} onInspectionChange={props.onInspectionChange} />
    </Show>}
  </Show>
}

/** Fitted to the window, or a scale of the picture's own pixels. */
type Zoom = 'fit' | number
const ZOOM_STEPS = [0.25, 0.5, 1, 2, 4] as const
/** Strip tile pitch: a 64px tile and an 8px gap, as `.viewer-strip-tile` draws them. */
const TILE = 72
type Kind = 'picture' | 'video' | 'sound'
const kindOf = (mediaType: string): Kind => mediaType.startsWith('video/') || mediaType === 'image/gif' ? 'video' : mediaType.startsWith('audio/') ? 'sound' : 'picture'
const kindIcon = (kind: Kind): LucideIcon => kind === 'video' ? Film : kind === 'sound' ? AudioLines : ImageIcon
const originalVideoDownload = (image: ExecutedImage, inspection = (image.media as VideoNodePreview | undefined)?.videoInspection): NodePreview['download'] =>
  inspection?.download !== undefined ? inspection.download(inspection.index)
    : image.media?.download?.previewOnly === true ? undefined : image.media?.download
const format = (image: ExecutedImage, inspection = (image.media as VideoNodePreview | undefined)?.videoInspection): string => {
  if (!image.mediaType.startsWith('video/')) return mediaFormat(image.mediaType)
  const original = originalVideoDownload(image, inspection)
  const container = image.media?.file?.mediaType ?? (image.media === undefined ? image.mediaType : original !== undefined
    ? original.mediaType : inspection?.container)
  return mediaFormat(container)
}

/** What a viewer shows: the results it was opened with and where they came from. */
export interface ViewerResults {
  readonly initialVideoIndex?: number | undefined
  readonly images: readonly ExecutedImage[]
  readonly videoPlayback?: VideoPlaybackMemory | undefined
  readonly batch?: ExecutedImageBatch | undefined
  readonly provenance: ExecutionOutputProvenance
  readonly backendUrl?: string | undefined
  readonly videoFacts?: ViewerVideoFacts | undefined
}

/** The app's page tabs, where Open as tab puts a viewer. */
export interface ViewerTabHost {
  register(page: PageTabDescriptor<never>): () => void
  open(pageId: string, parameters?: unknown, activate?: boolean): unknown
  activeId(): string
  descriptor(pageId: string): unknown
  readonly changed: { subscribe(listener: (tabs: readonly WorkflowTabItem[]) => void): () => void }
}

export const isViewerTab = (tab: WorkflowTabItem): boolean => tab.id.startsWith('page:viewer:')

/** Saved results keep only what a reopened tab needs to read the files again. */
type SavedResult = Pick<ExecutedImage, 'key' | 'runtimeId' | 'outputId' | 'descriptorIndex' | 'kind' | 'mediaType' | 'name' | 'virtualPath' | 'size'> & { readonly digest: string }

interface SavedViewerTab {
  readonly pageId: string
  readonly index: number
  readonly results: readonly SavedResult[]
  readonly backendUrl?: string
  readonly backendId: string
  readonly backendLabel: string
  readonly showBackend: boolean
  readonly workflowName?: string
  readonly titles: Readonly<Record<string, string>>
}

/** Larger result sets keep their tab for the session only. */
const SAVED_RESULTS_LIMIT = 500
const isSavedViewerTab = (entry: unknown): entry is SavedViewerTab =>
  typeof (entry as SavedViewerTab | null)?.pageId === 'string' &&
  Array.isArray((entry as SavedViewerTab | null)?.results)

function readSavedViewerTabs(): SavedViewerTab[] {
  return readScopedJsonArray('dinkster.viewerTabs', isSavedViewerTab)
}

function writeSavedViewerTabs(update: (tabs: SavedViewerTab[]) => SavedViewerTab[]): void {
  writeScopedJsonArray('dinkster.viewerTabs', isSavedViewerTab, update)
}

/**
 * Only files the engine keeps are saved: a picture held in memory by the run
 * that made it cannot be read again after a reload.
 */
function savedViewerTab(pageId: string, results: ViewerResults, index: number): SavedViewerTab | undefined {
  const count = results.batch?.count ?? results.images.length
  if (count > SAVED_RESULTS_LIMIT) return undefined
  const kept: SavedResult[] = []
  let shownAt: number | undefined
  for (let at = 0; at < count; at++) {
    const image = results.batch?.imageAt(at) ?? results.images[at]
    if (!image?.digest || image.load !== undefined) continue
    if (at === index) shownAt = kept.length
    const { key, runtimeId, outputId, descriptorIndex, kind, mediaType, name, digest, virtualPath } = image
    kept.push({
      key, runtimeId, outputId, descriptorIndex, digest, kind, mediaType,
      ...(image.size === undefined ? {} : { size: image.size }),
      ...(name === undefined ? {} : { name }), ...(virtualPath === undefined ? {} : { virtualPath }),
    })
  }
  if (shownAt === undefined) return undefined
  const { provenance } = results
  return {
    pageId, index: shownAt, results: kept, backendId: provenance.backendId, backendLabel: provenance.backendLabel,
    showBackend: provenance.showBackend,
    ...(provenance.workflowName ? { workflowName: provenance.workflowName } : {}),
    titles: Object.fromEntries(kept.flatMap((image) => { const title = provenance.nodeTitle(image.runtimeId); return title === undefined ? [] : [[image.runtimeId, title]] })),
    ...(results.backendUrl === undefined ? {} : { backendUrl: results.backendUrl }),
  }
}

function registerViewerTab(host: ViewerTabHost, pageId: string, results: ViewerResults, index: number, saved: boolean): void {
  const videoPlayback = results.videoPlayback ?? new VideoPlaybackMemory()
  const count = results.batch?.count ?? results.images.length
  const imageAt = (at: number) => results.batch?.imageAt(at) ?? results.images[at]
  let shownIndex = clamp(index, count)
  const shown = imageAt(shownIndex)!
  const [title, setTitle] = createSolidSignal(mediaTitle(shown, shownIndex, count))
  let videoIndex = results.initialVideoIndex
  // Register before activation tears down the canvas. A background tab still owns its source.
  const release = shown.media?.sourceLease?.retain()
  const unregister = host.register({
    id: pageId,
    get title() { return title() },
    icon: kindIcon(kindOf(shown.mediaType)),
    component: ({ tab }) => <ViewerBody images={results.images} batch={results.batch} provenance={results.provenance}
      autoFocus={host.activeId() === tab.id}
      backendUrl={results.backendUrl} videoFacts={results.videoFacts} videoPlayback={videoPlayback}
      initialVideoIndex={videoIndex} onTitle={(name, selected) => { setTitle(name); videoIndex = selected }}
      initialIndex={shownIndex} onIndexChange={(next) => {
        shownIndex = next
        // Saved results leave out pictures held only in memory, so the position is found by key.
        const key = imageAt(next)?.key
        if (saved) writeSavedViewerTabs((tabs) => tabs.map((tab) => {
          const at = tab.pageId === pageId ? tab.results.findIndex((result) => result.key === key) : -1
          return at < 0 ? tab : { ...tab, index: at }
        }))
      }} />,
  })
  const unsubscribe = host.changed.subscribe((tabs) => {
    if (tabs.some((tab) => tab.id === `page:${pageId}`)) return
    // A closing window unregisters its pages before their tabs leave; only a
    // tab the user closed is forgotten.
    if (saved && host.descriptor(pageId) !== undefined) writeSavedViewerTabs((tabs) => tabs.filter((tab) => tab.pageId !== pageId))
    release?.()
    unsubscribe()
    unregister()
  })
}

/**
 * Opens the shown result in a tab named after its file, or goes to the tab
 * already showing it. The tab keeps the results it was opened with. It comes
 * back when the project is reopened in this browser or app, and can move to
 * its own window, because its files are saved in browser storage.
 */
export function openViewerTab(host: ViewerTabHost, results: ViewerResults, index: number): void {
  const count = results.batch?.count ?? results.images.length
  const shownIndex = clamp(index, count)
  const shown = results.batch?.imageAt(shownIndex) ?? results.images[shownIndex]
  if (shown === undefined || shown.asset?.current() === false || shown.media?.sourceLease?.authority?.aborted) return
  const pageId = `viewer:${shown.key}`
  if (host.descriptor(pageId) === undefined) {
    const saved = savedViewerTab(pageId, results, shownIndex)
    if (saved !== undefined) writeSavedViewerTabs((tabs) => [...tabs.filter((tab) => tab.pageId !== pageId), saved])
    registerViewerTab(host, pageId, results, shownIndex, saved !== undefined)
  }
  host.open(pageId)
}

/**
 * Brings back the project's saved viewer tabs without moving focus. A tab
 * whose shown file is gone is forgotten; one the engine cannot answer for yet
 * stays saved for the next start.
 */
export async function restoreViewerTabs(host: ViewerTabHost, backendFor: (id: string, url: string | undefined) =>
  { connection: DinksterConnection; videoFacts: ViewerVideoFacts } | undefined): Promise<void> {
  const tabs = readSavedViewerTabs()
  const checks = new Map<DinksterConnection, ReturnType<typeof savedAssetViews>>()
  await Promise.all(tabs.map(async (saved) => {
    const shown = saved.results[saved.index]
    const backend = backendFor(saved.backendId, saved.backendUrl)
    if (!backend || !shown?.digest || host.descriptor(saved.pageId) !== undefined) return
    const { connection, videoFacts } = backend
    if (!checks.has(connection)) {
      const digests = tabs.filter(tab => backendFor(tab.backendId, tab.backendUrl)?.connection === connection)
        .flatMap(tab => tab.results.flatMap(image => image?.digest ? [image.digest] : []))
      checks.set(connection, savedAssetViews(connection, digests))
    }
    const views = await checks.get(connection)
    if (!views || backendFor(saved.backendId, saved.backendUrl)?.connection !== connection || host.descriptor(saved.pageId) !== undefined) return
    if (!views.has(shown.digest)) {
      writeSavedViewerTabs((tabs) => tabs.filter((tab) => tab.pageId !== saved.pageId))
      return
    }
    const images = saved.results.flatMap(image => {
      const asset = image?.digest && views.get(image.digest)
      return asset && asset.current() ? [{ ...image, asset, url: asset.url }] : []
    })
    const index = images.findIndex(image => image.key === shown.key)
    if (index < 0) return
    registerViewerTab(host, saved.pageId, {
      images,
      provenance: {
        backendId: saved.backendId, backendLabel: saved.backendLabel, backendAvailable: true, showBackend: saved.showBackend,
        workflowName: saved.workflowName, nodeTitle: (runtimeId) => saved.titles[runtimeId],
      },
      backendUrl: saved.backendUrl, videoFacts,
    }, index, true)
    host.open(saved.pageId, undefined, false)
  }))
}

export function viewerFileDownload(image: ExecutedImage, name: string): NonNullable<NodePreview['download']> {
  return { src: image.load ? '#' : image.url, name, ...(image.digest && { digest: image.digest }), mediaType: image.mediaType, authority: image.asset?.signal, load: (signal) => pictureBlob(image, signal) }
}

async function pictureBlob(image: ExecutedImage, signal?: AbortSignal): Promise<Blob> {
  if (image.asset !== undefined) {
    const blob = await image.asset.blob(signal)
    if (!blob || !image.asset.current()) throw new Error('Asset unavailable.')
    return blob
  }
  if (image.load !== undefined) {
    const result = await image.load(signal ?? new AbortController().signal)
    if (!result.available) throw new Error(result.error)
    return new Blob([result.bytes], { type: result.mime })
  }
  const { blob } = await fetchMediaBlob(image.url, {
    ...(signal === undefined ? {} : { signal }),
    mediaType: image.mediaType,
    errorMessage: (status) => `Image unavailable: ${status}`,
  })
  return blob
}

function mediaTitle(image: ExecutedImage, index: number, count: number, inspection = (image.media as VideoNodePreview | undefined)?.videoInspection) {
  if (inspection && inspection.count > 1) {
    index = inspection.index
    count = inspection.count
    const file = inspection.download?.(index)
    if (file?.file?.name) return file.file.name
  } else if (image.name) return image.name
  const title = t(image.mediaType.startsWith('video/') ? 'media.video' : image.mediaType.startsWith('audio/') ? 'viewer.unnamedOutput' : 'media.image')
  return count > 1 ? t('media.position', { title, index: index + 1, count }) : title
}

/** Fit leaves a margin of this many pixels around the picture. */
const FIT_MARGIN = 16
const fitScale = (box: { readonly width: number; readonly height: number }, natural: { readonly width: number; readonly height: number }): number =>
  box.width > 2 * FIT_MARGIN && box.height > 2 * FIT_MARGIN
    ? Math.min((box.width - 2 * FIT_MARGIN) / natural.width, (box.height - 2 * FIT_MARGIN) / natural.height)
    : 1

interface Layer {
  readonly image: ExecutedImage
  readonly alt: string
  /** The letter a compared picture carries in its corner. */
  readonly mark?: 'A' | 'B'
  /** The right part of a split, cut at the split line. */
  readonly clipped?: boolean
}

/** One picture area. Every pane of a viewer shares one zoom and one pan, so side by side moves together. */
function PicturePane(props: {
  readonly layers: readonly Layer[]
  readonly zoom: Zoom
  readonly pan: { readonly x: number; readonly y: number }
  /** Where the split line is, in percent of the pane's width. */
  readonly split?: number | undefined
  readonly onSplit?: (percent: number) => void
  readonly naturalSize: (image: ExecutedImage) => { readonly width: number; readonly height: number } | undefined
  readonly failure: (image: ExecutedImage) => string | undefined
  readonly onLoad: (image: ExecutedImage, element: HTMLImageElement) => void
  readonly onError: (image: ExecutedImage, message?: string) => void
}) {
  const message = useAppMessage()
  let element!: HTMLDivElement
  const [box, setBox] = createSolidSignal({ width: 0, height: 0 })
  onMount(() => {
    const measure = () => setBox({ width: element.clientWidth, height: element.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  })
  const drawnSize = (image: ExecutedImage): { width: number; height: number } | undefined => {
    const natural = props.naturalSize(image)
    if (natural === undefined || natural.width <= 0 || natural.height <= 0) return undefined
    const scale = props.zoom !== 'fit' ? props.zoom : fitScale(box(), natural)
    return { width: natural.width * scale, height: natural.height * scale }
  }
  const placement = (image: ExecutedImage) => {
    const size = drawnSize(image)
    return size && {
      width: `${size.width}px`,
      height: `${size.height}px`,
      left: `calc(50% + ${props.pan.x}px)`,
      top: `calc(50% + ${props.pan.y}px)`,
    }
  }
  /**
   * Each mark sits on its picture's top-left corner, except B in the split, which
   * sits top-right where B shows; both stay inside the pane when zoomed.
   */
  const paneStyle = (): JSX.CSSProperties => {
    const style: Record<string, string> = props.split === undefined ? {} : { '--viewer-split': `${props.split}%` }
    for (const layer of props.layers) {
      const size = layer.mark && drawnSize(layer.image)
      if (!layer.mark || !size) continue
      const side = layer.mark.toLowerCase()
      style[`--viewer-mark-${side}-left`] = `${props.pan.x - size.width / 2}px`
      style[`--viewer-mark-${side}-right`] = `${props.pan.x + size.width / 2}px`
      style[`--viewer-mark-${side}-top`] = `${props.pan.y - size.height / 2}px`
    }
    return style
  }
  const dragSplit = (event: PointerEvent): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget as HTMLElement
    handle.setPointerCapture?.(event.pointerId)
    const move = (next: PointerEvent) => {
      const rect = element.getBoundingClientRect()
      if (rect.width > 0) props.onSplit?.(Math.max(0, Math.min(100, (next.clientX - rect.left) / rect.width * 100)))
    }
    const end = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end) }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }
  return (
    <div class="viewer-pane" ref={element} use:productGeometry={paneStyle()}>
      <For each={props.layers.map((layer) => layer.image.key)}>{(key) => {
        const layer = createMemo<(typeof props.layers)[number]>((previous) => props.layers.find((layer) => layer.image.key === key) ?? previous!)
        const image = createMemo(() => layer().image, undefined, { equals: (a, b) => a?.key === b.key })
        return <div class="viewer-layer" data-clipped={layer().clipped ? '' : undefined}>
          <Show when={props.failure(image())} fallback={
            <ViewerImage image={image()} alt={layer().alt} checker fit={placement(image()) === undefined} placement={placement(image())}
              onLoad={(element) => props.onLoad(image(), element)} onError={(reason) => props.onError(image(), reason)} />
          }>{(reason) => (
            <div class="output-viewer-unavailable" role="alert"><strong>{reason()}</strong><Show when={image().name}><span>{image().name}</span></Show></div>
          )}</Show>
          <Show when={layer().mark}>{(mark) => <span class="viewer-mark" data-side={mark()}>{mark()}</span>}</Show>
        </div>
      }}</For>
      <Show when={props.split !== undefined}>{(_) => {
        const split = () => props.split ?? 50
        return (
        <div class="viewer-split-line" role="slider" tabIndex={0} aria-label={message('viewer.compare.splitLine')} aria-orientation="horizontal"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split())}
          onPointerDown={dragSplit}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 10 : 1
            const next = event.key === 'ArrowLeft' ? split() - step : event.key === 'ArrowRight' ? split() + step
              : event.key === 'Home' ? 0 : event.key === 'End' ? 100 : undefined
            if (next === undefined) return
            event.preventDefault()
            props.onSplit?.(Math.max(0, Math.min(100, next)))
          }}><span class="viewer-split-grip" aria-hidden="true"><ProductIcon icon={ChevronLeft} /><ProductIcon icon={ChevronRight} /></span></div>
        )
      }}</Show>
    </div>
  )
}

// A compact strip can leave and re-enter the canvas on every pan. Keep only
// small copies for its batch reader, never the mounted tile's full-size URL.
type StripReader = (index: number) => ExecutedImage | undefined
const stripThumbnails = new WeakMap<StripReader, Map<string, string>>()

function rememberStripThumbnail(reader: StripReader, key: string, element: HTMLImageElement) {
  const { naturalWidth, naturalHeight } = element
  if (!naturalWidth || !naturalHeight) return
  const scale = Math.min(1, 96 / Math.max(naturalWidth, naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(naturalHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.drawImage(element, 0, 0, canvas.width, canvas.height)
  const kept = stripThumbnails.get(reader) ?? new Map<string, string>()
  if (kept.size >= 24) kept.delete(kept.keys().next().value!)
  kept.set(key, canvas.toDataURL())
  stripThumbnails.set(reader, kept)
}

/** The small pictures along the bottom. Only the tiles in view are mounted, so a long batch loads a screenful. */
export function ResultStrip(props: {
  readonly compact?: ReadonlySet<number>
  readonly count: number
  readonly imageAt: StripReader
  readonly shown: number
  readonly compared?: { readonly a: number; readonly b: number } | undefined
  readonly title?: (image: ExecutedImage) => string
  readonly onChoose: (index: number) => void
}) {
  const message = useAppMessage()
  let scroller!: HTMLDivElement
  const pitch = props.compact ? 40 : TILE
  const gap = props.compact ? 4 : 8
  const overscan = props.compact ? 1 : 4
  let drag: number | undefined
  let pending = 0
  const stop = () => { drag = undefined; cancelAnimationFrame(pending); pending = 0 }
  onCleanup(stop)
  const scrub = (event: PointerEvent) => {
    if (event.pointerId !== drag) return
    const bounds = scroller.getBoundingClientRect()
    const x = (event.clientX - bounds.left) * scroller.clientWidth / bounds.width + scroller.scrollLeft
    const index = Math.min(props.count - 1, Math.max(0, Math.floor(x / pitch)))
    cancelAnimationFrame(pending)
    if (event.type === 'pointerup') {
      stop()
      props.onChoose(index)
    } else pending = requestAnimationFrame(() => props.onChoose(index))
  }
  const [view, setView] = createSolidSignal({ left: 0, width: 0 })
  const measure = () => setView({ left: scroller.scrollLeft, width: scroller.clientWidth })
  onMount(() => {
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    const left = (props.compared?.b ?? props.shown) * pitch
    const width = scroller.clientWidth
    if (drag !== undefined || width <= 0 || (left >= scroller.scrollLeft && left + pitch - gap <= scroller.scrollLeft + width)) return
    // Advance by one tile during playback so the next picture is already mounted.
    scroller.scrollLeft = props.compact
      ? left < scroller.scrollLeft ? left : left + pitch - gap - width
      : left - (width - pitch) / 2
    measure()
  })
  const indexes = createMemo(() => {
    // Without layout (a hidden viewer) the tiles around the shown result stand in for the view.
    if (props.compact && !view().width) return []
    const width = view().width > 0 ? view().width : 960
    const left = view().width > 0 ? view().left : Math.max(0, props.shown * pitch - width / 2)
    const first = Math.max(0, Math.floor(left / pitch) - overscan)
    const last = Math.min(props.count, Math.ceil((left + width) / pitch) + overscan)
    return Array.from({ length: Math.max(0, last - first) }, (_, offset) => first + offset)
  })
  return (<>
    <div class="viewer-strip" ref={scroller} onScroll={measure}
      onWheel={(event) => {
        if (!props.compact || event.ctrlKey || event.metaKey) return
        event.stopPropagation()
        event.preventDefault()
        scroller.scrollLeft += event.deltaX || event.deltaY
      }}
      onPointerDown={(event) => {
        if (!props.compact || event.button !== 0 || event.pointerType === 'touch') return
        drag = event.pointerId
        scroller.setPointerCapture(drag)
        scrub(event)
      }} onPointerMove={scrub} onPointerUp={scrub} onLostPointerCapture={stop}>
      <div class="viewer-strip-track" role="list" aria-label={message(props.compact ? 'preview.value.strip' : 'viewer.results')}
        use:productGeometry={{ width: `${props.count * pitch - gap}px`, 'padding-left': `${(indexes()[0] ?? 0) * pitch}px` }}>
        <For each={indexes()}>{(index) => {
          const image = createMemo(() => props.imageAt(index), undefined, {
            equals: (a, b) => a?.key === b?.key && a?.asset === b?.asset && (a?.asset !== undefined || a?.url === b?.url),
          })
          const [fallback, setFallback] = createSolidSignal<string>()
          const [failed, setFailed] = createSolidSignal<ExecutedImage>()
          const tile = createMemo<ExecutedImage>(() => {
            const item = image()!
            if (props.compact && item?.load && fallback() !== item.key) {
              const url = stripThumbnails.get(props.imageAt)?.get(item.key)
              if (url) {
                const { load: _load, ...picture } = item
                return { ...picture, url }
              }
            }
            return props.compact && item?.digest && fallback() !== item.key
              ? { ...item, url: assetRenditionUrl(item.url, 'thumbnail') } : item
          })
          const mark = () => props.compared === undefined ? undefined : index === props.compared.a ? COMPARISON_A : index === props.compared.b ? COMPARISON_B : undefined
          return <Show when={image()}>{(item) => (
            <div role="listitem">
              <ProductButton class="viewer-strip-tile" type="button" size="compact"
                aria-label={props.compact ? message('preview.value.stripItem', { index: index + 1, count: props.count }) : message('viewer.namedPosition', { title: props.title!(item()), index: index + 1, count: props.count })}
                data-group-start={props.compact?.has(index) ? '' : undefined}
                aria-current={props.compared === undefined && index === props.shown ? 'true' : undefined}
                data-mark={mark()}
                onClick={() => props.onChoose(index)}>
                <Show when={kindOf(item().mediaType) === 'picture'} fallback={<ProductIcon icon={kindIcon(kindOf(item().mediaType))} />}>
                  <Show when={failed() !== item()} fallback={<ProductImageUnavailable />}>
                    <ViewerImage image={tile()} thumbnail={fallback() === item().key ? undefined : 128} dragSource={item().url} alt="" checker onLoad={(element) => {
                      if (props.compact && tile().load) rememberStripThumbnail(props.imageAt, item().key, element)
                    }} onError={() => {
                      if (tile() !== item()) setFallback(item().key)
                      else setFailed(item())
                    }} />
                  </Show>
                </Show>
                <Show when={mark()}>{(letter) => <span class="viewer-mark" data-side={letter()}>{letter()}</span>}</Show>
              </ProductButton>
            </div>
          )}</Show>
        }}</For>
      </div>
    </div>
    <ProductScrollbar />
  </>)
}

/**
 * The viewer: the shown result fills the window under one row of buttons,
 * with every result in a strip along the bottom. A modal and a page tab both
 * draw this; Close and Open as tab are offered only where they work.
 */
export function ViewerBody(props: ViewerResults & {
  readonly initialIndex: number
  readonly autoFocus?: boolean
  readonly initialVideoIndex?: number | undefined
  /** Opens comparing the first two pictures side by side. */
  readonly initialSideBySide?: boolean
  readonly onIndexChange?: (index: number) => void
  readonly onClose?: (() => void) | undefined
  readonly onOpenAsTab?: ((index: number, videoIndex?: number) => void) | undefined
  readonly onTitle?: (title: string, videoIndex?: number) => void
}) {
  const message = useAppMessage()
  const videoPlayback = props.videoPlayback ?? new VideoPlaybackMemory()
  const count = () => props.batch?.count ?? props.images.length
  const imageAt = (index: number): ExecutedImage | undefined => props.batch?.imageAt(index) ?? props.images[index]
  const [index, setIndex] = createSolidSignal(clamp(props.initialIndex, count()))
  // Owners hand over fresh copies of the same results; the shown one stays mounted while its key holds.
  const sameItem = (a: ExecutedImage | undefined, b: ExecutedImage | undefined) => a?.key === b?.key && a?.name === b?.name &&
    a?.asset?.signal === b?.asset?.signal && a?.media?.download?.authority === b?.media?.download?.authority
  const authorized = (read: () => ExecutedImage | undefined) => createMemo(() => {
    const item = read()
    const signal = item?.asset?.signal ?? item?.media?.download?.authority ?? item?.media?.sourceLease?.authority
    if (!signal) return () => item
    const [visible, setVisible] = createSolidSignal(!signal.aborted)
    const revoke = () => setVisible(false)
    signal.addEventListener('abort', revoke, { once: true })
    onCleanup(() => signal.removeEventListener('abort', revoke))
    return () => visible() ? item : undefined
  })
  const shown = authorized(() => imageAt(clamp(index(), count())))
  const current = createMemo(() => shown()(), undefined, { equals: sameItem })
  const kind = () => current()?.mediaType === "image/gif" && !current()?.asset ? "picture" : kindOf(current()?.mediaType ?? '')
  const [videoDownload, setVideoDownload] = createSolidSignal<NodePreview['download']>()
  // Comparing lines up two pictures, so it is offered while a picture is shown and
  // another picture is among the results; videos and sounds are never A or B.
  const isPicture = (at: number) => kindOf(imageAt(at)?.mediaType ?? '') === 'picture'
  /** The nearest other picture from `from` in the direction of `delta`. */
  const pictureFrom = (from: number, delta: number): number | undefined => {
    for (let at = from; at >= 0 && at < count(); at += delta) if (at !== index() && isPicture(at)) return at
    return undefined
  }
  const otherPicture = () => pictureFrom(index() + 1, 1) ?? pictureFrom(index() - 1, -1)
  const comparable = createMemo(() => kind() === 'picture' && count() > 1 &&
    (props.batch !== undefined || props.images.filter((image) => kindOf(image.mediaType) === 'picture').length > 1))
  const [compare, setCompare] = createSolidSignal<{ readonly layout: 'split' | 'side'; readonly b: number } | undefined>(
    props.initialSideBySide === true && comparable() ? { layout: 'side', b: otherPicture() ?? index() } : undefined)
  const [split, setSplit] = createSolidSignal(50)
  const [zoom, setZoom] = createSolidSignal<Zoom>('fit')
  const [pan, setPan] = createSolidSignal({ x: 0, y: 0 })
  const [failures, setFailures] = createSolidSignal<ReadonlyMap<string, string>>(new Map())
  const [sizes, setSizes] = createSolidSignal<ReadonlyMap<string, { readonly width: number; readonly height: number }>>(new Map())
  const [lengths, setLengths] = createSolidSignal<ReadonlyMap<string, number>>(new Map())
  const [rates, setRates] = createSolidSignal<ReadonlyMap<string, number>>(new Map())
  const [inspections, setInspections] = createSolidSignal<ReadonlyMap<string, VideoInspection | undefined>>(new Map())
  const remember = <T,>(set: (update: (map: ReadonlyMap<string, T>) => ReadonlyMap<string, T>) => void, key: string, value: T) =>
    set((map) => new Map([...map].slice(-63)).set(key, value))
  const failure = (image: ExecutedImage) => failures().get(image.key)
  const markFailed = (image: ExecutedImage, reason = message('viewer.unavailable')) => remember(setFailures, image.key, reason)
  const recordSize = (image: ExecutedImage, element: HTMLImageElement) => {
    if (element.naturalWidth > 0 && element.naturalHeight > 0) remember(setSizes, image.key, { width: element.naturalWidth, height: element.naturalHeight })
  }
  const compared = authorized(() => { const state = compare(); return state === undefined ? undefined : imageAt(clamp(state.b, count())) })
  const pictureB = createMemo(() => compared()(), undefined, { equals: sameItem })
  createEffect(() => { if (index() >= count()) setIndex(Math.max(0, count() - 1)) })
  createEffect(() => props.onIndexChange?.(index()))

  const resetView = () => batch(() => { setZoom('fit'); setPan({ x: 0, y: 0 }) })
  const show = (next: number) => {
    const target = clamp(next, count())
    if (target === index()) return
    batch(() => { setIndex(target); resetView() })
  }
  const step = (delta: number) => {
    const state = compare()
    if (state === undefined) show(index() + delta)
    else {
      const next = pictureFrom(state.b + delta, delta)
      if (next !== undefined) setCompare({ ...state, b: next })
    }
    // Stepping can remove the focused control, such as a player; the viewer keeps the keys.
    if (document.activeElement === null || document.activeElement === document.body) viewer.focus({ preventScroll: true })
  }
  const choose = (next: number) => {
    const state = compare()
    if (state === undefined) show(next)
    else if (!isPicture(next)) batch(() => { setCompare(undefined); show(next) })
    else if (next !== index()) setCompare({ ...state, b: next })
  }
  const toggleCompare = () => {
    const b = otherPicture()
    if (compare() !== undefined || b === undefined) { setCompare(undefined); return }
    setCompare({ layout: 'split', b })
  }

  // Show in folder, where the desktop app can open the saved file's folder.
  const [canReveal, setCanReveal] = createSolidSignal(false)
  const [revealing, setRevealing] = createSolidSignal(false)
  const [revealFailed, setRevealFailed] = createSolidSignal(false)
  createEffect(() => {
    const image = current()
    const backendUrl = props.backendUrl
    const available = props.provenance.backendAvailable
    const bridge = desktopFileBridge()
    let currentRequest = true
    onCleanup(() => { currentRequest = false })
    setCanReveal(false)
    setRevealFailed(false)
    if (!available || backendUrl === undefined || !image?.virtualPath ||
      !/^blake3:[a-f0-9]{64}$/.test(image.digest ?? '') || !bridge?.revealFile) return
    const url = new URL(backendUrl || '/', window.location.href).href
    void bridge.fileCapabilities(url).then((capabilities) => {
      if (currentRequest) setCanReveal(capabilities.reveal === true)
    }).catch(() => undefined)
  })
  const reveal = async (): Promise<void> => {
    const image = current()
    const backendUrl = props.backendUrl
    const bridge = desktopFileBridge()
    if (!canReveal() || revealing() || backendUrl === undefined || !image?.digest || !bridge?.revealFile) return
    setRevealing(true)
    setRevealFailed(false)
    try {
      await bridge.revealFile(new URL(backendUrl || '/', window.location.href).href, {
        digest: image.digest, scope: 'local', project: activeProjectId(),
      })
    } catch {
      setRevealFailed(true)
    } finally {
      setRevealing(false)
    }
  }

  const download = (image: ExecutedImage): NonNullable<NodePreview['download']> | undefined => {
    if (image.media !== undefined && image.mediaType.startsWith('video/')) return videoDownload()
    const name = image.name ?? `${props.provenance.nodeTitle(image.runtimeId) ?? message('viewer.unnamedOutput')}.${(image.mediaType.split('/').at(-1) ?? 'png').replace(/^x-/, '')}`
    const media = image.media?.download
    if (media !== undefined) return media
    if (image.load !== undefined || image.asset !== undefined) return viewerFileDownload(image, name)
    return image.url ? { src: image.url, name } : undefined
  }

  const title = (image: ExecutedImage) => mediaTitle(image, image === current() ? index() : props.images.indexOf(image), count(), inspections().get(image.key))
  const actions = createPreviewMenu(undefined, () => {
    const image = current()!
    const at = index(), videoIndex = inspections().get(image.key)?.index
    return { video: kind() === 'video', audio: kind() === 'sound', download: download(image),
      tab: props.onOpenAsTab && (() => props.onOpenAsTab!(at, videoIndex)) }
  })
  createEffect(() => {
    const image = current()
    actions.reset()
    setVideoDownload(undefined)
    if (image) onCleanup(actions.reset)
  })
  createEffect(() => {
    const image = current()
    if (image) props.onTitle?.(title(image), inspections().get(image.key)?.index)
  })
  const originalSize = (image: ExecutedImage) => {
    const inspection = inspections().get(image.key)
    // A video list shares one viewer key, so its previous item's size cannot fill a gap.
    if (inspection) return mediaDimensions(inspection) ?? (inspection.count === 1 ? sizes().get(image.key) : undefined)
    if (image.media && image.media.kind !== 'video') return mediaDimensions(image.media)
    return sizes().get(image.key)
  }
  const facts = createMemo(() => {
    const image = current()
    if (image === undefined) return []
    const size = originalSize(image)
    const length = lengths().get(image.key)
    const rate = rates().get(image.key)
    return [
      kind() === 'sound' || size === undefined ? undefined : formatMediaDimensions(size.width, size.height),
      format(image, inspections().get(image.key)),
      kind() !== 'picture' && (length ?? 0) > 0 ? mediaClock(length!) : undefined,
      kind() === 'video' && rate !== undefined ? message('videoPreview.fps', { rate: Number(rate.toFixed(3)) }) : undefined,
      count() > 1 && compare() === undefined ? message('outputs.image.position', { index: index() + 1, count: count() }) : undefined,
    ].filter((fact): fact is string => fact !== undefined && fact !== '')
  })
  const zoomLabel = () => { const value = zoom(); return value === 'fit' ? message('viewer.zoom.fit') : `${Math.round(value * 100)}%` }

  // The wheel zooms around the pointer; a drag moves the picture.
  const controlKey = trackControlKey(window)
  onCleanup(controlKey.dispose)
  const paneScale = (pane: HTMLElement, image: ExecutedImage | undefined): number | undefined => {
    const natural = image === undefined ? undefined : sizes().get(image.key)
    if (natural === undefined) return undefined
    const value = zoom()
    return value !== 'fit' ? value : fitScale({ width: pane.clientWidth, height: pane.clientHeight }, natural)
  }
  const onWheel = (event: WheelEvent) => {
    const pane = (event.target as Element | null)?.closest<HTMLElement>('.viewer-pane')
    const image = current()
    if (!pane || image === undefined || kind() !== 'picture') return
    const before = paneScale(pane, image)
    if (before === undefined || !(before > 0)) return
    event.preventDefault()
    const factor = wheelZoomFactor({ deltaY: event.deltaY, deltaMode: event.deltaMode, ctrlKey: event.ctrlKey, controlKeyDown: controlKey.isDown() }, 0.0015)
    const after = Math.max(0.02, Math.min(32, before * factor))
    const rect = pane.getBoundingClientRect()
    const cx = event.clientX - (rect.left + rect.width / 2)
    const cy = event.clientY - (rect.top + rect.height / 2)
    const { x, y } = pan()
    batch(() => {
      setZoom(after)
      setPan({ x: cx - (cx - x) * (after / before), y: cy - (cy - y) * (after / before) })
    })
  }
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || kind() !== 'picture' || !(event.target as Element).closest('.viewer-pane')) return
    // Cancelling the press keeps the browser from focusing the viewer, which the arrow keys need.
    event.preventDefault()
    viewer.focus({ preventScroll: true })
    const stage = event.currentTarget as HTMLElement
    stage.setPointerCapture?.(event.pointerId)
    let last = { x: event.clientX, y: event.clientY }
    const move = (next: PointerEvent) => {
      const delta = { x: next.clientX - last.x, y: next.clientY - last.y }
      last = { x: next.clientX, y: next.clientY }
      setPan((value) => ({ x: value.x + delta.x, y: value.y + delta.y }))
    }
    const end = () => { stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', end); stage.removeEventListener('pointercancel', end) }
    stage.addEventListener('pointermove', move)
    stage.addEventListener('pointerup', end)
    stage.addEventListener('pointercancel', end)
  }

  let viewer!: HTMLDivElement
  // Focusing a background pane would commit a partial layout during restore.
  onMount(() => {
    if (props.autoFocus !== false && document.activeElement === document.body) viewer.focus({ preventScroll: true })
  })
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.defaultPrevented && menuKey(event) && current()) { actions.trigger(event, viewer); return }
    if (event.defaultPrevented || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    const target = event.target
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return
    if (target instanceof Element && target.closest('[role="slider"], [role="menu"]')) return
    event.preventDefault()
    step(event.key === 'ArrowRight' ? 1 : -1)
  }

  const paneProps = {
    get zoom() { return zoom() },
    get pan() { return pan() },
    naturalSize: (image: ExecutedImage) => sizes().get(image.key),
    failure,
    onLoad: recordSize,
    onError: (image: ExecutedImage, reason?: string) => markFailed(image, reason),
  }

  return (
    <div class="viewer" data-testid="viewer" ref={viewer} tabIndex={-1} autofocus={props.autoFocus !== false} onKeyDown={onKeyDown}>
      <div class="viewer-top">
        <div class="viewer-title">
          <Show when={current()}>{(image) => <span class="viewer-name">{title(image())}</span>}</Show>
          <span class="viewer-facts" data-testid="output-viewer-position">
            <For each={facts()}>{(fact) => <span>{fact}</span>}</For>
          </span>
        </div>
        <div class="viewer-actions" role="toolbar" aria-label={message('viewer.actions')}>
          <Show when={comparable()}>
            <SharedProductButton icon={GitCompare} aria-pressed={compare() !== undefined} onClick={toggleCompare}>{message('viewer.compare')}</SharedProductButton>
          </Show>
          <Show when={compare()}>{(state) => (
            <span class="viewer-segment" role="group" aria-label={message('viewer.compare.layout')}>
              <ProductIconButton fill="outline" icon={SquareSplitHorizontal} label={message('viewer.compare.split')} aria-pressed={state().layout === 'split'}
                onClick={() => setCompare({ ...state(), layout: 'split' })} />
              <ProductIconButton fill="outline" icon={Columns2} label={message('viewer.compare.sideBySide')} aria-pressed={state().layout === 'side'}
                onClick={() => setCompare({ ...state(), layout: 'side' })} />
            </span>
          )}</Show>
          <Show when={current() !== undefined && kind() === 'picture'}>
            <ProductMenu label={message('viewer.zoom')} labelContent={zoomLabel()} align="end" items={[
              { label: message('viewer.zoom.fit'), selected: zoom() === 'fit', onSelect: resetView },
              ...ZOOM_STEPS.map((value) => ({
                label: `${value * 100}%`, selected: zoom() === value,
                onSelect: () => batch(() => { setZoom(value); setPan({ x: 0, y: 0 }) }),
              })),
            ]} />
          </Show>
          <Show when={current()}>{image => <>
            <MediaInfo name={title(image())} mediaType={image().mediaType} format={format(image(), inspections().get(image().key))}
              size={download(image())?.file?.size ?? image().media?.file?.size ?? image().size} dimensions={originalSize(image())} source={image().media?.sourceSize}
              duration={inspections().get(image().key)?.duration ?? lengths().get(image().key)} fps={inspections().get(image().key)?.fps ?? rates().get(image().key)}
              path={download(image())?.file?.virtualPath ?? image().media?.file?.virtualPath ?? image().virtualPath} digest={download(image())?.digest ?? image().digest}>
              <dl>
                <Show when={props.provenance.nodeTitle(image().runtimeId)}>{node => <><dt>{message('viewer.fact.madeBy')}</dt><dd>{node()}</dd></>}</Show>
                <Show when={props.provenance.workflowName}>{workflow => <><dt>{message('viewer.fact.workflow')}</dt><dd>{workflow()}</dd></>}</Show>
                <Show when={props.provenance.showBackend}><dt>{message('viewer.fact.backend')}</dt><dd>{props.provenance.backendLabel}</dd></Show>
              </dl>
              <Show when={canReveal()}><SharedProductButton icon={FolderOpen} density="panel" pending={revealing()} onClick={() => void reveal()}>{message('outputFile.showInFolder')}</SharedProductButton></Show>
              <Show when={revealFailed()}><ProductNotice tone="error">{message('outputFile.revealFailed')}</ProductNotice></Show>
            </MediaInfo>
            <actions.More />
          </>}</Show>
          <Show when={props.onClose}>{(close) => (
            <ProductIconButton fill="outline" icon={X} label={message('viewer.close')} data-testid="modal-close" onClick={() => close()()} />
          )}</Show>
        </div>
      </div>
      {actions.menu()}
      <PlayerMenu.Provider value={actions}>
      <div class="viewer-main" onContextMenu={event => { if (current()) actions.trigger(event, viewer) }}>
        <Show when={current()} keyed fallback={<div class="output-viewer-unavailable" role="alert">{message('viewer.empty')}</div>}>{(image) => (
          <div class="viewer-stage" data-testid="output-viewer-image" data-media={kind() === 'picture' ? undefined : kind() === 'video' ? 'video' : 'audio'}
            data-scale={kind() === 'picture' ? (zoom() === 'fit' ? 'fit' : String(Math.round((zoom() as number) * 100))) : undefined}
            use:productGeometry={kind() === 'video' && sizes().has(image.key) ? { '--viewer-video-aspect': `${sizes().get(image.key)!.width} / ${sizes().get(image.key)!.height}` } : undefined}
            onWheel={onWheel} onPointerDown={onPointerDown}>
            <Show when={kind() === 'picture'} fallback={
              <Show when={!failure(image)} fallback={<div class="output-viewer-unavailable" role="alert"><strong>{failure(image)}</strong><Show when={image.name}><span>{image.name}</span></Show></div>}>
                <Show when={image.mediaType === 'image/gif' && !!image.digest && image.asset} keyed fallback={
                <ViewerMedia item={image} videoPlayback={videoPlayback} initialIndex={props.initialVideoIndex}
                  onDownload={setVideoDownload}
                  onInspectionChange={(inspection) => remember(setInspections, image.key, inspection)}
                  onDimensions={(size) => { if (size.width > 0 && size.height > 0) remember(setSizes, image.key, size) }}
                  onDuration={(seconds) => remember(setLengths, image.key, seconds)}
                  onFrameRate={(fps) => remember(setRates, image.key, fps)}
                  onError={(reason) => markFailed(image, reason)} videoFacts={props.videoFacts} />
                }>{asset => <AssetMotion mime={image.mediaType} asset={asset} digest={image.digest!} name={title(image)} facts={props.videoFacts}
                  playback={videoPlayback.for(image.key)} onFacts={({ width, height, duration, fps }) => {
                    if (width && height) remember(setSizes, image.key, { width, height })
                    if (duration) remember(setLengths, image.key, duration)
                    if (fps) remember(setRates, image.key, fps)
                  }} />}</Show>
              </Show>
            }>
              <Show when={compare()} fallback={
                <PicturePane {...paneProps} layers={[{ image, alt: executedImageLabel(image, index(), count()) }]} />
              }>{(state) => (
                <Show when={state().layout === 'split'} fallback={
                  <div class="viewer-side">
                    <PicturePane {...paneProps} layers={[{ image, alt: executedImageLabel(image, index(), count()), mark: 'A' }]} />
                    <Show when={pictureB()}>{(b) => <PicturePane {...paneProps} layers={[{ image: b(), alt: executedImageLabel(b(), state().b, count()), mark: 'B' }]} />}</Show>
                  </div>
                }>
                  <PicturePane {...paneProps} split={split()} onSplit={setSplit} layers={[
                    { image, alt: executedImageLabel(image, index(), count()), mark: 'A' },
                    ...(pictureB() === undefined ? [] : [{ image: pictureB()!, alt: executedImageLabel(pictureB()!, state().b, count()), mark: 'B' as const, clipped: true }]),
                  ]} />
                </Show>
              )}</Show>
            </Show>
            {/* With several results both arrows are drawn; the one at an end is dimmed. */}
            <Show when={compare() === undefined && count() > 1}>
              <span class="viewer-arrow" data-side="previous">
                <ProductIconButton fill="outline" icon={ChevronLeft} label={message('viewer.previous')}
                  disabled={index() <= 0} onClick={() => step(-1)} />
              </span>
              <span class="viewer-arrow" data-side="next">
                <ProductIconButton fill="outline" icon={ChevronRight} label={message('viewer.next')}
                  disabled={index() >= count() - 1} onClick={() => step(1)} />
              </span>
            </Show>
          </div>
        )}</Show>
      </div>
      </PlayerMenu.Provider>
      <Show when={count() > 1}>
        <ResultStrip count={count()} imageAt={imageAt} shown={index()} title={title}
          compared={compare() === undefined ? undefined : { a: index(), b: compare()!.b }}
          onChoose={choose} />
      </Show>
    </div>
  )
}

export function ExecutedImageViewer(props: ViewerResults & {
  readonly initialIndex: number
  readonly initialVideoIndex?: number | undefined
  readonly initialMode?: 'single' | 'side-by-side'
  /** Where Open as tab moves the viewer; without it the viewer offers no tab. */
  readonly tabs?: ViewerTabHost | undefined
  readonly onRequestClose: () => void
}) {
  const message = useAppMessage()
  const pageZoom = Math.max(1, Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1)
  return (
    <ModalSurface
      bare
      title={message('viewer.title')}
      modalId="execution-images"
      testId="output-viewer"
      ref={(element) => {
        element.style.setProperty('--viewer-page-zoom', String(pageZoom))
      }}
      onRequestClose={props.onRequestClose}
    >
      <ViewerBody images={props.images} batch={props.batch} provenance={props.provenance} backendUrl={props.backendUrl} videoFacts={props.videoFacts} videoPlayback={props.videoPlayback}
        initialIndex={props.initialIndex} initialVideoIndex={props.initialVideoIndex} initialSideBySide={props.initialMode === 'side-by-side'}
        onClose={props.onRequestClose}
        onOpenAsTab={props.tabs === undefined ? undefined : (index, initialVideoIndex) => {
          openViewerTab(props.tabs!, { images: props.images, batch: props.batch, provenance: props.provenance, backendUrl: props.backendUrl, videoFacts: props.videoFacts, videoPlayback: props.videoPlayback, initialVideoIndex }, index)
          props.onRequestClose()
        }} />
    </ModalSurface>
  )
}
