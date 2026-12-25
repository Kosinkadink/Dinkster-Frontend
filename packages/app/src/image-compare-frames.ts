import { canvasPaintTokens, defaultTokens } from '@dinkster/canvas'
import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { inputImage } from './input-image.js'
import { assetView, useAsset } from './asset-view.js'
import { useSignal } from './solid-adapter.js'
import type { PreviewData } from '@dinkster/client'
import { occurrencesForView, occurrenceWalker, parseTypedLiteralWire, type OccurrencePlace, type WidgetParts, type WorkflowDocument } from '@dinkster/core'
import { applyMediaEdits, editedMediaUrl, mediaBeforeRun, pictureFactsMode, videoSampleKey, type MediaBeforeRun, type MediaEdit } from './media-before-run.js'
import { fileVideoInspection } from './video-preview.js'
import { viewInstancePath, type AppState, type Tab } from './app-state.js'
import { liveExactnessFor } from './companion-display.js'
import { editorInputSource, editorVideoInspection, openEditorPicture, type EditorInputAddress } from './in-node-editor-source.js'
import { audioPreview } from './audio-preview.js'
import type { MediaPictureSource } from './InNodeMediaSpaces.js'
import { decodeRgbImage } from './rgb-image.js'
import { sameExecutionDocument } from './workflow-view-worker.js'

export const IMAGE_COMPARE_SIDES = ['image_a', 'image_b'] as const
export type ImageCompareSide = typeof IMAGE_COMPARE_SIDES[number]
export interface CompareFrame extends PreviewData {
  readonly edits?: readonly MediaEdit[]
  readonly video?: MediaPictureSource
  readonly audio?: ReturnType<typeof audioPreview>
  readonly mask?: boolean
}

function representedInput(app: AppState, tab: Tab, at: EditorInputAddress) {
  const resolve = app.registryForTab(tab)?.resolve
  if (!resolve) return
  return mediaBeforeRun(occurrenceWalker(tab.store.doc, resolve), at)
}

async function fileVideo(app: AppState, tab: Tab, file: MediaBeforeRun, signal: AbortSignal): Promise<MediaPictureSource | undefined> {
  const backend = app.backendForTab(tab)
  if (backend.protocol !== 'dinkster') return
  const { digest } = file.asset
  const view = assetView(backend.connection, digest)
  if (!view) return
  const facts = await backend.fileFacts.picture(digest, pictureFactsMode(file.rendition, file.edits))
  if (signal.aborted || !view.current()) return
  if (!facts?.width || !facts.height || !facts.fps) return
  const media = applyMediaEdits({ ...facts, width: facts.width, height: facts.height,
    ...(facts.frames === undefined ? {} : { frameCount: facts.frames }) }, file.edits, true)
  if (typeof media === 'string' || !media.fps) return
  const count = media.frames?.length ?? facts.frames
  const duration = media.frames ? media.frames.length / media.fps : facts.duration
  if (!duration) return
  const src = editedMediaUrl(view.url, media)
  const fetch = view.transport
  const inspection = fileVideoInspection({ width: media.width, height: media.height, fps: media.fps, duration,
    ...(count === undefined ? {} : { frames: count }) }, { url: src, signal: view.signal,
      sampleKey: videoSampleKey(view.url, facts, media, file.edits), ...(fetch && { fetch }) })
  return { src, video: true, media, duration, count, sourceFps: media.fps, inspection }
}

/** Keep each visible input until its source changes. Layout edits neither
 * replace a loaded picture nor invalidate a pending read of the same content. */
export function createImageCompareFrames(app: AppState, target: () => {
  tab: Tab; at: EditorInputAddress; parts: WidgetParts | undefined; fromInputs: boolean
} | undefined) {
  const [frames, setFrames] = createSignal<Readonly<Record<ImageCompareSide, readonly CompareFrame[]>>>({ image_a: [], image_b: [] })
  const address = createMemo(target)
  const content = createMemo((previous: { tab: Tab; document: WorkflowDocument; revision: number } | undefined) => {
    const tab = address()?.tab
    if (!tab) return
    const document = tab.store.doc
    return previous?.tab === tab && sameExecutionDocument(previous.document, document)
      ? previous : { tab, document, revision: tab.store.revision }
  })
  const connection = createMemo(() => {
    const context = address()
    return context && app.backendForTab(context.tab).connection
  })
  const principal = createMemo(() => {
    const backend = connection()
    return backend && useSignal(backend.principalGeneration)
  })
  const streamed = createMemo(() => {
    principal()?.()
    const context = address()
    return context && imageCompareFrames(app, context.tab, { ...context.at, parts: context.parts })
  })
  for (const side of IMAGE_COMPARE_SIDES) {
    let previous: string | undefined
    let fileVideoKey: string | undefined
    let pendingRevision: number | undefined
    let controller: AbortController | undefined
    onCleanup(() => controller?.abort())
    createEffect(() => {
      const context = address()
      const covered = !!streamed()?.[side].length
      const inputId = context?.fromInputs ? context.parts?.reads[side] ?? context.parts?.writes[side] : undefined
      const at = context && inputId !== undefined ? { ...context.at, inputId } : undefined
      const tab = context?.tab
      const revision = content()?.revision
      const execution = tab && !covered ? app.executionForTab(tab) : undefined
      const fallback = tab && at && !covered ? representedInput(app, tab, at) : undefined
      const source = tab && at && execution?.status === 'completed'
        ? editorInputSource(app, tab, at, undefined, () => app.compilePreviews.previewComparisonCompile(tab)) : undefined
      const file = fallback && useAsset(connection()!, fallback.asset.digest)
      const inputKey = tab && at && JSON.stringify([tab.id, tab.store.doc.lineage, viewInstancePath(tab),
        at.graphId, at.instancePath, at.nodeId, inputId, principal()?.(),
        fallback ? [file?.key, fallback.rendition, fallback.edits] : revision])
      if (fileVideoKey !== undefined && inputKey === fileVideoKey) return
      const key = source?.kind === 'producer' && tab
        ? JSON.stringify([inputKey, execution?.key, source.query, revision]) : inputKey
      if (previous === key && (pendingRevision === undefined || pendingRevision === revision)) return
      // An exact stream already supplies this side. Never read underneath it.
      if (covered && previous === undefined) return
      previous = covered ? undefined : key
      fileVideoKey = undefined
      controller?.abort()
      pendingRevision = undefined
      const update = (value: readonly CompareFrame[]) => setFrames(old => ({ ...old, [side]: value }))
      update([])
      if (!tab || !at || covered || (fallback && !file)) return
      controller = new AbortController()
      const { signal } = controller
      pendingRevision = revision
      void readImageCompareInput(app, tab, at, signal, fallback).then(value => {
        if (signal.aborted || file?.current() === false) return
        pendingRevision = undefined
        if (value[0]?.video && value[0].edits) fileVideoKey = inputKey
        update(value)
      }).catch(() => {
        if (!signal.aborted) pendingRevision = undefined
      })
    })
  }
  return () => {
    const run = streamed()
    return {
      image_a: run?.image_a.length ? run.image_a : frames().image_a,
      image_b: run?.image_b.length ? run.image_b : frames().image_b,
    }
  }
}

/** A known wired image can be shown before the comparison node itself runs. */
export async function readImageCompareInput(app: AppState, tab: Tab, at: EditorInputAddress, signal: AbortSignal,
  file = representedInput(app, tab, at)): Promise<readonly CompareFrame[]> {
  // The edited asset timeline stays valid across runs and unrelated document edits.
  if (file?.rendition === 'video') {
    const video = await fileVideo(app, tab, file, signal)
    if (video) return [{ channel: at.inputId, timestamp: 0, payload: {}, video, edits: file.edits }]
  }
  const source = editorInputSource(app, tab, at, signal, () => app.compilePreviews.previewComparisonCompile(tab))
  if (source?.kind === 'producer') {
    const { values, query, current } = source
    const peek = await values.peek(query, { signal })
    if (!current()) return []
    const frame = { channel: at.inputId, timestamp: 0, payload: {} }
    if (peek.available && peek.descriptor.typeId === 'AUDIO') {
      // Compare draws both tracks from decoded samples. Don't wait for separate waveform images.
      const windows = peek.renditions.filter((entry) => entry.kind === 'window')
      return [{ ...frame, audio: audioPreview(values, query, peek.descriptor, windows) }]
    }
    if (peek.available && peek.descriptor.typeId === 'VIDEO') {
      const inspection = editorVideoInspection(source, peek)
      const { width, height, fps, duration, frameCount } = inspection
      if (inspection.canSelectFrame && width && height && fps && duration) {
        const media = { width, height, box: { x: 0, y: 0, width, height }, frames: undefined, fps }
        return [{ ...frame, video: { src: '', video: true, media, inspection, sourceFps: fps, count: frameCount, duration } }]
      }
      const video = await openEditorPicture(app, tab, at, signal)
      return current() && video && !video.still ? [{ ...frame, video }] : []
    }
    if (peek.available && ['IMAGE', 'MASK'].includes(peek.descriptor.typeId)) {
      const info = peek.renditions.find((entry) => entry.mime === 'image/png')
      if (info !== undefined) {
        const result = await values.read(query, peek.descriptor, () => values.rendition(query, info.kind, { signal, descriptor: peek.descriptor,
          ...(info.parameters?.includes('batch') ? { batch: 0 } : {}),
          ...(info.version === undefined ? {} : { rendererVersion: info.version }) }))
        if (!current()) return []
        if (result.available && result.mime === info.mime && result.fingerprint === peek.descriptor.fingerprint
          && result.bytes.byteLength <= 64 * 1024 * 1024) {
          return [{ ...frame, payload: new Blob([result.bytes], { type: result.mime }), mask: peek.descriptor.typeId === 'MASK' }]
        }
      }
    }
  }
  const value = source?.kind === 'literal' ? parseTypedLiteralWire(source.value)?.value ?? source.value : undefined
  if (Array.isArray(value)) {
    const image = numericImageData(value)
    return image === undefined || signal.aborted ? [] : [{ channel: at.inputId, payload: { image }, timestamp: 0 }]
  }
  if (!file || !['image', 'decoded-image', 'decoded-image-rgb'].includes(file.rendition)) return []
  const { asset, edits } = file
  const input = inputImage(app, tab, asset.digest)
  if (!asset.mediaType.startsWith('image/') || !input) return []
  const document = tab.store.doc
  const bytes = await input.load(signal).catch(() => undefined)
  if (signal.aborted || !sameExecutionDocument(tab.store.doc, document) || !input.current() || !bytes || bytes.size > 64 * 1024 * 1024) return []
  const payload = bytes.slice(0, bytes.size, asset.mediaType)
  if (file.rendition !== 'decoded-image-rgb') return [{ channel: at.inputId, payload, timestamp: 0, edits }]
  const image = await decodeRgbImage(payload, signal)
  if (!image || signal.aborted || !sameExecutionDocument(tab.store.doc, document) || !input.current()) return []
  return [{ channel: at.inputId, payload: { image }, timestamp: 0, edits }]
}

/**
 * The images a comparison node's last run streamed for each side, in frame
 * order: the previews under the row its widget reads for that side. Nothing
 * when the last run is not exactly the run of the workflow as it is now.
 */
export function imageCompareFrames(app: AppState, tab: Tab, at: OccurrencePlace & {
  readonly nodeId: string
  readonly parts: WidgetParts | undefined
}): Readonly<Record<ImageCompareSide, readonly PreviewData[]>> {
  const none = { image_a: [], image_b: [] }
  const execution = app.executionForTab(tab)
  if (!execution?.artifact || viewInstancePath(tab) === undefined) return none
  const backend = app.backendForTab(tab)
  if (execution.ref.connection !== backend.id
    || execution.artifact.snapshot.lineage !== tab.store.doc.lineage) return none
  const ids = occurrencesForView({ instancePath: at.instancePath,
    runtimeIds: new Set([...Object.keys(execution.nodes), ...Object.keys(execution.previews)]),
    toSource: execution.artifact.provenance.toSource }).own.get(at.nodeId) ?? []
  const runtimeId = ids.length === 1 ? ids[0] : undefined
  if (!runtimeId || (!execution.previews[runtimeId] && !execution.previewRings?.[runtimeId])) return none
  const compiled = app.compilePreviews.previewComparisonCompile(tab)
  if (!compiled?.ok || compiled.artifact.connection !== backend.id
    || liveExactnessFor(compiled.artifact, execution.artifact)?.(runtimeId) !== true) return none
  const framesOf = (side: ImageCompareSide): readonly PreviewData[] => {
    const parts = at.parts
    const row = parts === undefined ? undefined
      : Object.hasOwn(parts.writes, side) ? parts.writes[side] : Object.hasOwn(parts.reads, side) ? parts.reads[side] : undefined
    if (row === undefined) return []
    const maskRow = row.replace(/^image_/, 'mask_')
    const ring = execution.previewRings?.[runtimeId]?.[row] ?? execution.previewRings?.[runtimeId]?.[maskRow]
    const still = execution.previews[runtimeId]?.[row] ?? execution.previews[runtimeId]?.[maskRow]
    return ring ? Object.entries(ring.frames).sort(([a], [b]) => Number(a) - Number(b)).map(([, frame]) => frame)
      : still ? [still] : []
  }
  return { image_a: framesOf('image_a'), image_b: framesOf('image_b') }
}

/** The portable IMAGE rendition uses the first batch and rounds clamped channels to bytes. */
function numericImageData(value: unknown): ImageData | undefined {
  let rows = value
  if (Array.isArray(rows) && Array.isArray(rows[0]) && Array.isArray(rows[0][0]) && Array.isArray(rows[0][0][0])) rows = rows[0]
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 4096 || !Array.isArray(rows[0])) return undefined
  const height = rows.length
  const width = rows[0].length
  const first = rows[0][0]
  const channels = Array.isArray(first) ? first.length : 1
  if (width < 1 || width > 4096 || channels < 1 || channels > 4) return undefined
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    const row: unknown = rows[y]
    if (!Array.isArray(row) || row.length !== width) return undefined
    for (let x = 0; x < width; x++) {
      const pixel = Array.isArray(row[x]) ? row[x] as unknown[] : [row[x]]
      if (pixel.length !== channels || pixel.some((part) => typeof part !== 'number' || !Number.isFinite(part))) return undefined
      const byte = (channel: number) => Math.floor(Math.max(0, Math.min(1, pixel[channel] as number)) * 255 + 0.5)
      const offset = (y * width + x) * 4
      for (let channel = 0; channel < 3; channel++) rgba[offset + channel] = byte(channels < 3 ? 0 : channel)
      rgba[offset + 3] = channels === 2 || channels === 4 ? byte(channels - 1) : 255
    }
  }
  return new ImageData(rgba, width, height)
}

/** A streamed or literal image of a readable size; the caller closes it. */
export async function frameBitmap(frame: CompareFrame): Promise<ImageBitmap | undefined> {
  const payload = frame.payload
  const source = payload instanceof Blob ? payload : payload instanceof ArrayBuffer ? new Blob([payload])
    : payload['image'] instanceof ImageData ? payload['image'] : undefined
  if (source === undefined || source instanceof Blob && source.size > 64 * 1024 * 1024) return undefined
  const image = await createImageBitmap(source).catch(() => undefined)
  if (image === undefined) return undefined
  if (frame.edits?.length) {
    try {
      const media = applyMediaEdits(image, frame.edits, false)
      if (typeof media === 'string' || media.width > 4096 || media.height > 4096) return
      const { x, y, width, height } = media.box
      return await createImageBitmap(image, x, y, width, height).catch(() => undefined)
    } finally { image.close() }
  }
  if (image.width < 1 || image.height < 1 || image.width > 4096 || image.height > 4096) { image.close(); return undefined }
  return image
}

export type CompareMode = 'wipe' | 'pair' | 'blink' | 'overlap' | 'aOnly' | 'bOnly' | 'overlay'
export type ComparePicture = ImageBitmap | HTMLCanvasElement

/** Build a display-only tint from the soft mask channels, never from the background's alpha. */
export function maskOverlay(a: ImageBitmap, b: ImageBitmap, mode: CompareMode, firstMask: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = a.width
  canvas.height = a.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const pixels = (image: ImageBitmap) => {
    ctx.clearRect(0, 0, a.width, a.height)
    ctx.drawImage(image, 0, 0)
    return ctx.getImageData(0, 0, a.width, a.height)
  }
  const left = pixels(a), right = pixels(b)
  const color = mode === 'aOnly' ? defaultTokens.colors.error : mode === 'bOnly' ? defaultTokens.colors.pressedIcon : defaultTokens.colors.companionEstimate
  const tint = left
  ctx.fillStyle = color
  for (let i = 0; i < tint.data.length; i += 4) {
    const x = left.data[i]!, y = right.data[i]!
    tint.data[i + 3] = mode === 'overlay' ? (firstMask ? x : y) * 0.6
      : mode === 'aOnly' ? x - y : mode === 'bOnly' ? y - x : Math.min(x, y)
  }
  ctx.putImageData(tint, 0, 0)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  if (mode === 'overlay') {
    ctx.globalCompositeOperation = 'destination-over'
    ctx.drawImage(firstMask ? b : a, 0, 0)
  }
  return canvas
}

export function compareSize(image: ComparePicture, pane: number, height: number, zoom: number) {
  const scale = Math.min(pane / image.width, height / image.height) * zoom
  return { width: image.width * scale, height: image.height * scale }
}

export function compareOffset(offset: number, size: number, visible: number) {
  const limit = Math.max(0, (size - visible) / 2)
  return Math.max(-limit, Math.min(limit, offset))
}

export function drawImageCompare(canvas: HTMLCanvasElement, images: Partial<Record<ImageCompareSide, ComparePicture>>, split: number, divider: { readonly color: string; readonly width: number },
  view: { pair: boolean; zoom: number; x: number; y: number }): void {
  const context = canvas.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, canvas.width, canvas.height)
  const pane = view.pair ? canvas.width / 2 : canvas.width
  const draw = (image: ComparePicture, start: number): void => {
    const { width, height } = compareSize(image, pane, canvas.height, view.zoom)
    const x = compareOffset(view.x, width, pane)
    const y = compareOffset(view.y, height, canvas.height)
    context.save()
    context.beginPath()
    context.rect(start, 0, pane, canvas.height)
    context.clip()
    context.drawImage(image, start + (pane - width) / 2 + x, (canvas.height - height) / 2 + y, width, height)
    context.restore()
  }
  if (images.image_b) draw(images.image_b, canvas.width - pane)
  if (images.image_a) {
    context.save()
    if (images.image_b && !view.pair) {
      context.beginPath()
      context.rect(0, 0, canvas.width * split / canvasPaintTokens.editor.imageCompare.percentScale, canvas.height)
      context.clip()
      // Transparent pixels in A must not reveal B.
      context.clearRect(0, 0, canvas.width, canvas.height)
    }
    draw(images.image_a, 0)
    context.restore()
  }
  if (images.image_a && images.image_b && !view.pair) {
    context.fillStyle = divider.color
    context.fillRect(canvas.width * split / canvasPaintTokens.editor.imageCompare.percentScale - divider.width / 2, 0, divider.width, canvas.height)
  }
}
