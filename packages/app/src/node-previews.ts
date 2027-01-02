/**
 * Node preview loading: picks the imagery source for a scene node (live
 * sampling frame, output thumbnail, or native peek) and owns the decode
 * pipeline - a bounded decode-once cache, in-flight dedupe, and a negative
 * cache for definitive peek misses. This module is framework-free: the host
 * decides which nodes want previews and re-assembles the preview
 * map when a decode lands (onDecoded). The host binds recovery to its
 * active connection with watchInputPreviewAvailability.
 */

import { formatMediaDimensions, mediaDimensions } from './media-dimensions.js'
import { canvasPaintTokens, imageDimensions, type EditorSummary, type NodePreview, type NodePreviewAnimation } from '@dinkster/canvas'
import type { DinksterConnection, DinksterValuesClient, ExecutionState, PreviewData, PreviewRing } from '@dinkster/client'
import { assetView, mediaOwner } from './asset-content.js'
import { assetRenditionUrl, createMediaPreviewStore, fetchMediaResponse, requestWithDeadline } from '@dinkster/client'
import {
  parseListTypeId,
  typeExprFromTypeId,
  type CompanionSourceMap,
  type Json,
  type ElaborateOptions,
  type ElaboratedInterface,
  type NodeSchema,
  type TypeDisplayNames,
  type WidgetRegistry,
  elaborateInterface,
  elabOutputsOf,
  widgetValueOf,
  t,
} from '@dinkster/core'
import { recordedTextOutputForNode, recordedTextOutputTargetsForNode, type RecordedTextOutput } from './data-lens.js'
import { isModel3dMime } from './model3d-mime.js'
import { declaredPreviewCandidates, fetchPeekRendition, ImageBatchUnsupportedError, listStartsOf, mediaKindOfType, MEDIA_VALIDATION_BUDGET_MS, peekCandidatesFor, type PeekCandidate, type PeekImageBatch } from './peek-preview.js'
import { executedImageInventory, type ExecutedImage, type ExecutedImageBatch } from './executed-image-inventory.js'
import { editedVideoSource, fileVideoInspection, fileVideoSource, originalVideoPreview, videoInspectionFor, type VideoNodePreview } from './video-preview.js'
import { audioPreview } from './audio-preview.js'
import { anyKindPreviewOutput, drawnAsMedia, loadValuePreview, nestedListFacts, valueViewOf } from './value-preview.js'
import { file3dViewOptions, loadFile3dPreview } from './file3d-preview.js'
import type { Model3dLoadOptions } from './model3d-viewer.js'
import { applyMediaEdits, deferFoldedMediaOutput, editedMediaUrl, localVideoWindow, pictureFactsMode, videoSampleKey, type MediaEdit } from './media-before-run.js'
import { decodeRgbImage } from './rgb-image.js'
import type { AppFailure } from './request-failure.js'
import type { FileFactsMode } from './file-facts.js'

// Sized for animated live previews: one video node's frame ring can hold
// ~20 decoded slots alongside the ordinary per-node stills and thumbnails.
const PREVIEW_CACHE_MAX = 160

// A tab can outlive the canvas cache. Keep no unobserved object URLs, and
// retire every reader immediately when the engine withdraws access.
const playbackUrls = createMediaPreviewStore(0)
function playbackLease(src: string, authority: AbortSignal | undefined) {
  const retain = () => {
    const { release } = playbackUrls.acquire(src, async () => ({ picture: src }))
    authority?.addEventListener('abort', release, { once: true })
    return () => { authority?.removeEventListener('abort', release); release() }
  }
  return { retain, release: retain(), authority }
}

/**
 * Each bitmap costs one unit per MiB of RGBA pixels, rounded up to at least one.
 * Animation frames share this budget with stills and IMAGE batch pages.
 */
const PREVIEW_CACHE_WEIGHT_MAX = 256
// Prefer the saved pixels unless a large transfer or unsupported format warrants the companion image.
const SAVED_IMAGE_INLINE_LIMIT = 16 * 1024 * 1024
const PEEK_MISS_MAX = 512
const IMAGE_MISS_MAX = 512
const PREVIEW_PREPARATION_BUDGET_MS = 60_000
const framePayloadIds = new WeakMap<Blob | ArrayBuffer, number>()
let nextFramePayloadId = 1

const directMediaKey = (digest: string, mediaType: string, url: string): string =>
  `asset:${digest}:media:${mediaType}:url:${url}`

const recordedMediaKey = (digest: string, mediaType: string, url: string): string =>
  `recorded:${directMediaKey(digest, mediaType, url)}`

const isUrlBackedSourceKey = (key: string): boolean =>
  key.startsWith('asset:') || key.startsWith('img:') || key.startsWith('recorded:')

const safeDownloadName = (name: string, fallback: string): string => {
  const safe = name
    .trim()
    .replace(/[\u0000-\u001f\u007f/\\]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 240)
  return safe || fallback
}

const downloadNameForRendition = (output: string, mime: string): string => {
  const safeOutput = output.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '') || 'output'
  const subtype = mime.split('/', 2)[1]?.split(/[;+]/, 1)[0]?.toLowerCase()
  const extension = subtype === 'gltf-binary'
    ? 'glb'
    : subtype === 'jpeg'
      ? 'jpg'
      : subtype === 'x-wav'
        ? 'wav'
        : subtype?.match(/^[a-z0-9]+$/)?.[0] ?? 'bin'
  return `${safeOutput}.${extension}`
}

/**
 * Confirm browser-decodable metadata before committing to an AV candidate.
 * `deadline` (absolute ms timestamp) bounds the wait; a candidate sequence
 * passes one shared deadline so the total wait stays a single budget.
 */
export function validateBrowserMediaRendition(
  result: { readonly bytes: ArrayBuffer; readonly mime: string },
  deadline: number = Date.now() + MEDIA_VALIDATION_BUDGET_MS,
): Promise<boolean> {
  if (result.mime !== 'video/mp4' && result.mime !== 'video/webm' && result.mime !== 'audio/wav') return Promise.resolve(true)
  const remaining = deadline - Date.now()
  if (remaining <= 0) return Promise.resolve(false)
  const media = document.createElement(result.mime.startsWith('video/') ? 'video' : 'audio')
  const url = URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
  return new Promise((resolve) => {
    let settled = false
    const finish = (valid: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      media.removeAttribute('src')
      media.load()
      URL.revokeObjectURL(url)
      resolve(valid)
    }
    const timer = window.setTimeout(() => finish(false), remaining)
    media.preload = 'metadata'
    media.addEventListener('loadedmetadata', () => finish(true), { once: true })
    media.addEventListener('error', () => finish(false), { once: true })
    media.src = url
    media.load()
  })
}

function framePayloadId(payload: Blob | ArrayBuffer): number {
  const known = framePayloadIds.get(payload)
  if (known !== undefined) return known
  const id = nextFramePayloadId++
  framePayloadIds.set(payload, id)
  return id
}

/** One preview source with explicit positive and failure cache identities. */
export interface PreviewSource {
  /** Decoded input images use scoped digest identity; direct audio/video includes MIME and its owning URL. */
  readonly key: string
  /** One decoded video's content identity, independent of its execution and candidate URLs. */
  readonly playbackKey?: string | undefined
  /** Backend/URL-specific failure identity for sources that depend on an owning backend. */
  readonly failureKey?: string
  /** The canvas node requesting a native value can differ from its runtime producer. */
  readonly peekNodeId?: string
  /** Exact runtime occurrence selected for a frame or recorded output. */
  readonly runtimeId?: string | undefined
  readonly declaredIntent?: true
  readonly typeId?: string | undefined
  readonly mediaKind?: 'image' | 'video' | 'audio' | 'model3d' | undefined
  readonly output?: { readonly index: number; readonly count: number }
  readonly thumbnailAt?: (index: number) => ExecutedImage | undefined
  readonly download?: NodePreview['download']
  /** Exact schema output the imagery is attributed to, where known. */
  readonly outputId?: string | undefined
  readonly imageBatch?: ExecutedImageBatch | undefined
  /** Items of a list of pictures or masks, nested lists counted through, once one has been read. */
  readonly listCount?: number | undefined
  /** Steps of such a list at which a new inner list starts. */
  readonly listStarts?: readonly number[] | undefined
  readonly refusal?: string | undefined
  readonly cancellationKey?: string
  readonly current?: () => boolean
  readonly authority?: AbortSignal | undefined
  readonly inputAsset?: { readonly digest: string; readonly url: string; readonly scope?: string | undefined; readonly authority?: AbortSignal | undefined }
  load(signal?: AbortSignal): Promise<NodePreview & { pendingFacts?: Promise<{ width?: number; height?: number } | undefined> }>
}

export interface PreviewLoader {
  /**
   * Pick the preview source for one scene node. `runtimeIds` is the view's
   * occurrence mapping for the node (own occurrence + everything nested
   * beneath it): a subgraph instance shows imagery from ANY inner occurrence
   * (latest frame wins), mirroring nodeStatesForGraph's aggregation.
   */
  sourceFor(
    exec: ExecutionState,
    runtimeIds: readonly string[],
    running: boolean,
    outputIndex?: number,
  ): PreviewSource | undefined
  inventoryFor?(exec: ExecutionState, runtimeIds: readonly string[]): readonly ExecutedImage[]
  /** Selected renderable ASSET input, independent of execution state. */
  inputAssetSource?(digest: string, mediaType: string, mediaKind: 'image' | 'video' | 'audio' | 'model3d', edits?: readonly MediaEdit[], rendition?: string, folded?: boolean): PreviewSource | undefined
  /**
   * Native peek source (GET /api/values) for recorded outputs the event
   * stream never carried. Returns undefined when the key is negative-cached
   * (a prior definitive miss: scalar-only, no renditions, not retained) so
   * the caller never refetches it on every overlay refresh; a rewire
   * changes the key and retries naturally.
   */
  peekSource(
    values: DinksterValuesClient,
    exec: ExecutionState,
    candidates: readonly PeekCandidate[],
    sceneNodeId: string,
    batchIndex?: number,
    folded?: boolean,
  ): PreviewSource | undefined
  /**
   * Cached decode for the source, or undefined while one is kicked off
   * (deduped). When an async decode lands, onDecoded fires so the host can
   * re-assemble its preview map. Undecodable frames are dropped silently;
   * DEFINITIVE peek failures are negative-cached, transient transport
   * failures stay retryable.
   */
  resolve(source: PreviewSource, nodeId?: string, cachedOnly?: boolean): NodePreview | undefined
  /** Keep a warm input only while its replacement is actually loading. */
  keepDecoded?(source: PreviewSource, replacement: PreviewSource): NodePreview | undefined
  /**
   * Cached decode of one ring-addressed live animation frame; kicks the
   * decode (and later onDecoded) when absent. Shares the bounded
   * decode-once cache, so ring slots age out with everything else.
   */
  resolveFrame?(key: string, payload: Blob | ArrayBuffer): CanvasImageSource | undefined
  /**
   * Cached non-inline STRING output loaded through GET /api/values, or
   * undefined while one is kicked off (deduped). Calls onDecoded when loaded.
   */
  resolveText?(key: string, load: (signal?: AbortSignal) => Promise<string | undefined>): string | undefined
  /** True after a content-addressed asset decode failed definitively. */
  unavailable?(source: PreviewSource): boolean
  dispose?(): void
}

export interface SelectedPreviewAsset {
  readonly size?: number
  readonly virtualPath?: string
  readonly digest: string
  readonly name: string
  readonly count: number
  readonly mediaType: string
  readonly mediaKind: 'image' | 'video' | 'audio' | 'model3d'
  readonly edits?: readonly MediaEdit[]
  readonly rendition?: string
  /** Exact represented output when this asset is a schema-declared estimate. */
  readonly outputId?: string
}

/** MIME family that must own an asset's mediaType for its preview kind. */
const mimeFamilyOfKind = (mediaKind: SelectedPreviewAsset['mediaKind']): string =>
  mediaKind === 'model3d' ? 'model' : mediaKind

/** A stored file, or the first of a list, when a registered media renderer claims it. */
export function previewAssetOf(
  stored: Json | undefined,
  previewRendererFor: WidgetRegistry['previewRendererFor'],
  asVideo = false,
): SelectedPreviewAsset | undefined {
  const first = Array.isArray(stored) ? stored[0] : stored
  if (typeof first !== 'object' || first === null || Array.isArray(first)) return undefined
  const asset = first as { digest?: unknown; name?: unknown; size?: unknown; mediaType?: unknown; virtualPath?: unknown }
  if (typeof asset.digest !== 'string' || !/^blake3:[0-9a-f]{64}$/.test(asset.digest) ||
      typeof asset.name !== 'string' || typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size) || asset.size < 0 ||
      typeof asset.mediaType !== 'string' || typeof asset.virtualPath !== 'string') return undefined
  const mediaKind = previewRendererFor(asset.mediaType)?.mediaKind
  if (mediaKind !== 'image' && mediaKind !== 'video' && mediaKind !== 'audio' && mediaKind !== 'model3d') return undefined
  if (!asset.mediaType.startsWith(`${mimeFamilyOfKind(mediaKind)}/`)) return undefined
  return {
    digest: asset.digest,
    name: asset.name,
    size: asset.size,
    virtualPath: asset.virtualPath,
    count: Array.isArray(stored) ? stored.length : 1,
    mediaType: asset.mediaType,
    mediaKind: asVideo && asset.mediaType === 'image/gif' ? 'video' : mediaKind,
  }
}

/** The first previewable file stored in a row whose kind holds files. */
export function selectedPreviewAssetForRows(
  values: Readonly<Record<string, Json>>,
  rows: readonly { readonly widgetType: string; readonly valueKey: string; readonly asVideo?: boolean }[],
  previewRendererFor: WidgetRegistry['previewRendererFor'],
): SelectedPreviewAsset | undefined {
  for (const row of rows) {
    if (widgetValueOf(row) !== 'file') continue
    const selected = previewAssetOf(values[row.valueKey], previewRendererFor, row.asVideo)
    if (selected !== undefined) return selected
  }
  return undefined
}

/** Pictures for a row's own names, in value order; pending previews keep their place. */
export function assetRowThumbnails(value: Json, loader: PreviewLoader, registry: WidgetRegistry, width = Infinity): EditorSummary['thumbnails'] {
  // Even an empty name needs this much room with its picture. Files beyond
  // this bound cannot be visible and must not churn the shared decode cache.
  let remaining = Math.ceil(width / (canvasPaintTokens.widget.valueThumbnail.size + canvasPaintTokens.widget.valueThumbnail.fileNameGap))
  const pictures = (Array.isArray(value) ? value : [value]).map((asset) => {
    const selected = previewAssetOf(asset, registry.previewRendererFor.bind(registry))
    if (selected === undefined || selected.name.trim() === '' || (selected.mediaKind !== 'image' && selected.mediaKind !== 'video')) return undefined
    if (remaining-- <= 0) return null
    const source = loader.inputAssetSource?.(selected.digest, selected.mediaType, selected.mediaKind)
    return source === undefined ? null : loader.resolve(source)?.image ?? null
  })
  return pictures.some((picture) => picture !== undefined) ? pictures : undefined
}

export interface NodePreviewExecutionOutput {
  readonly key: string
  readonly images: readonly ExecutedImage[]
  readonly batch?: ExecutedImageBatch
  readonly refusal?: string
  readonly index: number
  readonly count: number
  readonly mediaKind?: 'image' | 'video' | 'audio' | 'model3d'
  readonly strip?: NodePreviewStrip
  /** A batch of pictures a Preview node can play at a frame rate. */
  readonly playable?: true
}

export interface NodePreviewStrip {
  readonly imageAt: (index: number) => ExecutedImage | undefined
  readonly starts: ReadonlySet<number>
}

export interface NodePreviewSurface {
  readonly preview?: NodePreview
  readonly source?: PreviewSource
  readonly refusal?: string
  readonly executedOutput?: NodePreviewExecutionOutput
  readonly selectedInput?: {
    readonly name: string
    readonly count: number
    readonly preview: NodePreview
  }
  readonly text?: RecordedTextOutput
}

// Largest ring worth animating: the frames array allocates frameCount slots,
// so an absurd frameCount from a buggy backend must not exhaust memory.
// Oversized rings degrade to the ordinary newest-frame still.
const ANIMATION_RING_MAX = 256

// Image containers that can carry a whole animation in one live frame
// (the backend's encoded-animation preview transport ships animated WebP).
const ANIMATED_IMAGE_MIMES: ReadonlySet<string> = new Set(['image/webp', 'image/gif'])
// Cycling rate when the container declares no frame timing.
const ANIMATED_IMAGE_FALLBACK_FPS = 8

/**
 * The one live frame a node's preview surface shows, across the node's
 * latent streams. A stream that is animating (has a live frame ring)
 * wins, non-audio outranking audio; without rings the freshest non-audio
 * still wins, falling back to audio when nothing else previews.
 */
function selectedPreviewFrame(
  streams: Readonly<Record<string, PreviewData>> | undefined,
  rings: Readonly<Record<string, PreviewRing>> | undefined,
): PreviewData | undefined {
  if (streams === undefined) return undefined
  let chosen: PreviewData | undefined
  let chosenRank = -1
  let chosenAt = -1
  for (const [key, frame] of Object.entries(streams)) {
    const audio = key === 'audio'
    const rank = rings?.[key] !== undefined ? (audio ? 2 : 3) : audio ? 0 : 1
    if (rank < chosenRank || (rank === chosenRank && frame.timestamp <= chosenAt)) continue
    chosen = frame
    chosenRank = rank
    chosenAt = frame.timestamp
  }
  return chosen
}

/**
 * The decoded animation for one running node's preview frame ring, or
 * undefined when the node has no usable ring (no ring, no fps, or a
 * single-slot or oversized ring that a plain still serves just as well).
 * Undecoded slots stay undefined; each resolveFrame call kicks the decode.
 */
function ringAnimationFor(
  exec: ExecutionState,
  runtimeId: string,
  loader: PreviewLoader,
): NodePreviewAnimation | undefined {
  const nodeRings = exec.previewRings?.[runtimeId]
  // The ring must belong to the same stream the surface's still came from,
  // so the animation never cycles a different stream over the shown frame.
  const frame = selectedPreviewFrame(exec.previews[runtimeId], nodeRings)
  const ring = frame === undefined ? undefined : nodeRings?.[frame.stream ?? '']
  if (ring === undefined || ring.fps === undefined) return undefined
  if (ring.frameCount < 2 || ring.frameCount > ANIMATION_RING_MAX) return undefined
  if (loader.resolveFrame === undefined) return undefined
  const frames: (CanvasImageSource | undefined)[] = Array.from({ length: ring.frameCount }, () => undefined)
  for (const [slot, frame] of Object.entries(ring.frames)) {
    const index = Number(slot)
    if (!Number.isInteger(index) || index < 0 || index >= ring.frameCount) continue
    const payload = frame.payload
    if (!(payload instanceof Blob) && !(payload instanceof ArrayBuffer)) continue
    frames[index] = loader.resolveFrame(
      `frame:${exec.key}:${runtimeId}:ring:${index}:${framePayloadId(payload)}`,
      payload,
    )
  }
  return { frames, fps: ring.fps }
}

async function fetchRecordedText(
  values: DinksterValuesClient,
  jobId: string,
  targets: readonly { readonly runtimeId: string; readonly outputId: string }[],
  signal?: AbortSignal,
): Promise<string | undefined> {
  const texts = new Set<string>()
  for (const target of targets) {
    const query = { jobId, nodeId: target.runtimeId, outputId: target.outputId }
    const peek = await values.peek(query, signal === undefined ? {} : { signal })
    if (!peek.available) {
      throw Object.assign(new Error(peek.error), {
        negativeCache: [400, 404, 406, 410].includes(peek.status),
      })
    }
    if (typeof peek.descriptor.value === 'string') {
      texts.add(peek.descriptor.value)
    } else {
      const info = peek.renditions.find((entry) => entry.kind === 'text')
      if (info === undefined) return undefined
      const result = await values.rendition(query, info.kind, {
        descriptor: peek.descriptor,
        ...(info.version === undefined ? {} : { rendererVersion: info.version }),
        ...(signal === undefined ? {} : { signal }),
      })
      if (!result.available) {
        throw Object.assign(new Error(result.error), {
          negativeCache: [400, 404, 406, 410].includes(result.status),
        })
      }
      texts.add(new TextDecoder().decode(result.bytes))
    }
    if (texts.size > 1) return undefined
  }
  return texts.size === 1 ? [...texts][0]! : undefined
}

/** Retained runtime ids may belong to different earlier partial runs. */
export interface PreviewExecution extends ExecutionState {
  readonly retainedRuns?: ReadonlyMap<string, ExecutionState>
}

/**
 * Derives the preview surface shared by the graph and App views. Declared
 * text previews use recorded strings; otherwise media wins over automatic
 * text, with source order owned by the loader and peek candidate helpers.
 */
export function deriveNodePreviewSurface(args: {
  readonly nodeId: string
  readonly folded?: boolean
  readonly isSubgraph: boolean
  readonly schema: NodeSchema | undefined
  readonly elaborated?: ElaboratedInterface
  readonly exec: PreviewExecution | undefined
  /** Own and nested runtime occurrences accepted by live/output imagery. */
  readonly runtimeIds: readonly string[]
  /** Own occurrences used by recorded output and producer attribution. */
  readonly runtimeIdsOf: ((nodeId: string, instancePath?: readonly string[]) => readonly string[]) | undefined
  readonly running: boolean
  readonly frozen: boolean
  readonly exactProducer: ((runtimeId: string) => boolean) | undefined
  readonly retainedRuntimeIds?: ReadonlySet<string>
  readonly companionSources: CompanionSourceMap
  readonly values: DinksterValuesClient | undefined
  readonly selectedAsset: SelectedPreviewAsset | undefined
  readonly loader: PreviewLoader
  readonly outputKey: string
  readonly outputIndex?: (key: string) => number
  readonly typeDisplayNames?: TypeDisplayNames | undefined
}): NodePreviewSurface {
  const { exec } = args
  const owner = (id: string) => args.retainedRuntimeIds?.has(id) ? exec?.retainedRuns?.get(id) : exec
  const anyKind = anyKindPreviewOutput(args.schema)
  const recorded = anyKind === undefined || exec === undefined ? undefined
    : (args.runtimeIdsOf?.(args.nodeId) ?? []).flatMap((runtimeId) => {
      const outputId = exec.artifact?.provenance.outputAliases?.[runtimeId]?.[anyKind] ?? anyKind
      const summary = exec.nodes[runtimeId]?.outputs?.[outputId]
      return summary === undefined ? [] : [{ runtimeId, outputId, summary }]
    }).at(-1)
  if (anyKind !== undefined && exec !== undefined) {
    const recordedMeta = recorded === undefined ? undefined
      : (exec.outputs[recorded.runtimeId]?.[recorded.outputId] as { readonly meta?: Readonly<Record<string, unknown>> } | undefined)?.meta
    if (recorded !== undefined && !drawnAsMedia(recorded.summary.typeId, { length: recorded.summary.length, meta: recordedMeta })) {
      const { runtimeId, outputId } = recorded
      const run = owner(runtimeId)
      const { typeId, length, value } = recorded.summary
      const summary = {
        typeId,
        ...(length === undefined ? {} : { length }),
        ...(value === undefined || Array.isArray(value) ? {} : { value: value as string | number | boolean }),
        ...(recordedMeta === undefined ? {} : { meta: recordedMeta }),
      }
      const values = args.values
      const names = args.typeDisplayNames
      // Preview hands its background picture on as "drawn" for kinds drawn on a picture.
      const drawnId = exec.artifact?.provenance.outputAliases?.[runtimeId]?.['drawn'] ?? 'drawn'
      const background = (typeId === 'REGION' || typeId === 'POINTS') && exec.nodes[runtimeId]?.outputs?.[drawnId] !== undefined
        ? { jobId: (run ?? exec).ref.prompt, nodeId: runtimeId, outputId: drawnId } : undefined
      const source: PreviewSource = {
        key: `value:${JSON.stringify([run?.key, runtimeId, outputId])}`,
        runtimeId,
        outputId,
        load: (signal) => values === undefined || run === undefined
          ? Promise.reject(new Error('The value cannot be read here.'))
          : loadValuePreview(values, { jobId: run.ref.prompt, nodeId: runtimeId, outputId }, names, signal, background),
      }
      const inline = valueViewOf(summary, names)
      const decoded = (run === undefined ? undefined : args.loader.resolve(source)) ??
        { kind: 'value' as const, value: inline.content, ...(inline.caption === undefined ? {} : { caption: inline.caption }) }
      const retained = args.retainedRuntimeIds?.has(runtimeId) === true ||
        (!args.frozen && !args.running && args.exactProducer?.(runtimeId) !== true)
      return { preview: retained ? { ...decoded, state: 'cached' as const } : decoded, source }
    }
  }
  const resolveRecordedText = (selectedOutputIds?: readonly string[]): RecordedTextOutput | null => {
    const context = {
      execNodes: exec?.nodes,
      runtimeIdsOf: args.runtimeIdsOf,
      frozen: args.frozen,
      exactProducer: args.exactProducer,
    }
    const inline = recordedTextOutputForNode({ id: args.nodeId, isSubgraph: args.isSubgraph }, context, selectedOutputIds)
    if (inline !== null) return inline
    if (args.running || args.values === undefined || exec === undefined || args.loader.resolveText === undefined) return null
    const pending = recordedTextOutputTargetsForNode({ id: args.nodeId, isSubgraph: args.isSubgraph }, context, selectedOutputIds)
    if (pending === null) return null
    const run = owner(pending.targets[0]!.runtimeId)
    if (!run || pending.targets.some(({ runtimeId }) => owner(runtimeId) !== run)) return null
    const values = args.values
    const jobId = run.ref.prompt
    const key = `text:${JSON.stringify([run.key, pending.targets, run.status === 'running'])}`
    const loaded = args.loader.resolveText(key, (signal) => fetchRecordedText(values, jobId, pending.targets, signal))
    if (loaded === undefined) return null
    return pending.stale ? { text: loaded, stale: true } : { text: loaded }
  }
  const elaborated = args.elaborated ?? (args.schema === undefined ? undefined : elaborateInterface(args.schema, { values: {} }))
  const cachedOnly = deferFoldedMediaOutput(elaborated, args.folded)
  // Reuse the open surface's identity; a separate poster key would require new work.
  const folded = cachedOnly ? false : args.folded
  const outputs = elaborated === undefined ? [] : elabOutputsOf(elaborated)
    .filter((item) => item.kept === undefined && item.wireable !== false).map((item) => item.spec)
  const textOutputs = outputs.filter((output) =>
    output.preview === true && output.type.kind === 'concrete' && output.type.name === 'STRING')
  if (textOutputs.length > 0) {
    const text = resolveRecordedText(
      args.runtimeIds.flatMap((runtimeId) => textOutputs.map((output) =>
        exec?.artifact?.provenance.outputAliases?.[runtimeId]?.[output.id] ?? output.id)),
    )
    // A passthrough output may also be STRING or media; only the declared
    // text output owns this preview, never a media decode or a local formula.
    return text === null ? {} : { text }
  }
  let selectedInput: SelectedPreviewAsset | undefined
  let selectedAsset: SelectedPreviewAsset | undefined
  let representedOutput = false
  let retainedSource = false
  let waitingForOwnVideo = false
  let source: PreviewSource | undefined
  let executedOutput: NodePreviewExecutionOutput | undefined
  let itemSource: ((index: number | undefined) => PreviewSource | undefined) | undefined
  let savingDownload: NodePreview['download']
  if (exec !== undefined) {
    const currentRuntimeIds = args.runtimeIds.filter((runtimeId) => args.retainedRuntimeIds?.has(runtimeId) !== true)
    const retainedRuntimeIds = args.runtimeIds.filter((runtimeId) => args.retainedRuntimeIds?.has(runtimeId) === true)
    const currentImages = args.loader.inventoryFor?.(exec, currentRuntimeIds) ?? []
    source = args.loader.sourceFor(exec, currentRuntimeIds, args.running, args.outputIndex?.(args.outputKey))
    if (source?.output !== undefined) {
      executedOutput = {
        key: args.outputKey,
        images: currentImages,
        index: source.output.index,
        count: source.output.count,
        ...(source.mediaKind === undefined ? {} : { mediaKind: source.mediaKind }),
      }
    }
    if (source === undefined && retainedRuntimeIds.length > 0) {
      const retainedKey = `${args.outputKey}\u0000retained`
      const retainedImages = args.loader.inventoryFor?.(exec, retainedRuntimeIds) ?? []
      source = args.loader.sourceFor(exec, retainedRuntimeIds, false, args.outputIndex?.(retainedKey))
      if (source?.output !== undefined) {
        executedOutput = {
          key: retainedKey,
          images: retainedImages,
          index: source.output.index,
          count: source.output.count,
          ...(source.mediaKind === undefined ? {} : { mediaKind: source.mediaKind }),
        }
      }
      retainedSource = source !== undefined
    }
    // Finished native outputs outrank late frames just like recorded assets.
    // Retained frames belong to an older job, not this execution's value API.
    if (args.values !== undefined && (source === undefined || (!args.running && !retainedSource && source.key.startsWith('frame:')))) {
      const outputOrder = outputs.map((item) => item.id)
      const aliases = exec.artifact?.provenance.outputAliases
      // A missing node event can mean the consumer is still waiting. Only
      // explicit previews may borrow inputs before a successful run ends.
      const showProducer = outputs.some((output) => output.preview === true ||
        (exec.status === 'completed' && mediaKindOfType(output.type) !== undefined))
      const recorded = peekCandidatesFor({
        sources: showProducer ? args.companionSources : undefined,
        execNodes: exec.nodes,
        execOutputs: exec.outputs,
        nodeId: args.nodeId,
        runtimeIdsOf: args.runtimeIdsOf,
        outputOrder,
        ...(aliases === undefined ? {} : { outputAliases: aliases }),
      })
      const images = recorded.filter((candidate) => {
        const descriptor = exec.nodes[candidate.node]?.outputs?.[candidate.output] ?? exec.outputs[candidate.node]?.[candidate.output]
        const typeId = typeof descriptor === 'object' && descriptor !== null
          ? (descriptor as { typeId?: unknown }).typeId
          : undefined
        if (typeof typeId !== 'string') return false
        let base = typeId
        for (let inner = parseListTypeId(base); inner !== undefined; inner = parseListTypeId(base)) base = inner
        return /(?:^|\.)(?:image|mask|video|audio)$/i.test(base)
      })
      const ownIds = args.runtimeIdsOf?.(args.nodeId) ?? []
      const declared = declaredPreviewCandidates(args.schema, ownIds, elaborated).map((candidate) => ({
        ...candidate,
        output: aliases?.[candidate.node]?.[candidate.output] ?? candidate.output,
        ...(candidate.model3d === undefined ? {} : { model3d: {
          ...(candidate.model3d.cameraOutput === undefined ? {} : { cameraOutput: aliases?.[candidate.node]?.[candidate.model3d.cameraOutput] ?? candidate.model3d.cameraOutput }),
          ...(candidate.model3d.modelsOutput === undefined ? {} : { modelsOutput: aliases?.[candidate.node]?.[candidate.model3d.modelsOutput] ?? candidate.model3d.modelsOutput }),
        } }),
      })).filter((candidate) =>
        exec.nodes[candidate.node]?.outputs?.[candidate.output] !== undefined ||
        exec.outputs[candidate.node]?.[candidate.output] !== undefined)
      const candidates = [...declared, ...images.filter((image) =>
        !declared.some((candidate) => candidate.node === image.node && candidate.output === image.output))]
      const run = candidates.some(candidate => owner(candidate.node) === exec) ? exec
        : candidates.length === 0 ? undefined : owner(candidates[0]!.node)
      if (run !== undefined) {
        const values = args.values
        const owned = candidates.filter(candidate => owner(candidate.node) === run)
        itemSource = (index) => args.loader.peekSource(values, run, owned, args.nodeId, index, folded)
        const peek = itemSource(args.outputIndex?.(args.outputKey))
        source = peek ?? source
        const first = owned[0]
        waitingForOwnVideo = peek?.mediaKind === 'video' && run === exec && first !== undefined &&
          ownIds.includes(first.node) && args.selectedAsset?.mediaKind === 'video' && !args.isSubgraph &&
          !args.frozen && !args.folded && !args.running && !exec.restored && args.exactProducer?.(first.node) === true &&
          (args.selectedAsset.outputId === undefined || args.selectedAsset.outputId === first.output)
      }
    }
  }
  const selected = args.selectedAsset
  if (selected !== undefined && source?.runtimeId !== undefined && !args.frozen &&
      exec?.status !== 'queued' && exec?.status !== 'running' && args.exactProducer?.(source.runtimeId) === false) {
    source = undefined
    executedOutput = undefined
  }
  const representedOutputId = selected?.outputId
  const unavailableVideo = selected?.mediaKind === 'video' &&
    !args.frozen && !args.running && source !== undefined && args.loader.unavailable?.(source) === true
  if (selected !== undefined && (source === undefined || (representedOutputId !== undefined && retainedSource) || unavailableVideo)) {
    const inputSource = args.loader.inputAssetSource?.(selected.digest, selected.mediaType, selected.mediaKind, selected.edits, selected.rendition, folded)
    if (inputSource !== undefined) {
      selectedAsset = selected
      if (representedOutputId === undefined) {
        source = inputSource
        selectedInput = selected
      } else {
        source = { ...inputSource, outputId: representedOutputId }
        representedOutput = true
        executedOutput = undefined
      }
    }
  }
  if (source === undefined) {
    const text = resolveRecordedText()
    if (text !== null) return { text }
    return cachedOnly ? { preview: { statusCaption: '' } } : {}
  }
  const decoded = args.loader.resolve(source.thumbnailAt ? { ...source, cancellationKey: args.outputKey } : source, args.nodeId, cachedOnly)
  // Deferral is not a missing-picture warning; the folded row offers expansion.
  if (cachedOnly && !decoded?.image) return { preview: { statusCaption: '' } }
  // Keep requesting the result above. Only the current selection, including
  // edits and access scope, can bridge the wait; it is never an executed value.
  if (waitingForOwnVideo && selected && !selectedAsset && !decoded && !args.loader.unavailable?.(source) && source.current?.() !== false) {
    const input = args.loader.inputAssetSource?.(selected.digest, selected.mediaType, selected.mediaKind, selected.edits, selected.rendition, args.folded)
    const player = input && args.loader.keepDecoded?.(input, source)
    if (input && player?.kind === 'video' && player.src && player.status === undefined) {
      return { source: input, preview: { ...player, count: selected.count, state: 'estimate' } }
    }
  }
  const batch = source.imageBatch
  const refusal = source.refusal
  const batchDescriptor = batch?.imageAt(Math.max(0, Math.min(args.outputIndex?.(args.outputKey) ?? 0, batch.count - 1))).descriptor
  const batchShape = batchDescriptor?.typeId === 'POINTS'
    ? [batch!.count, batchDescriptor.meta!['height'] as number, batchDescriptor.meta!['width'] as number]
    : batchDescriptor?.meta?.['shape'] as readonly number[] | undefined
  if (refusal !== undefined) executedOutput = { key: args.outputKey, images: [], count: 1, index: 0, mediaKind: 'image', refusal }
  if (batch !== undefined) {
    executedOutput = {
      key: args.outputKey, images: executedOutput?.images ?? [], batch, count: batch.count,
      index: Math.max(0, Math.min(args.outputIndex?.(args.outputKey) ?? 0, batch.count - 1)), mediaKind: 'image',
    }
  } else if (executedOutput === undefined && source.listCount !== undefined) {
    executedOutput = {
      key: args.outputKey, images: [], count: source.listCount,
      index: Math.max(0, Math.min(args.outputIndex?.(args.outputKey) ?? 0, source.listCount - 1)), mediaKind: 'image',
    }
  }
  const listPage = batch === undefined && source.listCount !== undefined ? { count: source.listCount, index: executedOutput!.index } : undefined
  // Only mounted tiles ask for a rendition. A batch can be much larger than the viewport.
  const listStarts = batch !== undefined ? batch.listStarts : source.listCount !== undefined ? source.listStarts ?? [] : undefined
  if (executedOutput !== undefined && executedOutput.count > 1 && (executedOutput.mediaKind ?? 'image') === 'image') {
    const images = executedOutput.images
    const thumbnailAt = source.thumbnailAt
    const strip: NodePreviewStrip = {
      starts: new Set(listStarts),
      imageAt: batch?.imageAt ?? ((index) => {
        if (thumbnailAt) return thumbnailAt(index)
        if (images.length) return images[index]
        const item = itemSource?.(index)
        if (!item) return undefined
        const tile = args.loader.resolve({ ...item, cancellationKey: item.key })
        return tile?.src === undefined ? undefined : {
          key: item.key, url: tile.src, kind: 'rendition', runtimeId: item.runtimeId ?? args.nodeId,
          outputId: item.outputId ?? '', descriptorIndex: index, mediaType: 'image/png',
        }
      }),
    }
    executedOutput = { ...executedOutput, strip }
  }
  if (executedOutput !== undefined && batch !== undefined && batch.listStarts === undefined && executedOutput.count > 1 &&
      anyKind !== undefined) {
    executedOutput = { ...executedOutput, playable: true }
  }
  // Its caption names the list; a list of lists names its shape when decoded.
  const listFacts = listStarts !== undefined && executedOutput?.strip !== undefined && recorded !== undefined
    ? (batch?.nesting === undefined ? undefined : nestedListFacts(batch.nesting)) ??
      valueViewOf({ typeId: recorded.summary.typeId, length: executedOutput.count }, args.typeDisplayNames).caption
    : undefined
  const shown = decoded !== undefined && listFacts !== undefined && decoded.caption === undefined && decoded.width !== undefined && decoded.height !== undefined
    ? { ...decoded, caption: `${listFacts}, ${formatMediaDimensions(decoded.width, decoded.height)}` }
    : decoded
  const base = shown !== undefined
    ? selectedAsset !== undefined
      ? { ...shown, count: selectedAsset.count, ...(shown.src && { file: selectedAsset }) }
      : source.output !== undefined
        ? { ...shown, count: source.output.count, index: source.output.index }
        : batch !== undefined ? { ...shown, count: batch.count, index: executedOutput!.index }
          : listPage !== undefined ? { ...shown, ...listPage } : shown
    : {
        status: args.loader.unavailable?.(source) === true ? 'unavailable' as const : 'loading' as const,
        ...(source.typeId === undefined ? {} : { typeId: source.typeId }),
        ...(source.mediaKind === undefined ? {} : { kind: source.mediaKind }),
        ...(source.output === undefined ? {} : { count: source.output.count, index: source.output.index }),
        ...(selectedAsset === undefined ? {} : { count: selectedAsset.count }),
        ...(batch === undefined || batchShape === undefined ? {} : { count: batch.count, index: executedOutput!.index, width: batchShape[2]!, height: batchShape[1]! }),
        ...(listPage ?? {}),
      }
  // A live frame that belongs to a ring animates: the canvas cycles the
  // ring's decoded slots at fps while its running-node frame loop runs.
  const animation =
    !cachedOnly && args.running && exec !== undefined && source.runtimeId !== undefined && source.key.startsWith('frame:')
      ? ringAnimationFor(exec, source.runtimeId, args.loader)
      : undefined
  const animatedPreview = animation === undefined ? base : { ...base, animation }
  if (selectedAsset && !selectedAsset.edits?.length && decoded?.src &&
      (selectedAsset.mediaKind === 'image' || selectedAsset.mediaKind === 'video')) {
    const original = selectedAsset.mediaType === 'image/gif' ? source.inputAsset?.url : undefined
    savingDownload = { src: original ?? decoded.src, name: selectedAsset.name, mediaType: selectedAsset.mediaType, digest: selectedAsset.digest, authority: source.inputAsset?.authority }
  } else if (selectedAsset?.edits?.length && decoded?.src && decoded.download) {
    savingDownload = { ...decoded.download, name: selectedAsset.name, digest: selectedAsset.digest, authority: source.inputAsset?.authority }
  }
  const downloadedPreview = savingDownload === undefined ? animatedPreview : { ...animatedPreview, download: savingDownload }
  const preview = representedOutput || (selectedAsset?.edits?.length ?? 0) > 0
    ? { ...downloadedPreview, state: 'estimate' as const }
    : downloadedPreview
  const retainedPreview = source.runtimeId !== undefined && (
    args.retainedRuntimeIds?.has(source.runtimeId) === true ||
    (!args.frozen && !args.running && (exec?.restored || args.exactProducer?.(source.runtimeId) !== true))
  )
    ? { ...preview, state: 'cached' as const }
    : preview
  return {
    preview: retainedPreview,
    source,
    ...(refusal === undefined ? {} : { refusal }),
    ...(executedOutput === undefined ? {} : { executedOutput }),
    ...(selectedInput?.mediaKind === 'image'
      ? { selectedInput: { name: selectedInput.name, count: selectedInput.count, preview: retainedPreview } }
      : {}),
  }
}

export function createPreviewLoader(deps: {
  /** /api/assets/{digest} URL routed through the execution's OWN backend. */
  assetUrlForExecution: (ref: ExecutionState['ref'], digest: string) => string
  executionConnection?: (ref: ExecutionState['ref']) => DinksterConnection | undefined
  /** Current editable tab's native asset URL; undefined on non-native tabs. */
  assetUrlForInput: (digest: string) => string | undefined
  inputVideoTransport?: (digest: string) => DinksterConnection['assetTransport']
  inputImage?: (digest: string) => { scope: string; authority?: AbortSignal; load(signal?: AbortSignal): Promise<Blob>; thumbnail?(signal: AbortSignal): Promise<Blob> } | undefined
  /** Check local video presence before loading bytes; without a check, video inputs stay unavailable. */
  inputVideoAvailable?: (digest: string, signal?: AbortSignal) => Promise<boolean>
  fileFacts?: (digest: string, ref?: ExecutionState['ref'], mode?: FileFactsMode) => Promise<ReturnType<NonNullable<ElaborateOptions['fileFacts']>>>
  readFile3dAsset?: (execution: ExecutionState['ref'], asset: Readonly<Record<string, Json>>, signal?: AbortSignal) => Promise<ArrayBuffer | undefined>
  /** A finished async decode: re-assemble the preview map. */
  onDecoded: (morePending?: boolean) => void
  /** Revisit a cold result when its node comes into view. */
  deferPeek?: (nodeId: string) => boolean
  /** Browser metadata validation lets corrupt AV fall through to the next candidate; the loop's shared deadline bounds the whole sequence. */
  validateMediaRendition?: (result: { readonly bytes: ArrayBuffer; readonly mime: string }, deadline?: number) => Promise<boolean>
  /** Injectable GLB poster render; the default lazy-loads three.js. Tests inject a fake (no WebGL in jsdom). */
  renderModel3dPoster?: (src: string, mime?: string, options?: Model3dLoadOptions) => Promise<{ readonly image: CanvasImageSource; readonly width: number; readonly height: number }>
  /** Injectable fetch for recorded outputs, which become owned blob URLs so downloads work across origins. */
  fetchRecordedOutput?: (url: string, options?: RequestInit) => Promise<Response>
}): PreviewLoader & {
  retryAvailableInputs(check: (digests: readonly string[], signal: AbortSignal) => Promise<readonly string[]>, signal: AbortSignal): Promise<void>
  dispose(): void
} {
  const cache = new Map<string, NodePreview>()
  const retryableFailures = new Map<string, NodePreview>()
  const pending = new Map<string, symbol>()
  const textCache = new Map<string, string>()
  const textMisses = new Set<string>()
  const textPending = new Map<string, { readonly claim: symbol; readonly controller: AbortController }>()
  const peekMisses = new Set<string>()
  const imageMisses = new Set<string>()
  const imageBatches = new Map<string, ExecutedImageBatch>()
  const listShapes = new Map<string, { readonly count: number; readonly starts?: readonly number[] }>()
  const imageRefusals = new Map<string, AppFailure>()
  const peekTypes = new Map<string, string>()
  const peekAttribution = new WeakMap<NodePreview, { readonly runtimeId: string; readonly outputId: string; readonly playbackKey?: string }>()
  const requests = new Map<string, { readonly key: string; readonly controller: AbortController }>()
  const previewResources = new WeakMap<NodePreview, () => void>()
  const failedInputs = new Map<string, {
    readonly asset: NonNullable<PreviewSource['inputAsset']>
    readonly key: string
    readonly failureKey: string
    available?: boolean
  }>()
  let availabilityRead: AbortController | undefined
  let availabilityRequested = false
  let availabilityEpoch = 0
  let availabilityContext: {
    readonly check: (digests: readonly string[], signal: AbortSignal) => Promise<readonly string[]>
    readonly signal: AbortSignal
  } | undefined
  let disposed = false

  const currentInput = (asset: NonNullable<PreviewSource['inputAsset']>) => deps.assetUrlForInput(asset.digest) === asset.url &&
    (asset.scope === undefined || deps.inputImage?.(asset.digest)?.scope === asset.scope)
  const current = (source: PreviewSource) => !disposed && (source.inputAsset === undefined || currentInput(source.inputAsset)) &&
    source.current?.() !== false

  const executionScope = (ref: ExecutionState['ref'], digests: readonly string[]) => {
    const owner = deps.executionConnection?.(ref)
    const principal = owner && mediaOwner(owner)
    const views = owner ? digests.map(digest => assetView(owner, digest)) : []
    const authority = views.length ? AbortSignal.any(views.map(view => view?.signal ?? AbortSignal.abort())) : owner?.assetAuthority.principalSignal
    const scope = owner ? `:${principal}:${views.map(view => view?.key).join(':')}` : ''
    const current = () => !disposed && !authority?.aborted && (!deps.executionConnection || (owner !== undefined &&
      deps.executionConnection(ref) === owner && mediaOwner(owner) === principal))
    const download = async (digest: string, type: string, signal: AbortSignal) => {
      if (!current()) throw new DOMException('Obsolete download', 'AbortError')
      const blob = await recordedAssetBytes(ref, digest, signal)
      if (!current()) throw new DOMException('Obsolete download', 'AbortError')
      return new Blob([blob], { type })
    }
    return { owner, scope, current, download, authority }
  }

  const rememberFailedInput = (source: PreviewSource, retryable = false): void => {
    if (source.inputAsset === undefined) return
    const key = JSON.stringify([source.key, source.inputAsset.url])
    const previous = failedInputs.get(key)
    if (previous !== undefined) {
      if (retryable) delete previous.available
      return
    }
    if (failedInputs.size >= IMAGE_MISS_MAX) failedInputs.delete(failedInputs.keys().next().value!)
    // Do not retain the load closure and its tab for a later availability scan.
    failedInputs.set(key, { asset: source.inputAsset, key: source.key, failureKey: source.failureKey ?? source.key })
  }

  const readInputBytes = async (url: string, signal?: AbortSignal): Promise<Blob> => {
    const failedTransport = (cause: unknown): never => {
      throw Object.assign(new Error('Input asset transport failed', { cause }), { retryable: true })
    }
    const response = await fetchMediaResponse(url, { signal, fetchFn: deps.fetchRecordedOutput }).catch(failedTransport)
    if (!response.ok) throw Object.assign(new Error(`Input asset request failed (${response.status})`), {
      retryable: response.status >= 500 || response.status === 408 || response.status === 429,
    })
    return response.blob().catch(failedTransport)
  }

  const release = (preview: NodePreview): void => {
    previewResources.get(preview)?.()
    // A Set dedupes the still against animation frame 0 (the same bitmap);
    // closing twice is an error in some engines.
    const resources = new Set([preview.image, ...(preview.animation?.frames ?? [])])
    for (const resource of resources) {
      if (typeof ImageBitmap !== 'undefined' && resource instanceof ImageBitmap) resource.close()
    }
    if (preview.sourceLease) preview.sourceLease.release()
    else if (preview.src !== undefined) URL.revokeObjectURL(preview.src)
  }

  const weightOf = (preview: NodePreview): number => {
    // A playback URL describes the source resolution but retains no decoded frame.
    if (preview.kind === 'video' && !preview.image && !preview.animation) return 1
    const pixels = preview.image && ('naturalWidth' in preview.image || typeof ImageBitmap !== 'undefined' && preview.image instanceof ImageBitmap)
      ? imageDimensions(preview.image) : preview
    return (1 + (preview.animation?.frames.length ?? 0)) * Math.max(1, Math.ceil((pixels.width ?? 1) * (pixels.height ?? 1) / (256 * 1024)))
  }
  let cacheWeight = 0

  // Each synchronous overlay pass visits the requested sources, often twice.
  // Remember keys, not load closures or tabs. A completion can cause another
  // pass, but is not itself a reason to retry a picture that did not fit.
  const demand = new Set<string>()
  const deferred = new Set<string>()
  let prioritizeVisible = false
  let collecting = false
  const requestPicture = (key: string): boolean => {
    if (!collecting) {
      collecting = true
      demand.clear()
      queueMicrotask(() => {
        collecting = false
        if (disposed || !deferred.size) return
        for (const id of deferred) if (!demand.has(id)) deferred.delete(id)
        if (deferred.size && [...cache.keys()].some(id => !demand.has(id))) {
          deferred.clear()
          deps.onDecoded()
        }
      })
    }
    demand.add(key)
    return !deferred.has(key)
  }

  const subscriptions = new Map<string, () => void>()
  const evict = (key: string): void => {
    subscriptions.get(key)?.()
    subscriptions.delete(key)
    const old = cache.get(key)
    if (old === undefined) return
    cache.delete(key)
    cacheWeight -= weightOf(old)
    release(old)
  }

  // At overview zoom the visible pictures alone can exceed the bitmap budget.
  // Keep a one-unit canvas copy and the original PNG for opening and saving.
  const compactPicture = (): boolean => {
    if (typeof OffscreenCanvas === 'undefined' || typeof ImageBitmap === 'undefined') return false
    for (const [key, preview] of cache) {
      const { image, download } = preview
      const attribution = peekAttribution.get(preview)
      if (!attribution || preview.kind === 'video' || preview.mime !== 'image/png' || !download || download.src !== preview.src ||
          !(image instanceof ImageBitmap) || weightOf(preview) <= 1) continue
      const scale = 512 / Math.max(image.width, image.height)
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)))
      const context = canvas.getContext('2d')
      if (!context) return false
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const compact = { ...preview, image: canvas.transferToImageBitmap(), download: { ...download, mediaType: preview.mime } }
      peekAttribution.set(compact, attribution)
      cache.set(key, compact)
      cacheWeight -= weightOf(preview) - weightOf(compact)
      image.close()
      return true
    }
    return false
  }

  const put = (key: string, preview: NodePreview): void => {
    evict(key)
    cache.set(key, preview)
    cacheWeight += weightOf(preview)
    while ((cache.size > PREVIEW_CACHE_MAX || cacheWeight > PREVIEW_CACHE_WEIGHT_MAX) && cache.size > 1) {
      prioritizeVisible = true
      const cold = [...cache.keys()].find(id => !demand.has(id))
      if (cold !== undefined) evict(cold)
      else if (cache.size > PREVIEW_CACHE_MAX || !compactPicture()) {
        deferred.add(key)
        evict(key)
        break
      }
    }
  }

  const decodeUrl = (url: string): Promise<NodePreview> => {
    const img = new Image()
    img.src = url
    return img.decode().then(() => ({ image: img, width: img.naturalWidth, height: img.naturalHeight }))
  }

  const decodeFrame = (payload: Blob | ArrayBuffer): Promise<NodePreview> =>
    createImageBitmap(payload instanceof Blob ? payload : new Blob([payload])).then((bitmap) => ({
      image: bitmap,
      width: bitmap.width,
      height: bitmap.height,
    }))

  // An animated image container (saved or live) decodes
  // every frame through WebCodecs so the canvas can cycle them; a missing
  // ImageDecoder, a single-frame container, or any decode failure degrades
  // to the ordinary first-frame still.
  const decodeAnimatedImage = async (payload: Blob | ArrayBuffer, mime: string): Promise<NodePreview> => {
    let decoder: ImageDecoder | undefined
    const frames: ImageBitmap[] = []
    try {
      if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported(mime))) {
        return await decodeFrame(payload)
      }
      const data = payload instanceof Blob ? await payload.arrayBuffer() : payload
      decoder = new ImageDecoder({ data, type: mime })
      await decoder.tracks.ready
      const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 1
      if (frameCount < 2 || frameCount > ANIMATION_RING_MAX) return await decodeFrame(payload)
      let totalUs = 0
      for (let index = 0; index < frameCount; index++) {
        const { image } = await decoder.decode({ frameIndex: index })
        totalUs += image.duration ?? 0
        try {
          if (index === 0 && image.displayWidth * image.displayHeight * frameCount > PREVIEW_CACHE_WEIGHT_MAX * 256 * 1024)
            return await decodeFrame(payload)
          frames.push(await createImageBitmap(image))
        }
        finally {
          image.close()
        }
      }
      const first = frames[0]!
      return {
        image: first,
        width: first.width,
        height: first.height,
        animation: {
          frames,
          // Uniform cycling over the container's total duration; a container
          // without timing falls back to a slow default rather than a blur.
          fps: totalUs > 0 ? frames.length / (totalUs / 1_000_000) : ANIMATED_IMAGE_FALLBACK_FPS,
        },
      }
    }
    catch {
      for (const frame of frames) frame.close()
      return decodeFrame(payload)
    }
    finally {
      decoder?.close()
    }
  }

  // Latest animated-frame key per execution+node. A stream of encoded
  // animations gets a unique key per frame; when a newer frame's decode has
  // started, an older frame's completion is released and dropped instead of
  // entering the cache.
  const animatedLatest = new Map<string, string>()

  const decodeLatestAnimatedImage = async (f: {
    key: string
    scope: string
    payload: Blob | ArrayBuffer
    channel: string
  }): Promise<NodePreview> => {
    animatedLatest.set(f.scope, f.key)
    try {
      const decoded = await decodeAnimatedImage(f.payload, f.channel)
      if (animatedLatest.get(f.scope) !== f.key) {
        release(decoded)
        throw Object.assign(new Error('superseded animated frame'), { transient: true })
      }
      return decoded
    }
    finally {
      // Drop the settled scope entry so a long-lived loader does not
      // accumulate one per animated execution/node pair.
      if (animatedLatest.get(f.scope) === f.key) animatedLatest.delete(f.scope)
    }
  }

  // An encoded live animation plays natively: a video/* frame through the
  // host's DOM media path (the cache revokes the object URL when the entry
  // ages out), an animatable image/* container through WebCodecs frame
  // cycling. Everything else decodes as a bitmap still.
  const liveFrameSource = (f: {
    key: string
    scope: string
    runtimeId: string
    payload: Blob | ArrayBuffer
    channel: string
  }): PreviewSource =>
    f.channel.startsWith('video/')
      ? {
          key: f.key,
          runtimeId: f.runtimeId,
          mediaKind: 'video',
          load: () =>
            Promise.resolve({
              kind: 'video' as const,
              mime: f.channel,
              src: URL.createObjectURL(
                f.payload instanceof Blob ? f.payload : new Blob([f.payload], { type: f.channel }),
              ),
            }),
        }
      : ANIMATED_IMAGE_MIMES.has(f.channel)
        ? { key: f.key, runtimeId: f.runtimeId, load: () => decodeLatestAnimatedImage(f) }
        : { key: f.key, runtimeId: f.runtimeId, load: () => decodeFrame(f.payload) }

  // A model3d preview carries BOTH a poster still (painted in-canvas) and
  // its GLB src (mounted as an orbit viewport on demand). A poster failure
  // (no WebGL, undecodable scene) degrades to a failed-status preview; the
  // src stays usable by the overlay.
  const model3dPreview = async (src: string, mime: string, options?: Model3dLoadOptions): Promise<NodePreview> => {
    const model3d = options === undefined ? {} : { model3d: options }
    try {
      const render = deps.renderModel3dPoster ?? (await import('./model3d-viewer.js')).renderModel3dPoster
      const poster = options === undefined ? await render(src, mime) : await render(src, mime, options)
      return { kind: 'model3d', mime, src, ...model3d, image: poster.image, width: poster.width, height: poster.height }
    } catch {
      return { kind: 'model3d', mime, src, ...model3d, status: 'failed' }
    }
  }

  const recordedAssetBytes = async (ref: ExecutionState['ref'], digest: string, signal?: AbortSignal): Promise<Blob> => {
    if (deps.executionConnection) {
      const owner = deps.executionConnection(ref)
      const blob = owner && await assetView(owner, digest)?.blob(signal)
      if (!blob) throw new Error('Recorded output unavailable')
      return blob
    }
    const response = await fetchMediaResponse(deps.assetUrlForExecution(ref, digest), { signal, fetchFn: deps.fetchRecordedOutput })
    if (!response.ok) throw new Error(`Recorded output request failed (${response.status})`)
    return response.blob()
  }

  const recordedOutputPreview = async (
    ref: ExecutionState['ref'],
    digest: string,
    name: string,
    mime: string,
    kind: 'image' | 'video' | 'audio' | 'model3d',
    signal?: AbortSignal,
  ): Promise<NodePreview> => {
    if (mime === 'image/gif') {
      const owner = deps.executionConnection?.(ref)
      const view = owner && assetView(owner, digest)
      const url = view?.url ?? deps.assetUrlForExecution(ref, digest)
      const preview = await originalVideoPreview(url, mime, await deps.fileFacts?.(digest, ref),
        view?.transport ?? deps.fetchRecordedOutput, signal)
      return { ...preview, download: { src: url, name, digest,
        load: (reader: AbortSignal) => recordedAssetBytes(ref, digest, reader) } }
    }
    const blob = new Blob([await recordedAssetBytes(ref, digest, signal)], { type: mime })
    const src = URL.createObjectURL(blob)
    const download = { src, name }
    try {
      if (kind === 'image') {
        const picture = (ANIMATED_IMAGE_MIMES.has(mime) || mime === 'image/avif') && typeof ImageDecoder !== 'undefined'
          ? await decodeAnimatedImage(blob, mime) : await decodeUrl(src)
        return { ...picture, src, download: { ...download, digest } }
      }
      if (kind === 'model3d') return { ...await model3dPreview(src, mime), download }
      return { kind, mime, src, download }
    } catch (error) {
      URL.revokeObjectURL(src)
      throw error
    }
  }

  const decodeRendition = async (result: Awaited<ReturnType<typeof fetchPeekRendition>>, original?: ExecutedImage): Promise<NodePreview> => {
    if (result.playback) return { kind: 'video', mime: result.mime, src: result.playback.src }
    const blob = new Blob([result.bytes], { type: result.mime })
    const src = URL.createObjectURL(blob)
    const download = {
      src, name: downloadNameForRendition(result.output, result.mime),
      ...(original && { src: original.url, mediaType: 'image/png', load: async (signal: AbortSignal) => {
        const full = await original.load!(signal)
        if (!full.available) throw new Error(full.error)
        return new Blob([full.bytes], { type: full.mime })
      } }),
      ...(result.previewOnly === true ? { previewOnly: true as const } : {}),
    }
    const metadata = {
      ...(result.video === undefined && result.count !== undefined ? { count: result.count } : {}),
      ...(result.colorTransform !== undefined ? { colorTransform: result.colorTransform } : {}),
    }
    if (result.mime.startsWith('image/')) {
      try {
        const decoded = await decodeFrame(blob)
        const shape = result.nesting === undefined ? undefined : nestedListFacts(result.nesting)
        const source = original?.descriptor?.meta?.['shape'] as number[] | undefined
        const dimensions = source ? mediaDimensions({ width: source[2]!, height: source[1]! })
          : original || result.video ? undefined : mediaDimensions(decoded)
        return { image: decoded.image!, ...dimensions, mime: result.mime, src, download, ...metadata,
          ...(shape === undefined || !dimensions ? {} : { caption: `${shape}, ${formatMediaDimensions(dimensions.width, dimensions.height)}` }) }
      } catch (error) {
        URL.revokeObjectURL(src)
        throw error
      }
    }
    if (isModel3dMime(result.mime)) {
      const preview = await model3dPreview(src, result.mime)
      return { ...preview, download, ...metadata }
    }
    const kind = result.mime.startsWith('video/') ? 'video' : result.mime === 'audio/wav' ? 'audio' : undefined
    if (kind === undefined) {
      URL.revokeObjectURL(src)
      throw Object.assign(new Error(`unsupported preview MIME ${result.mime}`), { transient: false })
    }
    return {
      kind,
      mime: result.mime,
      src,
      download,
      ...metadata,
    }
  }

  const inventoryFor = (exec: ExecutionState, runtimeIds: readonly string[]): readonly ExecutedImage[] => {
    const owner = deps.executionConnection?.(exec.ref)
    const images = executedImageInventory(exec, {
      runtimeIds,
      assetUrlForExecution: deps.assetUrlForExecution,
    })
    if (!owner) return images
    return images.flatMap(image => {
      if (!image.digest) return [image]
      const asset = assetView(owner, image.digest)
      return asset ? [{ ...image, asset, key: `${image.key}:${asset.key}` }] : []
    })
  }

  return {
    inventoryFor,

    sourceFor(exec, runtimeIds, running, outputIndex = 0) {
      const idSet = new Set(runtimeIds)
      const matches = (runtimeId: string) => idSet.has(runtimeId)

      let frame: { key: string; scope: string; runtimeId: string; payload: Blob | ArrayBuffer; channel: string } | undefined
      let frameAt = -1
      for (const [runtimeId, streams] of Object.entries(exec.previews)) {
        if (!matches(runtimeId)) continue
        const p = selectedPreviewFrame(streams, exec.previewRings?.[runtimeId])
        if (p === undefined || p.timestamp <= frameAt) continue
        if (!(p.payload instanceof Blob) && !(p.payload instanceof ArrayBuffer)) continue
        frameAt = p.timestamp
        // Clock timestamps are not sequence ids. The store installs a new
        // Blob/ArrayBuffer object for each replacement frame.
        frame = {
          key: `frame:${exec.key}:${runtimeId}:${p.timestamp}:${framePayloadId(p.payload)}`,
          scope: `${exec.key}:${runtimeId}`,
          runtimeId,
          payload: p.payload,
          channel: p.channel,
        }
      }

      const inventory = inventoryFor(exec, runtimeIds)
      const selectedIndex = Math.max(0, Math.min(Math.trunc(outputIndex), Math.max(0, inventory.length - 1)))
      const selected = inventory[selectedIndex]
      const imageName = selected === undefined
        ? undefined
        : safeDownloadName(selected.name ?? '', `${selected.outputId}.png`)
      const image = selected === undefined || imageName === undefined
        ? undefined
        : {
            key: recordedMediaKey(selected.digest as string, selected.mediaType, selected.url),
            runtimeId: selected.runtimeId,
            url: selected.url,
            name: imageName,
            mediaType: selected.mediaType,
            output: { index: selectedIndex, count: inventory.length },
            outputId: selected.outputId,
          }
      const artifacts = exec.artifacts.filter((artifact) => {
        if (!matches(artifact.nodeId)) return false
        return artifact.mediaType.startsWith('video/') || artifact.preview?.mediaType.startsWith('image/') === true ||
          artifact.mediaType.startsWith('image/') || artifact.mediaType.startsWith('audio/') || isModel3dMime(artifact.mediaType)
      })
      const artifactIndex = Math.max(0, Math.min(Math.trunc(outputIndex), Math.max(0, artifacts.length - 1)))
      const artifact = artifacts[artifactIndex]
      const associatedPreview = artifact?.preview?.mediaType.startsWith('image/') === true &&
        (artifact.size > SAVED_IMAGE_INLINE_LIMIT || !/^image\/(png|jpeg|webp|gif|avif)$/.test(artifact.mediaType))
        ? artifact.preview : undefined
      const artifactKind = artifact?.mediaType.startsWith('video/') === true
        ? 'video'
        : associatedPreview !== undefined || artifact?.mediaType.startsWith('image/') === true
        ? 'image'
        : artifact?.mediaType.startsWith('audio/') === true
          ? 'audio'
          : artifact !== undefined && isModel3dMime(artifact.mediaType)
            ? 'model3d'
            : undefined
      let artifactSource: PreviewSource | undefined
      const audioHasValue = artifactKind === 'audio' && artifact !== undefined &&
        Object.values({ ...exec.outputs[artifact.nodeId], ...exec.nodes?.[artifact.nodeId]?.outputs }).some((value) =>
          typeof value === 'object' && value !== null && 'typeId' in value &&
          typeof value.typeId === 'string' && /(?:^|\.)audio$/i.test(value.typeId))
      if (artifact !== undefined && artifactKind !== undefined && !audioHasValue) {
        const recorded = executionScope(exec.ref, associatedPreview ? [artifact.digest, associatedPreview.digest] : [artifact.digest])
        const { owner, scope } = recorded
        const artifactUrl = deps.assetUrlForExecution(exec.ref, artifact.digest)
        const downloadName = safeDownloadName(
          artifact.name,
          downloadNameForRendition(artifact.nodeId, artifact.mediaType),
        )
        const previewUrl = associatedPreview === undefined ? undefined
          : deps.assetUrlForExecution(exec.ref, associatedPreview.digest)
        const download = {
          src: artifactUrl, name: downloadName,
          authority: recorded.authority,
          ...(artifactKind === 'image' || artifactKind === 'video' ? { digest: artifact.digest, file: artifact, mediaType: artifact.mediaType } : {}),
          load: (signal: AbortSignal) => recorded.download(artifact.digest, artifact.mediaType, signal),
        }
        artifactSource = {
          current: recorded.current,
          authority: recorded.authority,
          key: recordedMediaKey(artifact.digest, artifact.mediaType, artifactUrl) + scope +
            (associatedPreview === undefined ? '' : `:preview:${associatedPreview.digest}:${associatedPreview.mediaType}:${previewUrl}`),
          failureKey: `asset-url:${previewUrl ?? artifactUrl}${scope}`,
          runtimeId: artifact.nodeId,
          mediaKind: artifactKind,
          download,
          output: { index: artifactIndex, count: artifacts.length },
          ...(artifactKind !== 'image' ? {} : {
            thumbnailAt(index: number): ExecutedImage | undefined {
              const file = artifacts[index]
              if (!file) return undefined
              const tile = file.preview?.mediaType.startsWith('image/') ? file.preview : file
              const asset = owner && assetView(owner, tile.digest)
              if (owner && !asset) return undefined
              return { key: asset?.key ?? tile.digest, ...(asset && { asset }), runtimeId: file.nodeId, outputId: 'saved file', descriptorIndex: index,
                url: deps.assetUrlForExecution(exec.ref, tile.digest), kind: 'artifact', mediaType: tile.mediaType,
                ...(tile === file ? { digest: file.digest } : {}) }
            },
          }),
          load: async (signal) => {
            if (artifactKind === 'video') {
              const fetchFn = (owner && assetView(owner, artifact.digest)?.transport) ?? deps.fetchRecordedOutput
              const facts = deps.fileFacts?.(artifact.digest, exec.ref, 'preview').catch(() => undefined)
              if (!recorded.current()) throw new DOMException('Obsolete video', 'AbortError')
              const preview = await originalVideoPreview(artifactUrl, artifact.mediaType, facts, fetchFn, signal,
                associatedPreview && (reader => recordedAssetBytes(exec.ref, associatedPreview.digest, reader)))
              return { ...preview, download }
            }
            if (artifactKind === 'image') {
              const display = associatedPreview ?? artifact
              try {
                const picture = await recordedOutputPreview(exec.ref, display.digest, downloadName, display.mediaType, 'image', signal)
                if (!associatedPreview) return picture
                const { width, height, ...poster } = picture
                const pendingFacts = deps.fileFacts?.(artifact.digest, exec.ref, 'preview').catch(() => undefined)
                return { ...poster, download, ...(pendingFacts && { pendingFacts }) }
              } catch (error) {
                if (signal?.aborted || !recorded.current()) throw error
                return { kind: 'image', status: 'failed', statusMessage: 'Preview unavailable', download }
              }
            }
            if (artifactKind === 'audio') return { kind: 'audio', mime: artifact.mediaType, src: '', download }
            return recordedOutputPreview(exec.ref, artifact.digest, downloadName, artifact.mediaType, artifactKind, signal)
          },
        }
      }

      if (running && frame) return liveFrameSource(frame)
      if (artifactSource) return artifactSource
      if (image) {
        const i = image
        const recorded = executionScope(exec.ref, selected?.digest ? [selected.digest] : [])
        const { scope } = recorded
        return {
          current: recorded.current,
          authority: recorded.authority,
          key: i.key + scope,
          download: { src: i.url, name: i.name, authority: recorded.authority,
            load: signal => recorded.download(selected!.digest as string, i.mediaType, signal) },
          failureKey: `image-url:${i.url}${scope}`,
          runtimeId: i.runtimeId,
          output: i.output,
          outputId: i.outputId,
          load: (signal) => recordedOutputPreview(exec.ref, selected!.digest as string, i.name, i.mediaType, 'image', signal),
        }
      }
      if (frame) return liveFrameSource(frame)
      return undefined
    },

    inputAssetSource(digest, mediaType, mediaKind, edits, rendition, folded) {
      const url = deps.assetUrlForInput(digest)
      if (url === undefined) return undefined
      const rgb = rendition === 'decoded-image-rgb'
      const imageInput = deps.inputImage?.(digest)
      const inputAsset = { digest, url, scope: imageInput?.scope, authority: imageInput?.authority }
      const scope = imageInput ? `:${imageInput.scope}` : ''
      const originalBytes = (signal?: AbortSignal) => imageInput ? imageInput.load(signal) : readInputBytes(url, signal)
      const imageBytes = (signal?: AbortSignal) => mediaType === 'image/gif'
        ? readInputBytes(assetRenditionUrl(url, 'video', { frame: '0' }), signal) : originalBytes(signal)
      if (rgb && !edits?.length) return {
        key: `asset:${digest}:rgb${scope}`,
        inputAsset,
        load: async (signal) => {
          const pixels = await decodeRgbImage(await imageBytes(signal), signal)
          if (!pixels) return { kind: 'image' }
          return { image: await createImageBitmap(pixels), width: pixels.width, height: pixels.height }
        },
      }
      const poster = folded && mediaKind === 'video'
      const edited: PreviewSource | undefined = edits?.length ? {
        key: `asset:${digest}:url:${url}:edits:${JSON.stringify(edits)}${rgb ? ':rgb' : ''}${scope}${poster ? ':poster' : ''}`,
        inputAsset,
        mediaKind: mediaKind === 'video' ? 'video' : 'image',
        load: async (signal) => {
          const facts = await deps.fileFacts?.(digest, undefined, pictureFactsMode(mediaKind, edits))
          signal?.throwIfAborted()
          if (!facts?.width || !facts.height) {
            if (mediaKind === 'video' && await deps.inputVideoAvailable?.(digest, signal) === false) {
              return { kind: 'video', status: 'unavailable' }
            }
            throw Object.assign(new Error('File picture facts unavailable'), { transient: true })
          }
          const media = applyMediaEdits({ ...facts, width: facts.width, height: facts.height,
            ...(facts.frames === undefined ? {} : { frameCount: facts.frames }) }, edits, mediaKind === 'video')
          // An estimate that needs execution has no result yet; its file did not fail to load.
          if (typeof media === 'string') return { kind: mediaKind === 'video' ? 'video' : 'image' }
          // Enabling Frames with the original window needs no transcode.
          if (media.videoEdits?.length === 0) return original.load(signal)
          const renditionUrl = editedMediaUrl(url, media)
          if (mediaKind === 'video') {
            const count = media.frames?.length ?? facts.frames
            const duration = media.frames && media.fps ? media.frames.length / media.fps : facts.duration
            const window = localVideoWindow(facts, media, edits, 'output')
            const videoInspection = fileVideoInspection({ width: media.width, height: media.height,
              ...(media.fps === undefined ? {} : { fps: media.fps }),
              ...(duration === undefined ? {} : { duration: window?.duration ?? duration }),
              ...(count === undefined ? {} : { frames: count }) },
            { url: renditionUrl, sampleKey: videoSampleKey(url, facts, media, edits),
              ...(imageInput?.authority && { signal: imageInput.authority }), ...(videoFetch === undefined ? {} : { fetch: videoFetch }) })!
            const frame = poster ? await videoInspection.request('frame', { frame: 0, ...(signal && { signal }) }) : undefined
            if (frame && !frame.available) return { kind: 'video', status: 'unavailable' }
            return { kind: 'video', mime: 'video/mp4', src: renditionUrl, sourceSize: { width: facts.width, height: facts.height },
              ...(frame && await decodeFrame(frame.bytes)),
              width: media.width, height: media.height,
              download: { src: renditionUrl, name: '', mediaType: 'video/mp4', previewOnly: true,
                load: reader => readInputBytes(renditionUrl, reader) },
              videoSource: { ...editedVideoSource(renditionUrl, videoFetch),
                ...(window && { local: { window, original: fileVideoSource(url, mediaType, videoFetch, imageInput?.authority) } }) },
              videoInspection }
          }
          const bytes = renditionUrl === url ? await imageBytes(signal) : await readInputBytes(renditionUrl, signal)
          const pixels = rgb ? await decodeRgbImage(bytes, signal) : bytes
          if (!pixels) return { kind: 'image' }
          const image = await createImageBitmap(pixels)
          try {
            signal?.throwIfAborted()
            const scaleX = image.width / facts.width, scaleY = image.height / facts.height
            const picture = await createImageBitmap(image, Math.round(media.box.x * scaleX), Math.round(media.box.y * scaleY),
              Math.max(1, Math.round(media.box.width * scaleX)), Math.max(1, Math.round(media.box.height * scaleY)),
              { resizeWidth: media.width, resizeHeight: media.height })
            if (signal?.aborted) { picture.close(); signal.throwIfAborted() }
            const canvas = new OffscreenCanvas(picture.width, picture.height)
            canvas.getContext('2d')!.drawImage(picture, 0, 0)
            const src = URL.createObjectURL(await canvas.convertToBlob())
            return { image: picture, width: picture.width, height: picture.height, src, mime: 'image/png',
              sourceSize: { width: facts.width, height: facts.height },
              download: { src, name: '', mediaType: 'image/png', previewOnly: true } }
          } finally { image.close() }
        },
      } : undefined
      const key = mediaKind !== 'image' ? directMediaKey(digest, mediaType, url) + scope : `asset:${digest}${scope}`
      const videoFetch = mediaKind === 'video' || mediaType === 'image/gif' ? deps.inputVideoTransport?.(digest) ?? deps.fetchRecordedOutput : undefined
      const original: PreviewSource = {
        key,
        failureKey: `asset-url:${url}${scope}`,
        inputAsset,
        ...(mediaKind !== 'image' ? { mediaKind } : {}),
        load: (signal) => {
          const decode = async (): Promise<VideoNodePreview> => {
            signal?.throwIfAborted()
            if (mediaKind === 'video' && !await deps.inputVideoAvailable?.(digest, signal)) {
              return { kind: 'video', status: 'unavailable' }
            }
            if (mediaKind === 'video' || mediaType === 'image/gif') return originalVideoPreview(url, mediaType, deps.fileFacts?.(digest, undefined, 'preview'), videoFetch, signal, imageInput?.thumbnail)
            signal?.throwIfAborted()
            const bytes = await originalBytes(signal)
            signal?.throwIfAborted()
            const src = URL.createObjectURL(new Blob([bytes], { type: mediaType }))
            let preview: NodePreview | undefined
            try {
              preview = mediaKind === 'audio'
                ? { kind: mediaKind, mime: mediaType, src } as const
                : mediaKind === 'model3d' ? await model3dPreview(src, mediaType) : { ...await decodeUrl(src), src, mime: mediaType }
              signal?.throwIfAborted()
              return preview
            } catch (error) {
              if (preview === undefined) URL.revokeObjectURL(src)
              else release(preview)
              throw error
            }
          }
          return decode()
        },
      }
      // An untouched window can play the source while Auto works out the count.
      if (mediaKind === 'video' && edits?.every(edit => edit.kind === 'trim'
        ? edit.start === 0 && edit.length === 0
        : edit.kind === 'frames' && edit.start === 0 && edit.count === 0 && edit.fps === 0 && !edit.fit
          && (edit.width === 'source' || edit.width === 0) && (edit.height === 'source' || edit.height === 0)
          && edit.pick.kind === 'every-nth' && edit.pick.nth === 1)) return original
      return edited ?? original
    },

    peekSource(values, exec, outputs, sceneNodeId, batchIndex = 0, folded = false) {
      const candidates: PeekCandidate[] = []
      let initialOutputType: string | undefined
      let posterOnly = false
      for (const candidate of outputs) {
        const descriptor = exec.nodes?.[candidate.node]?.outputs?.[candidate.output] ?? exec.outputs?.[candidate.node]?.[candidate.output]
        const type = typeof descriptor === 'object' && descriptor !== null && 'typeId' in descriptor && typeof descriptor.typeId === 'string'
          ? descriptor.typeId : undefined
        if (folded && (candidate.mediaKind === 'video' || (type !== undefined && mediaKindOfType(typeExprFromTypeId(type)) === 'video'))) {
          // Execution pauses frame inspection. Leave other outputs available
          // and request video posters on the terminal update.
          if (exec.status === 'running') continue
          posterOnly = true
        }
        initialOutputType ??= type
        candidates.push(candidate)
      }
      if (!candidates.length) return undefined
      const originals = exec.artifacts.filter((artifact) => artifact.mediaType.startsWith('video/') &&
        candidates.some((candidate) => candidate.node === artifact.nodeId))
      const recorded = executionScope(exec.ref, originals.map(file => file.digest))
      const baseKey = `peek:${JSON.stringify([exec.key, sceneNodeId, candidates.map((c) => [c.node, c.output, c.model3d]), originals])}${recorded.scope}`
      const key = `${baseKey}:batch:${batchIndex}${posterOnly ? ':poster' : ''}`
      const downloadFor = (nodeId: string): NodePreview['download'] => {
        const files = originals.filter((artifact) => artifact.nodeId === nodeId)
        // A list or several files do not identify which saved original belongs to a value.
        if (files.length !== 1 || candidates.filter((candidate) => candidate.node === nodeId).length !== 1) return undefined
        const file = files[0]!
        return {
          src: deps.assetUrlForExecution(exec.ref, file.digest), digest: file.digest, file,
          authority: recorded.authority,
          name: safeDownloadName(file.name, downloadNameForRendition(nodeId, file.mediaType)),
          mediaType: file.mediaType,
          load: (signal) => recorded.download(file.digest, file.mediaType, signal),
        }
      }
      const declaredIntent = candidates.some((candidate) => candidate.declaredIntent === true)
      // A target missing from the live cache may arrive in the final result.
      // Successful decodes keep the same identity across that transition.
      const failureKey = exec.status === 'running' ? `${key}:live` : key
      if (peekMisses.has(failureKey) && !declaredIntent && !imageBatches.has(baseKey) && !imageRefusals.has(baseKey)) return undefined
      const batch = imageBatches.get(baseKey)
      const initialType = batch?.imageAt(Math.max(0, Math.min(batchIndex, batch.count - 1))).descriptor?.typeId ?? initialOutputType
      return {
        key,
        failureKey,
        current: recorded.current,
        authority: recorded.authority,
        peekNodeId: sceneNodeId,
        cancellationKey: baseKey,
        get runtimeId() {
          const preview = cache.get(key)
          return preview === undefined ? undefined : peekAttribution.get(preview)?.runtimeId
        },
        get outputId() {
          const preview = cache.get(key)
          return preview === undefined ? undefined : peekAttribution.get(preview)?.outputId
        },
        get playbackKey() {
          const preview = cache.get(key)
          return preview === undefined ? undefined : peekAttribution.get(preview)?.playbackKey
        },
        get imageBatch() { return imageBatches.get(baseKey) },
        get listCount() { return listShapes.get(baseKey)?.count },
        get listStarts() { return listShapes.get(baseKey)?.starts },
        get refusal() {
          const failure = imageRefusals.get(baseKey)
          return failure === undefined ? undefined : t(failure.key, failure.params)
        },
        get typeId() { return peekTypes.get(key) ?? initialType },
        ...(declaredIntent ? { declaredIntent: true as const } : {}),
        get mediaKind() {
          const typeId = peekTypes.get(key) ?? initialType
          return typeId === undefined ? candidates.find((candidate) => candidate.mediaKind !== undefined)?.mediaKind
            : mediaKindOfType(typeExprFromTypeId(typeId))
        },
        // fetchPeekRendition throws with `transient` set: definitive misses
        // get negative-cached by resolve(); a transport hiccup stays
        // retryable.
        load: async (signal) => {
          const known = imageBatches.get(baseKey)
          if (known !== undefined) {
            const image = known.imageAt(Math.max(0, Math.min(batchIndex, known.count - 1)))
            const result = await image.load!(signal ?? new AbortController().signal, 512)
            signal?.throwIfAborted()
            if (!result.available) throw Object.assign(new Error(`Image preview unavailable. ${result.error}`), { negativeCache: [400, 404, 406, 410].includes(result.status) })
            const typeId = image.descriptor?.typeId
            const preview = { ...await decodeRendition({ ...result, node: image.runtimeId, output: image.outputId, count: known.count }, result.kind === 'thumbnail' ? image : undefined),
              ...(typeId === undefined ? {} : { typeId }) }
            peekAttribution.set(preview, { runtimeId: image.runtimeId, outputId: image.outputId })
            return preview
          }
          const result = await fetchPeekRendition(values, exec.ref.prompt, candidates, deps.validateMediaRendition, {
            batchIndex, posterOnly, ...(signal === undefined ? {} : { signal }),
            onType: (typeId) => {
              if (!recorded.current() || signal?.aborted || peekTypes.get(key) === typeId) return
              const shownType = peekTypes.get(key) ?? initialType
              if (peekTypes.size >= PREVIEW_CACHE_MAX) peekTypes.delete(peekTypes.keys().next().value!)
              peekTypes.set(key, typeId)
              if (typeId !== shownType) deps.onDecoded()
            },
          }).catch((error: unknown) => {
            const notKept = error instanceof Error && 'notKept' in error && error.notKept === true &&
              candidates.every((candidate) => /\[\d+\]\//.test(candidate.node))
            if ((error instanceof ImageBatchUnsupportedError || notKept) && recorded.current() && !signal?.aborted) {
              if (imageRefusals.size >= PREVIEW_CACHE_MAX) imageRefusals.delete(imageRefusals.keys().next().value!)
              imageRefusals.set(baseKey, { key: notKept ? 'repeatHistory.notKept' : 'preview.imageBatchUnavailable', retryable: false })
            }
            if (error instanceof Error && 'videoNotice' in error && typeof error.videoNotice === 'string' &&
                'negativeCache' in error && error.negativeCache === true) return error.videoNotice
            throw error
          })
          if (typeof result === 'string') {
            const download = candidates.length === 1 && parseListTypeId(initialType ?? '') === undefined
              ? downloadFor(candidates[0]!.node) : undefined
            return { kind: 'video', status: 'unavailable', statusMessage: t('videoPreview.cannotPreview'),
              ...(download === undefined ? {} : { download }) }
          }
          if (result.empty !== undefined) {
            const view = valueViewOf(result.empty, undefined)
            return { kind: 'value', typeId: result.empty.typeId, value: view.content, ...(view.caption === undefined ? {} : { caption: view.caption }) }
          }
          if (result.file3d !== undefined) {
            const read = deps.readFile3dAsset
            if (!read) throw new Error('3D preview has no execution asset reader')
            const view = file3dViewOptions(result.file3d.camera, result.file3d.models)
            const dependencies = recorded.authority ? [recorded.authority] : []
            const model = await loadFile3dPreview(result.file3d.manifest, (ref) => {
              if (recorded.owner && typeof ref.digest === 'string') {
                const view = assetView(recorded.owner, ref.digest)
                if (!view) throw new Error('3D asset unavailable')
                dependencies.push(view.signal)
              }
              return read(exec.ref, ref, signal)
            }, {
              pointCloud: result.file3d.typeId === 'FILE_3D_POINT_CLOUD_ANY', ...(signal === undefined ? {} : { signal }),
            })
            try {
              const preview = { ...await model3dPreview(model.src, model.mime, { ...model.options, ...view }),
                download: { src: model.src, name: safeDownloadName(model.name, result.output),
                  authority: dependencies.length ? AbortSignal.any(dependencies) : undefined } }
              previewResources.set(preview, model.release)
              if (signal?.aborted) { release(preview); signal.throwIfAborted() }
              return preview
            } catch (error) { model.release(); throw error }
          }
          if (result.audio !== undefined) {
            const { query, descriptor, renditions } = result.audio
            // Playback streams bounded windows; Download asks for the whole sound as one WAV only when pressed.
            const wav = renditions.find((entry) => entry.kind === 'wav' && entry.mime === 'audio/wav')
            return {
              kind: 'audio', src: '',
              audio: audioPreview(values, query, descriptor, renditions),
              ...(wav === undefined ? {} : { download: {
                src: '', name: downloadNameForRendition(result.output, 'audio/wav'),
                load: async (signal: AbortSignal) => {
                  const sound = await values.rendition(query, 'wav', {
                    signal, descriptor, ...(wav.version === undefined ? {} : { rendererVersion: wav.version }),
                  })
                  if (!sound.available) throw new Error(sound.error)
                  if (sound.mime !== 'audio/wav') throw new Error('The engine did not return a WAV file.')
                  return new Blob([sound.bytes], { type: 'audio/wav' })
                },
              } }),
            }
          }
          const batch = result.imageBatch
          const mediaType = result.mime
          if (batch !== undefined && recorded.current() && !signal?.aborted) {
            if (imageBatches.size >= PREVIEW_CACHE_MAX) imageBatches.delete(imageBatches.keys().next().value!)
            imageBatches.set(baseKey, {
              count: batch.count,
              ...(batch.items === undefined ? {} : {
                listStarts: listStartsOf(batch.items.map((item) => ({ element: item.query.element ?? [], count: item.count }))),
              }),
              ...(batch.nesting === undefined ? {} : { nesting: batch.nesting }),
              imageAt: (index) => {
                let item = batch
                let batchIndex = index
                for (const entry of batch.items ?? [batch]) {
                  if (batchIndex < entry.count) { item = entry; break }
                  batchIndex -= entry.count
                }
                return {
                  key: `${baseKey}:${JSON.stringify(item.query.element)}:${item.descriptor.fingerprint}:${JSON.stringify(item.rendition.version)}:batch:${batchIndex}`,
                  runtimeId: item.query.nodeId, outputId: item.query.outputId, descriptorIndex: 0,
                  get url() { return item.thumbnail ? values.imageUrl?.(item.query, batchIndex) ?? '' : '' },
                  kind: 'rendition', mediaType,
                  descriptor: item.descriptor, listPath: item.query.element ?? [], batchIndex,
                  load: async (signal, size) => {
                    const info = (size && item.thumbnail) ?? item.rendition
                    const result = await values.rendition(item.query, info.kind, {
                      ...(info.parameters?.includes('batch') ? { batch: batchIndex } : {}),
                      ...(size && info === item.thumbnail ? { size } : {}),
                      signal, descriptor: item.descriptor,
                      ...(info.version !== undefined ? { rendererVersion: info.version } : {}),
                    })
                    if (result.available && (result.mime !== 'image/png' || result.bytes.byteLength > 64 * 1024 * 1024)) {
                      return { available: false, status: 406, reason: 'preview-budget', error: 'Expected a PNG preview no larger than 64 MB' }
                    }
                    return result
                  },
                }
              },
            })
          }
          const videoInspection = await videoInspectionFor(result, values, candidates, deps.validateMediaRendition, signal, downloadFor).catch(error => {
            result.playback?.dispose()
            throw error
          })
          if (signal?.aborted) result.playback?.dispose()
          signal?.throwIfAborted()
          const typeId = peekTypes.get(key)
          const download = videoInspection?.download?.(videoInspection.index)
          const original = batch?.thumbnail ? imageBatches.get(baseKey)?.imageAt(Math.max(0, Math.min(batchIndex, batch.count - 1))) : undefined
          const preview = { ...await decodeRendition(result, original), ...(typeId === undefined ? {} : { typeId }) }
          if (videoInspection === undefined && result.video === undefined && batch === undefined && (result.count ?? 0) > 1 && recorded.current()) {
            if (listShapes.size >= PREVIEW_CACHE_MAX) listShapes.delete(listShapes.keys().next().value!)
            listShapes.set(baseKey, { count: result.count!, ...(result.nesting === undefined ? {} : { starts: result.nesting.starts }) })
          }
          const decoded = videoInspection === undefined ? preview : {
            ...preview, kind: 'video' as const, videoInspection,
            ...(download === undefined ? {} : { download }),
            ...(videoInspection.width === undefined || videoInspection.height === undefined ? {} : {
              width: videoInspection.width, height: videoInspection.height,
            }),
          }
          if (result.playback) previewResources.set(decoded, result.playback.dispose)
          peekAttribution.set(decoded, { runtimeId: result.node, outputId: result.output,
            // A list's indexes belong to its candidate order; only a single value can cross that change.
            ...(videoInspection?.count !== 1 || result.video === undefined ? {} : {
              playbackKey: `video:${JSON.stringify([exec.ref.connection, result.video.descriptor.fingerprint])}`,
            }),
          })
          return decoded
        },
      }
    },

    resolveFrame(key, payload) {
      if (disposed || !requestPicture(key)) return undefined
      const decoded = cache.get(key)
      if (decoded !== undefined) return decoded.image
      if (pending.has(key)) return undefined
      const claim = Symbol(key)
      pending.set(key, claim)
      decodeFrame(payload)
        .then((p) => {
          if (disposed) {
            if (p.image instanceof ImageBitmap) p.image.close()
            return
          }
          put(key, p)
          deps.onDecoded()
        })
        .catch(() => {
          // Undecodable ring frame: drop; a replacement slot retries.
        })
        .finally(() => {
          if (pending.get(key) === claim) pending.delete(key)
        })
      return undefined
    },

    resolveText(key, load) {
      if (disposed) return undefined
      const cached = textCache.get(key)
      if (cached !== undefined) return cached
      if (textMisses.has(key) || textPending.has(key)) return undefined
      const claim = Symbol(key)
      const controller = new AbortController()
      textPending.set(key, { claim, controller })
      load(controller.signal)
        .then((value) => {
          if (disposed || controller.signal.aborted) return
          if (typeof value === 'string') {
            if (textCache.size >= PREVIEW_CACHE_MAX) textCache.delete(textCache.keys().next().value!)
            textCache.set(key, value)
            deps.onDecoded()
            return
          }
          if (textMisses.size >= PEEK_MISS_MAX) textMisses.clear()
          textMisses.add(key)
        })
        .catch((e: unknown) => {
          if (disposed || controller.signal.aborted) return
          if ((e as { negativeCache?: boolean } | null)?.negativeCache === true) {
            if (textMisses.size >= PEEK_MISS_MAX) textMisses.clear()
            textMisses.add(key)
          }
        })
        .finally(() => {
          if (textPending.get(key)?.claim === claim) textPending.delete(key)
        })
      return undefined
    },

    async retryAvailableInputs(check, signal) {
      if (disposed || signal.aborted) return
      if (availabilityContext?.signal !== signal) {
        for (const entry of failedInputs.values()) delete entry.available
      }
      availabilityContext = { check, signal }
      availabilityEpoch += 1
      if (availabilityRead !== undefined && !availabilityRead.signal.aborted) {
        availabilityRequested = true
        return
      }
      availabilityRequested = false
      const candidates = [...failedInputs.values()].filter(({ asset, failureKey, key, available }) =>
        available !== true && currentInput(asset) && (imageMisses.has(failureKey) || cache.get(key)?.status === 'unavailable'))
      if (candidates.length === 0) return
      const controller = new AbortController()
      availabilityRead = controller
      const abort = (): void => controller.abort()
      signal.addEventListener('abort', abort, { once: true })
      try {
        const available = new Set(await requestWithDeadline((requestSignal) =>
          check([...new Set(candidates.map(({ asset }) => asset.digest))], requestSignal), undefined, controller.signal))
        if (disposed || controller.signal.aborted) return
        let changed = false
        for (const entry of candidates) {
          const { asset, key, failureKey } = entry
          if (!currentInput(asset)) continue
          const present = available.has(asset.digest)
          // A present but undecodable file must not retry on every scan event.
          if (present && entry.available !== true) {
            imageMisses.delete(failureKey)
            if (cache.get(key)?.status === 'unavailable') evict(key)
            changed = true
          }
          entry.available = present
        }
        if (changed) deps.onDecoded()
      } catch {
        // No answer preserves both the displayed result and the retry state.
      } finally {
        signal.removeEventListener('abort', abort)
        if (availabilityRead === controller) {
          availabilityRead = undefined
          if (availabilityRequested) void this.retryAvailableInputs(check, signal)
        }
      }
    },
    keepDecoded(source, replacement) {
      if (!pending.has(replacement.key) || (replacement.peekNodeId !== undefined && deps.deferPeek?.(replacement.peekNodeId))) return undefined
      if (!current(source) || !cache.has(source.key) || !requestPicture(source.key)) return undefined
      return cache.get(source.key)
    },
    resolve(source, nodeId, cachedOnly = false) {
      if (!current(source)) return undefined
      if (cachedOnly) {
        const decoded = cache.get(source.key)
        return decoded?.image && requestPicture(source.key) ? decoded : undefined
      }
      const cancellationKey = source.cancellationKey ?? source.key
      const prior = requests.get(cancellationKey)
      if (prior !== undefined && prior.key !== source.key) {
        prior.controller.abort()
        pending.delete(prior.key)
        requests.delete(cancellationKey)
      }
      // Under pressure, apply the native peek viewport policy to file previews too.
      const target = source.peekNodeId ?? (prioritizeVisible ? nodeId : undefined)
      const offscreen = target !== undefined && deps.deferPeek?.(target)
      if (!offscreen && !requestPicture(source.key)) return undefined
      const decoded = cache.get(source.key)
      if (decoded?.download && source.download && decoded.download.name !== source.download.name) {
        return { ...decoded, download: { ...decoded.download, name: source.download.name } }
      }
      if (decoded) return decoded
      if (peekMisses.has(source.failureKey ?? source.key)) return undefined
      if (imageMisses.has(source.failureKey ?? source.key)) return undefined
      const failed = retryableFailures.get(source.key)
      if (pending.has(source.key)) return failed
      if (offscreen) return failed
      const claim = Symbol(source.key)
      pending.set(source.key, claim)
      const availabilityAtStart = availabilityEpoch
      const controller = new AbortController()
      requests.set(cancellationKey, { key: source.key, controller })
      let timedOut = false
      let abort: (() => void) | undefined
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort', abort, { once: true })
      })
      // Include unanswered requests and decoders, not just responding peeks.
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(Object.assign(new Error('Preview preparation timed out'), { transient: true }))
      }, PREVIEW_PREPARATION_BUDGET_MS)
      const loaded = source.load(controller.signal).then((preview) => {
        if (controller.signal.aborted) { release(preview); throw controller.signal.reason }
        return preview
      })
      Promise.race([loaded, cancelled])
        .then((p) => {
          const authority = p.download?.authority ?? source.authority ?? source.inputAsset?.authority
          if (!current(source) || controller.signal.aborted || authority?.aborted) {
            release(p)
            return
          }
          retryableFailures.delete(source.key)
          if (authority && p.download) Object.assign(p.download, { authority })
          const src = p.src
          if (src?.startsWith('blob:') && p.kind !== 'model3d') {
            Object.assign(p, { sourceLease: playbackLease(src, authority) })
          }
          const pendingFacts = p.pendingFacts
          if (pendingFacts) delete p.pendingFacts
          put(source.key, p)
          // A poster can paint before file inspection finishes. Refresh only its own cache entry.
          void pendingFacts?.then(facts => {
            const size = mediaDimensions(facts)
            if (!size || cache.get(source.key) !== p || !current(source)) return
            cache.set(source.key, { ...p, ...size })
            deps.onDecoded()
          }, () => { /* Optional metadata cannot invalidate a picture. */ })
          if (authority && cache.has(source.key)) {
            const key = source.key
            const revoke = () => evict(key)
            authority.addEventListener('abort', revoke, { once: true })
            subscriptions.set(key, () => authority.removeEventListener('abort', revoke))
          }
          if (p.status === 'unavailable') rememberFailedInput(source)
          deps.onDecoded(pending.size > 1)
        })
        .catch((e: unknown) => {
          if (!current(source) || controller.signal.aborted && !timedOut) return
          // Undecodable frame: drop, never break the loop.
          const negativeCache = (e as { negativeCache?: boolean } | null)?.negativeCache === true
          // A miss notification can synchronously re-derive the same digest
          // through another backend. Release the shared positive-cache key
          // before notifying so that backend can start its own request.
          if (pending.get(source.key) === claim) pending.delete(source.key)
          if (source.key.startsWith('peek:') && negativeCache) {
            if (peekMisses.size >= PEEK_MISS_MAX) peekMisses.clear()
            peekMisses.add(source.failureKey ?? source.key)
            deps.onDecoded()
          }
          if ((source.key.startsWith('peek:') || timedOut) && !negativeCache && !retryableFailures.has(source.key)) {
            if (retryableFailures.size >= PREVIEW_CACHE_MAX) retryableFailures.delete(retryableFailures.keys().next().value!)
            // Keep a settled failure visible while a later refresh retries;
            // repeated failures must not trigger a refresh/retry loop.
            retryableFailures.set(source.key, { status: 'failed',
              ...(source.mediaKind === undefined ? {} : { kind: source.mediaKind }),
              ...(source.typeId === undefined ? {} : { typeId: source.typeId }),
            })
            deps.onDecoded()
          }
          if (isUrlBackedSourceKey(source.key) && (e as { transient?: boolean } | null)?.transient !== true) {
            if (imageMisses.size >= IMAGE_MISS_MAX) imageMisses.clear()
            imageMisses.add(source.failureKey ?? source.key)
            rememberFailedInput(source, (e as { retryable?: boolean } | null)?.retryable === true)
            deps.onDecoded()
          }
        })
        .finally(() => {
          clearTimeout(timer)
          if (abort !== undefined) controller.signal.removeEventListener('abort', abort)
          if (pending.get(source.key) === claim) pending.delete(source.key)
          if (requests.get(cancellationKey)?.controller === controller) requests.delete(cancellationKey)
          // A scan event can arrive before the earlier missing-byte answer.
          if (!controller.signal.aborted && source.inputAsset !== undefined && availabilityAtStart !== availabilityEpoch &&
            availabilityContext !== undefined &&
            (imageMisses.has(source.failureKey ?? source.key) || cache.get(source.key)?.status === 'unavailable')) {
            void this.retryAvailableInputs(availabilityContext.check, availabilityContext.signal)
          }
        })
      return failed
    },
    unavailable(source) {
      const key = source.failureKey ?? source.key
      return source.refusal !== undefined || cache.get(source.key)?.status === 'unavailable' ||
        ((source.declaredIntent === true || source.imageBatch !== undefined) && peekMisses.has(key)) || imageMisses.has(key)
    },
    dispose() {
      disposed = true
      availabilityRead?.abort()
      failedInputs.clear()
      for (const request of requests.values()) request.controller.abort()
      requests.clear()
      for (const request of textPending.values()) request.controller.abort()
      textPending.clear()
      textCache.clear()
      textMisses.clear()
      imageBatches.clear()
      listShapes.clear()
      imageRefusals.clear()
      peekTypes.clear()
      for (const key of cache.keys()) evict(key)
      demand.clear()
      deferred.clear()
      retryableFailures.clear()
      cacheWeight = 0
      animatedLatest.clear()
      pending.clear()
      peekMisses.clear()
      imageMisses.clear()
    },
  }
}
