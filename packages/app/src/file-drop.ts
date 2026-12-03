import { defaultValuesOf, type AssetRef, type CommandInvocation, type Json, type JsonObject, type NodeSchema, type WorkflowDocument, inputsOf, type InputSpec } from '@dinkster/core'
import { readLatentMetadata, type LatentMetadata } from './latent-metadata.js'
import { mediaAcceptsFile } from './asset-browser/helpers.js'

const MAX_JSON_BYTES = 8 * 1024 * 1024
const MAX_PNG_TEXT_BYTES = 16 * 1024 * 1024
const MAX_WORKFLOW_BYTES = 1024 * 1024
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const

export type FileDropClassification =
  | { readonly kind: 'workflow'; readonly document: unknown }
  | { readonly kind: 'image'; readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp'; readonly embeddedWorkflow?: unknown; readonly embeddedPrompt?: JsonObject }
  | { readonly kind: 'video'; readonly mediaType: 'video/mp4' | 'video/webm' }
  | { readonly kind: 'audio'; readonly mediaType: 'audio/wav' | 'audio/flac' | 'audio/mpeg' | 'audio/ogg' | 'audio/mp4' }
  | { readonly kind: 'latent'; readonly metadata: LatentMetadata }
  | { readonly kind: 'rejected'; readonly code: string; readonly message: string }

const rejected = (code: string, message: string): FileDropClassification => ({ kind: 'rejected', code, message })

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  signature.every((value, index) => bytes[index] === value)

const decodeJson = (bytes: Uint8Array): unknown => {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  return JSON.parse(text) as unknown
}

const CRC32_TABLE = new Uint32Array(256)
for (let index = 0; index < CRC32_TABLE.length; index += 1) {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) !== 0 ? 0xedb88320 : 0)
  CRC32_TABLE[index] = value >>> 0
}

const updateCrc32 = (crc: number, bytes: Uint8Array): number => {
  for (const byte of bytes) crc = CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return crc
}

/** Synchronous one-shot gate for mutually exclusive embedded-PNG actions. */
export function singleUseFileDropChoice(clear: () => void): { readonly run: (action: () => void) => boolean } {
  let consumed = false
  return {
    run: (action) => {
      if (consumed) return false
      consumed = true
      clear()
      action()
      return true
    },
  }
}

/** One lock gate shared by the CanvasHost drop entry and its focused tests. */
export function startCanvasFileDrop(locked: boolean, start: () => void): boolean {
  if (locked) return false
  start()
  return true
}

/** Cancel a pending drop as soon as its graph is deleted or navigated away from. */
export function watchFileDropGraphOwner(p: {
  readonly graphId: string
  readonly navigationGraphId?: string
  readonly graphStillOwned?: (document: WorkflowDocument) => boolean
  readonly document: { readonly subscribe: (listener: (document: WorkflowDocument) => void) => () => void }
  readonly graphStack: { readonly subscribe: (listener: (stack: readonly string[]) => void) => () => void }
  readonly cancel: () => void
  readonly onRetired: () => void
}): () => void {
  let live = true
  const cancel = (retired: boolean): void => {
    if (!live) return
    live = false
    if (retired) p.onRetired()
    p.cancel()
  }
  const stopDocument = p.document.subscribe((document) => {
    if (document.graphs[p.graphId] === undefined || p.graphStillOwned?.(document) === false) cancel(true)
  })
  const stopStack = p.graphStack.subscribe((stack) => {
    if (stack.at(-1) !== (p.navigationGraphId ?? p.graphId)) cancel(false)
  })
  return () => {
    live = false
    stopDocument()
    stopStack()
  }
}

const pngWorkflow = async (file: Pick<File, 'size' | 'slice'>): Promise<{ readonly ok: true; readonly workflow?: unknown; readonly prompt?: JsonObject } | { readonly ok: false; readonly message: string }> => {
  let offset: number = PNG_SIGNATURE.length
  let chunks = 0
  let workflow: unknown | undefined
  let prompt: JsonObject | undefined
  let sawHeader = false
  let sawImageData = false
  while (offset < file.size) {
    chunks += 1
    if (offset + 12 > file.size) return { ok: false, message: 'PNG has a truncated chunk header' }
    const prefix = await file.slice(offset, offset + 8).arrayBuffer()
    if (prefix.byteLength !== 8) return { ok: false, message: 'PNG has a truncated chunk header' }
    const view = new DataView(prefix)
    const length = view.getUint32(0)
    const typeBytes = new Uint8Array(prefix, 4, 4)
    const type = String.fromCharCode(...typeBytes)
    if (type === 'IHDR' && length !== 13) return { ok: false, message: 'PNG must begin with a valid IHDR chunk' }
    const text = type === 'tEXt' || type === 'iTXt'
    if (text && length > MAX_PNG_TEXT_BYTES) return { ok: false, message: 'PNG text exceeds the safe size limit' }
    const end = offset + 12 + length
    if (end > file.size) return { ok: false, message: 'PNG has a truncated chunk' }
    const data = new Uint8Array(type === 'IHDR' || text ? length : 0)
    let crc = updateCrc32(0xffffffff, typeBytes)
    for (let cursor = offset + 8; cursor < end - 4; cursor += 64 * 1024) {
      const pieceEnd = Math.min(cursor + 64 * 1024, end - 4)
      const piece = new Uint8Array(await file.slice(cursor, pieceEnd).arrayBuffer())
      if (piece.byteLength !== pieceEnd - cursor) return { ok: false, message: 'PNG has a truncated chunk' }
      crc = updateCrc32(crc, piece)
      if (data.length !== 0) data.set(piece, cursor - offset - 8)
    }
    const checksum = await file.slice(end - 4, end).arrayBuffer()
    if (checksum.byteLength !== 4) return { ok: false, message: 'PNG has a truncated chunk' }
    if (((crc ^ 0xffffffff) >>> 0) !== new DataView(checksum).getUint32(0)) return { ok: false, message: 'PNG chunk checksum is invalid' }
    if (chunks === 1) {
      if (type !== 'IHDR' || length !== 13) return { ok: false, message: 'PNG must begin with a valid IHDR chunk' }
      const header = new DataView(data.buffer, data.byteOffset, data.byteLength)
      const width = header.getUint32(0); const height = header.getUint32(4); const depth = data[8]!; const color = data[9]!
      const validDepth = (color === 0 && [1, 2, 4, 8, 16].includes(depth)) ||
        (color === 2 && [8, 16].includes(depth)) || (color === 3 && [1, 2, 4, 8].includes(depth)) ||
        ((color === 4 || color === 6) && [8, 16].includes(depth))
      if (width === 0 || height === 0 || width > 32_768 || height > 32_768 || width * height > 100_000_000 ||
          !validDepth || data[10] !== 0 || data[11] !== 0 || (data[12] !== 0 && data[12] !== 1)) {
        return { ok: false, message: 'PNG IHDR fields are invalid' }
      }
      sawHeader = true
    } else if (type === 'IHDR') return { ok: false, message: 'PNG contains more than one IHDR chunk' }
    if (type === 'IDAT') sawImageData = true
    let workflowBytes: Uint8Array | undefined
    let keyword: string | undefined
    if (type === 'tEXt') {
      const separator = data.indexOf(0)
      keyword = separator < 0 ? undefined : new TextDecoder().decode(data.subarray(0, separator))
      if (keyword === 'workflow' || keyword === 'prompt') {
        workflowBytes = data.subarray(separator + 1)
      }
    } else if (type === 'iTXt') {
      const keywordEnd = data.indexOf(0)
      keyword = keywordEnd < 0 ? undefined : new TextDecoder().decode(data.subarray(0, keywordEnd))
      if (keyword === 'workflow' || keyword === 'prompt') {
        if (keywordEnd + 3 > data.length) return { ok: false, message: 'PNG workflow text is malformed' }
        const compressed = data[keywordEnd + 1]
        const compressionMethod = data[keywordEnd + 2]
        let cursor = keywordEnd + 3
        const languageEnd = data.indexOf(0, cursor)
        if (compressed !== 0 || compressionMethod !== 0 || languageEnd < 0) return { ok: false, message: 'PNG workflow text is compressed or malformed' }
        const language = data.subarray(cursor, languageEnd)
        if (![...language].every((byte) => byte === 0x2d || byte >= 0x30 && byte <= 0x39 || byte >= 0x41 && byte <= 0x5a || byte >= 0x61 && byte <= 0x7a)) {
          return { ok: false, message: 'PNG workflow language tag is malformed' }
        }
        cursor = languageEnd + 1
        const translatedEnd = data.indexOf(0, cursor)
        if (translatedEnd < 0) return { ok: false, message: 'PNG workflow text is malformed' }
        try { new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(cursor, translatedEnd)) }
        catch { return { ok: false, message: 'PNG workflow translated keyword is malformed' } }
        workflowBytes = data.subarray(translatedEnd + 1)
      }
    }
    if (workflowBytes !== undefined) {
      if (workflowBytes.byteLength > MAX_WORKFLOW_BYTES) return { ok: false, message: `PNG ${keyword} text exceeds the safe size limit` }
      if (keyword === 'workflow' ? workflow !== undefined : prompt !== undefined) return { ok: false, message: `PNG contains more than one ${keyword} text entry` }
      try {
        const decoded = decodeJson(workflowBytes)
        if (keyword === 'workflow') workflow = decoded
        else {
          if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) return { ok: false, message: 'PNG prompt must be a JSON object' }
          prompt = decoded as JsonObject
        }
      } catch {
        return { ok: false, message: `PNG ${keyword} text is not valid UTF-8 JSON` }
      }
    }
    offset = end
    if (type === 'IEND') {
      if (length !== 0 || offset !== file.size || !sawHeader || !sawImageData) return { ok: false, message: 'PNG has an invalid IEND or no image data' }
      return { ok: true, ...(workflow !== undefined ? { workflow } : {}), ...(prompt !== undefined ? { prompt } : {}) }
    }
  }
  return { ok: false, message: 'PNG is missing its IEND chunk' }
}

interface Classifier {
  readonly classify: (bytes: Uint8Array, file: Pick<File, 'size' | 'slice'>) => FileDropClassification | undefined | Promise<FileDropClassification | undefined>
}

/** Ordered, data-only ingress registry. Entries classify bytes and never dispatch plugin code. */
const CLASSIFIERS: readonly Classifier[] = [
  {
    classify: async (bytes, file) => {
      let first = 0
      while (first < bytes.length && [9, 10, 13, 32].includes(bytes[first]!)) first += 1
      if (first < bytes.length && bytes[first] !== 0x7b && bytes[first] !== 0x5b) return undefined
      if (file.size > MAX_JSON_BYTES) return rejected('fileDrop.jsonTooLarge', 'Workflow JSON exceeds the safe size limit')
      try { return { kind: 'workflow', document: decodeJson(new Uint8Array(await file.slice(0, file.size).arrayBuffer())) } }
      catch { return rejected('fileDrop.invalidJson', 'Dropped workflow is not valid UTF-8 JSON') }
    },
  },
  {
    classify: async (bytes, file) => {
      if (!startsWith(bytes, PNG_SIGNATURE)) return undefined
      const metadata = await pngWorkflow(file)
      return metadata.ok
        ? { kind: 'image', mediaType: 'image/png', ...(metadata.workflow !== undefined ? { embeddedWorkflow: metadata.workflow } : {}), ...(metadata.prompt !== undefined ? { embeddedPrompt: metadata.prompt } : {}) }
        : rejected('fileDrop.invalidPngMetadata', metadata.message)
    },
  },
  { classify: (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]) ? { kind: 'image', mediaType: 'image/jpeg' } : undefined },
  { classify: (bytes) => startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50]) ? { kind: 'image', mediaType: 'image/webp' } : undefined },
  { classify: (bytes) => startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x41, 0x56, 0x45]) ? { kind: 'audio', mediaType: 'audio/wav' } : undefined },
  { classify: (bytes) => startsWith(bytes, [0x66, 0x4c, 0x61, 0x43]) ? { kind: 'audio', mediaType: 'audio/flac' } : undefined },
  { classify: (bytes) => startsWith(bytes, [0x49, 0x44, 0x33]) || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0 && ((bytes[1] ?? 0) & 0x06) !== 0) ? { kind: 'audio', mediaType: 'audio/mpeg' } : undefined },
  {
    classify: (bytes) => {
      if (!startsWith(bytes, [0x4f, 0x67, 0x67, 0x53]) || bytes.length < 28) return undefined
      const packet = bytes.subarray(27 + bytes[26]!)
      return startsWith(packet, [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]) || startsWith(packet, [1, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73])
        ? { kind: 'audio', mediaType: 'audio/ogg' } : undefined
    },
  },
  { classify: (bytes) => startsWith(bytes.subarray(4), [0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]) ? { kind: 'audio', mediaType: 'audio/mp4' } : undefined },
  { classify: (bytes) => bytes.length >= 12 && startsWith(bytes.subarray(4), [0x66, 0x74, 0x79, 0x70]) ? { kind: 'video', mediaType: 'video/mp4' } : undefined },
  { classify: (bytes) => startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]) ? { kind: 'video', mediaType: 'video/webm' } : undefined },
]

export async function classifyDroppedFile(file: Pick<File, 'name' | 'size' | 'slice'>): Promise<FileDropClassification> {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) return rejected('fileDrop.invalidSize', 'Dropped file is empty or has an invalid size')
  if (/\.(?:latent|safetensors)$/i.test(file.name)) {
    const result = await readLatentMetadata(file)
    return result.ok
      ? { kind: 'latent', metadata: result.metadata }
      : rejected('fileDrop.invalidLatent', result.message)
  }
  let bytes: Uint8Array
  try { bytes = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer()) }
  catch { return rejected('fileDrop.readFailed', 'Dropped file could not be read') }
  try {
    for (const classifier of CLASSIFIERS) {
      const result = await classifier.classify(bytes, file)
      if (result !== undefined) return result
    }
  } catch { return rejected('fileDrop.readFailed', 'Dropped file could not be read') }
  return rejected('fileDrop.unsupported', 'Unsupported dropped file type')
}

export type MediaInsertOutcome = 'inserted' | 'upload-failed' | 'invalid-asset' | 'stale-tab' | 'stale-graph' | 'frozen' | 'schema-missing' | 'rejected'
export type LatentInsertOutcome = MediaInsertOutcome

const loaderForMediaType = (
  schemas: Iterable<NodeSchema>,
  mediaType: string,
  name: string,
): { readonly schema: NodeSchema; readonly input: InputSpec } | undefined => {
  let fallback: { readonly schema: NodeSchema; readonly input: InputSpec } | undefined
  const family = mediaType.slice(0, mediaType.indexOf('/'))
  const kind = ['image', 'audio', 'video'].includes(family) ? `media/${family}` : undefined
  for (const schema of schemas) {
    const matching = inputsOf(schema).filter((item) => {
      if (item.hidden === true || item.widget?.widgetType !== 'ASSET') return false
      if (kind !== undefined && item.widget.kind !== undefined && item.widget.kind !== kind) return false
      const accept = item.widget.options['accept']
      return Array.isArray(accept) && accept.every((value) => typeof value === 'string') &&
        mediaAcceptsFile(accept, mediaType, name)
    })
    if (matching.length !== 1) continue
    const candidate = { schema, input: matching[0]! }
    const accept = matching[0]!.widget!.options['accept'] as readonly string[]
    if (mediaAcceptsFile(accept.filter((pattern) => !pattern.endsWith('/*')), mediaType, name)) return candidate
    fallback ??= candidate
  }
  return fallback
}

/** Upload and atomically insert a catalog loader for the media MIME type. */
export async function insertDroppedMedia(p: {
  readonly file: File
  readonly mediaType: string
  readonly graphId: string
  readonly navigationGraphId?: string
  readonly position: { readonly x: number; readonly y: number }
  readonly tabStillOpen: () => boolean
  readonly graphStillOwned: () => boolean
  readonly currentGraphId: () => string
  readonly frozen: () => boolean
  readonly document: () => WorkflowDocument
  readonly schemas: () => Iterable<NodeSchema> | undefined
  readonly predictedNodeId: () => string | undefined
  readonly upload: (body: File) => Promise<AssetRef>
  readonly dispatch: (invocation: CommandInvocation) => boolean | Promise<boolean>
  readonly onInserted: (nodeId: string, loaderName: string) => void
}): Promise<MediaInsertOutcome> {
  if (!p.tabStillOpen()) return 'stale-tab'
  if (!p.graphStillOwned() || p.currentGraphId() !== (p.navigationGraphId ?? p.graphId) || p.document().graphs[p.graphId] === undefined) return 'stale-graph'
  if (p.frozen()) return 'frozen'
  let asset: AssetRef
  try { asset = await p.upload(p.file) }
  catch { return 'upload-failed' }
  if (!p.tabStillOpen()) return 'stale-tab'
  if (!p.graphStillOwned() || p.currentGraphId() !== (p.navigationGraphId ?? p.graphId) || p.document().graphs[p.graphId] === undefined) return 'stale-graph'
  if (p.frozen()) return 'frozen'
  if (!/^blake3:[0-9a-f]{64}$/.test(asset.digest) || asset.name === '' ||
    !Number.isSafeInteger(asset.size) || asset.size < 0 || asset.mediaType !== p.mediaType ||
    typeof asset.virtualPath !== 'string') return 'invalid-asset'
  const schemas = p.schemas()
  const loader = schemas === undefined ? undefined : loaderForMediaType(schemas, p.mediaType, asset.name)
  if (loader === undefined) return 'schema-missing'
  const { schema, input: assetInput } = loader
  const nodeId = p.predictedNodeId()
  if (nodeId === undefined) return 'stale-graph'
  const values = { ...(defaultValuesOf(schema) as Record<string, Json>), [assetInput.id]: asset as unknown as Json }
  const invocation: CommandInvocation = {
    command: 'batch',
    params: { invocations: [{ command: 'node.add', params: { graphId: p.graphId, type: schema.type, position: p.position, values } }] } as unknown as Json,
  }
  if (!await p.dispatch(invocation)) return 'rejected'
  p.onInserted(nodeId, schema.displayName)
  return 'inserted'
}

const validLatentAsset = (asset: AssetRef): boolean =>
  /^blake3:[0-9a-f]{64}$/.test(asset.digest) && asset.name !== '' &&
  Number.isSafeInteger(asset.size) && asset.size >= 0 &&
  asset.mediaType === 'application/x-comfy-latent' && typeof asset.virtualPath === 'string'

/** Upload and atomically insert a catalog loader for the latent MIME type. */
export async function insertDroppedLatent(p: {
  readonly file: File
  readonly graphId: string
  readonly position: { readonly x: number; readonly y: number }
  readonly tabStillOpen: () => boolean
  readonly graphStillOwned: () => boolean
  readonly currentGraphId: () => string
  readonly frozen: () => boolean
  readonly document: () => WorkflowDocument
  readonly schemas: () => Iterable<NodeSchema> | undefined
  readonly predictedNodeId: () => string | undefined
  readonly upload: (file: File) => Promise<AssetRef>
  readonly dispatch: (invocation: CommandInvocation) => boolean | Promise<boolean>
  readonly onInserted: (nodeId: string) => void
}): Promise<LatentInsertOutcome> {
  if (!p.tabStillOpen()) return 'stale-tab'
  if (!p.graphStillOwned() || p.currentGraphId() !== p.graphId || p.document().graphs[p.graphId] === undefined) return 'stale-graph'
  if (p.frozen()) return 'frozen'
  let asset: AssetRef
  try { asset = await p.upload(p.file) }
  catch { return 'upload-failed' }
  if (!p.tabStillOpen()) return 'stale-tab'
  if (!p.graphStillOwned() || p.currentGraphId() !== p.graphId || p.document().graphs[p.graphId] === undefined) return 'stale-graph'
  if (p.frozen()) return 'frozen'
  if (!validLatentAsset(asset)) return 'invalid-asset'
  const schemas = p.schemas()
  const loader = schemas === undefined ? undefined : loaderForMediaType(schemas, asset.mediaType, asset.name)
  if (loader === undefined) return 'schema-missing'
  const { schema, input: assetInput } = loader
  const nodeId = p.predictedNodeId()
  if (nodeId === undefined) return 'stale-graph'
  const values = { ...(defaultValuesOf(schema) as Record<string, Json>), [assetInput.id]: asset as unknown as Json }
  const invocation: CommandInvocation = {
    command: 'batch',
    params: { invocations: [{ command: 'node.add', params: { graphId: p.graphId, type: schema.type, position: p.position, values } }] } as unknown as Json,
  }
  if (!await p.dispatch(invocation)) return 'rejected'
  p.onInserted(nodeId)
  return 'inserted'
}
