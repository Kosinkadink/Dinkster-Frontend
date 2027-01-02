/**
 * GET /api/values client (Dinkster native peek, backend commit a58cdb6):
 * retrieve a completed job's output values and media renditions.
 *
 * Contract highlights this module encodes:
 * - Lookup identity is (clientId, jobId, nodeId, outputId) - the RUNTIME
 *   node id verbatim, region iteration paths like 'r[3]/node' included.
 *   Fingerprints identify content; ETags are opaque rendition variant tags.
 * - Values resolve from the run's own retained result/cache identity: a
 *   peek can only ever see the exact value that run saw, or a structured
 *   refusal - never a newer value. Refusals are data, not exceptions
 *   (unknown-job / not-retained / evicted / not-complete / no-rendition /
 *   bad-element / type-not-loadable...); the reason vocabulary is open,
 *   so unknown reasons pass through for generic display.
 * - Renditions are immutable for a normalized selector set and ETag. The
 *   LRU-capped cache keeps selector variants separate. Rendition kinds are
 *   registry-extensible - negotiate against the descriptor's declared
 *   "renditions" list, never hardcode png.
 * - Descriptors mirror job-result output descriptors: recursive for lists
 *   (per-level cap 64 with elementsTruncated; length is always the FULL
 *   count), inline "value" only for registered scalar types.
 */

import { parseAssetTypeId } from '@dinkster/core'
import type { FetchLike } from './connection-contract.js'
import { fetchRequest, RequestFailure, requestFetch, requestFailureReason } from './request-failure.js'
import { ExecutionRoutes, type ExecutionValueQuery } from './routes/execution.js'
import { parseResultAssetOffer, type ResultAssetOffer } from './result-asset-offer.js'
import { routeFailure, routeLabel } from './http-endpoint.js'
import { resolveVideoSource } from './media-resolver.js'

// ---------------------------------------------------------------------------
// Wire shapes (decoded, normalized)
// ---------------------------------------------------------------------------

export interface ValueQuery {
  readonly jobId: string
  /** Runtime node id exactly as events reported it ('r[3]/node' ok). */
  readonly nodeId: string
  readonly outputId: string
  /** Nested-list indices, applied left to right (list<list<..>> descent). */
  readonly element?: readonly number[]
}

export interface ValuePeekOptions {
  readonly signal?: AbortSignal
}

export type ThumbnailSize = 128 | 256 | 512

export interface RenditionOptions {
  /** Exact admitted descriptor whose reader owns this request, including cache hits. */
  readonly descriptor?: ValueDescriptor
  /** Tensor batch index, independent of ValueQuery.element list descent. */
  readonly batch?: number
  readonly size?: ThumbnailSize
  /** Advertised provider version, used only for local cache identity. */
  readonly rendererVersion?: string
  /** A zero-based frame index, or a timestamp such as "1.25s". */
  readonly frame?: number | `${number}s`
  /** Relative decoded pictures, clamped after resolving the explicit frame base. */
  readonly offset?: number
  readonly thumbs?: number
  readonly waveform?: { readonly width: number; readonly height: number }
  readonly window?: { readonly start: number; readonly duration: number }
  readonly signal?: AbortSignal
}

export interface ValueDescriptor {
  readonly typeId: string
  /** Immutable content identity; rendition ETags are opaque variant tags. */
  readonly fingerprint: string
  readonly meta?: Readonly<Record<string, unknown>>
  /** Inline scalar (same policy as event summaries): present iff registered. */
  readonly value?: string | number | boolean
  /** Full element count (lists only), even when elements are truncated. */
  readonly length?: number
  /** Recursive element descriptors, capped per level (64). */
  readonly elements?: readonly ValueDescriptor[]
  readonly elementsTruncated?: boolean
}

export interface RenditionInfo {
  readonly kind: string
  readonly mime: string
  /** Opaque immutable selector for this rendition implementation. */
  readonly cacheKey?: string
  readonly default?: boolean
  readonly version?: string
  /** Only explicitly advertised parameters are supported; absence grants none. */
  readonly parameters?: readonly string[]
  readonly defaults?: Readonly<Record<string, string>>
  readonly limits?: Readonly<Record<string, number>>
}

/** Structured refusal: expected outcomes, not errors. Vocabulary is open. */
export interface ValueRefusal {
  readonly available: false
  /** 'unknown-job' | 'unknown-output' | 'not-retained' | 'bad-element' |
   *  'not-complete' | 'evicted' | 'no-rendition' | 'type-not-loadable' |
   *  'malformed-response' | 'http-error' | future reasons. */
  readonly reason: string
  readonly status: number
  readonly error: string
  readonly previewLimit?: 'bytes' | 'duration'
  /** For 'no-rendition': the kinds that ARE available. */
  readonly renditions?: readonly RenditionInfo[]
  /** Kind-only refusal declarations, without inventing MIME or capabilities. */
  readonly renditionKinds?: readonly string[]
}

export type ValuePeekResult =
  | { readonly available: true; readonly descriptor: ValueDescriptor; readonly renditions: readonly RenditionInfo[]; readonly resultOffer?: ResultAssetOffer; readonly playback?: 'original-or-preview-v1' }
  | ValueRefusal

export type RenditionResult =
  | {
      readonly available: true
      readonly bytes: ArrayBuffer
      readonly mime: string
      readonly kind: string
      /** Exact X-Dinkster-Rendition header; absent stays absent for strict consumers. */
      readonly reportedKind?: string
      readonly fingerprint: string
      readonly typeId?: string
      readonly etag?: string
      /** Display-time transform metadata. Stored rendition bytes are unchanged. */
      readonly colorTransform?: string
      /** Raw response metadata; absent headers do not imply a conversion. */
      readonly sourceTransfer?: string
      readonly previewColorSpace?: string
      /** For example, 'sampled-peak'; not a claim of exhaustive peaks. */
      readonly waveform?: string
      readonly frameIndex?: number
      readonly frameTime?: number
    }
  | ValueRefusal

// ---------------------------------------------------------------------------
// Decode (tolerant on optional fields, strict on identity)
// ---------------------------------------------------------------------------

const rec = (v: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

const scalar = (v: unknown): string | number | boolean | undefined =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) ? v : undefined

/** Strict on typeId/fingerprint (identity), tolerant on the rest. */
function descriptorOf(v: unknown, depth = 0): ValueDescriptor | undefined {
  if (depth > 32) return undefined
  const d = rec(v)
  if (!d) return undefined
  const typeId = typeof d['typeId'] === 'string' ? d['typeId'] : undefined
  const fingerprint = typeof d['fingerprint'] === 'string' ? d['fingerprint'] : undefined
  if (typeId === undefined || fingerprint === undefined) return undefined
  const meta = rec(d['meta'])
  const value = scalar(d['value'])
  // length is the FULL list count; a negative/unsafe count or more inline
  // elements than the declared count is semantically impossible - reject the
  // descriptor rather than let consumers index past the declared list.
  if (d['length'] !== undefined &&
    (typeof d['length'] !== 'number' || !Number.isSafeInteger(d['length']) || d['length'] < 0)) {
    return undefined
  }
  const length = d['length'] as number | undefined
  let elements: ValueDescriptor[] | undefined
  if (Array.isArray(d['elements'])) {
    elements = []
    for (const raw of d['elements']) {
      const element = descriptorOf(raw, depth + 1)
      if (element === undefined) return undefined
      elements.push(element)
    }
    if (length !== undefined && elements.length > length) return undefined
  }
  return {
    typeId,
    fingerprint,
    ...(meta !== undefined ? { meta } : {}),
    ...(value !== undefined ? { value } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(elements !== undefined ? { elements } : {}),
    ...(d['elementsTruncated'] === true ? { elementsTruncated: true } : {}),
  }
}

function renditionsOf(v: unknown): RenditionInfo[] {
  if (!Array.isArray(v)) return []
  const out: RenditionInfo[] = []
  for (const raw of v) {
    const r = rec(raw)
    if (!r) continue
    const kind = typeof r['kind'] === 'string' ? r['kind'] : undefined
    const mime = typeof r['mime'] === 'string' ? r['mime'] : undefined
    if (kind === undefined || mime === undefined) continue
    const cacheKey = typeof r['cacheKey'] === 'string' && r['cacheKey'] !== '' ? r['cacheKey'] : undefined
    const version = typeof r['version'] === 'string' ? r['version'] : undefined
    const parameters = Array.isArray(r['parameters']) && r['parameters'].every((p) => typeof p === 'string')
      ? r['parameters'] as string[] : undefined
    const rawDefaults = rec(r['defaults'])
    const defaults = rawDefaults !== undefined && Object.values(rawDefaults).every((v) => typeof v === 'string')
      ? rawDefaults as Readonly<Record<string, string>> : undefined
    const rawLimits = rec(r['limits'])
    const limits = rawLimits !== undefined && Object.values(rawLimits).every((v) => typeof v === 'number' && Number.isFinite(v))
      ? rawLimits as Readonly<Record<string, number>> : undefined
    out.push({
      kind, mime,
      ...(cacheKey !== undefined ? { cacheKey } : {}),
      ...(r['default'] === true ? { default: true } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(parameters !== undefined ? { parameters } : {}),
      ...(defaults !== undefined ? { defaults } : {}),
      ...(limits !== undefined ? { limits } : {}),
    })
  }
  return out
}

function refusalOf(status: number, body: unknown): ValueRefusal {
  const b = rec(body)
  const reason = typeof b?.['reason'] === 'string'
    ? b['reason']
    : typeof b?.['error'] === 'string'
      ? b['error']
      : 'http-error'
  const error = typeof b?.['message'] === 'string'
    ? b['message']
    : typeof b?.['error'] === 'string'
      ? b['error']
      : requestFailureReason(routeFailure('execution', 'value', status)) ?? 'The value could not be loaded.'
  const renditions = b?.['renditions'] !== undefined ? renditionsOf(b['renditions']) : undefined
  const rawKinds = b?.['renditions']
  const renditionKinds = Array.isArray(rawKinds) && rawKinds.every((kind) => typeof kind === 'string')
    ? rawKinds as string[] : undefined
  return {
    available: false,
    reason,
    status,
    error,
    ...(reason === 'rendition_unavailable' && (b?.['previewLimit'] === 'bytes' || b?.['previewLimit'] === 'duration')
      ? { previewLimit: b['previewLimit'] } : {}),
    ...(renditions !== undefined && renditions.length > 0 ? { renditions } : {}),
    ...(renditionKinds !== undefined ? { renditionKinds } : {}),
  }
}

const localRefusal = (reason: string, error: string): ValueRefusal => ({
  available: false,
  reason,
  status: 0,
  error,
})

const aborted = (): ValueRefusal => localRefusal('aborted', 'request aborted')

const signalAborted = (signal?: AbortSignal): boolean => signal?.aborted === true

const isAbort = (error: unknown, signal?: AbortSignal): boolean =>
  signalAborted(signal) || rec(error)?.['name'] === 'AbortError'

const transportRefusal = (error: unknown, signal?: AbortSignal): ValueRefusal =>
  isAbort(error, signal)
    ? aborted()
    : error instanceof RequestFailure && error.status !== undefined
      ? refusalOf(error.status, error.body)
      : localRefusal('http-error', requestFailureReason(error) ?? 'The engine did not answer.')

async function responseJson(
  response: Response,
  signal?: AbortSignal,
): Promise<{ readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly refusal: ValueRefusal }> {
  if (signalAborted(signal)) return { ok: false, refusal: aborted() }
  try {
    const text = await response.text()
    if (signalAborted(signal)) return { ok: false, refusal: aborted() }
    if (text === '') return { ok: true, body: undefined }
    try {
      return { ok: true, body: JSON.parse(text) as unknown }
    } catch {
      return { ok: true, body: undefined }
    }
  } catch (error) {
    return { ok: false, refusal: transportRefusal(error, signal) }
  }
}

/** Pick the rendition to fetch: explicit default, else the first declared. */
export const defaultRenditionOf = (renditions: readonly RenditionInfo[]): RenditionInfo | undefined =>
  renditions.find((r) => r.default) ?? renditions[0]

// ---------------------------------------------------------------------------
// Asset references in output descriptors
// ---------------------------------------------------------------------------

/** One renderable asset an output descriptor references (CAS digest). */
export interface ImageAssetRef {
  /** blake3:<64 hex> content digest; bytes live at GET /api/assets/{digest}. */
  readonly digest: string
  /** image/* media type recorded on the asset. */
  readonly mediaType: string
  readonly name?: string
}

/** CAS digest shape the backend mints; anything else never keys a fetch. */
const CAS_DIGEST = /^blake3:[0-9a-f]{64}$/

/**
 * Image-bearing asset references in a native output descriptor. Job-result
 * outputs and /api/values descriptors share the shape; hydrated job outputs
 * are stored as raw JSON, so this walks tolerantly. An asset value whose
 * meta carries a well-formed CAS digest and an image/* mediaType identifies
 * a picture. Resolve it through the execution owner's asset view. Tensor
 * values instead need a rendition advertised by the values client.
 * Descends into list elements iteratively with a visited guard, so cyclic
 * or absurdly deep in-memory descriptors cannot hang or overflow;
 * duplicates by digest collapse to the first occurrence.
 */
export function imageAssetRefsOf(descriptor: unknown): readonly ImageAssetRef[] {
  const out: ImageAssetRef[] = []
  const seen = new Set<string>()
  const visited = new WeakSet<object>()
  const stack: unknown[] = [descriptor]
  while (stack.length > 0) {
    const d = rec(stack.pop())
    if (!d) continue
    if (visited.has(d)) continue
    visited.add(d)
    // An asset envelope's typeId is the bare atom OR a typed-asset stamp
    // (asset<comfy.IMAGE> since the backend's declaration migration) - the
    // meta shape (digest/mediaType/name) is identical either way.
    const typeId = d['typeId']
    if (typeId === 'ASSET' || (typeof typeId === 'string' && parseAssetTypeId(typeId) !== undefined)) {
      const meta = rec(d['meta'])
      const digest = typeof meta?.['digest'] === 'string' ? meta['digest'] : undefined
      const mediaType = typeof meta?.['mediaType'] === 'string' ? meta['mediaType'] : undefined
      if (
        digest !== undefined &&
        CAS_DIGEST.test(digest) &&
        mediaType?.startsWith('image/') === true &&
        !seen.has(digest)
      ) {
        seen.add(digest)
        const name = typeof meta?.['name'] === 'string' ? meta['name'] : undefined
        out.push({ digest, mediaType, ...(name !== undefined ? { name } : {}) })
      }
    }
    const elements = d['elements']
    // Reverse push keeps first-occurrence order depth-first left-to-right.
    if (Array.isArray(elements)) for (let i = elements.length - 1; i >= 0; i--) stack.push(elements[i])
  }
  return out
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/** LRU cap for completed immutable rendition reads. */
const RENDITION_CACHE_MAX = 64
const RENDITION_CACHE_BYTES = 64 * 1024 * 1024

interface NormalizedRenditionOptions {
  readonly batch?: string
  readonly size?: string
  readonly frame?: string
  readonly offset?: string
  readonly thumbs?: string
  readonly waveform?: string
  readonly window?: string
  readonly signal?: AbortSignal
}

type CachedRendition = Omit<Extract<RenditionResult, { available: true }>, 'available'>

interface PeekIdentity {
  readonly identity: string
  readonly sequence: number
  readonly cacheKeys: ReadonlyMap<string, string>
  readonly defaultCacheKey?: string
}

export class DinksterValuesClient {
  private readonly clientId: string
  private readonly execution: ExecutionRoutes
  private readonly lifetime: AbortSignal | undefined
  private readonly sharedTransport: boolean
  /** Normalized selectors plus ETag (or advertised/legacy fallback) -> bytes. */
  private readonly renditionCache = new Map<string, CachedRendition>()
  private readonly pendingRenditions = new Map<string, {
    readonly controller: AbortController
    readonly result: Promise<RenditionResult>
    readers: number
  }>()
  /** Query URL and announced identity -> cache key for no-network repeats. */
  private readonly urlCacheKey = new Map<string, string>()
  private readonly peekIdentity = new Map<string, PeekIdentity>()
  private readonly descriptorReaders = new WeakMap<ValueDescriptor, {
    readonly queryUrl: string
    readonly identity: PeekIdentity
  }>()
  private peekSequence = 0
  private peekEpoch = 0

  constructor(opts: { baseUrl: string; clientId: string; fetchFn?: FetchLike; lifetime?: AbortSignal; sharedTransport?: boolean }) {
    this.clientId = opts.clientId
    this.execution = new ExecutionRoutes({ baseUrl: opts.baseUrl,
      fetchFn: opts.fetchFn === undefined ? fetchRequest : requestFetch(opts.fetchFn) })
    this.lifetime = opts.lifetime
    this.sharedTransport = opts.sharedTransport ?? opts.fetchFn === undefined
  }

  private query(query: ValueQuery, rendition?: string, options?: NormalizedRenditionOptions): ExecutionValueQuery {
    return {
      clientId: this.clientId,
      jobId: query.jobId,
      nodeId: query.nodeId,
      outputId: query.outputId,
      ...Object.fromEntries(DinksterValuesClient.selectorParams(query, rendition, options)),
    }
  }

  /** Drag and open use the selected original, never the display blob. */
  imageUrl(query: ValueQuery, batch: number): string {
    return this.execution.valueUrl(this.query(query, 'png', { batch: String(batch) }))
  }

  private static renditionOptions(options: RenditionOptions): NormalizedRenditionOptions | ValueRefusal {
    let batch: string | undefined
    if (options.batch !== undefined) {
      if (!Number.isSafeInteger(options.batch) || options.batch < 0) {
        return localRefusal('invalid-rendition', 'batch index must be a safe nonnegative integer')
      }
      batch = String(options.batch)
    }
    let frame: string | undefined
    if (typeof options.frame === 'number') {
      if (!Number.isSafeInteger(options.frame) || options.frame < 0) {
        return localRefusal('invalid-rendition', 'frame index must be a safe nonnegative integer')
      }
      frame = String(options.frame)
    } else if (options.frame !== undefined) {
      const value = options.frame.slice(0, -1)
      const seconds = Number(value)
      if (!options.frame.endsWith('s') || value.trim() === '' || !Number.isFinite(seconds) || seconds < 0) {
        return localRefusal('invalid-rendition', 'frame timestamp must be a finite nonnegative number followed by s')
      }
      frame = `${seconds}s`
    }

    let offset: string | undefined
    if (options.offset !== undefined) {
      if (frame === undefined || !Number.isInteger(options.offset) || options.offset < -(2 ** 31) || options.offset >= 2 ** 31) {
        return localRefusal('invalid-rendition', 'offset requires a frame and a signed 32-bit integer')
      }
      if (options.offset !== 0) offset = String(options.offset)
    }

    let thumbs: string | undefined
    if (options.thumbs !== undefined) {
      if (!Number.isSafeInteger(options.thumbs) || options.thumbs <= 0) {
        return localRefusal('invalid-rendition', 'thumbs must be a safe positive integer')
      }
      thumbs = String(options.thumbs)
    }

    let waveform: string | undefined
    if (options.waveform !== undefined) {
      const { width, height } = options.waveform
      if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
        return localRefusal('invalid-rendition', 'waveform dimensions must be safe positive integers')
      }
      waveform = `${width}x${height}`
    }

    let window: string | undefined
    if (options.window !== undefined) {
      const { start, duration } = options.window
      if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0) {
        return localRefusal('invalid-rendition', 'window start and duration must be finite, with start nonnegative and duration positive')
      }
      window = `${start},${duration}`
    }

    return {
      ...(batch !== undefined ? { batch } : {}),
      ...(options.size !== undefined ? { size: String(options.size) } : {}),
      ...(frame !== undefined ? { frame } : {}),
      ...(offset !== undefined ? { offset } : {}),
      ...(thumbs !== undefined ? { thumbs } : {}),
      ...(waveform !== undefined ? { waveform } : {}),
      ...(window !== undefined ? { window } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    }
  }

  private static selectorParams(
    query: ValueQuery,
    rendition?: string,
    options: NormalizedRenditionOptions = {},
  ): URLSearchParams {
    const params = new URLSearchParams()
    if (query.element !== undefined && query.element.length > 0) params.set('element', query.element.join(','))
    if (rendition !== undefined) params.set('rendition', rendition)
    if (options.batch !== undefined) params.set('batch', options.batch)
    if (options.size !== undefined) params.set('size', options.size)
    if (options.frame !== undefined) params.set('frame', options.frame)
    if (options.offset !== undefined) params.set('offset', options.offset)
    if (options.thumbs !== undefined) params.set('thumbs', options.thumbs)
    if (options.waveform !== undefined) params.set('waveform', options.waveform)
    if (options.window !== undefined) params.set('window', options.window)
    return params
  }

  /** Client-side guard: element indices must be safe nonnegative integers. */
  private static badElement(query: ValueQuery): ValueRefusal | undefined {
    if (query.element === undefined) return undefined
    if (query.element.every((i) => Number.isSafeInteger(i) && i >= 0)) return undefined
    return {
      available: false,
      reason: 'bad-element',
      status: 0,
      error: `element indices must be safe nonnegative integers: ${query.element.join(',')}`,
    }
  }

  /** Descriptor + declared renditions for one output (or element) of a completed job. */
  async peek(query: ValueQuery, options: ValuePeekOptions = {}): Promise<ValuePeekResult> {
    if (this.lifetime !== undefined) options = { ...options,
      signal: options.signal === undefined ? this.lifetime : AbortSignal.any([this.lifetime, options.signal]) }
    if (options.signal?.aborted === true) return aborted()
    const bad = DinksterValuesClient.badElement(query)
    if (bad) return bad
    const params = this.query(query)
    const queryUrl = this.execution.valueUrl(params)
    const sequence = ++this.peekSequence
    const peekEpoch = this.peekEpoch
    let res: Response
    try {
      res = await this.execution.value(params, { cache: 'no-store', ...(options.signal === undefined ? {} : { signal: options.signal }) })
    } catch (error) {
      return transportRefusal(error, options.signal)
    }
    const decoded = await responseJson(res, options.signal)
    if (!decoded.ok) return decoded.refusal
    const body = decoded.body
    if (!res.ok) return refusalOf(res.status, body)
    const b = rec(body)
    const descriptor = descriptorOf(b?.['descriptor'])
    if (b?.['available'] !== true || descriptor === undefined) {
      return { available: false, reason: 'malformed-response', status: res.status, error: `unrecognized ${routeLabel('execution', 'value')} success payload` }
    }
    const resultOffer = parseResultAssetOffer(b['resultOffer'])
    if (Object.hasOwn(b, 'resultOffer') && (resultOffer === undefined ||
      resultOffer.nodeId !== query.nodeId || resultOffer.outputId !== query.outputId)) {
      return localRefusal('malformed-response', 'Value result offer does not identify the requested parent output')
    }
    const renditions = renditionsOf(b['renditions'])
    const result: ValuePeekResult = { available: true, descriptor, renditions,
      ...(b['playback'] === 'original-or-preview-v1' ? { playback: 'original-or-preview-v1' as const } : {}),
      ...(resultOffer === undefined ? {} : { resultOffer }) }
    if (signalAborted(options.signal)) return aborted()
    const cacheKeys = new Map<string, string>()
    for (const rendition of renditions) {
      if (rendition.cacheKey !== undefined) cacheKeys.set(rendition.kind, rendition.cacheKey)
    }
    const defaultCacheKey = renditions.find((rendition) => rendition.default)?.cacheKey
    const identity: PeekIdentity = {
      identity: JSON.stringify([
        descriptor.fingerprint,
        renditions.map((r) => [r.kind, r.cacheKey, r.version, r.default]),
      ]),
      sequence,
      cacheKeys,
      ...(defaultCacheKey !== undefined ? { defaultCacheKey } : {}),
    }
    this.descriptorReaders.set(descriptor, { queryUrl, identity })
    const announced = this.peekIdentity.get(queryUrl)
    if (sequence < (announced?.sequence ?? 0)) return result
    if (announced === undefined && peekEpoch !== this.peekEpoch) {
      // Lost ordering cannot justify an announcement or retaining bytes after success.
      this.urlCacheKey.clear()
      this.peekEpoch++
      return result
    }
    this.peekIdentity.delete(queryUrl)
    this.peekIdentity.set(queryUrl, identity)
    if (this.peekIdentity.size > RENDITION_CACHE_MAX * 4) {
      this.peekIdentity.delete(this.peekIdentity.keys().next().value!)
      // Forget aliases too, so an evicted announcement cannot revive pre-peek bytes.
      this.urlCacheKey.clear()
      this.peekEpoch++
    }
    return result
  }

  /** Keep value reads bound to their descriptor and query identity. */
  async read<T>(query: ValueQuery, descriptor: ValueDescriptor, consume: () => Promise<T>): Promise<T> {
    this.lifetime?.throwIfAborted()
    const reader = this.descriptorReaders.get(descriptor)
    if (reader?.queryUrl !== this.execution.valueUrl(this.query(query))) throw new Error('Read requires its value descriptor')
    const value = await consume()
    this.lifetime?.throwIfAborted()
    return value
  }

  /** Bounded edited-timeline bytes retain the result's authority, never an asset grant. */
  async playbackWindow(query: ValueQuery, descriptor: ValueDescriptor,
    window: { readonly startMs: number; readonly durationMs: number }, options: ValuePeekOptions = {}): Promise<RenditionResult> {
    const { startMs, durationMs } = window
    if (!Number.isSafeInteger(startMs) || startMs < 0 || !Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 120_000) {
      return localRefusal('invalid-rendition', 'Video windows require nonnegative integer start_ms and duration_ms from 1 to 120000')
    }
    const signal = AbortSignal.any([...(this.lifetime ? [this.lifetime] : []), ...(options.signal ? [options.signal] : [])])
    const queryUrl = this.execution.valueUrl(this.query(query))
    const reader = this.descriptorReaders.get(descriptor)
    const current = () => !signal.aborted && descriptor.typeId === 'VIDEO' && reader?.queryUrl === queryUrl
      && this.peekIdentity.get(queryUrl)?.identity === reader.identity.identity
    if (signal.aborted) return aborted()
    if (!current()) return localRefusal('stale-value', 'Video window requires its current result descriptor')
    const params = { ...this.query(query, 'preview-window/pts-v1'), fingerprint: descriptor.fingerprint,
      start_ms: String(startMs), duration_ms: String(durationMs) }
    let response: Response
    try { response = await this.execution.value(params, { signal, cache: 'no-store' }) }
    catch (cause) { return transportRefusal(cause, signal) }
    if (!current()) {
      await response.body?.cancel()
      return signal.aborted ? aborted() : localRefusal('stale-value', 'Video result changed during its window read')
    }
    if (!response.ok) {
      const decoded = await responseJson(response, signal)
      return decoded.ok ? refusalOf(response.status, decoded.body) : decoded.refusal
    }
    const origin = response.headers.get('X-Dinkster-Frame-Time')
    const frameTime = origin !== null && origin.trim() !== '' ? Number(origin) : NaN
    if (response.redirected || response.headers.get('X-Dinkster-Fingerprint') !== descriptor.fingerprint
      || response.headers.get('X-Dinkster-Type-Id') !== 'VIDEO'
      || response.headers.get('X-Dinkster-Rendition') !== 'preview-window'
      || !Number.isFinite(frameTime) || frameTime < 0
      || !/^video\/mp4(?:\s*;|$)/iu.test(response.headers.get('Content-Type') ?? '')) {
      await response.body?.cancel()
      return localRefusal('malformed-response', 'Video window response does not identify the requested result')
    }
    const body = response.body?.getReader()
    if (!body) return localRefusal('malformed-response', 'Video window has no body')
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await body.read()
        if (done) break
        size += value.byteLength
        if (size > 32 * 1024 * 1024) {
          await body.cancel()
          return localRefusal('malformed-response', 'Video window exceeds 32 MiB')
        }
        chunks.push(value)
      }
      if (!current()) return signal.aborted ? aborted() : localRefusal('stale-value', 'Video result changed during its window read')
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      return { available: true, bytes: bytes.buffer, mime: 'video/mp4', kind: 'preview-window',
        reportedKind: 'preview-window', fingerprint: descriptor.fingerprint, typeId: 'VIDEO', frameTime }
    } catch (cause) {
      await body.cancel().catch(() => {})
      return transportRefusal(cause, signal)
    } finally { body.releaseLock() }
  }

  /** Result-scoped streaming never buffers an original or borrows an asset grant. */
  async playback(query: ValueQuery, descriptor: ValueDescriptor, options: ValuePeekOptions & { readonly boundedOnly?: boolean } = {}): Promise<Awaited<ReturnType<typeof resolveVideoSource>> | undefined> {
    const signal = AbortSignal.any([...(this.lifetime ? [this.lifetime] : []), ...(options.signal ? [options.signal] : [])])
    const queryUrl = this.execution.valueUrl(this.query(query))
    const reader = this.descriptorReaders.get(descriptor)
    const current = () => {
      signal.throwIfAborted()
      if (reader?.queryUrl !== queryUrl || this.peekIdentity.get(queryUrl)?.identity !== reader.identity.identity) {
        throw new Error('Obsolete result playback')
      }
    }
    const params = { ...this.query(query, 'preview/pts-v1'),
      ...(options.boundedOnly ? {} : { playback: 'original-or-preview-v1' }), fingerprint: descriptor.fingerprint }
    const url = this.execution.valueUrl(params)
    const transport: FetchLike = async (input, init) => {
      current()
      if (String(input) !== url) throw new Error('Playback request changed its result URL')
      const headers: Record<string, string> = {}
      new Headers(init?.headers).forEach((value, key) => { headers[key] = value })
      const response = await this.execution.value(params, {
        cache: 'no-store', signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
        headers,
      })
      try {
        current()
        if (response.ok && (response.headers.get('X-Dinkster-Fingerprint') !== descriptor.fingerprint ||
            response.headers.get('X-Dinkster-Type-Id') !== descriptor.typeId ||
            !response.headers.get('Content-Type')?.startsWith('video/') ||
            !['original', 'preview'].includes(response.headers.get('X-Dinkster-Rendition') ?? ''))) {
          throw new Error('Playback response does not identify the requested VIDEO')
        }
        return response
      } catch (error) { await response.body?.cancel(); throw error }
    }
    try {
      current()
      const native = this.sharedTransport && typeof location !== 'undefined' && new URL(url, location.href).origin === location.origin
      const source = await resolveVideoSource(url, 'video/mp4', { signal, fetchFn: transport, native, streamOnly: !options.boundedOnly })
      signal.addEventListener('abort', source.dispose, { once: true })
      return { ...source, nativeSeek: true, dispose() { signal.removeEventListener('abort', source.dispose); source.dispose() } }
    } catch {
      signal.throwIfAborted()
      return undefined
    }
  }

  /**
   * Raw rendition bytes. `kind` is a declared rendition kind or 'default'.
   * Completed reads are cached by normalized selectors and server identity.
   */
  async rendition(query: ValueQuery, kind: string, options: RenditionOptions = {}): Promise<RenditionResult> {
    if (this.lifetime !== undefined) options = { ...options,
      signal: options.signal === undefined ? this.lifetime : AbortSignal.any([this.lifetime, options.signal]) }
    if (options.signal?.aborted === true) return aborted()
    return this.readRendition(query, kind, options)
  }

  private async readRendition(query: ValueQuery, kind: string, options: RenditionOptions): Promise<RenditionResult> {
    const bad = DinksterValuesClient.badElement(query)
    if (bad) return bad
    const normalized = DinksterValuesClient.renditionOptions(options)
    if ('available' in normalized) return normalized
    const queryUrl = this.execution.valueUrl(this.query(query))
    const captured = options.descriptor === undefined ? undefined : this.descriptorReaders.get(options.descriptor)
    const announcement = captured?.queryUrl === queryUrl ? captured.identity : this.peekIdentity.get(queryUrl)
    const announcedIdentity = announcement?.identity
    const advertisedCacheKey = kind === 'default'
      ? announcement?.defaultCacheKey
      : announcement?.cacheKeys.get(kind)
    const selector = advertisedCacheKey ?? kind
    const peekEpoch = this.peekEpoch
    const params = this.query(query, selector, normalized)
    const url = this.execution.valueUrl(params)
    const requestKey = JSON.stringify([url, announcedIdentity, options.rendererVersion, peekEpoch])
    const cachedKey = this.urlCacheKey.get(requestKey)
    if (cachedKey !== undefined) {
      const hit = this.renditionCache.get(cachedKey)
      if (hit) {
        this.renditionCache.delete(cachedKey)
        this.renditionCache.set(cachedKey, hit)
        return { available: true, ...hit }
      }
    }
    const load = (signal: AbortSignal | undefined) => this.fetchRendition(params, kind, signal, {
      queryUrl, requestKey, advertisedCacheKey, announcedIdentity, peekEpoch,
    })
    // Only a declared identity allows the node and run row to share an in-flight read.
    const { signal } = normalized
    if (!announcement) return load(signal)
    let pending = this.pendingRenditions.get(requestKey)
    if (!pending) {
      const controller = new AbortController()
      pending = { controller, readers: 0, result: load(controller.signal) }
      this.pendingRenditions.set(requestKey, pending)
    }
    const read = pending
    read.readers++
    return new Promise<RenditionResult>((resolve, reject) => {
      let released = false
      const release = () => {
        if (released) return
        released = true
        signal?.removeEventListener('abort', cancel)
        if (--read.readers === 0) {
          this.pendingRenditions.delete(requestKey)
          if (signal?.aborted) read.controller.abort()
        }
      }
      const cancel = () => { release(); resolve(aborted()) }
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) cancel()
      read.result.then(value => { release(); resolve(value) }, error => { release(); reject(error) })
    })
  }

  private async fetchRendition(params: ExecutionValueQuery, kind: string, signal: AbortSignal | undefined, identityOfRead: {
    queryUrl: string; requestKey: string; advertisedCacheKey: string | undefined; announcedIdentity: string | undefined; peekEpoch: number
  }): Promise<RenditionResult> {
    const { queryUrl, requestKey, advertisedCacheKey, announcedIdentity, peekEpoch } = identityOfRead
    let res: Response
    try {
      res = await this.execution.value(params, signal === undefined ? {} : { signal })
    } catch (error) {
      return transportRefusal(error, signal)
    }
    if (!res.ok) {
      const decoded = await responseJson(res, signal)
      return decoded.ok ? refusalOf(res.status, decoded.body) : decoded.refusal
    }
    let bytes: ArrayBuffer
    try {
      if (signalAborted(signal)) return aborted()
      bytes = await res.arrayBuffer()
      if (signalAborted(signal)) return aborted()
    } catch (error) {
      return transportRefusal(error, signal)
    }
    const mime = res.headers.get('Content-Type') ?? 'application/octet-stream'
    const typeId = res.headers.get('X-Dinkster-Type-Id') ?? undefined
    const fingerprint = res.headers.get('X-Dinkster-Fingerprint') ?? ''
    const reportedKind = res.headers.get('X-Dinkster-Rendition') ?? undefined
    const servedKind = reportedKind ?? kind
    const etag = res.headers.get('ETag') ?? undefined
    const colorTransform = res.headers.get('X-Dinkster-Color-Transform') ?? undefined
    const sourceTransfer = res.headers.get('X-Dinkster-Source-Transfer') ?? undefined
    const previewColorSpace = res.headers.get('X-Dinkster-Preview-Color-Space') ?? undefined
    const waveform = res.headers.get('X-Dinkster-Waveform') ?? undefined
    const frameIndex = res.headers.get('X-Dinkster-Frame-Index')
    const frameTime = res.headers.get('X-Dinkster-Frame-Time')
    const framePosition = frameTime !== null && frameTime.trim() !== '' && Number.isFinite(Number(frameTime)) && Number(frameTime) >= 0 &&
      (frameIndex === null || frameIndex.trim() !== '' && Number.isSafeInteger(Number(frameIndex)) && Number(frameIndex) >= 0)
      ? { ...(frameIndex === null ? {} : { frameIndex: Number(frameIndex) }), frameTime: Number(frameTime) } : {}
    const result: CachedRendition = {
      bytes,
      mime,
      kind: servedKind,
      ...(reportedKind !== undefined ? { reportedKind } : {}),
      fingerprint,
      ...(typeId !== undefined ? { typeId } : {}),
      ...(etag !== undefined ? { etag } : {}),
      ...(colorTransform !== undefined ? { colorTransform } : {}),
      ...(sourceTransfer !== undefined ? { sourceTransfer } : {}),
      ...(previewColorSpace !== undefined ? { previewColorSpace } : {}),
      ...(waveform !== undefined ? { waveform } : {}),
      ...framePosition,
    }
    const identity = etag ?? advertisedCacheKey ??
      (fingerprint === '' ? undefined : JSON.stringify([fingerprint, servedKind]))
    if (identity !== undefined && bytes.byteLength <= RENDITION_CACHE_BYTES &&
      peekEpoch === this.peekEpoch && announcedIdentity === this.peekIdentity.get(queryUrl)?.identity) {
      const entryKey = JSON.stringify([requestKey, identity])
      this.renditionCache.delete(entryKey)
      this.renditionCache.set(entryKey, result)
      let retainedBytes = 0
      for (const entry of this.renditionCache.values()) retainedBytes += entry.bytes.byteLength
      while (this.renditionCache.size > RENDITION_CACHE_MAX || retainedBytes > RENDITION_CACHE_BYTES) {
        const oldest = this.renditionCache.keys().next().value as string
        retainedBytes -= this.renditionCache.get(oldest)!.bytes.byteLength
        this.renditionCache.delete(oldest)
      }
      this.urlCacheKey.set(requestKey, entryKey)
      while (this.urlCacheKey.size > RENDITION_CACHE_MAX * 4) {
        const oldest = this.urlCacheKey.keys().next().value as string
        this.urlCacheKey.delete(oldest)
      }
    }
    return { available: true, ...result }
  }
}
