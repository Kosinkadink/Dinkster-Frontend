import { canvasPaintTokens } from '@dinkster/canvas'
import type { PreviewData } from '@dinkster/client'
import { asNodeId, asPortId, companionSourceOf, defaultValuesOf, isAssetRefValue, occurrencesForView, outputsOf, parseTypedLiteralWire, supportsOutputRepresentation, type AssetRef, type Json, type WidgetParts } from '@dinkster/core'
import { viewInstancePath, type AppState, type Tab } from './app-state.js'
import { liveExactnessFor } from './companion-display.js'
import { editorInputSource, type EditorInputAddress } from './in-node-editor-source.js'
import { createGlslMirrorRunner } from './mirror-glsl-runner.js'

export const IMAGE_COMPARE_SIDES = ['image_a', 'image_b'] as const
export type ImageCompareSide = typeof IMAGE_COMPARE_SIDES[number]

/** A known wired image can be shown before the comparison node itself runs. */
export async function readImageCompareInput(app: AppState, tab: Tab, at: EditorInputAddress, signal: AbortSignal): Promise<readonly PreviewData[]> {
  let source = editorInputSource(app, tab, at, signal)
  if (source?.kind === 'producer') {
    const { values, query, current } = source
    const peek = await values.peek(query, { signal })
    if (!current()) return []
    if (peek.available && peek.descriptor.typeId === 'IMAGE') {
      const info = peek.renditions.find((entry) => entry.mime === 'image/png')
      if (info !== undefined) {
        const result = await values.read(query, peek.descriptor, () => values.rendition(query, info.kind, { signal, descriptor: peek.descriptor,
          ...(info.parameters?.includes('batch') ? { batch: 0 } : {}),
          ...(info.version === undefined ? {} : { rendererVersion: info.version }) }))
        if (!current()) return []
        if (result.available && result.mime === info.mime && result.fingerprint === peek.descriptor.fingerprint
          && result.bytes.byteLength <= 64 * 1024 * 1024) {
          return [{ channel: at.inputId, payload: new Blob([result.bytes], { type: result.mime }), timestamp: 0 }]
        }
      }
    }
    source = undefined
  }
  let opaque = false
  if (source === undefined) {
    const graph = tab.store.doc.graphs[at.graphId]
    const resolve = app.registryForTab(tab)?.resolve
    const node = graph?.nodes[at.nodeId]
    if (graph === undefined || node === undefined || resolve === undefined) return []
    const defaultValue = (id: string, input: string): Json | undefined => {
      const producer = graph.nodes[id]
      const schema = producer === undefined ? undefined : resolve(producer.type)
      return schema === undefined ? undefined : (defaultValuesOf(schema) as Readonly<Record<string, Json>>)[input]
    }
    const arriving = companionSourceOf(graph, { node: asNodeId(at.nodeId), tap: asPortId(at.inputId) }, undefined, defaultValue, resolve)
    let literal = arriving
    if (arriving?.kind === 'producer') {
      const producer = graph.nodes[arriving.node]
      const schema = producer === undefined ? undefined : resolve(producer.type)
      const represents = schema === undefined ? undefined : outputsOf(schema).find((output) => output.id === arriving.output)?.represents
      if (producer !== undefined && represents !== undefined
        && (represents.rendition === 'decoded-image-rgb' || supportsOutputRepresentation(represents))
        && (represents.applies === undefined || Object.entries(represents.applies).every(([id, choices]) =>
          choices.includes(producer.dynamic?.[id]?.selected ?? '')))) {
        literal = companionSourceOf(graph, { node: producer.id, tap: asPortId(represents.input) }, undefined, defaultValue, resolve)
        opaque = represents.rendition === 'decoded-image-rgb'
      }
    }
    if (literal?.kind === 'literal') source = literal
  }
  if (source?.kind !== 'literal') return []
  const value = parseTypedLiteralWire(source.value)?.value ?? source.value
  if (Array.isArray(value)) {
    const image = numericImageData(value)
    return image === undefined || signal.aborted ? [] : [{ channel: at.inputId, payload: { image }, timestamp: 0 }]
  }
  if (!isAssetRefValue(value)) return []
  const asset = value as unknown as AssetRef
  const backend = app.backendForTab(tab)
  if (!asset.mediaType.startsWith('image/') || backend.protocol !== 'dinkster') return []
  const revision = tab.store.revision
  const bytes = await backend.connection.fetchAssetBytes(asset.digest, signal)
  if (signal.aborted || tab.store.revision !== revision || app.backendForTab(tab).connection !== backend.connection
    || bytes === undefined || bytes.byteLength > 64 * 1024 * 1024) return []
  const payload = new Blob([bytes], { type: asset.mediaType })
  if (!opaque) return [{ channel: at.inputId, payload, timestamp: 0 }]
  const bitmap = await createImageBitmap(payload, { premultiplyAlpha: 'none' }).catch(() => undefined)
  if (bitmap === undefined) return []
  const runner = createGlslMirrorRunner()
  try {
    if (signal.aborted || tab.store.revision !== revision || app.backendForTab(tab).connection !== backend.connection
      || bitmap.width > 4096 || bitmap.height > 4096) return []
    // Dropping alpha before compositing preserves the RGB carried separately from MASK.
    const image = runner.renderDisplay({
      source: '#version 300 es\nprecision highp float;\nuniform sampler2D u_image;\nout vec4 color;\nvoid main() { color = vec4(texelFetch(u_image, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }',
      images: [{ name: 'u_image', image: bitmap }], scalars: [], width: bitmap.width, height: bitmap.height,
    })
    return image === undefined ? [] : [{ channel: at.inputId, payload: { image }, timestamp: 0 }]
  } finally {
    bitmap.close()
    runner.dispose()
  }
}

/**
 * The images a comparison node's last run streamed for each side, in frame
 * order: the previews under the row its widget reads for that side. Nothing
 * when the last run is not exactly the run of the workflow as it is now.
 */
export function imageCompareFrames(app: AppState, tab: Tab, at: {
  readonly graphId: string
  readonly nodeId: string
  readonly parts: WidgetParts | undefined
}): Readonly<Record<ImageCompareSide, readonly PreviewData[]>> {
  const none = { image_a: [], image_b: [] }
  const execution = app.executionForTab(tab)
  const compiled = app.compileTabCached(tab)
  const backend = app.backendForTab(tab)
  const depth = tab.graphStack.get().lastIndexOf(at.graphId)
  const navigation = viewInstancePath(tab)
  if (!execution?.artifact || !compiled?.ok || !navigation || depth < 0
    || execution.ref.connection !== backend.id || compiled.artifact.connection !== backend.id
    || execution.artifact.snapshot.lineage !== tab.store.doc.lineage) return none
  const ids = occurrencesForView({ instancePath: navigation.slice(0, depth),
    runtimeIds: new Set([...Object.keys(execution.nodes), ...Object.keys(execution.previews)]),
    toSource: execution.artifact.provenance.toSource }).own.get(at.nodeId) ?? []
  const runtimeId = ids.length === 1 ? ids[0] : undefined
  if (!runtimeId || liveExactnessFor(compiled.artifact, execution.artifact)?.(runtimeId) !== true) return none
  const framesOf = (side: ImageCompareSide): readonly PreviewData[] => {
    const parts = at.parts
    const row = parts === undefined ? undefined
      : Object.hasOwn(parts.writes, side) ? parts.writes[side] : Object.hasOwn(parts.reads, side) ? parts.reads[side] : undefined
    if (row === undefined) return []
    const ring = execution.previewRings?.[runtimeId]?.[row]
    const still = execution.previews[runtimeId]?.[row]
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
export async function frameBitmap(frame: PreviewData): Promise<ImageBitmap | undefined> {
  const payload = frame.payload
  const source = payload instanceof Blob ? payload : payload instanceof ArrayBuffer ? new Blob([payload])
    : payload['image'] instanceof ImageData ? payload['image'] : undefined
  if (source === undefined || source instanceof Blob && source.size > 64 * 1024 * 1024) return undefined
  const image = await createImageBitmap(source).catch(() => undefined)
  if (image === undefined) return undefined
  if (image.width < 1 || image.height < 1 || image.width > 4096 || image.height > 4096) { image.close(); return undefined }
  return image
}

/**
 * Draws image B whole and image A over it up to the divider, at `split`
 * percent of the width, each fitted inside the canvas; one image alone fills
 * it with no divider.
 */
export function drawImageCompare(canvas: HTMLCanvasElement, images: Partial<Record<ImageCompareSide, ImageBitmap>>, split: number, divider: { readonly color: string; readonly width: number }): void {
  const context = canvas.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, canvas.width, canvas.height)
  const draw = (image: ImageBitmap): void => {
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height)
    const width = image.width * scale; const height = image.height * scale
    context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
  }
  if (images.image_b) draw(images.image_b)
  if (images.image_a) {
    context.save()
    if (images.image_b) { context.beginPath(); context.rect(0, 0, canvas.width * split / canvasPaintTokens.editor.imageCompare.percentScale, canvas.height); context.clip() }
    draw(images.image_a)
    context.restore()
  }
  if (images.image_a && images.image_b) {
    context.fillStyle = divider.color
    context.fillRect(canvas.width * split / canvasPaintTokens.editor.imageCompare.percentScale - divider.width / 2, 0, divider.width, canvas.height)
  }
}
