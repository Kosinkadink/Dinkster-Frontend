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
import { requestAssetUrl } from './routes/assets.js'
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

/** Native players cannot use a caller's credential headers. Only stream proven byte ranges. */
export async function resolveVideoSource(
  url: string,
  mime: string,
  options?: { readonly signal?: AbortSignal | undefined; readonly fetchFn?: FetchLike | undefined },
): Promise<{ readonly src: string; readonly mime: string; dispose(): void }> {
  const transport = resolveTransport(options?.fetchFn)
  const response = await transport(url, {
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
    ...(options?.fetchFn === undefined ? { headers: { Range: 'bytes=0-0' } } : {}),
  })
  if (!response.ok) return failMediaResponse(response, undefined)
  if (options?.fetchFn === undefined && response.status === 206 &&
      /^bytes 0-0\/[1-9]\d*$/u.test(response.headers.get('Content-Range') ?? '')) {
    await response.body?.cancel()
    options?.signal?.throwIfAborted()
    return { src: url, mime, dispose() {} }
  }
  // A server ignoring Range already sent the full body. Reuse it rather than requesting a copy.
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new Error('Video source returned an incomplete body')
  }
  const blob = await response.blob()
  options?.signal?.throwIfAborted()
  const src = URL.createObjectURL(new Blob([blob], { type: mime }))
  return { src, mime, dispose: () => URL.revokeObjectURL(src) }
}

const FRAGMENTED_MP4_MEDIA_TYPE = 'video/mp4;profile=fragmented'
const FRAGMENTED_MP4_CODEC = 'video/mp4; codecs="avc1.640028, mp4a.40.2"'
const FRAGMENTED_MP4_MAX_BYTES = 32 * 1024 * 1024
const FRAGMENTED_MP4_END = new Uint8Array([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65])

const fragmentedMp4Response = (contentType: string | null): boolean =>
  /^video\/mp4\s*;\s*profile=fragmented(?:\s*;|$)/iu.test(contentType ?? '')

const mp4Response = (contentType: string | null): boolean =>
  /^video\/mp4(?:\s*;|$)/iu.test(contentType ?? '')

const endsFragmentedMp4 = (tail: Uint8Array): boolean =>
  tail.length === FRAGMENTED_MP4_END.length && tail.every((byte, index) => byte === FRAGMENTED_MP4_END[index])

export async function resolveFragmentedVideoSource(
  url: string,
  options?: { readonly signal?: AbortSignal | undefined; readonly fetchFn?: FetchLike | undefined },
): Promise<{ readonly src: string; readonly mime: 'video/mp4'; dispose(): void }> {
  if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported(FRAGMENTED_MP4_CODEC)) {
    throw new Error('Fragmented MP4 playback is unsupported')
  }
  const controller = new AbortController()
  const abort = () => controller.abort(options?.signal?.reason)
  if (options?.signal?.aborted) abort()
  else options?.signal?.addEventListener('abort', abort, { once: true })
  let response: Response
  try {
    response = await resolveTransport(options?.fetchFn)(url, { headers: { Accept: FRAGMENTED_MP4_MEDIA_TYPE }, signal: controller.signal })
  } catch (error) {
    options?.signal?.removeEventListener('abort', abort)
    throw error
  }
  if (response.ok && response.body !== null && mp4Response(response.headers.get('content-type')) && !fragmentedMp4Response(response.headers.get('content-type'))) {
    const blob = await response.blob()
    options?.signal?.throwIfAborted()
    const src = URL.createObjectURL(new Blob([blob], { type: 'video/mp4' }))
    return { src, mime: 'video/mp4', dispose: () => {
      options?.signal?.removeEventListener('abort', abort)
      URL.revokeObjectURL(src)
    } }
  }
  if (!response.ok || !fragmentedMp4Response(response.headers.get('content-type')) || response.body === null) {
    await response.body?.cancel()
    options?.signal?.removeEventListener('abort', abort)
    throw new Error('Fragmented MP4 rendition is unavailable')
  }
  const mediaSource = new MediaSource(), src = URL.createObjectURL(mediaSource)
  let closed = false, reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const dispose = () => {
    if (closed) return
    closed = true; controller.abort(); void reader?.cancel()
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
      const buffer = mediaSource.addSourceBuffer(FRAGMENTED_MP4_CODEC)
      reader = response.body!.getReader()
      let bytes = 0, tail = new Uint8Array()
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        if (closed) return
        bytes += next.value.byteLength
        if (bytes > FRAGMENTED_MP4_MAX_BYTES) throw new Error('Fragmented MP4 stream exceeds the size budget')
        tail = next.value.byteLength >= FRAGMENTED_MP4_END.length ? next.value.slice(-FRAGMENTED_MP4_END.length)
          : new Uint8Array([...tail, ...next.value].slice(-FRAGMENTED_MP4_END.length))
        await new Promise<void>((resolve, reject) => {
          const appended = () => { cleanup(); resolve() }, failed = () => { cleanup(); reject(new Error('Fragmented MP4 append failed')) }
          const cleanup = () => { buffer.removeEventListener('updateend', appended); buffer.removeEventListener('error', failed) }
          buffer.addEventListener('updateend', appended, { once: true }); buffer.addEventListener('error', failed, { once: true })
          const chunk = new Uint8Array(next.value.byteLength); chunk.set(next.value)
          try { buffer.appendBuffer(chunk.buffer) } catch (error) { cleanup(); reject(error) }
        })
      }
      if (!endsFragmentedMp4(tail)) throw new Error('Fragmented MP4 stream ended before its final box')
      if (!closed && mediaSource.readyState === 'open') mediaSource.endOfStream()
    } catch {
      if (!closed && mediaSource.readyState === 'open') mediaSource.endOfStream('decode')
    } finally {
      await reader?.cancel().catch(() => {})
    }
  })()
  return { src, mime: 'video/mp4', dispose }
}

export async function probeMediaStatus(
  url: string,
  options?: {
    readonly expectedStatuses?: readonly number[] | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<number | undefined> {
  const transport = resolveTransport(options?.fetchFn)
  return transport(url, {
    method: 'HEAD',
    ...(options?.expectedStatuses === undefined
      ? {}
      : { expectedStatuses: options.expectedStatuses }),
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  }).then(
    (response) => response.status,
    () => undefined,
  )
}

export type VideoFrameRenditionOutcome =
  | {
      readonly available: true
      readonly bytes: ArrayBuffer
      readonly mime: 'image/png'
      readonly kind: 'frame'
      readonly fingerprint: string
      readonly frameIndex: number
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
    readonly signal?: AbortSignal | undefined
    readonly fetchFn?: FetchLike | undefined
  },
): Promise<VideoFrameRenditionOutcome> {
  const url = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}frame=${encodeURIComponent(frame)}`
  const transport = resolveTransport(options?.fetchFn)
  const response = await transport(
    url,
    options?.signal === undefined ? undefined : { signal: options.signal },
  )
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
    index === null ||
    time === null ||
    index.trim() === '' ||
    time.trim() === '' ||
    !Number.isSafeInteger(Number(index)) ||
    Number(index) < 0 ||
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
    frameIndex: Number(index),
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
  value?: T
  waiters: number
  settled: boolean
}

export interface MediaPreviewStore<
  T extends { readonly picture?: string | undefined },
> {
  acquire(
    key: string,
    load: (signal: AbortSignal) => Promise<T>,
  ): {
    readonly promise: Promise<T>
    readonly value: T | undefined
    readonly release: () => void
  }
  clear(predicate?: (key: string) => boolean): void
}

export function createMediaPreviewStore<
  T extends { readonly picture?: string | undefined },
>(maxEntries = 400): MediaPreviewStore<T> {
  const previews = new Map<string, PreviewLoad<T>>()

  const forget = (key: string, load: PreviewLoad<T>): void => {
    if (previews.get(key) !== load) return
    previews.delete(key)
    if (!load.settled) load.controller.abort()
    void load.promise.then(
      (preview) => {
        if (preview.picture?.startsWith('blob:'))
          URL.revokeObjectURL(preview.picture)
      },
      () => undefined,
    )
  }

  return {
    acquire(key, load) {
      let current = previews.get(key)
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
            if (previews.get(key) === entry) previews.delete(key)
          },
        )
        previews.set(key, entry)
        while (previews.size > maxEntries) {
          const [oldest, value] = previews.entries().next().value!
          forget(oldest, value)
        }
        current = entry
      } else {
        previews.delete(key)
        previews.set(key, current)
      }
      const held = current
      held.waiters++
      let released = false
      return {
        promise: held.promise,
        value: held.value,
        release: () => {
          if (released) return
          released = true
          held.waiters--
          if (held.waiters === 0 && !held.settled) {
            held.controller.abort()
            if (previews.get(key) === held) previews.delete(key)
          }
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
