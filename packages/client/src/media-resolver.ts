/**
 * Session-scoped media, asset, and preview rendition resolver.
 *
 * Centralizes all binary/blob/range/thumbnail HTTP reads inside `@dinkster/client`
 * so `@dinkster/ui` and `@dinkster/app` never call `fetch` or `fetchRequest`
 * directly, bounds text preview reads via HTTP `Range` + stream cancellation,
 * and scopes preview LRU entries by `(fetchFn, scopeKey)` with automatic
 * `URL.revokeObjectURL` cleanup.
 */
import type { FetchLike } from './connection-contract.js'
import { bridgeVideo } from './video-bridge.js'
import { assetReadContext, assetRenditionUrl, requestAssetUrl } from './routes/assets.js'
import { requestWithDeadline } from './request-deadline.js'
import {
  fetchRequest,
  requestFailure,
  requestFetch,
} from './request-failure.js'

export interface MediaBlobOptions {
  readonly signal?: AbortSignal | undefined
  readonly cache?: RequestCache | undefined
  readonly mediaType?: string | undefined
  readonly maxBytes?: number | undefined
  readonly withDeadline?: boolean | undefined
  readonly useRequestFailure?: boolean | undefined
  readonly errorMessage?:
    | string
    | ((status: number, statusText: string) => string)
    | undefined
  readonly fetchFn?: FetchLike | undefined
}

export interface MediaBlobResult {
  readonly blob: Blob
  readonly contentType: string | null
}

export interface MediaBytesResult {
  readonly bytes: ArrayBuffer
  readonly contentType: string | null
}

function resolveTransport(fetchFn: FetchLike | undefined): FetchLike {
  const transport = fetchFn === undefined ? fetchRequest : requestFetch(fetchFn)
  return (url, init) => requestAssetUrl(url, init, transport) ?? transport(url, init)
}

export function fetchMediaResponse(
  url: string,
  options: MediaBlobOptions | undefined,
): Promise<Response> {
  const transport = resolveTransport(options?.fetchFn)
  const execute = (signal?: AbortSignal) =>
    transport(url, {
      ...(options?.cache === undefined ? {} : { cache: options.cache }),
      ...(signal === undefined ? {} : { signal }),
    })
  return options?.withDeadline
    ? requestWithDeadline(
        (signal) => execute(signal),
        undefined,
        options.signal,
      )
    : execute(options?.signal)
}

function failMediaResponse(
  response: Response,
  options: MediaBlobOptions | undefined,
): Promise<never> {
  if (options?.useRequestFailure) {
    return requestFailure(response).then((failure) => {
      throw failure
    })
  }
  const msg =
    typeof options?.errorMessage === 'function'
      ? options.errorMessage(response.status, response.statusText)
      : (options?.errorMessage ?? `Media request failed (${response.status})`)
  return Promise.reject(new Error(msg))
}

function performMediaGet(
  url: string,
  options: MediaBlobOptions | undefined,
): Promise<Response> {
  return fetchMediaResponse(url, options).then((response) =>
    response.ok ? response : failMediaResponse(response, options),
  )
}

export async function fetchMediaBlob(
  url: string,
  options?: MediaBlobOptions,
): Promise<MediaBlobResult> {
  const response = await fetchMediaResponse(url, options)
  if (!response.ok) return failMediaResponse(response, options)
  const contentType = response.headers.get('content-type')
  if (options?.mediaType !== undefined) {
    const bytes = await response.arrayBuffer()
    options.signal?.throwIfAborted()
    if (options.maxBytes !== undefined && bytes.byteLength > options.maxBytes) {
      throw new Error('Media exceeds the allowed size budget')
    }
    return { blob: new Blob([bytes], { type: options.mediaType }), contentType }
  }
  const blob = await response.blob()
  options?.signal?.throwIfAborted()
  if (options?.maxBytes !== undefined && blob.size > options.maxBytes) {
    throw new Error('Media exceeds the allowed size budget')
  }
  return { blob, contentType }
}

export async function fetchMediaBytes(
  url: string,
  options?: MediaBlobOptions,
): Promise<MediaBytesResult> {
  const response = await performMediaGet(url, options)
  const contentType = response.headers.get('content-type')
  const bytes = await response.arrayBuffer()
  options?.signal?.throwIfAborted()
  if (options?.maxBytes !== undefined && bytes.byteLength > options.maxBytes) {
    throw new Error('Media exceeds the allowed size budget')
  }
  return { bytes, contentType }
}

/** Keep custom credentials on the page. Only hand a direct URL to a native player after a range probe. */
export async function resolveVideoSource(
  url: string,
  mime: string,
  options?: { readonly signal?: AbortSignal | undefined; readonly fetchFn?: FetchLike | undefined; readonly smallPreview?: boolean; readonly native?: boolean; readonly streamOnly?: boolean },
): Promise<{ readonly src: string; readonly mime: string; readonly nativeSeek?: boolean; readonly smaller?: boolean; dispose(): void }> {
  const asset = assetReadContext(url)
  if (asset && !asset.grant) throw AbortSignal.abort().reason
  const signal = asset?.grant && options?.signal
    ? AbortSignal.any([asset.grant, options.signal]) : asset?.grant ?? options?.signal
  signal?.throwIfAborted()
  const transport = resolveTransport(options?.fetchFn)
  const native = asset
    ? !asset.transport && !options?.fetchFn && options?.native !== false
    : options?.native ?? options?.fetchFn === undefined
  // Buffer only a bounded rendition. Keep original files and indexed playback on streaming transports.
  const streamOnly = asset
    ? asset.location.rendition !== 'video' || !!asset.location.query.playback || options?.streamOnly
    : options?.streamOnly ?? true
  if (options?.smallPreview) {
    try {
      const probe = await transport(assetRenditionUrl(url, 'video', { playback: 'smaller' }), {
        redirect: 'error', cache: 'no-store', ...(signal && { signal }),
      })
      await probe.body?.cancel()
      const playback = probe.headers.get('X-Dinkster-Playback')
      if (probe.status === 204 && !probe.redirected && playback && /^preview-[0-9a-f]{64}$/u.test(playback)) {
        const target = assetRenditionUrl(url, 'video', { playback })
        const source = await resolveVideoSource(target, 'video/mp4', { ...options, smallPreview: false })
        return { ...source, smaller: true }
      }
    } catch {
      // A missing or evicted proxy must not make a playable original unavailable.
      signal?.throwIfAborted()
    }
  }
  if (!native) {
    const source = await bridgeVideo(url, mime, transport, signal)
    if (source) return source
    if (streamOnly) throw new Error('Video streaming transport is unavailable')
  }
  const response = await transport(url, {
    redirect: 'error', cache: 'no-store',
    ...(signal && { signal }),
    ...(native ? { headers: { Range: 'bytes=0-0' } } : {}),
  })
  if (!response.ok || response.redirected) {
    await response.body?.cancel()
    return failMediaResponse(response, undefined)
  }
  if (native && response.status === 206 &&
      /^bytes 0-0\/[1-9]\d*$/u.test(response.headers.get('Content-Range') ?? '')) {
    await response.body?.cancel()
    signal?.throwIfAborted()
    return { src: url, mime: options?.streamOnly ? response.headers.get('Content-Type') ?? mime : mime, dispose() {} }
  }
  if (streamOnly) {
    await response.body?.cancel()
    throw new Error('Video streaming requires a byte-range response')
  }
  // Reuse the bounded rendition when its server ignores Range.
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new Error('Video source returned an incomplete body')
  }
  const blob = await response.blob()
  signal?.throwIfAborted()
  const src = URL.createObjectURL(new Blob([blob], { type: mime }))
  return { src, mime, dispose: () => URL.revokeObjectURL(src) }
}

const FRAGMENTED_MP4_MEDIA_TYPE = 'video/mp4;profile=fragmented'
const FRAGMENTED_MP4_MAX_BYTES = 32 * 1024 * 1024
const FRAGMENTED_MP4_END = new Uint8Array([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65])

const fragmentedMp4Response = (contentType: string | null): boolean =>
  /^video\/mp4\s*;\s*profile=fragmented(?:\s*;|$)/iu.test(contentType ?? '')

const mp4Response = (contentType: string | null): boolean =>
  /^video\/mp4(?:\s*;|$)/iu.test(contentType ?? '')

const endsFragmentedMp4 = (tail: Uint8Array): boolean =>
  tail.length === FRAGMENTED_MP4_END.length && tail.every((byte, index) => byte === FRAGMENTED_MP4_END[index])

const boxType = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(...bytes.slice(offset + 4, offset + 8))

const initializationSegment = (bytes: Uint8Array): Uint8Array | undefined => {
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const size = new DataView(bytes.buffer, bytes.byteOffset + offset).getUint32(0)
    if (size < 8) throw new Error('Invalid fragmented MP4 box')
    if (offset + size > bytes.length) return undefined
    offset += size
    if (boxType(bytes, offset - size) === 'moov') return bytes.slice(0, offset)
  }
  return undefined
}

const fragmentedMp4Codec = (initialization: Uint8Array): string => {
  const avcConfiguration = initialization.findIndex((_, index) =>
    index + 7 < initialization.length && String.fromCharCode(...initialization.slice(index, index + 4)) === 'avcC',
  )
  if (avcConfiguration < 0) throw new Error('Fragmented MP4 initialization lacks H.264 configuration')
  const avc = initialization.slice(avcConfiguration + 5, avcConfiguration + 8)
  const video = `avc1.${[...avc].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()}`
  const hasAac = initialization.some((_, index) =>
    index + 3 < initialization.length && String.fromCharCode(...initialization.slice(index, index + 4)) === 'mp4a',
  )
  return `video/mp4; codecs="${video}${hasAac ? ', mp4a.40.2' : ''}"`
}

/** One decoder timeline per player. The engine shares identical trim requests and
 * publishes them atomically, so neither grants nor object URLs cross players. */
export function videoWindows(url: string, fetchFn: FetchLike | undefined, signal: AbortSignal,
  duration: number, switchTo: (src: string) => void, failed: () => void) {
  const transport = resolveTransport(fetchFn)
  const span = 4
  const overlap = 0.125
  const previous = assetReadContext(url)?.location.query.edits?.[0]
  const edits = previous ? JSON.parse(previous) : []
  const media = new MediaSource()
  const src = URL.createObjectURL(media)
  let buffer: SourceBuffer | undefined
  let audio = false
  let request: AbortController | undefined
  let active = false, attached = false, closed = false, time = 0, end = duration, required = false
  let appending: number | undefined
  const pending = new Map<number, Uint8Array<ArrayBuffer>>()
  const dispose = () => {
    closed = true
    request?.abort()
    pending.clear()
    URL.revokeObjectURL(src)
    signal.removeEventListener('abort', dispose)
  }
  const fail = () => { if (!closed) { dispose(); failed() } }
  const append = () => {
    // updating clears before updateend delivers the previous append's coverage check.
    if (closed || media.readyState === 'closed' || appending !== undefined || buffer?.updating) return
    const first = pending.entries().next().value
    if (!first) return
    const [start, bytes] = first
    try {
      if (!buffer) {
        media.duration = duration
        const codec = fragmentedMp4Codec(initializationSegment(bytes)!)
        audio = codec.includes('mp4a')
        buffer = media.addSourceBuffer(codec)
        buffer.onerror = fail
        buffer.onupdateend = () => {
          if (closed) return
          if (appending !== undefined && !covered(appending)) { fail(); return }
          appending = undefined
          append(); pump()
        }
      }
      // Keep the seek destination and a short history, including a nearby loop start.
      const ranges = buffer.buffered
      if (ranges.length && ranges.start(0) < time - 3 * span) {
        buffer.remove(0, Math.floor(time / span - 2) * span)
        return
      }
      if (ranges.length && ranges.end(ranges.length - 1) > time + 4 * span) {
        buffer.remove(Math.ceil(time / span + 2) * span, Infinity)
        return
      }
      buffer.timestampOffset = start
      // At a join retain the previous audio through the new encoder's priming
      // and first packet. A direct seek needs the new window's first keyframe.
      buffer.appendWindowStart = audio && start && covered(start - span) ? start + 0.01 : start
      appending = start
      pending.delete(start)
      buffer.appendBuffer(bytes)
    } catch { fail() }
  }
  const covered = (start: number) => {
    if (pending.has(start)) return true
    const ranges = buffer?.buffered
    for (let i = 0; ranges && i < ranges.length; i++) {
      if (ranges.start(i) <= start + 0.05 && ranges.end(i) >= Math.min(start + span, duration) - 0.05) return true
    }
    return false
  }
  let requested = -1
  const pump = () => {
    if (!active || closed || appending !== undefined || buffer?.updating) return
    const current = Math.floor(Math.min(time, end - 1e-6) / span) * span
    const next = current + span
    // Leave time for the original decoder to start and align before the
    // last window runs out. A seek has no current coverage.
    if (!required && attached && next < end && next - time < 1.5 && covered(current) && !covered(next)) {
      fail(); return
    }
    // Keep one whole window in reserve before handing off a moving original.
    const start = [current, next, next + span].find(at => at < end && !covered(at))
    if (request && requested !== start) { request.abort(); request = undefined }
    if (!attached && covered(current) && (required || next >= end || covered(next))) {
      attached = true
      switchTo(src)
    }
    if (start === undefined && buffer && media.readyState === 'open' && covered(Math.floor((duration - 1e-6) / span) * span)) {
      media.endOfStream()
    }
    if (request || start === undefined) return
    const controller = request = new AbortController()
    requested = start
    const query = { edits: JSON.stringify([...edits, { trim: { start_time: start, duration: span + overlap } }]) }
    void (async () => {
      const response = await transport(assetRenditionUrl(url, 'video', query), {
        headers: { Accept: FRAGMENTED_MP4_MEDIA_TYPE }, redirect: 'error', cache: 'no-store', signal: controller.signal,
      })
      if (!response.ok || response.redirected || !fragmentedMp4Response(response.headers.get('content-type'))) {
        await response.body?.cancel(); throw new Error('Video window unavailable')
      }
      const reader = response.body!.getReader()
      const chunks: Uint8Array<ArrayBuffer>[] = []
      let size = 0
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > FRAGMENTED_MP4_MAX_BYTES) { await reader.cancel(); throw new Error('Oversized video window') }
        chunks.push(value)
      }
      if (controller.signal.aborted) return
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      if (!endsFragmentedMp4(bytes.subarray(-8))) throw new Error('Incomplete video window')
      if (start + span <= time && start + span < end) { request = undefined; pump(); return }
      pending.set(start, bytes)
      request = undefined
      append(); pump()
    })().catch(() => { if (!controller.signal.aborted) fail() })
  }
  media.onsourceopen = append
  signal.addEventListener('abort', dispose, { once: true })
  return {
    dispose,
    require() { required = true; pump() },
    update(position: number, playing: boolean, until = duration) {
      if (closed) return
      time = Math.max(0, position); active = playing; end = Math.min(duration, until)
      if (!playing) { request?.abort(); request = undefined; return }
      for (const start of pending.keys()) if ((start + span <= time && start + span < end) || start > time + 2 * span) pending.delete(start)
      pump()
    },
  }
}

export async function resolveFragmentedVideoSource(
  url: string,
  options?: {
    readonly signal?: AbortSignal | undefined
    readonly fetchFn?: FetchLike | undefined
    readonly onFailure?: (() => void) | undefined
    readonly onProgress?: (() => void) | undefined
  },
): Promise<{ readonly src: string; readonly mime: 'video/mp4'; readonly nativeSeek?: boolean; dispose(): void }> {
  if (typeof MediaSource === 'undefined') {
    throw new Error('Fragmented MP4 playback is unsupported')
  }
  const controller = new AbortController()
  const abort = () => controller.abort(options?.signal?.reason)
  if (options?.signal?.aborted) abort()
  else options?.signal?.addEventListener('abort', abort, { once: true })
  let response: Response
  try {
    const transport = resolveTransport(options?.fetchFn)
    const request = (prefer: boolean) => transport(url, {
      headers: { Accept: FRAGMENTED_MP4_MEDIA_TYPE, Range: 'bytes=0-', ...(prefer && { Prefer: 'indexed-video' }) },
      redirect: 'error', cache: 'no-store', signal: controller.signal,
    })
    // Plain HTTP LAN pages cannot bridge custom headers. Keep their incremental stream.
    response = await request(!options?.fetchFn || !!globalThis.navigator?.serviceWorker)
    if (response.status === 204 && !response.redirected) {
      const playback = response.headers.get('X-Dinkster-Playback')
      if (playback && /^(indexed|preview)-[0-9a-f]{64}$/u.test(playback)) {
        const target = assetRenditionUrl(url, 'video', { playback })
        const source = options?.fetchFn
          ? await bridgeVideo(target, 'video/mp4', transport, options.signal)
          : { src: target, dispose() {} }
        if (source) {
          options?.signal?.removeEventListener('abort', abort)
          controller.signal.throwIfAborted()
          return { ...source, mime: 'video/mp4', nativeSeek: true }
        }
      }
      response = await request(false)
    }
  } catch (error) {
    options?.signal?.removeEventListener('abort', abort)
    throw error
  }
  if (response.redirected || !response.ok || response.body === null || !mp4Response(response.headers.get('content-type'))) {
    await response.body?.cancel()
    options?.signal?.removeEventListener('abort', abort)
    throw new Error('Fragmented MP4 rendition is unavailable')
  }
  if (!fragmentedMp4Response(response.headers.get('content-type'))) {
    try {
      const blob = await response.blob()
      options?.signal?.throwIfAborted()
      const src = URL.createObjectURL(new Blob([blob], { type: 'video/mp4' }))
      return { src, mime: 'video/mp4', dispose: () => URL.revokeObjectURL(src) }
    } finally {
      options?.signal?.removeEventListener('abort', abort)
    }
  }
  const mediaSource = new MediaSource(), src = URL.createObjectURL(mediaSource)
  let closed = false, reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const dispose = () => {
    if (closed) return
    closed = true; controller.abort(); void reader?.cancel().catch(() => {})
    options?.signal?.removeEventListener('abort', abort); URL.revokeObjectURL(src)
  }
  const opened = new Promise<void>((resolve, reject) => {
    mediaSource.addEventListener('sourceopen', () => resolve(), { once: true })
    mediaSource.addEventListener('sourceended', () => reject(new Error('Fragmented MP4 source closed')), { once: true })
  })
  void (async () => {
    try {
      await opened
      if (closed) return
      reader = response.body!.getReader()
      let bytes = 0, tail = new Uint8Array()
      // The encoder emits only ftyp and a small moov before the first fragment.
      const prefix = new Uint8Array(64 * 1024)
      let initializationLength = 0
      let buffer: SourceBuffer | undefined
      const append = async (value: Uint8Array) => {
        if (buffer === undefined) throw new Error('Fragmented MP4 initialization is incomplete')
        const target = buffer
        await new Promise<void>((resolve, reject) => {
          const appended = () => { cleanup(); resolve() }, failed = () => { cleanup(); reject(new Error('Fragmented MP4 append failed')) }
          const cleanup = () => { target.removeEventListener('updateend', appended); target.removeEventListener('error', failed) }
          target.addEventListener('updateend', appended, { once: true }); target.addEventListener('error', failed, { once: true })
          const chunk = new Uint8Array(value.byteLength); chunk.set(value)
          try { target.appendBuffer(chunk.buffer) } catch (error) { cleanup(); reject(error) }
        })
        options?.onProgress?.()
      }
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        if (closed) return
        bytes += next.value.byteLength
        if (bytes > FRAGMENTED_MP4_MAX_BYTES) throw new Error('Fragmented MP4 stream exceeds the size budget')
        tail = next.value.byteLength >= FRAGMENTED_MP4_END.length ? next.value.slice(-FRAGMENTED_MP4_END.length)
          : new Uint8Array([...tail, ...next.value].slice(-FRAGMENTED_MP4_END.length))
        if (buffer !== undefined) { await append(next.value); continue }
        const previous = initializationLength
        const part = next.value.subarray(0, prefix.length - previous)
        prefix.set(part, previous)
        initializationLength += part.length
        const initialization = initializationSegment(prefix.subarray(0, initializationLength))
        if (initialization === undefined) {
          if (initializationLength === prefix.length) throw new Error('Oversized fragmented MP4 initialization')
          continue
        }
        const codec = fragmentedMp4Codec(initialization)
        if (!MediaSource.isTypeSupported(codec)) throw new Error('Fragmented MP4 playback is unsupported')
        buffer = mediaSource.addSourceBuffer(codec)
        if (previous) await append(prefix.subarray(0, previous))
        await append(next.value)
      }
      if (buffer === undefined) throw new Error('Fragmented MP4 stream ended before its initialization segment')
      if (!endsFragmentedMp4(tail)) throw new Error('Fragmented MP4 stream ended before its final box')
      if (!closed && mediaSource.readyState === 'open') {
        mediaSource.endOfStream()
        options?.onProgress?.()
      }
    } catch {
      if (!closed && !controller.signal.aborted && mediaSource.readyState === 'open') {
        if (options?.onFailure !== undefined) options.onFailure()
        else mediaSource.endOfStream('decode')
      }
    } finally {
      await reader?.cancel().catch(() => {})
      options?.signal?.removeEventListener('abort', abort)
    }
  })()
  return { src, mime: 'video/mp4', dispose }
}

export type VideoFrameRenditionOutcome =
  | {
      readonly available: true
      readonly bytes: ArrayBuffer
      readonly mime: 'image/png'
      readonly kind: 'frame'
      readonly fingerprint: string
      readonly frameIndex?: number
      readonly frameTime: number
    }
  | {
      readonly available: false
      readonly status: number
      readonly reason: 'http-error' | 'malformed-response'
      readonly error: string
    }

export async function fetchVideoFrameRendition(
  baseUrl: string,
  frame: number | string,
  options?: {
    readonly sourceQuality?: boolean
    readonly offset?: number | undefined
    readonly signal?: AbortSignal | undefined
    /** Shared readers can abandon retries while an issued request drains under its grant. */
    readonly retrySignal?: AbortSignal | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<VideoFrameRenditionOutcome> {
  const quality = options?.sourceQuality ? '&quality=source' : ''
  const offset = options?.offset ? `&offset=${options.offset}` : ''
  const url = baseUrl.replace(/(?=#|$)/u, `${baseUrl.includes('?') ? '&' : '?'}frame=${encodeURIComponent(frame)}${quality}${offset}`)
  const transport = resolveTransport(options?.fetchFn)
  const signal = options?.retrySignal ?? options?.signal
  let response: Response
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    response = await transport(url, options?.signal === undefined ? undefined : { signal: options.signal })
    if (response.status !== 503 || attempt >= 3) break
    const retry = response.headers.get('Retry-After')
    if (!retry || !/^\d+$/.test(retry) || Number(retry) > 5) break
    const body = await response.json().catch(() => null)
    if (body?.error !== 'frame-inspection-busy') break
    // Spread simultaneous views out after the server's minimum delay.
    signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const cancel = () => { clearTimeout(timer); reject(signal!.reason) }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', cancel)
        resolve()
      }, Number(retry) * 1000 + Math.random() * 250 * 2 ** attempt)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  if (!response.ok) {
    return {
      available: false,
      status: response.status,
      reason: 'http-error',
      error: 'Video frame unavailable',
    }
  }
  const index = response.headers.get('X-Dinkster-Frame-Index')
  const time = response.headers.get('X-Dinkster-Frame-Time')
  if (
    response.headers.get('Content-Type')?.split(';')[0] !== 'image/png' ||
    time === null ||
    time.trim() === '' ||
    (index !== null && (index.trim() === '' || !Number.isSafeInteger(Number(index)) || Number(index) < 0)) ||
    !Number.isFinite(Number(time)) ||
    Number(time) < 0
  ) {
    return {
      available: false,
      status: 502,
      reason: 'malformed-response',
      error: 'Video frame timing unavailable',
    }
  }
  return {
    available: true,
    bytes: await response.arrayBuffer(),
    mime: 'image/png',
    kind: 'frame',
    fingerprint: response.headers.get('ETag') ?? '',
    ...(index === null ? {} : { frameIndex: Number(index) }),
    frameTime: Number(time),
  }
}

export interface AssetThumbnailData {
  readonly blob?: Blob | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly duration?: number | undefined
  readonly peaks?: readonly number[] | undefined
}

function parseSourceSize(header: string | null): {
  width?: number
  height?: number
} {
  const match = /^(\d+)x(\d+)$/u.exec(header ?? '')
  return match ? { width: Number(match[1]), height: Number(match[2]) } : {}
}

export async function fetchAssetThumbnail(
  thumbnailUrl: string,
  family: 'image' | 'video' | 'audio',
  options?: {
    readonly signal?: AbortSignal | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<AssetThumbnailData> {
  const transport = resolveTransport(options?.fetchFn)
  const response = await transport(
    thumbnailUrl,
    options?.signal === undefined ? undefined : { signal: options.signal },
  )
  if (!response.ok)
    throw new Error(`Thumbnail request failed (${response.status})`)
  const duration = Number(response.headers.get('Duration') ?? Number.NaN)
  if (family === 'audio') {
    const body = (await response.json()) as {
      duration?: unknown
      peaks?: unknown
    }
    const peaks = Array.isArray(body.peaks)
      ? body.peaks.map((pair: unknown) =>
          Array.isArray(pair)
            ? Math.min(
                1,
                Math.max(
                  ...pair.map((value: unknown) => Math.abs(Number(value) || 0)),
                ),
              )
            : 0,
        )
      : undefined
    return {
      ...(typeof body.duration === 'number' ? { duration: body.duration } : {}),
      ...(peaks !== undefined ? { peaks } : {}),
    }
  }
  const blob = await response.blob()
  options?.signal?.throwIfAborted()
  return {
    blob,
    ...parseSourceSize(response.headers.get('X-Dinkster-Source-Size')),
    ...(Number.isFinite(duration) ? { duration } : {}),
  }
}

export interface AssetTextPreviewData {
  readonly lines: readonly string[]
  readonly lineCount?: number | undefined
  readonly truncated?: boolean | undefined
}

const DEFAULT_TEXT_PREVIEW_LINES = 8
const DEFAULT_TEXT_PREVIEW_MAX_BYTES = 256 * 1024

/**
 * Bounded text-asset preview reader: requests at most `maxBytes` via HTTP
 * `Range` and cancels the stream once `maxBytes` have been read so giant log
 * or dataset files are never streamed in full on the main thread.
 */
export async function fetchAssetTextPreview(
  url: string,
  options?: {
    readonly maxLines?: number | undefined
    readonly maxBytes?: number | undefined
    readonly knownSize?: number | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<AssetTextPreviewData> {
  const maxLines = options?.maxLines ?? DEFAULT_TEXT_PREVIEW_LINES
  const maxBytes = options?.maxBytes ?? DEFAULT_TEXT_PREVIEW_MAX_BYTES
  const transport = resolveTransport(options?.fetchFn)
  const response = await transport(url, {
    headers: { Range: `bytes=0-${maxBytes - 1}` },
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  })
  if (!response.ok || response.body === null) {
    throw new Error(`Text request failed (${response.status})`)
  }
  const contentRange = response.headers.get('content-range')
  const rangeTotalMatch = contentRange ? /\/(\d+)$/u.exec(contentRange) : null
  const rangeTotal = rangeTotalMatch ? Number(rangeTotalMatch[1]) : undefined
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let head = ''
  let breaks = 0
  let last = ''
  let bytesRead = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytesRead += value.byteLength
      const slice =
        bytesRead > maxBytes
          ? value.subarray(0, value.byteLength - (bytesRead - maxBytes))
          : value
      const chunk = decoder.decode(slice, { stream: bytesRead <= maxBytes })
      if (chunk !== '') {
        if (breaks < maxLines) head += chunk
        for (
          let at = chunk.indexOf('\n');
          at >= 0;
          at = chunk.indexOf('\n', at + 1)
        )
          breaks++
        last = chunk.at(-1)!
      }
      if (bytesRead > maxBytes) {
        truncated = true
        await reader.cancel().catch(() => undefined)
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
  options?.signal?.throwIfAborted()
  if (
    !truncated &&
    ((rangeTotal !== undefined && bytesRead < rangeTotal) ||
      (response.status === 206 &&
        options?.knownSize !== undefined &&
        bytesRead < options.knownSize))
  ) {
    truncated = true
  }
  const observedLines = breaks + (last !== '' && last !== '\n' ? 1 : 0)
  const lines = head.split(/\r?\n/u).slice(0, Math.min(maxLines, observedLines))
  return truncated
    ? { lines, truncated: true }
    : { lines, lineCount: observedLines }
}

interface PreviewLoad<T> {
  readonly promise: Promise<T>
  readonly controller: AbortController
  detach?: () => void
  value?: T
  failedAt?: number
  waiters: number
  settled: boolean
}

export interface MediaPreviewStore<
  T extends { readonly picture?: string | undefined },
> {
  acquire(
    key: string,
    load: (signal: AbortSignal) => Promise<T>,
    authority?: AbortSignal,
  ): {
    readonly promise: Promise<T>
    readonly value: T | undefined
    /** A failed observed preview may retry at this time without a new rendition. */
    readonly retryAt: number | undefined
    readonly release: () => void
  }
  clear(predicate?: (key: string) => boolean): void
}

export function createMediaPreviewStore<
  T extends { readonly picture?: string | undefined },
>(maxEntries = 400): MediaPreviewStore<T> {
  const previews = new Map<string, PreviewLoad<T>>()
  const failureRetryMs = 30_000

  const revoke = (load: PreviewLoad<T>): void => {
    void load.promise.then(
      (preview) => {
        if (preview.picture?.startsWith('blob:'))
          URL.revokeObjectURL(preview.picture)
      },
      () => undefined,
    )
  }

  const forget = (key: string, load: PreviewLoad<T>): void => {
    previews.delete(key)
    load.detach?.()
    if (!load.settled) load.controller.abort()
    // Clear detaches the old authority immediately, but an existing tile
    // still owns its URL until the tile releases its last lease.
    if (!load.waiters) revoke(load)
  }

  const trim = (): void => {
    if (previews.size <= maxEntries) return
    for (const [key, entry] of previews) {
      if (!entry.waiters) forget(key, entry)
      if (previews.size <= maxEntries) break
    }
  }

  return {
    acquire(key, load, authority) {
      authority?.throwIfAborted()
      let current = previews.get(key)
      if (current?.failedAt !== undefined && Date.now() - current.failedAt >= failureRetryMs) {
        forget(key, current)
        current = undefined
      }
      if (current === undefined) {
        const controller = new AbortController()
        const entry: PreviewLoad<T> = {
          promise: load(controller.signal),
          controller,
          waiters: 0,
          settled: false,
        }
        entry.promise.then(
          (value) => {
            entry.value = value
            entry.settled = true
          },
          () => {
            entry.settled = true
            // Remounting a failed tile must not immediately retry the same bytes.
            // Cancellation is not a media failure and must remain retryable.
            if (controller.signal.aborted) {
              if (previews.get(key) === entry) previews.delete(key)
            } else entry.failedAt = Date.now()
          },
        )
        previews.set(key, entry)
        if (authority) {
          const retire = () => forget(key, entry)
          authority.addEventListener('abort', retire, { once: true })
          entry.detach = () => authority.removeEventListener('abort', retire)
        }
        current = entry
      } else {
        previews.delete(key)
        previews.set(key, current)
      }
      const held = current
      held.waiters++
      trim()
      let released = false
      return {
        promise: held.promise,
        value: held.value,
        get retryAt() { return held.failedAt === undefined ? undefined : held.failedAt + failureRetryMs },
        release: () => {
          if (released) return
          released = true
          held.waiters--
          if (held.waiters) return
          if (previews.get(key) !== held) revoke(held)
          else if (!held.settled) forget(key, held)
          else trim()
        },
      }
    },
    clear(predicate) {
      for (const [key, entry] of [...previews.entries()]) {
        if (!predicate || predicate(key)) forget(key, entry)
      }
    },
  }
}
