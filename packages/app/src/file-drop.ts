import { initialValuesOf, graphAtInstancePath, type AssetRef, type CommandInvocation, type Json, type JsonObject, type MessageParams, type NodeSchema, type WorkflowDocument, inputsOf, type InputSpec, searchVisibilityOf, widgetValueOf } from '@dinkster/core'
import { readLatentMetadata, type LatentMetadata } from './latent-metadata.js'
import { mediaAcceptsFile } from './asset-browser/helpers.js'
import { EMBEDDED_DINKSTER_WORKFLOW_KEY, readEmbeddedWorkflow } from './embedded-workflow.js'
import type { AppMessageKey } from './locale.js'
import type { AppFailure } from './request-failure.js'

const MAX_JSON_BYTES = 8 * 1024 * 1024
const MAX_PNG_TEXT_BYTES = 16 * 1024 * 1024
const MAX_WORKFLOW_BYTES = 1024 * 1024
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const

export type FileDropClassification =
  | { readonly kind: 'workflow'; readonly document: unknown }
  | { readonly kind: 'image'; readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; readonly embeddedWorkflow?: unknown; readonly embeddedPrompt?: JsonObject }
  | { readonly kind: 'video'; readonly mediaType: 'video/mp4' | 'video/webm' | 'video/mp2t'; readonly embeddedWorkflow?: unknown; readonly embeddedPrompt?: JsonObject }
  | { readonly kind: 'audio'; readonly mediaType: 'audio/wav' | 'audio/flac' | 'audio/mpeg' | 'audio/ogg' | 'audio/mp4' }
  | { readonly kind: 'latent'; readonly metadata: LatentMetadata }
  | { readonly kind: 'rejected'; readonly code: string; readonly failure: AppFailure }

const rejected = (code: string, key: AppMessageKey, params?: MessageParams): Extract<FileDropClassification, { kind: 'rejected' }> =>
  ({ kind: 'rejected', code, failure: { key, ...(params === undefined ? {} : { params }), retryable: false } })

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

/** Cancel a pending import when its graph or concrete destination is lost. */
export function watchFileDropGraphOwner(p: {
  readonly graphId: string
  readonly instancePath: readonly string[] | undefined
  readonly instancePathSignal: { readonly subscribe: (listener: (path: readonly string[]) => void) => () => void }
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
    if (document.graphs[p.graphId] === undefined || p.graphStillOwned?.(document) === false ||
        (p.instancePath !== undefined && graphAtInstancePath(document, p.instancePath)?.id !== (p.navigationGraphId ?? p.graphId))) cancel(true)
  })
  const stopStack = p.graphStack.subscribe((stack) => {
    if (stack.at(-1) !== (p.navigationGraphId ?? p.graphId)) cancel(false)
  })
  const stopPath = p.instancePathSignal.subscribe((path) => {
    if (JSON.stringify(path) !== JSON.stringify(p.instancePath)) cancel(false)
  })
  return () => {
    live = false
    stopDocument()
    stopStack()
    stopPath()
  }
}

const pngWorkflow = async (file: Pick<File, 'size' | 'slice'>): Promise<FileDropClassification> => {
  let offset: number = PNG_SIGNATURE.length
  let chunks = 0
  let workflow: unknown | undefined
  let dinkster: unknown | undefined
  let prompt: JsonObject | undefined
  const metadataKeyword = (keyword: string | undefined): boolean =>
    keyword === 'workflow' || keyword === 'prompt' || keyword === EMBEDDED_DINKSTER_WORKFLOW_KEY
  let sawHeader = false
  let sawImageData = false
  while (offset < file.size) {
    chunks += 1
    if (offset + 12 > file.size) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.truncatedHeader')
    const prefix = await file.slice(offset, offset + 8).arrayBuffer()
    if (prefix.byteLength !== 8) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.truncatedHeader')
    const view = new DataView(prefix)
    const length = view.getUint32(0)
    const typeBytes = new Uint8Array(prefix, 4, 4)
    const type = String.fromCharCode(...typeBytes)
    if (type === 'IHDR' && length !== 13) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidHeader')
    const text = type === 'tEXt' || type === 'iTXt'
    if (text && length > MAX_PNG_TEXT_BYTES) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.textTooLarge')
    const end = offset + 12 + length
    if (end > file.size) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.truncatedChunk')
    const data = new Uint8Array(type === 'IHDR' || text ? length : 0)
    let crc = updateCrc32(0xffffffff, typeBytes)
    for (let cursor = offset + 8; cursor < end - 4; cursor += 64 * 1024) {
      const pieceEnd = Math.min(cursor + 64 * 1024, end - 4)
      const piece = new Uint8Array(await file.slice(cursor, pieceEnd).arrayBuffer())
      if (piece.byteLength !== pieceEnd - cursor) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.truncatedChunk')
      crc = updateCrc32(crc, piece)
      if (data.length !== 0) data.set(piece, cursor - offset - 8)
    }
    const checksum = await file.slice(end - 4, end).arrayBuffer()
    if (checksum.byteLength !== 4) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.truncatedChunk')
    if (((crc ^ 0xffffffff) >>> 0) !== new DataView(checksum).getUint32(0)) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidChecksum')
    if (chunks === 1) {
      if (type !== 'IHDR' || length !== 13) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidHeader')
      const header = new DataView(data.buffer, data.byteOffset, data.byteLength)
      const width = header.getUint32(0); const height = header.getUint32(4); const depth = data[8]!; const color = data[9]!
      const validDepth = (color === 0 && [1, 2, 4, 8, 16].includes(depth)) ||
        (color === 2 && [8, 16].includes(depth)) || (color === 3 && [1, 2, 4, 8].includes(depth)) ||
        ((color === 4 || color === 6) && [8, 16].includes(depth))
      if (width === 0 || height === 0 || width > 32_768 || height > 32_768 || width * height > 100_000_000 ||
          !validDepth || data[10] !== 0 || data[11] !== 0 || (data[12] !== 0 && data[12] !== 1)) {
        return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidHeaderFields')
      }
      sawHeader = true
    } else if (type === 'IHDR') return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.duplicateHeader')
    if (type === 'IDAT') sawImageData = true
    let workflowBytes: Uint8Array | undefined
    let keyword: string | undefined
    if (type === 'tEXt') {
      const separator = data.indexOf(0)
      keyword = separator < 0 ? undefined : new TextDecoder().decode(data.subarray(0, separator))
      if (metadataKeyword(keyword)) {
        workflowBytes = data.subarray(separator + 1)
      }
    } else if (type === 'iTXt') {
      const keywordEnd = data.indexOf(0)
      keyword = keywordEnd < 0 ? undefined : new TextDecoder().decode(data.subarray(0, keywordEnd))
      if (metadataKeyword(keyword)) {
        if (keywordEnd + 3 > data.length) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.malformedText')
        const compressed = data[keywordEnd + 1]
        const compressionMethod = data[keywordEnd + 2]
        let cursor = keywordEnd + 3
        const languageEnd = data.indexOf(0, cursor)
        if (compressed !== 0 || compressionMethod !== 0 || languageEnd < 0) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.compressedText')
        const language = data.subarray(cursor, languageEnd)
        if (![...language].every((byte) => byte === 0x2d || byte >= 0x30 && byte <= 0x39 || byte >= 0x41 && byte <= 0x5a || byte >= 0x61 && byte <= 0x7a)) {
          return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidLanguage')
        }
        cursor = languageEnd + 1
        const translatedEnd = data.indexOf(0, cursor)
        if (translatedEnd < 0) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.malformedText')
        try { new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(cursor, translatedEnd)) }
        catch { return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidTranslatedKeyword') }
        workflowBytes = data.subarray(translatedEnd + 1)
      }
    }
    if (workflowBytes !== undefined) {
      if (workflowBytes.byteLength > MAX_WORKFLOW_BYTES) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.metadataTooLarge', { keyword: keyword! })
      if ((keyword === 'workflow' ? workflow : keyword === 'prompt' ? prompt : dinkster) !== undefined) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.duplicateMetadata', { keyword: keyword! })
      try {
        const decoded = decodeJson(workflowBytes)
        if (keyword === 'workflow') workflow = decoded
        else if (keyword === EMBEDDED_DINKSTER_WORKFLOW_KEY) dinkster = decoded
        else {
          if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidPrompt')
          prompt = decoded as JsonObject
        }
      } catch {
        return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidJson', { keyword: keyword! })
      }
    }
    offset = end
    if (type === 'IEND') {
      if (length !== 0 || offset !== file.size || !sawHeader || !sawImageData) return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.invalidEnd')
      workflow = dinkster ?? workflow
      return { kind: 'image', mediaType: 'image/png', ...(workflow !== undefined ? { embeddedWorkflow: workflow } : {}), ...(prompt !== undefined ? { embeddedPrompt: prompt } : {}) }
    }
  }
  return rejected('fileDrop.invalidPngMetadata', 'fileDrop.png.missingEnd')
}

interface Classifier {
  readonly classify: (bytes: Uint8Array, file: Pick<File, 'size' | 'slice'>) => FileDropClassification | undefined | Promise<FileDropClassification | undefined>
}

const transportExtensions = ['.ts', '.mts', '.m2ts']
export const transportCandidate = (file: File) => file.type === 'video/mp2t' || transportExtensions.some((ext) => file.name.toLowerCase().endsWith(ext))
export const pickerAccept = (types: readonly string[]) => (types.includes('video/*') ? [...types, ...transportExtensions] : types).join(',')

// Match the engine's bounded TS/M2TS framing and video PES check. The four
// arrival-time bytes in M2TS can themselves look like another file signature.
function transportVideo(bytes: Uint8Array, size: number): boolean {
  if (bytes.length < size * 3) return false
  let video = false
  for (let end = size; end <= bytes.length; end += size) {
    const start = end - 188
    const control = bytes[start + 3]! & 0x30
    if (bytes[start] !== 0x47 || !control) return false
    if (!(bytes[start + 1]! & 0x40) || !(control & 0x10)) continue
    const payload = start + 4 + (control & 0x20 ? 1 + bytes[start + 4]! : 0)
    if (payload + 9 <= end && startsWith(bytes.subarray(payload), [0, 0, 1]) &&
      (bytes[payload + 3]! & 0xf0) === 0xe0 && (bytes[payload + 6]! & 0xc0) === 0x80) video = true
  }
  return video
}

/** Ordered, data-only ingress registry. Entries classify bytes and never dispatch plugin code. */
const CLASSIFIERS: readonly Classifier[] = [
  { classify: (bytes) => transportVideo(bytes, 188) || transportVideo(bytes, 192) ? { kind: 'video', mediaType: 'video/mp2t' } : undefined },
  {
    classify: async (bytes, file) => {
      let first = 0
      while (first < bytes.length && [9, 10, 13, 32].includes(bytes[first]!)) first += 1
      if (first < bytes.length && bytes[first] !== 0x7b && bytes[first] !== 0x5b) return undefined
      if (file.size > MAX_JSON_BYTES) return rejected('fileDrop.jsonTooLarge', 'fileDrop.jsonTooLarge')
      try { return { kind: 'workflow', document: decodeJson(new Uint8Array(await file.slice(0, file.size).arrayBuffer())) } }
      catch { return rejected('fileDrop.invalidJson', 'fileDrop.invalidJson') }
    },
  },
  {
    classify: async (bytes, file) => {
      if (!startsWith(bytes, PNG_SIGNATURE)) return undefined
      return pngWorkflow(file)
    },
  },
  { classify: (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]) ? { kind: 'image', mediaType: 'image/jpeg' } : undefined },
  { classify: (bytes) => /^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6))) ? { kind: 'image', mediaType: 'image/gif' } : undefined },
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
  if (!Number.isSafeInteger(file.size) || file.size <= 0) return rejected('fileDrop.invalidSize', 'fileDrop.invalidSize')
  if (/\.(?:latent|safetensors)$/i.test(file.name)) {
    const result = await readLatentMetadata(file)
    return result.ok
      ? { kind: 'latent', metadata: result.metadata }
      : { kind: 'rejected', code: 'fileDrop.invalidLatent', failure: result.failure }
  }
  let bytes: Uint8Array
  try { bytes = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer()) }
  catch { return rejected('fileDrop.readFailed', 'fileDrop.readFailed') }
  try {
    for (const classifier of CLASSIFIERS) {
      const result = await classifier.classify(bytes, file)
      if (result === undefined) continue
      if ((result.kind === 'image' || result.kind === 'video') && result.mediaType !== 'image/png' && result.mediaType !== 'image/gif' && result.mediaType !== 'video/mp2t') {
        const embedded = await readEmbeddedWorkflow(file, result.mediaType)
        if (embedded?.workflow !== undefined) {
          return { ...result, embeddedWorkflow: embedded.workflow, ...(embedded.prompt !== undefined ? { embeddedPrompt: embedded.prompt } : {}) }
        }
      }
      return result
    }
  } catch { return rejected('fileDrop.readFailed', 'fileDrop.readFailed') }
  return rejected('fileDrop.unsupported', 'fileDrop.noLoader')
}

/** The catalog node and its file field that a dropped file of this type becomes. */
export interface DropLoader {
  readonly schema: NodeSchema
  readonly input: InputSpec
}

const assetAccept = (item: InputSpec): readonly string[] | undefined => {
  const accept = item.widget?.options['accept']
  return Array.isArray(accept) && accept.every((value) => typeof value === 'string') ? accept : undefined
}

const visibleAssetField = (item: InputSpec): item is InputSpec & { readonly widget: NonNullable<InputSpec['widget']> } =>
  item.hidden !== true && item.widget !== undefined && widgetValueOf(item.widget) === 'file'

/**
 * The loader whose one visible file field takes this media type. A loader
 * naming the type exactly wins over one taking its whole family, and a field
 * that declares another media kind never takes it.
 */
export function dropLoader(schemas: Iterable<NodeSchema>, mediaType: string, name: string): DropLoader | undefined {
  let fallback: DropLoader | undefined
  const family = mediaType.slice(0, mediaType.indexOf('/'))
  const kind = ['image', 'audio', 'video'].includes(family) ? `media/${family}` : undefined
  for (const schema of schemas) {
    if (searchVisibilityOf(schema) !== 'normal') continue
    const matching = inputsOf(schema).filter((item) => {
      if (!visibleAssetField(item) || item.widget.place === true || item.widget.selection === true) return false
      if (kind !== undefined && item.widget.kind !== undefined && item.widget.kind !== kind) return false
      const accept = assetAccept(item)
      return accept !== undefined && mediaAcceptsFile(accept, mediaType, name)
    })
    if (matching.length !== 1) continue
    const candidate = { schema, input: matching[0]! }
    if (mediaAcceptsFile(assetAccept(matching[0]!)!.filter((pattern) => !pattern.endsWith('/*')), mediaType, name)) return candidate
    fallback ??= candidate
  }
  return fallback
}

/** The loader whose one visible folder field reads files of this type, as several dropped pictures become. */
export function dropFolderLoader(schemas: Iterable<NodeSchema>, mediaType: string): DropLoader | undefined {
  for (const schema of schemas) {
    if (searchVisibilityOf(schema) !== 'normal') continue
    const matching = inputsOf(schema).filter((item) => visibleAssetField(item) &&
      item.widget.place === true && mediaAcceptsFile(assetAccept(item) ?? [], mediaType, ''))
    if (matching.length === 1) return { schema, input: matching[0]! }
  }
  return undefined
}

/** One undo step that adds the loader at `position` holding `value`. */
export function dropLoaderInvocation(graphId: string, position: { readonly x: number; readonly y: number }, loader: DropLoader, value: Json): CommandInvocation {
  const values = { ...(initialValuesOf(loader.schema) as Record<string, Json>), [loader.input.id]: value }
  return {
    command: 'batch',
    params: { invocations: [{ command: 'node.add', params: { graphId, type: loader.schema.type, position, values } }] } as unknown as Json,
  }
}
