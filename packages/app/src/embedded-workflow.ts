import type { JsonObject } from '@dinkster/core'

const MAX_METADATA_BYTES = 16 * 1024 * 1024
const MAX_JSON_BYTES = 1024 * 1024
const MAX_ELEMENTS = 100_000
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** Savers write the Dinkster document a run was made from under this key, beside ComfyUI's `workflow`. */
export const EMBEDDED_DINKSTER_WORKFLOW_KEY = 'dinkster_workflow'

type Metadata = { workflow?: unknown; prompt?: JsonObject; dinkster?: unknown }
const METADATA_KEYS: readonly string[] = ['workflow', 'prompt', EMBEDDED_DINKSTER_WORKFLOW_KEY]
type Box = { type: number; start: number; end: number }

const text = (bytes: Uint8Array): string => utf8.decode(bytes).replace(/\0+$/, '')
const prefix = (bytes: Uint8Array, value: string): boolean =>
  bytes.length >= value.length && [...value].every((character, index) => bytes[index] === character.charCodeAt(0))
const object = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value)

function addJson(result: Metadata, key: string, value: string): void {
  key = key.toLowerCase()
  if (key !== 'workflow' && key !== 'prompt' && key !== EMBEDDED_DINKSTER_WORKFLOW_KEY) return
  if (new TextEncoder().encode(value).length > MAX_JSON_BYTES) throw new Error('JSON exceeds limit')
  const parsed: unknown = JSON.parse(value)
  if (key === 'workflow') result.workflow = parsed
  else if (key === EMBEDDED_DINKSTER_WORKFLOW_KEY) result.dinkster = parsed
  else if (object(parsed)) result.prompt = parsed
}

function readExif(bytes: Uint8Array, result: Metadata): void {
  if (prefix(bytes, 'Exif\0\0')) bytes = bytes.subarray(6)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const order = view.getUint16(0)
  if (order !== 0x4949 && order !== 0x4d4d) throw new Error('Invalid TIFF byte order')
  const little = order === 0x4949
  const u16 = (at: number): number => view.getUint16(at, little)
  const u32 = (at: number): number => view.getUint32(at, little)
  if (u16(2) !== 42) throw new Error('Invalid TIFF header')
  const visited = new Set<number>()
  const ifd = (at: number, depth: number): void => {
    if (depth > 4 || visited.has(at)) throw new Error('Invalid EXIF directory')
    visited.add(at)
    const count = u16(at)
    if (at + 2 + count * 12 + 4 > bytes.length) throw new Error('Truncated EXIF directory')
    for (let index = 0; index < count; index += 1) {
      const entry = at + 2 + index * 12
      const tag = u16(entry)
      const kind = u16(entry + 2)
      const length = u32(entry + 4)
      if (tag === 0x8769 && kind === 4 && length === 1) {
        ifd(u32(entry + 8), depth + 1)
        continue
      }
      if (kind !== 1 && kind !== 2 && kind !== 7) continue
      const start = length <= 4 ? entry + 8 : u32(entry + 8)
      if (start + length > bytes.length) throw new Error('Truncated EXIF value')
      if (tag !== 0x9286 && kind !== 2) continue
      let value = bytes.subarray(start, start + length)
      if (tag !== 0x9286 && !METADATA_KEYS.some((key) => prefix(value, `${key}:`))) continue
      let decoded: string
      if (tag === 0x9286 && prefix(value, 'ASCII\0\0\0')) value = value.subarray(8)
      if (tag === 0x9286 && prefix(value, 'UNICODE\0')) {
        decoded = new TextDecoder(little ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(value.subarray(8)).replace(/\0+$/, '')
      } else decoded = text(value)
      if (tag === 0x9286) {
        const metadata: unknown = JSON.parse(decoded)
        if (object(metadata)) {
          for (const key of METADATA_KEYS) {
            const json = metadata[key]
            if (typeof json === 'string') addJson(result, key, json)
          }
        }
      } else {
        const colon = decoded.indexOf(':')
        if (colon >= 0) addJson(result, decoded.slice(0, colon), decoded.slice(colon + 1))
      }
    }
  }
  ifd(u32(4), 0)
}

function boxes(bytes: Uint8Array, start = 0, end = bytes.length): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const found: Box[] = []
  while (start < end) {
    if (start + 8 > end || found.length >= MAX_ELEMENTS) throw new Error('Invalid MP4 boxes')
    let size = view.getUint32(start)
    let header = 8
    if (size === 1) {
      if (start + 16 > end) throw new Error('Truncated MP4 box')
      size = Number(view.getBigUint64(start + 8))
      header = 16
    } else if (size === 0) size = end - start
    if (!Number.isSafeInteger(size) || size < header || start + size > end) throw new Error('Invalid MP4 box size')
    found.push({ type: view.getUint32(start + 4), start: start + header, end: start + size })
    start += size
  }
  return found
}

function readMp4Meta(bytes: Uint8Array, result: Metadata): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const children = boxes(bytes, 4)
  const handler = children.find((box) => box.type === 0x68646c72)
  if (handler === undefined || handler.start + 12 > handler.end || text(bytes.subarray(handler.start + 8, handler.start + 12)) !== 'mdta') return
  const keysBox = children.find((box) => box.type === 0x6b657973)
  const listBox = children.find((box) => box.type === 0x696c7374)
  if (keysBox === undefined || listBox === undefined) return
  if (keysBox.start + 8 > keysBox.end) throw new Error('Truncated MP4 keys')
  const count = view.getUint32(keysBox.start + 4)
  const keys = boxes(bytes, keysBox.start + 8, keysBox.end)
  if (keys.length !== count) throw new Error('Invalid MP4 keys')
  for (const item of boxes(bytes, listBox.start, listBox.end)) {
    const key = keys[item.type - 1]
    if (key === undefined || key.type !== 0x6d647461) continue
    const name = text(bytes.subarray(key.start, key.end))
    if (!METADATA_KEYS.includes(name.toLowerCase())) continue
    for (const data of boxes(bytes, item.start, item.end)) {
      if (data.type !== 0x64617461) continue
      if (data.start + 8 > data.end || view.getUint32(data.start) !== 1) throw new Error('Invalid MP4 text data')
      addJson(result, name, text(bytes.subarray(data.start + 8, data.end)))
    }
  }
}

/** Read saver metadata without decoding or loading image and video payloads. */
export async function readEmbeddedWorkflow(
  file: Pick<File, 'size' | 'slice'>,
  mediaType: 'image/jpeg' | 'image/webp' | 'video/mp4' | 'video/webm',
): Promise<{ readonly workflow?: unknown; readonly prompt?: JsonObject } | undefined> {
  try {
    if (!Number.isSafeInteger(file.size) || file.size <= 0) return undefined
    let elements = 0
    let metadataBytes = 0
    const result: Metadata = {}
    const step = (): void => {
      if (++elements > MAX_ELEMENTS) throw new Error('Container exceeds traversal limit')
    }
    const read = async (start: number, length: number, metadata = false): Promise<Uint8Array> => {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || start + length > file.size) throw new Error('Invalid file range')
      if (metadata) metadataBytes += length
      if (length > MAX_METADATA_BYTES || metadataBytes > MAX_METADATA_BYTES) throw new Error('Metadata exceeds limit')
      const bytes = new Uint8Array(await file.slice(start, start + length).arrayBuffer())
      if (bytes.length !== length) throw new Error('Truncated file')
      return bytes
    }
    if (mediaType === 'image/jpeg') {
      const signature = await read(0, 2)
      if (signature[0] !== 0xff || signature[1] !== 0xd8) return undefined
      let at = 2
      while (at < file.size) {
        step()
        const marker = await read(at, 2)
        if (marker[0] !== 0xff) throw new Error('Invalid JPEG marker')
        if (marker[1] === 0xff) { at += 1; continue }
        if (marker[1] === 0xda || marker[1] === 0xd9) break
        if (marker[1] === 1 || (marker[1]! >= 0xd0 && marker[1]! <= 0xd7)) { at += 2; continue }
        const sizeBytes = await read(at + 2, 2)
        const size = new DataView(sizeBytes.buffer).getUint16(0)
        if (size < 2 || at + 2 + size > file.size) throw new Error('Invalid JPEG segment')
        if (marker[1] === 0xe1 && size >= 8 && prefix(await read(at + 4, 6), 'Exif\0\0')) {
          readExif(await read(at + 4, size - 2, true), result)
        }
        at += 2 + size
      }
    } else if (mediaType === 'image/webp') {
      const header = await read(0, 12)
      if (text(header.subarray(0, 4)) !== 'RIFF' || text(header.subarray(8)) !== 'WEBP') return undefined
      const end = new DataView(header.buffer).getUint32(4, true) + 8
      if (end !== file.size) throw new Error('Invalid WebP length')
      let at = 12
      while (at < end) {
        step()
        const chunk = await read(at, 8)
        const size = new DataView(chunk.buffer).getUint32(4, true)
        const next = at + 8 + size + (size & 1)
        if (next > end) throw new Error('Truncated WebP chunk')
        if (text(chunk.subarray(0, 4)) === 'EXIF') readExif(await read(at + 8, size, true), result)
        at = next
      }
    } else if (mediaType === 'video/mp4') {
      const walk = async (start: number, end: number, depth: number): Promise<void> => {
        if (depth > 3) throw new Error('MP4 nesting exceeds limit')
        while (start < end) {
          step()
          const header = await read(start, 8)
          const view = new DataView(header.buffer)
          let size = view.getUint32(0)
          let length = 8
          if (size === 1) {
            size = Number(new DataView((await read(start + 8, 8)).buffer).getBigUint64(0))
            length = 16
          } else if (size === 0) size = end - start
          if (!Number.isSafeInteger(size) || size < length || start + size > end) throw new Error('Invalid MP4 box')
          const kind = text(header.subarray(4))
          if ((depth === 0 && kind === 'moov') || (depth === 1 && kind === 'udta')) await walk(start + length, start + size, depth + 1)
          else if ((depth === 1 || depth === 2) && kind === 'meta') readMp4Meta(await read(start + length, size - length, true), result)
          start += size
        }
      }
      await walk(0, file.size, 0)
    } else {
      const vint = async (at: number, id: boolean): Promise<{ value: number; length: number; unknown: boolean }> => {
        const first = (await read(at, 1))[0]!
        let mask = 0x80
        let length = 1
        while (mask !== 0 && (first & mask) === 0) { mask >>= 1; length += 1 }
        if (mask === 0 || length > (id ? 4 : 8)) throw new Error('Invalid EBML integer')
        const bytes = await read(at, length)
        let value = BigInt(id ? first : first & (mask - 1))
        for (let index = 1; index < length; index += 1) value = (value << 8n) | BigInt(bytes[index]!)
        const unknown = !id && value === (1n << BigInt(7 * length)) - 1n
        if (!unknown && value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('EBML size exceeds safe range')
        return { value: Number(value), length, unknown }
      }
      const walk = async (start: number, end: number, parent: number, depth: number): Promise<void> => {
        if (depth > 8) throw new Error('EBML nesting exceeds limit')
        let name: string | undefined
        let value: string | undefined
        while (start < end) {
          step()
          const id = await vint(start, true)
          const size = await vint(start + id.length, false)
          const data = start + id.length + size.length
          const next = size.unknown ? end : data + size.value
          if (data > end || next > end || (size.unknown && id.value !== 0x18538067)) throw new Error('Invalid EBML size')
          const container = (parent === 0 && id.value === 0x18538067) ||
            (parent === 0x18538067 && id.value === 0x1254c367) ||
            (parent === 0x1254c367 && id.value === 0x7373) ||
            ((parent === 0x7373 || parent === 0x67c8) && id.value === 0x67c8)
          if (container) await walk(data, next, id.value, depth + 1)
          else if (parent === 0x67c8 && (id.value === 0x45a3 || id.value === 0x4487)) {
            const decoded = text(await read(data, next - data, true))
            if (id.value === 0x45a3) name = decoded
            else value = decoded
          }
          start = next
        }
        if (name !== undefined && value !== undefined) addJson(result, name, value)
      }
      const signature = await read(0, 4)
      if (new DataView(signature.buffer).getUint32(0) !== 0x1a45dfa3) return undefined
      await walk(0, file.size, 0, 0)
    }
    const workflow = result.dinkster ?? result.workflow
    return workflow !== undefined || result.prompt !== undefined
      ? { ...(workflow !== undefined ? { workflow } : {}), ...(result.prompt !== undefined ? { prompt: result.prompt } : {}) }
      : undefined
  } catch {
    return undefined
  }
}
