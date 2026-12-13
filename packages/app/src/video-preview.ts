import type { NodePreview } from '@dinkster/canvas'
import type { DinksterValuesClient, RenditionOptions, RenditionResult } from '@dinkster/client'
import type { NodeViewState } from '@dinkster/core'
import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from 'solid-js'
import { fetchPeekRendition, type PeekCandidate } from './peek-preview.js'

export type VideoPreferences = NonNullable<NodeViewState['video']>
export const DEFAULT_VIDEO_PREFERENCES: VideoPreferences = { loop: true, muted: true, autoplay: true }

export interface VideoPlaybackState {
  current?: {
    readonly index: number
    readonly position: number
    readonly playing: boolean
    readonly level: number
    readonly preferences: VideoPreferences
  }
}

/** Playback belongs to the view and source, not a temporarily mounted player. */
export class VideoPlaybackMemory {
  private readonly states = new Map<string, VideoPlaybackState>()

  for(source: string): VideoPlaybackState {
    let state = this.states.get(source)
    if (state === undefined) {
      state = {}
      this.states.set(source, state)
    }
    return state
  }
}

export interface VideoTransportSource {
  readonly src: string
  readonly fallbackSrc?: string
  readonly sourceBox: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly sourceFps: number
  readonly fps: number
  /** Logical incoming frame -> original file frame. Absent means identity. */
  readonly frames?: readonly number[]
}

export interface VideoPlayableSource {
  readonly src: string
  /** Pixels in this playable file, which may already contain the crop. */
  readonly sourceBox: VideoTransportSource['sourceBox']
}

export interface VideoTransportPicture {
  readonly image: HTMLVideoElement
  readonly sourceBox: VideoTransportSource['sourceBox']
  readonly revision: number
}

export interface VideoTransport {
  readonly picture: Accessor<VideoTransportPicture | undefined>
  readonly frame: Accessor<number>
  readonly playing: Accessor<boolean>
  readonly volume: Accessor<number>
  readonly muted: Accessor<boolean>
  readonly loop: Accessor<boolean>
  readonly ready: Accessor<boolean>
  readonly error: Accessor<unknown>
  play(): Promise<void>
  pause(): void
  seek(frame: number): void
  setVolume(level: number): void
  setMuted(muted: boolean): void
  setLoop(loop: boolean): void
}

/** A mounted picture's native video; only its caller-owned playback snapshot survives cleanup. */
export function createVideoTransport(options: {
  readonly source: Accessor<VideoTransportSource | undefined>
  readonly playback: Accessor<VideoPlaybackState | undefined>
  /** Logical incoming frame indexes, start inclusive and end exclusive. */
  readonly range?: Accessor<{ readonly start: number; readonly end: number } | undefined>
  readonly autoplay?: Accessor<boolean>
  /** Full incoming timeline and matching audio, before this editor's local kept interval. */
  readonly resolvePlayback?: (source: VideoTransportSource, signal: AbortSignal) => Promise<VideoPlayableSource>
}): VideoTransport {
  const source = createMemo(options.source), playback = createMemo(options.playback)
  const [picture, setPicture] = createSignal<VideoTransportPicture>()
  const [frame, setFrame] = createSignal(0), [playing, setPlaying] = createSignal(false)
  const [volume, setVolume] = createSignal(1), [muted, setMuted] = createSignal(true), [loop, setLoop] = createSignal(true)
  const [ready, setReady] = createSignal(false), [error, setError] = createSignal<unknown>()
  let video: HTMLVideoElement | undefined
  let controls: { volume(value: number): void; muted(value: boolean): void; loop(value: boolean): void } | undefined
  let remember = () => {}, seek = (_frame: number) => {}, pause = () => {}, applyRange = () => {}
  let play: () => Promise<void> = async () => { throw new Error('No video source') }
  createEffect(on([source, playback], ([source, playback]) => {
    setPicture(undefined); setReady(false); setError(undefined); setPlaying(false)
    if (source === undefined) return
    const element = document.createElement('video')
    video = element
    const controller = new AbortController(), saved = playback?.current
    let preferences = { ...DEFAULT_VIDEO_PREFERENCES, ...saved?.preferences }
    let level = saved?.level ?? 1, wanted = saved?.playing ?? options.autoplay?.() ?? false
    setVolume(level); setMuted(preferences.muted); setLoop(preferences.loop)
    let playable: VideoPlayableSource | undefined, resolving: Promise<void> | undefined
    let loading = true, closed = false, revision = 0, request: number | undefined, fallback: string | undefined
    setFrame(Math.max(0, Math.floor((saved?.position ?? 0) * source.fps)))
    const rate = () => playable === undefined ? source.sourceFps : source.fps
    const bounds = () => {
      const count = source.frames?.length ?? (Number.isFinite(element.duration) ? Math.floor(element.duration * rate())
        : element.ended ? Math.ceil(element.currentTime * rate()) : Infinity)
      const range = options.range?.()
      return { start: Math.max(0, Math.min(count, range?.start ?? 0)), end: Math.max(0, Math.min(count, range?.end ?? count)) }
    }
    const clamp = (value: number) => {
      const { start, end } = bounds()
      return Math.max(start, Math.min(Math.max(start, end - 1), Math.floor(value)))
    }
    // A rounded-down boundary can decode the previous frame; seek inside its span.
    const time = (at: number) => ((playable === undefined ? source.frames?.[at] ?? at : at) + 0.5) / rate()
    remember = () => {
      if (playback !== undefined) playback.current = { index: saved?.index ?? 0, position: frame() / source.fps,
        playing: wanted, level, preferences: { ...preferences } }
    }
    const paint = () => {
      if (element.readyState < 2 || loading || closed) return
      setPicture({ image: element, sourceBox: playable?.sourceBox ?? source.sourceBox, revision: ++revision })
    }
    seek = (value) => {
      const at = clamp(value)
      setFrame(at)
      if (element.readyState >= 1) element.currentTime = time(at)
      remember()
    }
    pause = () => { wanted = false; element.pause(); setPlaying(false); remember() }
    applyRange = () => {
      const { start, end } = bounds()
      if (end <= start) pause()
      if (frame() < start || frame() >= end) seek(frame())
    }
    const sync = (timestamp = element.currentTime) => {
      if (closed || loading || element.seeking) return
      if (playable !== undefined || source.frames === undefined) {
        // Media timestamps round to microseconds; a frame boundary must not seek back to itself.
        const at = Math.floor((timestamp + 1e-6) * rate()), { start, end } = bounds()
        if (at >= end || element.ended) {
          if (preferences.loop && wanted && end > start) {
            seek(start)
            if (element.paused) void play().catch(() => {})
          }
          else { seek(Math.max(start, end - 1)); pause() }
        } else if (at < start) seek(start)
        else setFrame(at)
      }
      setPlaying(!element.paused)
      remember()
    }
    const present: VideoFrameRequestCallback = (_now, metadata) => {
      // A decoded frame can reach the compositor before the playback clock reaches its timestamp.
      sync(metadata.mediaTime)
      if (!element.seeking) paint()
      if (!closed) request = element.requestVideoFrameCallback?.(present)
    }
    const configure = () => {
      element.volume = level; element.muted = preferences.muted
      // Native looping would include the frames outside the kept interval.
      element.loop = false
      element.playbackRate = playable === undefined ? source.fps / source.sourceFps : 1
    }
    const failed = (cause: unknown) => { if (!closed) { setError(cause); pause(); setReady(false) } }
    const start = async () => {
      if (!wanted || loading || closed) return
      try { await element.play() } catch (cause) { failed(cause); throw cause }
    }
    play = async () => {
      wanted = true
      if (source.frames !== undefined && playable === undefined) {
        if (options.resolvePlayback === undefined) {
          const cause = new Error('Mapped video needs a playable rendition with matching audio')
          failed(cause); throw cause
        }
        resolving ??= options.resolvePlayback(source, controller.signal).then((result) => {
          if (closed) return
          playable = result; loading = true; setReady(false); setPicture(undefined)
          element.pause(); element.src = result.src; configure(); element.load()
        }).catch((cause) => { resolving = undefined; failed(cause); throw cause })
        await resolving
      }
      if (closed) return
      if (loading && error() !== undefined) throw error()
      const { start: lower, end } = bounds()
      if (end <= lower) { pause(); return }
      setError(undefined); applyRange(); remember()
      await start()
    }
    element.crossOrigin = 'anonymous'; element.preload = 'auto'; configure()
    element.onloadedmetadata = () => {
      if (playable !== undefined) {
        const count = source.frames?.length
        const box = playable.sourceBox
        // MP4 duration is quantized to milliseconds; a missing frame is not a complete timeline.
        if (count !== undefined && (!Number.isFinite(element.duration)
          || Math.abs(element.duration - count / source.fps) > Math.min(0.001, 0.25 / source.fps))) {
          failed(new Error('Video rendition does not cover the incoming timeline')); return
        }
        if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.x < 0 || box.y < 0
          || box.width <= 0 || box.height <= 0 || box.x + box.width > element.videoWidth || box.y + box.height > element.videoHeight) {
          failed(new Error('Video rendition picture is outside its returned pixels')); return
        }
      }
      loading = false; seek(frame())
      setReady(source.frames === undefined || playable !== undefined)
      if (wanted) void play().catch(() => {})
    }
    element.onloadeddata = paint
    element.onseeked = () => { sync(); paint() }
    element.ontimeupdate = () => sync()
    element.onplay = () => { setPlaying(true); remember() }
    element.onpause = () => { if (!loading && !element.ended) wanted = false; setPlaying(false); remember() }
    element.onended = () => sync()
    element.onerror = () => {
      if (source.fallbackSrc === undefined || fallback !== undefined || playable !== undefined) { failed(element.error); return }
      fallback = ''
      void fetch(source.fallbackSrc, { signal: controller.signal }).then(async (response) => {
        if (!response.ok) throw new Error('Video rendition unavailable')
        const blob = await response.blob()
        if (closed || playable !== undefined) return
        fallback = URL.createObjectURL(blob); loading = true; element.src = fallback; element.load()
      }).catch((cause) => { if (playable === undefined) failed(cause) })
    }
    request = element.requestVideoFrameCallback?.(present)
    element.src = source.src
    element.load()
    const volume = (value: number) => {
      if (value > 0) level = Math.max(0, Math.min(1, value))
      preferences = { ...preferences, muted: value <= 0 }
      setVolume(level); setMuted(preferences.muted); configure(); remember()
    }
    controls = { volume, muted: (muted) => { preferences = { ...preferences, muted }; setMuted(muted); configure(); remember() },
      loop: (loop) => { preferences = { ...preferences, loop }; setLoop(loop); remember() } }
    onCleanup(() => {
      remember(); closed = true; controller.abort()
      if (request !== undefined) element.cancelVideoFrameCallback?.(request)
      element.onloadedmetadata = null; element.onloadeddata = null; element.onseeked = null
      element.ontimeupdate = null; element.onplay = null; element.onpause = null; element.onended = null; element.onerror = null
      element.pause(); element.removeAttribute('src'); element.load()
      if (fallback) URL.revokeObjectURL(fallback)
      video = undefined
      seek = () => {}; pause = () => {}; applyRange = () => {}; remember = () => {}
      controls = undefined
    })
  }))
  createEffect(on(() => options.range?.(), () => applyRange()))
  return { picture, frame, playing, volume, muted, loop, ready, error, play: () => video === undefined ? Promise.reject(new Error('No video source')) : play(),
    pause: () => pause(), seek: (frame) => seek(frame), setVolume: (level) => controls?.volume(level),
    setMuted: (muted) => controls?.muted(muted), setLoop: (loop) => controls?.loop(loop) }
}

type PeekMedia = Awaited<ReturnType<typeof fetchPeekRendition>>
export interface VideoInspection {
  readonly duration?: number
  readonly fps?: number
  /** The original video's size, before any preview rendition scaled it. */
  readonly width?: number
  readonly height?: number
  readonly frameCount?: number
  readonly frameCountKind?: string
  readonly index: number
  readonly count: number
  readonly canSelectFrame: boolean
  readonly thumbnailCount?: number
  request(kind: 'frame' | 'thumbs', options: RenditionOptions): Promise<RenditionResult>
  select(index: number, signal?: AbortSignal): Promise<PeekMedia & { readonly inspection: VideoInspection }>
  /** The first frame of video `index` as a still picture, for a strip of the videos in a list. */
  poster?(index: number, signal?: AbortSignal): Promise<RenditionResult>
}

export type VideoNodePreview = NodePreview & { readonly videoInspection?: VideoInspection }
export const videoInspectionOf = (preview: NodePreview): VideoInspection | undefined =>
  (preview as VideoNodePreview).videoInspection

const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

/** Saved-file inspection uses the engine's decoded frame positions when available. */
export function fileVideoInspection(
  facts: Partial<Record<'width' | 'height' | 'frames' | 'fps' | 'duration', number>> | undefined,
  source?: { readonly url: string; readonly fetch?: (url: string, options?: RequestInit) => Promise<Response> },
): VideoInspection | undefined {
  const fps = facts?.fps !== undefined && facts.fps > 0 ? facts.fps : undefined
  if (fps === undefined && source === undefined) return undefined
  return {
    ...(fps === undefined ? {} : { fps }),
    ...(facts?.duration === undefined ? {} : { duration: facts.duration }),
    ...(facts?.width === undefined || facts.height === undefined ? {} : { width: facts.width, height: facts.height }),
    ...(facts?.frames === undefined ? {} : { frameCount: facts.frames, frameCountKind: 'exact' }),
    index: 0, count: 1, canSelectFrame: source !== undefined,
    request: async (kind, options) => {
      if (kind !== 'frame' || source === undefined) return {
        available: false, status: 406, reason: 'unadvertised-rendition', error: 'This saved-file rendition is not available',
      }
      const url = `${source.url}${source.url.includes('?') ? '&' : '?'}frame=${encodeURIComponent(options.frame ?? 0)}`
      const response = await (source.fetch ?? fetch)(url, options.signal === undefined ? undefined : { signal: options.signal })
      if (!response.ok) return { available: false, status: response.status, reason: 'http-error', error: 'Video frame unavailable' }
      const index = response.headers.get('X-Dinkster-Frame-Index'), time = response.headers.get('X-Dinkster-Frame-Time')
      if (response.headers.get('Content-Type')?.split(';')[0] !== 'image/png' || index === null || time === null
        || index.trim() === '' || time.trim() === ''
        || !Number.isSafeInteger(Number(index)) || Number(index) < 0 || !Number.isFinite(Number(time)) || Number(time) < 0) {
        return { available: false, status: 502, reason: 'malformed-response', error: 'Video frame timing unavailable' }
      }
      return { available: true, bytes: await response.arrayBuffer(), mime: 'image/png', kind: 'frame',
        fingerprint: response.headers.get('ETag') ?? '', frameIndex: Number(index), frameTime: Number(time) }
    },
    select: async () => { throw new Error('A saved file is one video') },
  }
}

export function videoTiming(meta: Readonly<Record<string, unknown>> | undefined): {
  readonly duration?: number; readonly fps?: number; readonly frameCount?: number; readonly frameCountKind?: string
  readonly width?: number; readonly height?: number
} {
  const effective = meta?.effective
  if (typeof effective !== 'object' || effective === null || Array.isArray(effective)) return {}
  const fields = effective as Record<string, unknown>
  const rational = (value: unknown): number | undefined => {
    if (!Array.isArray(value) || value.length !== 2) return undefined
    const n = positive(value[0]), d = positive(value[1])
    return n === undefined || d === undefined ? undefined : positive(n / d)
  }
  const duration = rational(fields.duration), fps = rational(fields.fps)
  const count = positive(fields.frame_count)
  const width = positive(fields.width), height = positive(fields.height)
  return {
    ...(width === undefined || height === undefined || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ? {} : { width, height }),
    ...(duration === undefined ? {} : { duration }),
    ...(fps === undefined ? {} : { fps }),
    ...(count === undefined || !Number.isSafeInteger(count) ? {} : { frameCount: count }),
    ...(typeof fields.frame_count_kind === 'string' && fields.frame_count_kind.length > 0
      ? { frameCountKind: fields.frame_count_kind } : {}),
  }
}

/** Retain the job's selectors, not original asset URLs, for every inspection. */
export async function videoInspectionFor(
  initial: PeekMedia,
  values: DinksterValuesClient,
  candidates: readonly PeekCandidate[],
  validate?: Parameters<typeof fetchPeekRendition>[3],
  signal?: AbortSignal,
): Promise<VideoInspection | undefined> {
  if (initial.video === undefined) return undefined
  signal?.throwIfAborted()
  const jobId = initial.video.query.jobId
  const videoCandidates = candidates.filter((candidate) => candidate.mediaKind === 'video' ||
    (candidate.node === initial.node && candidate.output === initial.output))
  const entries = await Promise.all(videoCandidates.map(async (candidate) => {
    // Every video of a list, through nested lists, outer items first: the
    // same order fetchPeekRendition steps through.
    let visited = 0
    const items = async (element: readonly number[]): Promise<(readonly number[])[]> => {
      const peek = await values.peek({ jobId, nodeId: candidate.node, outputId: candidate.output, ...(element.length === 0 ? {} : { element: [...element] }) },
        signal === undefined ? undefined : { signal })
      if (!peek.available || peek.descriptor.length === undefined || element.length >= 32) return [element]
      const found: (readonly number[])[] = []
      for (let index = 0; index < peek.descriptor.length; index++) {
        if (++visited > 4096) throw new Error('Video list preview has too many items')
        found.push(...await items([...element, index]))
      }
      return found
    }
    return { candidate, items: await items([]) }
  }))
  signal?.throwIfAborted()
  const count = entries.reduce((sum, entry) => sum + entry.items.length, 0)
  const placeOf = (selected: number) => {
    if (!Number.isSafeInteger(selected) || selected < 0) return undefined
    let offset = selected
    for (const entry of entries) {
      if (offset < entry.items.length) return { candidate: entry.candidate, offset, element: entry.items[offset]! }
      offset -= entry.items.length
    }
    return undefined
  }
  const make = (result: PeekMedia, index: number): VideoInspection => {
    const capability = (kind: 'frame' | 'thumbs') => result.video?.renditions.find(
      (rendition) => rendition.kind === kind && rendition.parameters?.includes(kind) === true,
    )
    const thumbs = capability('thumbs')
    const defaultCount = Number(thumbs?.defaults?.['thumbs'])
    const limit = thumbs?.limits?.['maxCount'] ?? defaultCount
    const thumbnailCount = Number.isSafeInteger(defaultCount) && defaultCount > 0 && Number.isSafeInteger(limit) && limit > 0
      ? Math.min(defaultCount, limit) : undefined
    return {
      ...videoTiming(result.video?.descriptor.meta),
      index, count,
      canSelectFrame: capability('frame') !== undefined,
      ...(thumbnailCount === undefined ? {} : { thumbnailCount }),
      request: (kind, options) => {
        const info = capability(kind)
        if (result.video === undefined || info === undefined) {
          return Promise.resolve({ available: false, status: 406, reason: 'unadvertised-rendition', error: `${kind} selector is not advertised` })
        }
        return values.rendition(result.video.query, kind, {
          ...options, descriptor: result.video.descriptor,
          ...(info.version === undefined ? {} : { rendererVersion: info.version }),
        })
      },
      poster: async (selected, signal) => {
        const place = placeOf(selected)
        if (place === undefined) throw new Error('Video selection is out of range')
        const { candidate, element } = place
        const query = { jobId, nodeId: candidate.node, outputId: candidate.output, ...(element.length === 0 ? {} : { element: [...element] }) }
        const options = signal === undefined ? {} : { signal }
        const peek = await values.peek(query, options)
        const info = peek.available ? peek.renditions.find((entry) => entry.kind === 'frame' && entry.parameters?.includes('frame') === true) : undefined
        if (!peek.available || info === undefined) {
          return { available: false, status: 406, reason: 'unadvertised-rendition', error: 'frame selector is not advertised' }
        }
        return values.rendition(query, 'frame', { ...options, frame: 0, descriptor: peek.descriptor,
          ...(info.version === undefined ? {} : { rendererVersion: info.version }) })
      },
      select: async (selected, signal) => {
        if (!Number.isSafeInteger(selected) || selected < 0 || selected >= count) throw new Error('Video selection is out of range')
        let offset = selected
        for (const entry of entries) {
          if (offset < entry.items.length) {
            const result = await fetchPeekRendition(values, jobId, [entry.candidate], validate, {
              elementIndex: offset, ...(signal === undefined ? {} : { signal }),
            })
            return { ...result, inspection: make(result, selected) }
          }
          offset -= entry.items.length
        }
        throw new Error('Video selection unavailable')
      },
    }
  }
  let index = 0
  for (const entry of entries) {
    if (entry.candidate.node === initial.node && entry.candidate.output === initial.output) break
    index += entry.items.length
  }
  return make(initial, index)
}
