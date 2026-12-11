/**
 * A node that previews whatever is plugged into it declares a preview output
 * of open type. Pictures, masks, sound and video use the ordinary
 * media path; every other kind is drawn here by what it is: text, numbers,
 * switches, json, a list of those, or the facts of a kind with no picture.
 */

import { typeIdDisplayLabel, type NodePreview, type NodeValueContent, type NodeValueRegion } from '@dinkster/canvas'
import { inputsOf, outputsOf, parseListTypeId, t, type Json, type NodeSchema, type TypeDisplayNames } from '@dinkster/core'
import type { DinksterValuesClient, ValueDescriptor, ValueQuery } from '@dinkster/client'
import { emptyMediaKind, imageBatchCount, type ListNesting } from './peek-preview.js'

/** The open-typed preview output that marks a node drawing any kind. */
export function anyKindPreviewOutput(schema: NodeSchema | undefined): string | undefined {
  if (schema === undefined) return undefined
  return outputsOf(schema).find((output) =>
    output.preview === true && output.type.kind === 'variable')?.id
}

/** The input whose value the any-kind preview output shows: the one sharing its type variable. */
export function anyKindPreviewInput(schema: NodeSchema): string | undefined {
  const output = outputsOf(schema).find((item) => item.id === anyKindPreviewOutput(schema))
  if (output?.type.kind !== 'variable') return undefined
  const templateId = output.type.templateId
  return inputsOf(schema).find((input) => input.type.kind === 'variable' && input.type.templateId === templateId)?.id
}

/** The view of a value known before a run (typed text, numbers, a switch), or undefined. */
export function estimatedValuePreview(value: Json | undefined): NodePreview | undefined {
  const typeId = typeof value === 'string' ? 'STRING' : typeof value === 'boolean' ? 'BOOLEAN'
    : typeof value === 'number' ? 'FLOAT' : undefined
  if (typeId === undefined) return undefined
  const view = valueViewOf({ typeId, value: value as string | number | boolean }, undefined)
  return { kind: 'value', value: view.content, state: 'estimate', ...(view.caption === undefined ? {} : { caption: view.caption }) }
}

const MEDIA = /(?:^|\.)(?:image|mask|audio|video)$/i
const baseTypeOf = (typeId: string): string => {
  let base = typeId
  for (let inner = parseListTypeId(base); inner !== undefined; inner = parseListTypeId(base)) base = inner
  return base
}
/** Sound that lasts no time at all. */
const silentAudio = (typeId: string, meta: Readonly<Record<string, unknown>> | undefined): boolean =>
  typeId === 'AUDIO' && meta?.['duration'] === 0

/**
 * True when the media path draws this value. An empty list and sound that
 * lasts no time have nothing to draw, so they read as "Nothing to show."
 */
export const drawnAsMedia = (
  typeId: string,
  value: { readonly length?: number | undefined; readonly meta?: Readonly<Record<string, unknown>> | undefined } = {},
): boolean => MEDIA.test(baseTypeOf(typeId)) && value.length !== 0 &&
  emptyMediaKind({ typeId, ...value }) === undefined && !silentAudio(typeId, value.meta)

const SCALAR_NOUN: Readonly<Record<string, string>> = {
  STRING: 'text',
  INT: 'number',
  FLOAT: 'number',
  BOOLEAN: 'switch',
  COMBO: 'text',
}
/** Kinds with a picture or sound, named in the facts of an empty list of them. */
const MEDIA_NOUN: Readonly<Record<string, string>> = {
  IMAGE: 'image',
  MASK: 'mask',
  AUDIO: 'audio',
  VIDEO: 'video',
}
const JSON_TYPES = new Set(['DICT', 'ARRAY', 'json'])

/**
 * A kind's name as pins show it: its registered display name, or else its id
 * read the way a pin reads an unlabelled id ("LATENT" -> "latent").
 */
const kindName = (typeId: string, names: TypeDisplayNames | undefined): string => {
  const inner = parseListTypeId(typeId)
  if (inner !== undefined) return `list<${kindName(inner, names)}>`
  const label = typeIdDisplayLabel(typeId, names)
  return label === typeId ? typeId.replaceAll('_', ' ').toLowerCase() : label
}

const characters = (text: string): number => [...text].length
const scalarText = (value: unknown): string =>
  typeof value === 'boolean' ? t(value ? 'preview.value.on' : 'preview.value.off') : String(value ?? '')
const counted = (key: string, count: number): string => t(key, { count, amount: String(count) })

/**
 * The shape of a list of lists of pictures or masks, outermost first: "1 list
 * of 2 masks", "2 lists of 1 to 3 images".
 */
export function nestedListFacts(nesting: Pick<ListNesting, 'levels' | 'typeId'>): string | undefined {
  const noun = MEDIA_NOUN[baseTypeOf(nesting.typeId)]
  if (noun !== 'image' && noun !== 'mask') return undefined
  const amount = ([low, high]: readonly [number, number]) => ({ count: high, amount: low === high ? String(high) : `${low}-${high}` })
  const levels = nesting.levels
  let phrase = t(`preview.value.count.${noun}`, amount(levels.at(-1)!))
  for (let level = levels.length - 2; level >= 0; level--) phrase = t('preview.value.lists', { ...amount(levels[level]!), inner: phrase })
  return phrase
}

/** What a value preview shows and the facts line on its caption row. */
export interface ValueView {
  readonly content: NodeValueContent
  readonly caption?: string
}


const factLabel = (key: string): string => key === 'shape' ? t('preview.value.size') : key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
const factText = (key: string, value: unknown): string | undefined => {
  if (key === 'shape' && Array.isArray(value)) return value.join(' x ')
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value) && value.every((item) => typeof item === 'number' || typeof item === 'string')) return value.join(', ')
  return undefined
}

/**
 * The view of one value from its descriptor, with the full text or json
 * where the engine gave it. Pure: the caller fetches.
 */
export function valueViewOf(
  descriptor: Pick<ValueDescriptor, 'typeId' | 'value' | 'length' | 'meta' | 'elements'>,
  names: TypeDisplayNames | undefined,
  full: { readonly text?: string; readonly json?: unknown } = {},
): ValueView {
  const { typeId } = descriptor
  const emptyKind = emptyMediaKind(descriptor)
  if (emptyKind !== undefined) return {
    content: { kind: 'message', message: t('preview.value.nothing'), empty: true },
    caption: emptyKind === 'video' ? t('inNodeTrim.frames', { value: '0' }) : counted(`preview.value.count.${emptyKind}`, 0),
  }
  const listInner = parseListTypeId(typeId)
  if (listInner !== undefined) {
    const count = descriptor.length ?? descriptor.elements?.length ?? 0
    const noun = SCALAR_NOUN[listInner] ?? MEDIA_NOUN[listInner]
    const caption = noun === undefined
      ? t('preview.value.listOf', { count, amount: String(count), kind: kindName(listInner, names) })
      : counted(`preview.value.listOf.${noun}`, count)
    if (count === 0) return { content: { kind: 'message', message: t('preview.value.nothing'), empty: true }, caption }
    if (SCALAR_NOUN[listInner] !== undefined && descriptor.elements !== undefined) {
      return { content: { kind: 'lines', lines: descriptor.elements.map((element) => scalarText(element.value)) }, caption }
    }
    return { content: { kind: 'facts', rows: [[t('preview.value.kind'), kindName(typeId, names)]], message: t('preview.value.noPicture') }, caption }
  }
  if (typeId === 'STRING' || typeId === 'COMBO') {
    const text = full.text ?? (typeof descriptor.value === 'string' ? descriptor.value : '')
    const caption = counted('preview.value.textFacts', characters(text))
    return text.length === 0 ? { content: { kind: 'message', message: t('preview.value.nothing'), empty: true }, caption } : { content: { kind: 'text', text }, caption }
  }
  if (silentAudio(typeId, descriptor.meta)) return { content: { kind: 'message', message: t('preview.value.nothing'), empty: true }, caption: t('preview.value.silentAudio') }
  if (typeId === 'INT' || typeId === 'FLOAT') return { content: { kind: 'lines', lines: [scalarText(descriptor.value)] }, caption: t('preview.value.number') }
  if (typeId === 'BOOLEAN') return { content: { kind: 'lines', lines: [scalarText(descriptor.value)] }, caption: t('preview.value.switch') }
  if (JSON_TYPES.has(typeId) && full.json !== undefined) {
    const empty = full.json === null || (typeof full.json === 'object' && Object.keys(full.json as object).length === 0)
    return { content: empty ? { kind: 'message', message: t('preview.value.nothing'), empty: true } : { kind: 'json', json: full.json }, caption: t('preview.value.json') }
  }
  const label = kindName(typeId, names)
  const rows: (readonly [string, string])[] = [[t('preview.value.kind'), label]]
  for (const [key, value] of Object.entries(descriptor.meta ?? {})) {
    // Which pack made the value is bookkeeping, not a fact about it.
    if (key.startsWith('producer.')) continue
    const text = factText(key, value)
    if (text !== undefined) rows.push([factLabel(key), text])
  }
  return { content: { kind: 'facts', rows, message: t('preview.value.noPicture') }, caption: label }
}

type RegionMaskRecord = NonNullable<NodeValueRegion['mask']>
const COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const propertyText = (value: unknown): string | { readonly colors: readonly string[] } => {
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string' && COLOR.test(item))) return { colors: value as string[] }
  if (typeof value === 'string') return COLOR.test(value) ? { colors: [value] } : JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const regionOf = (item: unknown): NodeValueRegion | undefined => {
  if (!isRecord(item) || !isRecord(item['box'])) return undefined
  const { x, y, width, height } = item['box']
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return undefined
  const mask = item['mask']
  const shape = isRecord(mask) ? mask['shape'] : undefined
  const hasMask = isRecord(mask) && (mask['kind'] === 'packed' || mask['kind'] === 'soft') && typeof mask['data'] === 'string'
    && Array.isArray(shape) && shape.length === 2 && shape.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0)
  return {
    box: { x, y, width, height },
    ...(typeof item['label'] === 'string' && item['label'] !== '' ? { label: item['label'] } : {}),
    ...(typeof item['score'] === 'number' ? { score: item['score'] } : {}),
    ...(hasMask ? { mask: mask as unknown as RegionMaskRecord } : {}),
    properties: isRecord(item['properties'])
      ? Object.entries(item['properties']).map(([key, value]) => [key.replace(/_/g, ' '), propertyText(value)] as const) : [],
  }
}

/**
 * The view of a REGION value from its 'regions' rendition, drawn on
 * `background` when one is given. Undefined when the record is not regions.
 */
export function regionsViewOf(
  record: unknown,
  background?: { readonly width: number; readonly height: number; readonly picture: (index: number, signal: AbortSignal) => Promise<string | undefined> },
): ValueView | undefined {
  if (!isRecord(record) || !Array.isArray(record['frames'])) return undefined
  const frames: NodeValueRegion[][] = []
  for (const items of record['frames'] as unknown[]) {
    if (!Array.isArray(items)) return undefined
    const regions = items.map(regionOf)
    if (regions.some((region) => region === undefined)) return undefined
    frames.push(regions as NodeValueRegion[])
  }
  const all = frames.flat()
  const size = record['image_size']
  const made = Array.isArray(size) && typeof size[0] === 'number' && typeof size[1] === 'number'
    ? { width: size[1], height: size[0] } : undefined
  const masked = all.find((region) => region.mask !== undefined)?.mask
  const frame = made ?? (background && { width: background.width, height: background.height })
    ?? (masked && { width: masked.shape[1], height: masked.shape[0] })
    ?? { width: Math.max(1, ...all.map((region) => Math.ceil(region.box.x + region.box.width))),
      height: Math.max(1, ...all.map((region) => Math.ceil(region.box.y + region.box.height))) }
  // Over several frames the count is of the regions in the first one, as each frame is shown on its own.
  const count = frames[0]?.length ?? 0
  const amount = { count, amount: String(count) }
  const caption = made === undefined ? t('preview.value.regions', amount)
    : t('preview.value.regionsOn', { ...amount, size: `${made.width} x ${made.height}` })
  const content: NodeValueContent = all.length === 0 && background === undefined
    ? { kind: 'message', message: t('preview.value.nothing'), empty: true }
    : { kind: 'regions', frame, frames, ...(background === undefined ? {} : { background: background.picture }) }
  return { content, caption }
}

/**
 * The view of a POINTS value from its 'points' rendition: numbered dots per
 * frame in the picture size they were made for, on `background` when given.
 * Undefined when the record is not points.
 */
export function pointsViewOf(record: unknown, background?: Parameters<typeof regionsViewOf>[1]): ValueView | undefined {
  if (!isRecord(record) || !Array.isArray(record['frames'])) return undefined
  const { width, height } = record
  if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0) return undefined
  const frames: ({ x: number; y: number } | undefined)[][] = []
  for (const items of record['frames'] as unknown[]) {
    if (!Array.isArray(items)) return undefined
    const frame: ({ x: number; y: number } | undefined)[] = []
    for (const item of items) {
      if (!isRecord(item) || typeof item['x'] !== 'number' || typeof item['y'] !== 'number') return undefined
      frame.push(item['visible'] === false ? undefined : { x: item['x'], y: item['y'] })
    }
    frames.push(frame)
  }
  const count = Math.max(0, ...frames.map((frame) => frame.length))
  const caption = t('preview.value.pointsOn', { count, amount: String(count), size: `${width} x ${height}` })
  const content: NodeValueContent = count === 0 && background === undefined
    ? { kind: 'message', message: t('preview.value.nothing'), empty: true }
    : { kind: 'points', frame: { width, height }, frames, ...(background === undefined ? {} : { background: background.picture }) }
  return { content, caption }
}

/** Regions drawn in the node they come from, known before a run. */
export function heldRegionsPreview(record: Json, background?: Parameters<typeof regionsViewOf>[1]): NodePreview | undefined {
  const view = regionsViewOf(record, background)
  return view === undefined ? undefined
    : { kind: 'value', value: view.content, state: 'estimate', ...(view.caption === undefined ? {} : { caption: view.caption }) }
}

/** A region mask as a grayscale PNG data URL, white where it covers the picture. */
export function regionMaskPicture(mask: RegionMaskRecord): string | undefined {
  const [height, width] = mask.shape
  const bytes = Uint8Array.from(atob(mask.data), (char) => char.charCodeAt(0))
  const soft = mask.kind === 'soft' ? new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4)) : undefined
  if (soft === undefined ? bytes.length * 8 < width * height : soft.length < width * height) return undefined
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (context === null) return undefined
  const pixels = context.createImageData(width, height)
  for (let index = 0; index < width * height; index++) {
    // Packed masks are row-major bits, least significant bit first.
    const level = soft === undefined ? (bytes[index >> 3]! >> (index & 7)) & 1 : Math.max(0, Math.min(1, soft[index]!))
    const value = Math.round(level * 255)
    pixels.data[index * 4] = value
    pixels.data[index * 4 + 1] = value
    pixels.data[index * 4 + 2] = value
    pixels.data[index * 4 + 3] = 255
  }
  context.putImageData(pixels, 0, 0)
  return canvas.toDataURL('image/png')
}

/** The text that "Copy as text" puts on the clipboard, for the kinds that offer it. */
export function copyTextOf(content: NodeValueContent): string | undefined {
  if (content.kind === 'text') return content.text
  if (content.kind === 'json') return JSON.stringify(content.json, null, 4)
  return undefined
}

/** A recorded value loaded through GET /api/values and turned into its view. */
export async function loadValuePreview(
  values: DinksterValuesClient,
  query: ValueQuery,
  names: TypeDisplayNames | undefined,
  signal?: AbortSignal,
  /** The picture regions are drawn on: Preview's "drawn" output. */
  background?: ValueQuery,
): Promise<NodePreview> {
  const peek = await values.peek(query, signal === undefined ? {} : { signal })
  if (!peek.available) {
    throw Object.assign(new Error(peek.error), { negativeCache: [400, 404, 406, 410].includes(peek.status) })
  }
  const { descriptor, renditions } = peek
  const full: { text?: string; json?: unknown } = {}
  const fetchText = async (kind: string): Promise<string | undefined> => {
    if (!renditions.some((entry) => entry.kind === kind)) return undefined
    const result = await values.rendition(query, kind, { descriptor, ...(signal === undefined ? {} : { signal }) })
    return result.available ? new TextDecoder().decode(result.bytes) : undefined
  }
  if (descriptor.typeId === 'STRING') {
    const text = await fetchText('text')
    if (text !== undefined) full.text = text
  } else if (JSON_TYPES.has(descriptor.typeId)) {
    const text = await fetchText('json')
    if (text !== undefined) full.json = JSON.parse(text) as unknown
  }
  if (descriptor.typeId === 'REGION' || descriptor.typeId === 'POINTS') {
    const regions = descriptor.typeId === 'REGION'
    const text = await fetchText(regions ? 'regions' : 'points')
    const pictures = text === undefined || background === undefined ? undefined : await backgroundPictures(values, background, signal)
    const record = text === undefined ? undefined : JSON.parse(text) as unknown
    const view = record === undefined ? undefined : regions ? regionsViewOf(record, pictures) : pointsViewOf(record, pictures)
    if (view !== undefined) return { kind: 'value', value: view.content, ...(view.caption === undefined ? {} : { caption: view.caption }) }
  }
  const view = valueViewOf(descriptor, names, full)
  return { kind: 'value', value: view.content, ...(view.caption === undefined ? {} : { caption: view.caption }) }
}

/**
 * The pictures of an image value, one per frame: their size, and frame
 * `index`'s picture as an object URL (the last picture past the end).
 */
async function backgroundPictures(values: DinksterValuesClient, query: ValueQuery, signal: AbortSignal | undefined) {
  const peek = await values.peek(query, signal === undefined ? {} : { signal })
  if (!peek.available) return undefined
  const count = imageBatchCount(peek.descriptor)
  const shape = peek.descriptor.meta?.['shape'] as readonly number[] | undefined
  const info = peek.renditions.find((entry) => entry.kind === 'png' && entry.mime === 'image/png' && (count === 1 || entry.parameters?.includes('batch')))
  if (count === undefined || shape === undefined || info === undefined) return undefined
  const { descriptor } = peek
  return {
    width: shape[2]!, height: shape[1]!,
    picture: async (index: number, frameSignal: AbortSignal) => {
      const result = await values.rendition(query, info.kind, { descriptor, signal: frameSignal,
        ...(count === 1 ? {} : { batch: Math.min(index, count - 1) }),
        ...(info.version === undefined ? {} : { rendererVersion: info.version }) })
      return result.available ? URL.createObjectURL(new Blob([result.bytes], { type: result.mime })) : undefined
    },
  }
}

/** The message shown before there is a value: nothing wired, or a run is needed. */
export function waitingValuePreview(wired: boolean): NodePreview {
  return { status: 'loading', statusMessage: t(wired ? 'preview.value.run' : 'preview.value.connect') }
}
