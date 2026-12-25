/**
 * Peek-preview candidates: which (runtime node, output) pairs a scene node's
 * preview panel should try to render from a bound NATIVE execution via
 * GET /api/values renditions.
 *
 * Two sources, strict precedence:
 * - a node that ran in the bound execution shows its OWN recorded outputs
 *   (per-output summaries from node_finished/node_cached, or hydrated job
 *   result descriptors for target nodes) - never a neighbor's;
 * - a node with NO recorded presence in the run (newly added or rewired
 *   after it) falls back to its PRODUCERS: the same companion source map
 *   that powers propagated widget values names the (node, output) driving
 *   each input, so an Image Preview wired to a past run's output can render
 *   that output immediately, before ever executing.
 *
 * Inline scalars are excluded: they already display as companion values,
 * and a scalar type has no rendition to render. Document nodes resolve to
 * runtime ids through the view's occurrence mapping (`runtimeIdsOf`, same
 * rule as companion producers): nested views peek the navigated instance's
 * occurrences, and an unknown instance path abstains. Candidates carry the
 * RUNTIME id - /api/values wants it verbatim.
 *
 * peekCandidatesFor is pure derivation over store state - no fetching.
 * fetchPeekRendition is the candidate->bytes loop the host runs, kept here
 * (decode-free) so its transient-vs-definitive miss contract is testable.
 */

import { defaultRenditionOf } from '@dinkster/client'
import type { DinksterValuesClient, RenditionInfo, RenditionResult, ValuePeekResult, ValueQuery, ValueDescriptor, ValuePeekOptions, RenditionOptions } from '@dinkster/client'
import { parseAssetTypeId, parseListTypeId, elaborateInterface, elabOutputsOf } from '@dinkster/core'
import type { CompanionSourceMap, ElaboratedInterface, NodeProgress, NodeSchema, TypeExpr } from '@dinkster/core'
import { isModel3dMime } from './model3d-mime.js'
import { isFile3dType } from './file3d-preview.js'

/** Runtime identity of one output to peek (jobId comes from the execution). */
export interface PeekCandidate {
  readonly node: string
  readonly output: string
  readonly declaredIntent?: true
  readonly mediaKind?: 'image' | 'video' | 'audio' | 'model3d'
  readonly model3d?: { readonly cameraOutput?: string; readonly modelsOutput?: string }
}

export const mediaKindOfType = (type: TypeExpr): 'image' | 'video' | 'audio' | 'model3d' | undefined => {
  if (type.kind === 'list' || type.kind === 'asset') return mediaKindOfType(type.element)
  if (type.kind !== 'concrete') return undefined
  if (type.name === 'VIDEO') return 'video'
  if (type.name === 'AUDIO') return 'audio'
  if (isFile3dType(type.name)) return 'model3d'
  const name = type.name.toLowerCase()
  return name === 'image' || name.endsWith('.image') || name === 'mask' || name.endsWith('.mask')
    ? 'image'
    // SPLAT renders through the model3d pipeline via its PLY rendition.
    : name === 'model3d' || name === 'splat' || name.endsWith('.model3d') || name.endsWith('.splat') ? 'model3d' : undefined
}

/** Explicit final-output preview intent, preserving declaration order. */
export function declaredPreviewCandidates(
  schema: NodeSchema | undefined,
  runtimeIds: readonly string[],
  elaborated?: ElaboratedInterface,
): readonly PeekCandidate[] {
  if (schema === undefined) return []
  const activeOutputs = elabOutputsOf(elaborated ?? elaborateInterface(schema, { values: {} }))
    .filter((item) => item.kept === undefined && item.wireable !== false)
    .map((item) => item.spec)
  const outputs = activeOutputs.filter((item) => item.preview === true)
  return runtimeIds.flatMap((node) => outputs.map((output) => {
    const mediaKind = mediaKindOfType(output.type)
    const metadataOutput = (name: string): string | undefined => activeOutputs.find((item) =>
      item.type.kind === 'concrete' && item.type.name === name)?.id
    const cameraOutput = mediaKind === 'model3d' ? metadataOutput('LOAD3D_CAMERA') : undefined
    const modelsOutput = mediaKind === 'model3d' ? metadataOutput('LOAD3D_MODEL_INFO') : undefined
    return { node, output: output.id, declaredIntent: true as const, ...(mediaKind === undefined ? {} : { mediaKind }),
      ...(cameraOutput === undefined && modelsOutput === undefined ? {} : { model3d: {
        ...(cameraOutput === undefined ? {} : { cameraOutput }), ...(modelsOutput === undefined ? {} : { modelsOutput }),
      } }) }
  }))
}

const renderableMime = (mime: string): boolean =>
  mime.startsWith('image/') || mime === 'video/mp4' || mime === 'video/webm' || mime === 'audio/wav' ||
  isModel3dMime(mime)

const definitiveStatus = (status: number): boolean => status === 404 || status === 406 || status === 410

const validMediaBytes = (mime: string, bytes: ArrayBuffer): boolean => {
  const b = new Uint8Array(bytes)
  if (mime === 'video/mp4') return b.length >= 8 && String.fromCharCode(...b.slice(4, 8)) === 'ftyp'
  if (mime === 'video/webm') return b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3
  if (mime === 'audio/wav') return b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WAVE'
  if (mime === 'model/gltf-binary') {
    return b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'glTF' &&
      b[4] === 2 && b[5] === 0 && b[6] === 0 && b[7] === 0
  }
  if (mime === 'model/ply') {
    // The magic line is "ply" plus a newline; Windows-written files use CRLF.
    return b.length >= 4 && String.fromCharCode(...b.slice(0, 3)) === 'ply' &&
      (b[3] === 0x0a || (b[3] === 0x0d && b[4] === 0x0a))
  }
  return true
}

/**
 * Budget for browser metadata validation across ONE whole candidate
 * sequence. The deadline is shared: candidates that never emit media
 * events cannot each wait a full timeout, so one preview row's total
 * validation wait never scales with candidate count.
 */
export const MEDIA_VALIDATION_BUDGET_MS = 10_000

/** Structural subset of DinksterValuesClient the loader needs (fakeable). */
export interface PeekValues {
  imageUrl?(query: ValueQuery, batch: number): string
  peek(query: ValueQuery, options?: ValuePeekOptions): Promise<ValuePeekResult>
  rendition(query: ValueQuery, kind: string, options?: RenditionOptions): Promise<RenditionResult>
  playback?: DinksterValuesClient['playback']
}

export interface PeekImageBatch {
  readonly descriptor: ValueDescriptor
  readonly query: ValueQuery
  readonly rendition: RenditionInfo
  readonly thumbnail?: RenditionInfo | undefined
  readonly count: number
  readonly items?: readonly PeekImageBatch[]
  /** Present for a list of lists of pictures. */
  readonly nesting?: ListNesting
}

export function imageThumbnail(renditions: readonly RenditionInfo[]) {
  return renditions.find((info) => info.kind === 'thumbnail' && info.mime === 'image/png' &&
    info.parameters?.includes('size') && info.parameters.includes('batch'))
}

/**
 * A list of lists: the fewest and most items of the lists at each depth,
 * outermost first, the kind of the innermost items, and the steps at which
 * a new innermost list starts.
 */
export interface ListNesting {
  readonly levels: readonly (readonly [number, number])[]
  readonly typeId: string
  readonly starts: readonly number[]
}

/** The fewest and most items of the lists at each level, outermost first. */
const levelRanges = (lengths: readonly (readonly number[])[]): (readonly [number, number])[] =>
  lengths.map((level) => [Math.min(...level), Math.max(...level)] as const)

/** Steps of a list of items at which a new inner list starts; each item spans `count` steps. */
export function listStartsOf(items: readonly { readonly element: readonly number[]; readonly count: number }[]): number[] {
  const parent = (element: readonly number[]) => JSON.stringify(element.slice(0, -1))
  const starts: number[] = []
  let offset = 0
  items.forEach((item, index) => {
    if (index > 0 && parent(item.element) !== parent(items[index - 1]!.element)) starts.push(offset)
    offset += item.count
  })
  return starts
}

export class ImageBatchUnsupportedError extends Error {
  readonly negativeCache = true
  constructor() { super('IMAGE batch preview unavailable: engine does not advertise the PNG batch parameter.') }
}

/** A known empty media value has no picture rendition to request. */
export function emptyMediaKind(descriptor: {
  readonly typeId: string
  readonly length?: number | undefined
  readonly meta?: Readonly<Record<string, unknown>> | undefined
}): 'image' | 'mask' | 'video' | undefined {
  let typeId = descriptor.typeId
  for (let inner = parseListTypeId(typeId); inner !== undefined; inner = parseListTypeId(typeId)) typeId = inner
  const kind = /(?:^|\.)(image|mask|video)$/i.exec(parseAssetTypeId(typeId) ?? typeId)?.[1]?.toLowerCase() as 'image' | 'mask' | 'video' | undefined
  if (kind === undefined) return undefined
  const shape = descriptor.meta?.['shape']
  const effective = descriptor.meta?.['effective'] as Readonly<Record<string, unknown>> | undefined
  return descriptor.length === 0 || (kind === 'video' ? effective?.['frame_count'] === 0 : Array.isArray(shape) && shape[0] === 0)
    ? kind : undefined
}

/** Image batches ([B,H,W,C]), mask batches ([B,H,W]) and Points frames are pageable. */
export function imageBatchCount(descriptor: ValueDescriptor): number | undefined {
  if (descriptor.typeId === 'POINTS') {
    const count = descriptor.meta?.['frameCount']
    return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : undefined
  }
  const kind = /(?:^|\.)(image|mask)$/i.exec(parseAssetTypeId(descriptor.typeId) ?? descriptor.typeId)?.[1]?.toLowerCase()
  if (kind === undefined) return undefined
  const shape = descriptor.meta?.['shape']
  if (!Array.isArray(shape)) return undefined
  if (kind === 'image' ? shape.length !== 4 || ![1, 2, 3, 4].includes(shape[3] as number) : shape.length !== 3) return undefined
  return shape.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0) ? shape[0] as number : undefined
}

/**
 * Fetch the first renderable rendition among candidates, in order. Every
 * refusal is a structured outcome, so a miss is an exhausted loop, not an
 * exception from the client - the throw here carries `transient`:
 * - false (definitive): every candidate refused for a content reason
 *   (not-retained, evicted, scalar-only, no renditions...) - the host may
 *   negative-cache the source key;
 * - true: at least one candidate failed on transport ('http-error') - the
 *   host must NOT negative-cache; a later refresh retries.
 */
export async function fetchPeekRendition(
  values: PeekValues,
  jobId: string,
  candidates: readonly PeekCandidate[],
  validate?: (result: { readonly bytes: ArrayBuffer; readonly mime: string }, deadline?: number) => Promise<boolean>,
  options?: { readonly batchIndex?: number; readonly elementIndex?: number; readonly posterOnly?: boolean; readonly signal?: AbortSignal; readonly onType?: (typeId: string) => void },
): Promise<{
  readonly bytes: ArrayBuffer
  readonly mime: string
  readonly node: string
  readonly output: string
  readonly count?: number
  readonly nesting?: ListNesting
  readonly colorTransform?: string
  readonly previewOnly?: true
  readonly playback?: NonNullable<Awaited<ReturnType<DinksterValuesClient['playback']>>>
  readonly imageBatch?: PeekImageBatch
  readonly empty?: ValueDescriptor
  readonly file3d?: { readonly manifest: unknown; readonly typeId: string; readonly camera?: unknown; readonly models?: unknown }
  readonly video?: { readonly query: ValueQuery; readonly descriptor: ValueDescriptor; readonly renditions: readonly RenditionInfo[]; readonly notice?: string }
  readonly audio?: { readonly descriptor: ValueDescriptor; readonly query: ValueQuery; readonly renditions: readonly RenditionInfo[] }
}> {
  let negativeCache = candidates.length > 0
  let missingValues = 0
  let videoNotice: string | undefined
  // One absolute deadline for ALL candidate validations, started when the
  // first validation begins (fetch time does not consume the budget).
  let validationDeadline: number | undefined
  let publicationDeadline: number | undefined
  const published = async <T extends ValuePeekResult | RenditionResult>(request: () => Promise<T>): Promise<T> => {
    for (;;) {
      options?.signal?.throwIfAborted()
      const result = await request()
      if (result.available || result.status !== 409 || result.reason !== 'not-complete') return result
      // A running response can arrive after terminal publication. Do not
      // permanently replace this candidate with a lower-priority output.
      publicationDeadline ??= Date.now() + 10_000
      if (Date.now() >= publicationDeadline) {
        throw Object.assign(new Error('Preview publication is still pending'), { transient: true, negativeCache: false })
      }
      await new Promise<void>((resolve, reject) => {
        const signal = options?.signal
        const abort = (): void => { clearTimeout(timer); reject(signal?.reason) }
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, 100)
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) { signal.removeEventListener('abort', abort); abort() }
      })
    }
  }
  for (const c of candidates) {
    options?.signal?.throwIfAborted()
    let query: ValueQuery = { jobId, nodeId: c.node, outputId: c.output }
    let peeked = await published(() => values.peek(query, options))
    if (!peeked.available) {
      if (peeked.reason === 'not-retained' || peeked.reason === 'evicted') missingValues++
      if (!definitiveStatus(peeked.status)) negativeCache = false
      continue
    }
    const rootQuery = query
    const rootPeek = peeked
    options?.onType?.(rootPeek.descriptor.typeId)
    if (emptyMediaKind(peeked.descriptor) !== undefined) return {
      bytes: new ArrayBuffer(0), mime: '', node: c.node, output: c.output, empty: peeked.descriptor,
    }
    let count = peeked.descriptor.length
    // The first item of a list, searching every inner list in order, so an
    // empty inner list does not hide the items after it.
    let visited = 0
    const firstItem = async (element: readonly number[], peek: ValuePeekResult): Promise<{ element: readonly number[]; peek: ValuePeekResult } | undefined> => {
      if (!peek.available || peek.descriptor.length === undefined) return { element, peek }
      if (element.length >= 32) throw Object.assign(new Error('List preview has too many levels'), { negativeCache: true })
      for (let index = 0; index < peek.descriptor.length; index++) {
        if (++visited > 4096) throw Object.assign(new Error('List preview has too many items'), { negativeCache: true })
        const child = [...element, index]
        const found = await firstItem(child, await published(() => values.peek({ ...rootQuery, element: child }, options)))
        if (found !== undefined) return found
      }
      return undefined
    }
    const first = await firstItem([], rootPeek)
    if (first === undefined) {
      const empty = { ...rootPeek.descriptor, length: 0 }
      if (emptyMediaKind(empty) !== undefined) return {
        bytes: new ArrayBuffer(0), mime: '', node: c.node, output: c.output, empty,
      }
      negativeCache = false
      continue
    }
    const depth = first.element.length
    if (depth > 0) query = { ...rootQuery, element: [...first.element] }
    peeked = first.peek
    if (!peeked.available) {
      if (!definitiveStatus(peeked.status)) negativeCache = false
      continue
    }
    // A list of lists steps over every innermost item in order, outer
    // items first. Only lists are peeked to learn their lengths; the items
    // themselves are read when shown.
    let listItem = false
    let nesting: ListNesting | undefined
    if (count !== undefined && imageBatchCount(peeked.descriptor) === undefined) {
      const listLengths: number[][] = Array.from({ length: depth }, () => [])
      const lengths = async (element: readonly number[], level: number): Promise<number[][]> => {
        if (level === depth) return [[...element]]
        let length = rootPeek.descriptor.length!
        if (level > 0) {
          const peek = await published(() => values.peek({ ...rootQuery, element: [...element] }, options))
          if (!peek.available || peek.descriptor.length === undefined) {
            throw Object.assign(new Error('List preview unavailable'), { negativeCache: !peek.available && definitiveStatus(peek.status) })
          }
          length = peek.descriptor.length
        }
        listLengths[level]!.push(length)
        const items: number[][] = []
        for (let index = 0; index < length; index++) {
          items.push(...await lengths([...element, index], level + 1))
          if (items.length > 4096) throw Object.assign(new Error('List preview has too many items'), { negativeCache: true })
        }
        return items
      }
      const items = depth > 1 ? await lengths([], 0) : Array.from({ length: count }, (_, index) => [index])
      if (depth > 1) {
        nesting = {
          levels: levelRanges(listLengths),
          typeId: peeked.descriptor.typeId,
          starts: listStartsOf(items.map((element) => ({ element, count: 1 }))),
        }
      }
      count = items.length
      const selected = items[Math.max(0, Math.min(options?.elementIndex ?? options?.batchIndex ?? 0, count - 1))]
      if (selected !== undefined && JSON.stringify(selected) !== JSON.stringify(first.element)) {
        query = { ...rootQuery, element: selected }
        peeked = await published(() => values.peek(query, options))
        if (!peeked.available) {
          if (!definitiveStatus(peeked.status)) negativeCache = false
          continue
        }
      }
      listItem = true
    }
    let imageItems: PeekImageBatch[] | undefined
    let imageNesting: ListNesting | undefined
    let selectedBatchIndex = listItem ? 0 : options?.batchIndex ?? 0
    if (count !== undefined && imageBatchCount(peeked.descriptor) !== undefined) {
      imageItems = []
      const listLengths: number[][] = []
      const pending: { query: ValueQuery; peek?: ValuePeekResult; depth: number }[] = [{ query: rootQuery, peek: rootPeek, depth: 0 }]
      while (pending.length > 0) {
        options?.signal?.throwIfAborted()
        const entry = pending.pop()!
        const peek = entry.peek ?? await published(() => values.peek(entry.query, options))
        if (!peek.available) throw Object.assign(new Error('Image list preview unavailable'), { negativeCache: definitiveStatus(peek.status) })
        const descriptor = peek.descriptor
        if (descriptor.length !== undefined) {
          if (entry.depth >= 32) throw Object.assign(new Error('Image list nesting exceeds preview limit'), { negativeCache: true })
          ;(listLengths[entry.depth] ??= []).push(descriptor.length)
          for (let index = descriptor.length - 1; index >= 0; index--) {
            const childQuery = { ...entry.query, element: [...(entry.query.element ?? []), index] }
            pending.push({ query: childQuery, depth: entry.depth + 1 })
          }
          continue
        }
        const imageCount = imageBatchCount(descriptor)
        const rendition = defaultRenditionOf(peek.renditions.filter((info) =>
          info.kind === 'png' && info.mime === 'image/png' && (imageCount === 1 || info.parameters?.includes('batch'))))
        if (imageCount === undefined || rendition === undefined) throw new ImageBatchUnsupportedError()
        imageItems.push({ query: entry.query, descriptor, rendition, thumbnail: imageThumbnail(peek.renditions), count: imageCount })
      }
      const itemDepth = imageItems[0]?.query.element?.length ?? 0
      if (itemDepth > 1) {
        imageNesting = {
          levels: levelRanges(listLengths.slice(0, itemDepth)),
          typeId: imageItems[0]!.descriptor.typeId,
          starts: listStartsOf(imageItems.map((item) => ({ element: item.query.element ?? [], count: item.count }))),
        }
      }
      const total = imageItems.reduce((sum, item) => sum + item.count, 0)
      selectedBatchIndex = Math.max(0, Math.min(selectedBatchIndex, total - 1))
      for (const item of imageItems) {
        if (selectedBatchIndex < item.count) {
          query = item.query
          peeked = { available: true, descriptor: item.descriptor, renditions: item.thumbnail ? [item.rendition, item.thumbnail] : [item.rendition] }
          break
        }
        selectedBatchIndex -= item.count
      }
    }
    if (isFile3dType(peeked.descriptor.typeId)) {
      const info = peeked.renditions.find((entry) => entry.kind === 'manifest' && entry.mime === 'application/json')
      if (!info) continue
      const result = await published(() => values.rendition(query, info.kind, {
        descriptor: peeked.descriptor,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        ...(info.version === undefined ? {} : { rendererVersion: info.version }),
      }))
      options?.signal?.throwIfAborted()
      if (!result.available) {
        if (!definitiveStatus(result.status)) negativeCache = false
        continue
      }
      if (result.mime !== info.mime || result.fingerprint !== peeked.descriptor.fingerprint) continue
      let manifest: unknown
      try { manifest = JSON.parse(new TextDecoder().decode(result.bytes)) }
      catch { continue }
      if (manifest === null) continue
      const metadata = async (output: string | undefined, typeId: string): Promise<unknown> => {
        if (output === undefined) return undefined
        const metadataQuery = { jobId, nodeId: c.node, outputId: output }
        const peek = await values.peek(metadataQuery, options)
        if (!peek.available || peek.descriptor.typeId !== typeId) throw new Error('3D preview metadata is unavailable')
        const info = peek.renditions.find((entry) => entry.kind === 'json' && entry.mime === 'application/json')
        if (!info) throw new Error('3D preview metadata has no JSON rendition')
        const result = await values.rendition(metadataQuery, info.kind, {
          descriptor: peek.descriptor,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
          ...(info.version === undefined ? {} : { rendererVersion: info.version }),
        })
        options?.signal?.throwIfAborted()
        if (!result.available || result.mime !== info.mime || result.fingerprint !== peek.descriptor.fingerprint) {
          throw new Error('3D preview metadata identity changed')
        }
        return JSON.parse(new TextDecoder().decode(result.bytes)) as unknown
      }
      const camera = await metadata(c.model3d?.cameraOutput, 'LOAD3D_CAMERA')
      const models = await metadata(c.model3d?.modelsOutput, 'LOAD3D_MODEL_INFO')
      return { bytes: result.bytes, mime: result.mime, node: c.node, output: c.output,
        file3d: { manifest, typeId: peeked.descriptor.typeId, ...(camera === undefined ? {} : { camera }),
          ...(models === undefined ? {} : { models }) }, ...(count === undefined ? {} : { count }) }
    }
    const imageCount = imageBatchCount(peeked.descriptor)
    const batchRenditions = peeked.renditions.filter((rendition) => rendition.kind === 'png' && rendition.mime === 'image/png' && rendition.parameters?.includes('batch'))
    if (imageCount !== undefined && imageCount > 1 && batchRenditions.length === 0) throw new ImageBatchUnsupportedError()
    const batchCount = batchRenditions.length > 0 ? imageCount : undefined
    const thumbnail = batchCount === undefined ? undefined : imageThumbnail(peeked.renditions)
    const batchQuery = query
    const renditionOptions = {
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
      ...(batchCount === undefined ? {} : { batch: Math.max(0, Math.min(selectedBatchIndex, batchCount - 1)) }),
    }
    const audio = c.mediaKind === 'audio' || (parseAssetTypeId(peeked.descriptor.typeId) ?? peeked.descriptor.typeId) === 'AUDIO'
    if (audio) return {
      bytes: new ArrayBuffer(0), mime: 'audio/wav', node: c.node, output: c.output,
      ...(count !== undefined ? { count } : {}),
      audio: { descriptor: peeked.descriptor, query, renditions: peeked.renditions },
    }
    const video = c.mediaKind === 'video' || (parseAssetTypeId(peeked.descriptor.typeId) ?? peeked.descriptor.typeId) === 'VIDEO'
    if (video && !options?.posterOnly && peeked.playback !== undefined && values.playback) {
      const source = await values.playback(query, peeked.descriptor, options?.signal ? { signal: options.signal } : {})
      if (source) return {
        bytes: new ArrayBuffer(0), mime: source.mime, node: c.node, output: c.output,
        playback: source, previewOnly: true,
        ...(count === undefined ? {} : { count }),
        video: { query, descriptor: peeked.descriptor, renditions: peeked.renditions },
      }
    }
    // Unqualified originals and transports retain the bounded preview/poster path.
    const renditions = video
      ? (options?.posterOnly ? ['poster'] : ['preview', 'poster']).flatMap((kind) => peeked.renditions.filter((rendition) => rendition.kind === kind))
      : batchCount !== undefined
        ? batchRenditions
        : [defaultRenditionOf(peeked.renditions)].filter((rendition) => rendition !== undefined)
    if (renditions.length === 0 && !video) negativeCache = false
    if (video && renditions.length === 0) videoNotice = 'No bounded video preview or poster is advertised'
    let notice: string | undefined
    for (const original of renditions) {
      const info = thumbnail ?? original
      const { kind } = info
      if (batchCount !== undefined) {
        const meta = peeked.descriptor.meta!
        const shape = peeked.descriptor.typeId === 'POINTS'
          ? [batchCount, meta['height'] as number, meta['width'] as number]
          : meta['shape'] as number[]
        const maxEdge = info.limits?.['maxEdge']
        const scale = maxEdge !== undefined && maxEdge > 0 ? Math.min(1, maxEdge / Math.max(shape[1]!, shape[2]!)) : 1
        if (Math.ceil(shape[1]! * scale) * Math.ceil(shape[2]! * scale) > 16 * 1024 * 1024) {
          throw Object.assign(new Error('Image exceeds the 16 megapixel preview budget'), { negativeCache: true })
        }
      }
      options?.signal?.throwIfAborted()
      const rendition = await published(() => values.rendition(query, kind, {
        ...renditionOptions,
        ...(thumbnail ? { size: 512 } : {}),
        descriptor: peeked.descriptor,
        ...(info.version !== undefined ? { rendererVersion: info.version } : {}),
      }))
      options?.signal?.throwIfAborted()
      if (!rendition.available) {
        if (!definitiveStatus(rendition.status)) negativeCache = false
        notice = `${kind} unavailable. ${rendition.error}`
        if (video) videoNotice = notice
        continue
      }
      if (batchCount !== undefined && rendition.bytes.byteLength > 64 * 1024 * 1024) throw Object.assign(new Error('Image exceeds the 64 MB preview budget'), { negativeCache: true })
      if (!renderableMime(rendition.mime) || !validMediaBytes(rendition.mime, rendition.bytes)) {
        negativeCache = false
        continue
      }
      if (validate !== undefined) {
        validationDeadline ??= Date.now() + MEDIA_VALIDATION_BUDGET_MS
        if (!await validate(rendition, validationDeadline)) {
          negativeCache = false
          continue
        }
      }
      return {
        bytes: rendition.bytes,
        mime: rendition.mime,
        node: c.node,
        output: c.output,
        ...(imageItems !== undefined ? {
          count: imageItems.reduce((sum, item) => sum + item.count, 0),
          imageBatch: { descriptor: peeked.descriptor, query: batchQuery, rendition: original, thumbnail,
            count: imageItems.reduce((sum, item) => sum + item.count, 0), items: imageItems,
            ...(imageNesting === undefined ? {} : { nesting: imageNesting }) },
          ...(imageNesting === undefined ? {} : { nesting: imageNesting }),
        } : listItem && count !== undefined ? { count, ...(nesting === undefined ? {} : { nesting }) } : batchCount !== undefined ? { count: batchCount, imageBatch: { descriptor: peeked.descriptor, query: batchQuery, rendition: original, thumbnail, count: batchCount } } : count !== undefined ? { count } : {}),
        ...(rendition.colorTransform !== undefined ? { colorTransform: rendition.colorTransform } : {}),
        ...(video ? { previewOnly: true as const } : {}),
        ...(video ? { video: { query, descriptor: peeked.descriptor, renditions: peeked.renditions, ...(notice === undefined ? {} : { notice }) } } : {}),
      }
    }
  }
  throw Object.assign(new Error(videoNotice ?? 'no renderable output'), {
    transient: !negativeCache, negativeCache, videoNotice,
    notKept: candidates.length > 0 && missingValues === candidates.length,
  })
}

/** An inline scalar summary/descriptor renders as a companion, not imagery. */
const hasInlineScalar = (v: unknown): boolean => {
  if (typeof v !== 'object' || v === null) return false
  const value = (v as { value?: unknown }).value
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

export function peekCandidatesFor(args: {
  /** Current graph's companion sources only when producer fallback is eligible. */
  readonly sources: CompanionSourceMap | undefined
  /** Bound execution's per-node progress (runtime node id keyed). */
  readonly execNodes: Readonly<Record<string, NodeProgress>> | undefined
  /** Bound execution's hydrated job-result outputs (target nodes only). */
  readonly execOutputs: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined
  readonly nodeId: string
  /**
   * Runtime ids a document node owns (occurrence mapping): in the CURRENT
   * view, or in `instancePath` for a producer read across a subgraph wall.
   * Undefined = unknown instance path: abstain.
   */
  readonly runtimeIdsOf: ((nodeId: string, instancePath?: readonly string[]) => readonly string[]) | undefined
  /** Runtime region id -> visible output id -> backend state-port output id. */
  readonly outputAliases?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** Schema/interface output order. Unknown output ids follow in event order. */
  readonly outputOrder?: readonly string[]
}): readonly PeekCandidate[] {
  const resolve = args.runtimeIdsOf
  if (!resolve) return []
  const { nodeId } = args

  // Own outputs win: union of event summaries and hydrated descriptors,
  // across every runtime occurrence the node owns in this view.
  const ownIds = resolve(nodeId)
  const out: PeekCandidate[] = []
  let ran = false
  for (const rid of ownIds) {
    if (args.execNodes?.[rid] !== undefined) ran = true
    const own = new Map<string, unknown>()
    for (const [id, d] of Object.entries(args.execOutputs?.[rid] ?? {})) own.set(id, d)
    for (const [id, s] of Object.entries(args.execNodes?.[rid]?.outputs ?? {})) own.set(id, s)
    if (own.size > 0) ran = true
    const order = new Map((args.outputOrder ?? []).map((id, index) => [args.outputAliases?.[rid]?.[id] ?? id, index]))
    out.push(...[...own.entries()]
      .filter(([, v]) => !hasInlineScalar(v))
      .map(([output], eventIndex) => ({ node: rid, output, eventIndex }))
      .sort((a, b) => args.outputOrder === undefined
        ? a.output.localeCompare(b.output)
        : (order.get(a.output) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.output) ?? Number.MAX_SAFE_INTEGER) || a.eventIndex - b.eventIndex)
      .map(({ node, output }) => ({ node, output })))
  }
  // The node ran (or has recorded outputs): its own imagery or nothing.
  if (ran) return out

  // Producer fallback: inputs driven by nodes that DID run in this execution.
  const seen = new Set<string>()
  const ports = args.sources?.get(nodeId)
  if (!ports) return out
  for (const [, source] of [...ports.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (source.kind !== 'producer') continue
    for (const rid of resolve(source.node, source.instancePath)) {
      const output = args.outputAliases?.[rid]?.[source.output] ?? source.output
      const produced =
        args.execNodes?.[rid]?.outputs?.[output] ?? args.execOutputs?.[rid]?.[output]
      if (produced === undefined || hasInlineScalar(produced)) continue
      const key = `${rid}\u0000${output}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ node: rid, output })
    }
  }
  return out
}
