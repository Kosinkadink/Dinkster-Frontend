/**
 * A node that previews whatever is plugged into it declares a preview output
 * of open type. Pictures, masks, sound and video use the ordinary
 * media path; every other kind is drawn here by what it is: text, numbers,
 * switches, json, a list of those, or the facts of a kind with no picture.
 */

import { typeIdDisplayLabel, type NodePreview, type NodeValueContent } from '@dinkster/canvas'
import { inputsOf, outputsOf, parseListTypeId, t, type Json, type NodeSchema, type TypeDisplayNames } from '@dinkster/core'
import type { DinksterValuesClient, ValueDescriptor, ValueQuery } from '@dinkster/client'
import type { ListNesting } from './peek-preview.js'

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
): boolean => MEDIA.test(baseTypeOf(typeId)) && value.length !== 0 && !silentAudio(typeId, value.meta)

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
  const view = valueViewOf(descriptor, names, full)
  return { kind: 'value', value: view.content, ...(view.caption === undefined ? {} : { caption: view.caption }) }
}

/** The message shown before there is a value: nothing wired, or a run is needed. */
export function waitingValuePreview(wired: boolean): NodePreview {
  return { kind: 'value', value: { kind: 'message', message: t(wired ? 'preview.value.run' : 'preview.value.connect') } }
}
