import type { NodePreview } from '@dinkster/canvas'
import type { DinksterValuesClient, RenditionOptions, RenditionResult } from '@dinkster/client'
import { assetRenditionUrl, fetchMediaBlob, fetchVideoFrameRendition, RequestFailure, resolveFragmentedVideoSource, resolveVideoSource, videoWindows, type FetchLike } from '@dinkster/client'
import type { NodeViewState } from '@dinkster/core'
import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from 'solid-js'
import { fetchPeekRendition, type PeekCandidate } from './peek-preview.js'
import { createFrameSteps, type FrameTarget } from './frame-steps.js'
import type { LocalVideoWindow } from './media-before-run.js'
import { mediaDimensions } from './media-dimensions.js'

export type VideoPreferences = NonNullable<NodeViewState['video']>
export const DEFAULT_VIDEO_PREFERENCES: VideoPreferences = { loop: true, muted: true, autoplay: false }

// A whole preview must cover the incoming clock, not just the visible selection.
export function fitsVideoRendition(duration: number | undefined): boolean {
  return duration !== undefined && duration > 0 && duration <= 120
}

/** Sample only the moving bar. Decoded pictures, seeks and playback memory keep their own cadence. */
export function watchVideoDisplay(active: Accessor<HTMLVideoElement | undefined>, update: (time: number | undefined) => void) {
  createEffect(on(active, (element) => {
    if (!element) return
    let request: number | undefined
    const tick = () => {
      update(element.currentTime)
      request = requestAnimationFrame(tick)
    }
    const stop = () => {
      if (request !== undefined) cancelAnimationFrame(request)
      request = undefined
    }
    const resume = () => { if (request === undefined) tick() }
    element.addEventListener('waiting', stop)
    element.addEventListener('playing', resume)
    // A decoded picture can already be ahead of the clock before the first animation frame.
    if (element.readyState >= 2) resume()
    else update(element.currentTime)
    onCleanup(() => {
      stop()
      element.removeEventListener('waiting', stop)
      element.removeEventListener('playing', resume)
      update(undefined)
    })
  }))
}

/** Container rounding may shorten a timestamp slightly; AAC padding may extend it. */
export function coversVideoTimeline(actual: number, expected: number, fps: number): boolean {
  return Number.isFinite(actual) && actual >= expected - Math.max(0.001, 0.25 / fps)
    && actual <= expected + Math.max(0.05, 0.25 / fps)
}

export interface VideoPlaybackState {
  restorePicture?(key: string): VideoTransportPicture | undefined
  rememberPicture?(key: string, picture: VideoTransportPicture): void
  restoreSample?(sample: VideoSample): VideoTransportPicture | undefined
  rememberSample?(sample: VideoSample, picture: VideoTransportPicture, opening?: VideoSample): void
  continueSample?(inspection: VideoInspection | undefined): number | undefined
  /** Explicit Pause cancels older playback snapshots in the same mounted view. */
  readonly intent?: { paused: boolean }
  current?: {
    readonly index: number
    readonly position: number
    readonly frame?: number
    readonly playing: boolean
    readonly level: number
    readonly preferences: VideoPreferences
  }
}

export interface VideoSample {
  readonly grant: AbortSignal
  readonly transport?: FetchLike | undefined
  readonly key: string
}

function sameVideoSample(a: VideoSample | undefined, b: VideoSample | undefined): boolean {
  return a !== undefined && b !== undefined && !a.grant.aborted && a.grant === b.grant && a.transport === b.transport && a.key === b.key
}

/** Playback belongs to the view and source, not a temporarily mounted player. */
export class VideoPlaybackMemory {
  private readonly states = new Map<string, VideoPlaybackState>()
  private readonly pictures = new Map<string, VideoTransportPicture & { readonly image: HTMLCanvasElement; readonly cost: number }>()
  private pixels = 0
  private readonly intents = new Map<string, { paused: boolean }>()
  private readonly held = new Map<string, { state: VideoPlaybackState; opening: VideoSample; sample: VideoSample; index: number; time: number }>()
  private readonly grants = new WeakMap<AbortSignal, number>()
  private readonly transports = new WeakMap<FetchLike, number>()
  private identity = 0

  private sampleKey(sample: VideoSample): string | undefined {
    if (sample.grant.aborted) return
    let grant = this.grants.get(sample.grant)
    if (grant === undefined) {
      grant = ++this.identity
      this.grants.set(sample.grant, grant)
      const prefix = `sample:${grant}:`
      sample.grant.addEventListener('abort', () => {
        for (const [key, value] of this.pictures) if (key.startsWith(prefix)) {
          this.pictures.delete(key); this.pixels -= value.cost
        }
        for (const [key, value] of this.held) if (value.sample.grant === sample.grant) this.held.delete(key)
      }, { once: true })
    }
    let transport = sample.transport && this.transports.get(sample.transport)
    if (sample.transport && transport === undefined) {
      transport = ++this.identity
      this.transports.set(sample.transport, transport)
    }
    return `sample:${grant}:${transport ?? 0}:${sample.key}`
  }

  for(source: string, scope?: string): VideoPlaybackState {
    let state = this.states.get(source)
    if (state === undefined) {
      if (scope === undefined) state = {}
      else {
        let intent = this.intents.get(scope)
        if (intent === undefined) {
          intent = { paused: false }
          this.intents.set(scope, intent)
        }
        state = { intent }
      }
      const keyOf = (key: string) => JSON.stringify([source, key, state?.current?.index, state?.current?.position, state?.current?.frame])
      state = {
        ...state,
        restoreSample: sample => {
          const key = this.sampleKey(sample)
          return key === undefined ? undefined : this.restore(key)
        },
        rememberSample: (sample, picture, opening) => {
          const key = this.sampleKey(sample)
          if (key === undefined) return
          this.remember(key, picture)
          const result = picture.rendition
          if (scope !== undefined && opening && result?.available && result.frameIndex !== undefined && result.frameTime !== undefined) {
            this.held.set(scope, { state: state!, opening, sample, index: result.frameIndex, time: result.frameTime })
          }
        },
        continueSample: inspection => {
          if (scope === undefined || state?.current || !inspection) return
          const held = this.held.get(scope), saved = held?.state.current
          if (!held || !saved || saved.playing || saved.position !== held.time
            || !sameVideoSample(held.opening, inspection.sample?.(0))
            || !sameVideoSample(held.sample, inspection.sample?.(held.index))) {
            this.held.delete(scope)
            return
          }
          state!.current = { ...saved, frame: held.index }
          return held.index
        },
        restorePicture: (key) => {
          return this.restore(keyOf(key))
        },
        rememberPicture: (key, picture) => {
          this.remember(keyOf(key), picture)
        },
      }
      this.states.set(source, state)
    }
    return state
  }

  private restore(id: string): VideoTransportPicture | undefined {
    const picture = this.pictures.get(id)
    if (picture) { this.pictures.delete(id); this.pictures.set(id, picture) }
    return picture
  }

  private remember(id: string, picture: VideoTransportPicture): void {
    const { image, sourceBox: box } = picture
    if (image instanceof HTMLVideoElement && (image.readyState < 2 || image.seeking)) return
    if (image instanceof HTMLImageElement && !image.naturalWidth) return
    const width = Math.ceil(box.width), height = Math.ceil(box.height)
    // Retain bounded pixels and encoded samples, never a player, frame map or object URL.
    const cost = width * height + Math.ceil((picture.rendition?.available ? picture.rendition.bytes.byteLength : 0) / 4)
    if (width <= 0 || height <= 0 || cost > 16 * 1024 * 1024) return
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(image, box.x, box.y, box.width, box.height, 0, 0, width, height)
    const previous = this.pictures.get(id)
    if (previous) this.pixels -= previous.cost
    this.pictures.delete(id)
    this.pictures.set(id, { ...picture, image: canvas, sourceBox: { x: 0, y: 0, width, height }, revision: 0, cost })
    this.pixels += cost
    while (this.pictures.size > 32 || this.pixels > 16 * 1024 * 1024) {
      const [oldest, value] = this.pictures.entries().next().value!
      this.pictures.delete(oldest)
      this.pixels -= value.cost
    }
  }
}

export interface VideoTransportSource {
  readonly src: string
  readonly local?: LocalVideoWindow | undefined
  readonly editorClock?: { ticks: number; duration: number; width: number; height: number } | undefined
  readonly file?: VideoNodePreview['videoSource']
  readonly sourceBox: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly sourceFps: number
  readonly fps: number
  readonly inspection?: VideoInspection
  /** Logical incoming frame -> original file frame. Absent means identity. */
  readonly frames?: readonly number[]
}

export interface VideoPlayableSource {
  readonly src: string
  /** Pixels in this playable file, which may already contain the crop. */
  readonly sourceBox: VideoTransportSource['sourceBox']
}

export interface VideoTransportPicture {
  readonly image: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
  readonly sourceBox: VideoTransportSource['sourceBox']
  readonly revision: number
  readonly rendition?: RenditionResult
}

export interface VideoTransport {
  readonly picture: Accessor<VideoTransportPicture | undefined>
  readonly sampling: Accessor<VideoPlayableSource | undefined>
  readonly frame: Accessor<number>
  readonly confirmedFrame: Accessor<number | undefined>
  readonly position: Accessor<number>
  /** Visual ruler override in the editor's units, independent of the media clock. */
  readonly display: Accessor<number | undefined>
  readonly playing: Accessor<boolean>
  readonly volume: Accessor<number>
  readonly muted: Accessor<boolean>
  readonly loop: Accessor<boolean>
  readonly ready: Accessor<boolean>
  readonly pending: Accessor<boolean>
  readonly target: Accessor<FrameTarget | undefined>
  readonly atFirst: Accessor<boolean>
  readonly atLast: Accessor<boolean>
  readonly rangeFrameCount: Accessor<number | undefined>
  readonly error: Accessor<unknown>
  play(): Promise<void>
  pause(): void
  setRate(rate: number): void
  seek(frame: number): void
  seekTime(time: number): void
  /** Native preview while dragging; seekTime resolves the exact picture on release. */
  scrubTime(time: number, edge?: 'first' | 'last'): void
  step(delta: number): void
  setVolume(level: number): void
  setMuted(muted: boolean): void
  setLoop(loop: boolean): void
}

/** A mounted picture's native video; only its caller-owned playback snapshot survives cleanup. */
export function createVideoTransport(options: {
  readonly source: Accessor<VideoTransportSource | undefined>
  readonly playback: Accessor<VideoPlaybackState | undefined>
  /** Paused viewers need only decoded frames, not a second native playback stream. */
  readonly inspectAt?: () => number | `${number}s`
  /** Incoming frame indexes or seconds, start inclusive and end exclusive. */
  readonly range?: Accessor<{ readonly start: number; readonly end: number; readonly unit?: 'frames' | 'seconds' } | undefined>
  /** Native-only seconds while editing an interval; exact bounds resolve after release. */
  readonly previewRange?: Accessor<{ readonly start: number; readonly end: number } | undefined>
  readonly autoplay?: Accessor<boolean>
  /** Full incoming timeline and matching audio, before this editor's local kept interval. */
  readonly resolvePlayback?: (source: VideoTransportSource, signal: AbortSignal) => Promise<VideoPlayableSource>
}): VideoTransport {
  const source = createMemo(options.source), playback = createMemo(options.playback)
  const [picture, setPicture] = createSignal<VideoTransportPicture>()
  const [frame, setFrame] = createSignal(0), [playing, setPlaying] = createSignal(false)
  const [confirmedFrame, setConfirmedFrame] = createSignal<number>()
  const [position, setPosition] = createSignal(0)
  const [pending, setPending] = createSignal(false)
  const [stepping, setStepping] = createSignal<ReturnType<typeof createFrameSteps>>()
  const target = () => stepping()?.target()
  const [atFirst, setAtFirst] = createSignal(true), [atLast, setAtLast] = createSignal(false)
  const [rangeFrameCount, setRangeFrameCount] = createSignal<number>()
  const [volume, setVolume] = createSignal(1), [muted, setMuted] = createSignal(true), [loop, setLoop] = createSignal(true)
  const [ready, setReady] = createSignal(false), [error, setError] = createSignal<unknown>()
  let video: HTMLVideoElement | undefined
  const [sampling, setSampling] = createSignal<VideoPlayableSource>()
  const [moving, setMoving] = createSignal<number>()
  const [firstTime, setFirstTime] = createSignal<number>()
  const [lastTime, setLastTime] = createSignal<number>()
  // A native seek can land a microsecond either side of the decoded timestamp.
  const firstPicture = (time: number) => Math.abs(time - (firstTime() ?? Infinity)) <= 1e-6
  const display = () => {
    const range = options.range?.()
    if (range && !playing() && !options.previewRange?.()) {
      if (firstPicture(position())) return range.start
      // The right cut is exclusive; anchor its last included picture without seeking beyond it.
      if (Math.abs(position() - (lastTime() ?? Infinity)) <= 1e-6) return range.end
    }
    return moving()
  }
  let controls: { volume(value: number): void; muted(value: boolean): void; loop(value: boolean): void } | undefined
  let remember = () => {}, pause = () => {}, applyRange = () => {}
  let inspect: (selector: number | `${number}s`, delta?: number) => Promise<void> = async () => {}
  let step = (_delta: number) => {}, seekTime = (_time: number) => {}, scrubTime: VideoTransport['scrubTime'] = () => {}
  let play: () => Promise<void> = async () => { throw new Error('No video source') }
  createEffect(on([source, playback], ([source, playback]) => {
    setPicture(undefined); setReady(false); setPending(false); setError(undefined); setPlaying(false); setConfirmedFrame(undefined)
    setFirstTime(undefined)
    setLastTime(undefined)
    setRangeFrameCount(undefined)
    if (source === undefined) return
    const carried = playback?.continueSample?.(source.inspection)
    const initialSelector = source.inspection?.canSelectFrame ? carried ?? options.inspectAt?.() : undefined
    const sourceKey = JSON.stringify([source.src, source.sourceBox, source.sourceFps, source.fps, source.frames])
    const pictureKey = () => JSON.stringify([sourceKey, options.range?.()])
    let currentPictureKey = pictureKey()
    setPicture(playback?.restorePicture?.(currentPictureKey))
    let shownKey = currentPictureKey, shownPosition = playback?.current?.position ?? 0, shownFrame = playback?.current?.frame ?? 0
    const element = document.createElement('video')
    video = element
    const controller = new AbortController(), saved = playback?.current
    let preferences = { ...DEFAULT_VIDEO_PREFERENCES, ...saved?.preferences }
    let level = saved?.level ?? 1, wanted = saved?.playing ?? options.autoplay?.() ?? false, intent = 0
    setVolume(level); setMuted(preferences.muted); setLoop(preferences.loop)
    let playable: VideoPlayableSource | undefined, resolving: Promise<void> | undefined
    let local = initialSelector === undefined ? source.local : undefined
    let resolved: Awaited<ReturnType<typeof resolveVideoSource>> | undefined
    let windows: ReturnType<typeof videoWindows> | undefined
    let windowed = false, nativeFailed = false
    let resumeAt: number | undefined
    let sourceBox = source.sourceBox
    const editor = source.editorClock
    const stamp = (index: number) => editor ? Math.round(index / source.fps * editor.ticks) / editor.ticks : index / source.fps
    let cropOffset: number | undefined
    const offset = () => local?.offset ?? cropOffset ?? 0
    const clock = () => element.currentTime - offset()
    const mapped = () => source.frames !== undefined && !playable && !local && cropOffset === undefined
    let inspected: { index: number | undefined; time: number; image: HTMLImageElement } | undefined
    let inspectionRequest: AbortController | undefined, inspectionUrl: string | undefined
    let scrubRequest: `${number}s` | undefined, queuedScrub: `${number}s` | undefined
    let scrubTimer: ReturnType<typeof setTimeout> | undefined, scrubAt = 0, scrubbing = false
    let timedRange: { start: number; last: number; end: number; firstIndex: number | undefined; lastIndex: number | undefined } | undefined
    let boundsKey = '', boundsReady: Promise<void> | undefined
    let rangeFailed = false
    let retryInspection: (() => void) | undefined
    let rangeRead: AbortController | undefined
    const frameTimes = new Map<string, { index: number | undefined; time: number }>()
    let earliest = Infinity
    let loading = true, closed = false, initialized = false, revision = 0, request: number | undefined
    let recovery: 'pending' | 'rendition' | undefined
    let boundaryTimer: ReturnType<typeof setTimeout> | undefined
    const clearBoundary = () => { clearTimeout(boundaryTimer); boundaryTimer = undefined }
    const readFrame = async (options: RenditionOptions) => {
      const sample = typeof options.frame === 'number' ? source.inspection?.sample?.(options.frame + (options.offset ?? 0)) : undefined
      const cached = sample && playback?.restoreSample?.(sample)
      const result = cached?.rendition ?? await source.inspection!.request('frame', options)
      if (!result.available && result.reason === 'http-error')
        throw new RequestFailure('GET', source.src, result.status)
      return result
    }
    let openingFrame: ReturnType<typeof readFrame> | undefined
    const initialFrame = saved?.frame ?? Math.max(0, Math.floor((saved?.position ?? 0) * source.fps))
    setFrame(initialFrame)
    setPosition(saved?.position ?? 0)
    const rate = () => playable === undefined ? source.sourceFps : source.fps
    let presented: number | undefined
    const project = (time: number) => {
      const range = options.range?.()
      if (!range) return time
      // The first included sample can be later than the cut. Anchor only that
      // picture, not a nominal frame's worth of nearby timestamps.
      if (firstPicture(presented ?? time)) return range.start
      // A picture callback can arrive before the media clock catches up.
      if (presented !== undefined) time = Math.max(presented, time)
      if (range.unit === 'seconds') return Math.max(range.start, Math.min(range.end, time))
      // Use the decoded interval, including the last frame's entire span, even for sparse video.
      const first = timedRange?.start ?? range.start / rate()
      const end = timedRange?.end ?? range.end / rate()
      const progress = end > first ? Math.max(0, Math.min(1, (time - first) / (end - first))) : 0
      return range.start + progress * (range.end - range.start)
    }
    watchVideoDisplay(() => playing() ? element : undefined, (time) => {
      if (time === undefined) setMoving(undefined)
      else if (!element.seeking) setMoving(project(time - offset()))
    })
    const bounds = () => {
      if (timedRange?.firstIndex !== undefined && timedRange.lastIndex !== undefined) return { start: timedRange.firstIndex, end: timedRange.lastIndex + 1 }
      const inspection = source.inspection
      const count = (inspection?.frameCountKind === 'exact' ? inspection.frameCount : undefined) ?? source.frames?.length
        ?? (inspection?.canSelectFrame ? Infinity : Number.isFinite(element.duration) ? Math.floor(element.duration * rate())
          : element.ended ? Math.ceil(element.currentTime * rate()) : Infinity)
      const range = options.range?.()
      // Average fps cannot bound decoded ordinals on a variable-rate timeline.
      if (range?.unit === 'seconds' && inspection?.canSelectFrame) return { start: timedRange?.firstIndex ?? 0, end: count }
      const scale = range?.unit === 'seconds' ? source.fps : 1
      return { start: Math.max(0, Math.min(count, Math.ceil((range?.start ?? 0) * scale))),
        end: Math.max(0, Math.min(count, range === undefined ? count : Math.ceil(range.end * scale))) }
    }
    const clamp = (value: number) => {
      const { start, end } = bounds()
      return Math.max(start, Math.min(Math.max(start, end - 1), Math.floor(value)))
    }
    // A rounded-down boundary can decode the previous frame; seek inside its span.
    const time = (at: number) => local ? at / source.fps + (local.firstPicture ?? 0) : inspected?.index === at ? inspected.time
      : timedRange && at === bounds().start ? timedRange.start
      : timedRange && at === bounds().end - 1 ? timedRange.last
      : ((mapped() ? source.frames?.[at] ?? at : at) + 0.5) / rate()
    remember = () => {
      if (playback !== undefined) playback.current = { index: saved?.index ?? 0, position: position(),
        ...(source.inspection?.canSelectFrame && inspected?.index === undefined
          ? loading && position() === saved?.position && saved.frame !== undefined ? { frame: saved.frame } : {}
          : { frame: frame() }),
        playing: wanted, level, preferences: { ...preferences } }
    }
    const paint = () => {
      if (closed || (inspected === undefined && (loading || nativeFailed && !windowed || element.seeking || element.readyState < 2 || inspectionRequest !== undefined
        || source.inspection?.canSelectFrame && timedRange === undefined))) return
      // A seek to the audio cut can still expose the preceding, excluded picture.
      if (local?.firstPicture !== undefined && clock() < local.firstPicture - 1e-6) return
      if (playing() && options.range?.()) setMoving(project(clock()))
      shownKey = pictureKey(); shownPosition = inspected?.time ?? position(); shownFrame = inspected?.index ?? frame()
      setPicture(inspected === undefined
        ? { image: element, sourceBox: playable?.sourceBox ?? sourceBox, revision: ++revision }
        : { image: inspected.image, sourceBox: { x: 0, y: 0, width: inspected.image.naturalWidth, height: inspected.image.naturalHeight }, revision: ++revision })
    }
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined
    let retried = false
    const seek = (value: number, target?: number) => {
      clearTimeout(recoveryTimer)
      retried = false
      const at = clamp(value)
      setFrame(at)
      setPosition(source.inspection?.canSelectFrame ? time(at) : at / source.fps)
      setAtFirst(firstTime() === undefined ? at <= bounds().start : firstPicture(position()))
      setAtLast(at >= bounds().end - 1)
      if (element.readyState >= 1) {
        const timestamp = offset() + (target ?? time(at))
        // Native seeks truncate fractional seconds to microseconds. Stay inside the frame.
        element.currentTime = (local || cropOffset !== undefined) && !Number.isInteger(timestamp) ? timestamp + 1e-6 : timestamp
      }
      remember()
    }
    pause = () => { intent++; wanted = false; windows?.update(0, false); clearBoundary(); element.pause(); setPlaying(false); remember() }
    const cancelRead = () => {
      clearTimeout(scrubTimer)
      scrubRequest = undefined; queuedScrub = undefined; scrubbing = false
      inspectionRequest?.abort()
      inspectionRequest = undefined
      retryInspection = undefined
    }
    const flushScrub = () => {
      const selector = queuedScrub
      if (selector === undefined || scrubbing) return
      cancelRead()
      scrubRequest = selector
      void requestFrame(selector)
    }
    const steps = createFrameSteps(clamp, cancelRead, (base, offset) => void requestFrame(base, offset))
    setStepping(steps)
    const cancelInspection = () => { steps.reset(); cancelRead(); setPending(false) }
    inspect = async (selector, delta = 0) => {
      pause()
      const inspection = source.inspection
      if (!inspection?.canSelectFrame) {
        seek(typeof selector === 'number' ? selector : Number(selector.slice(0, -1)) * source.fps)
        return
      }
      cancelRead()
      steps.start(selector, delta)
      await requestFrame(selector, delta)
    }
    const requestFrame = async (selector: number | `${number}s`, delta = 0, boundary?: ReturnType<typeof readFrame>) => {
      const pending = new AbortController()
      inspectionRequest = pending
      setPending(true)
      delta = steps.dispatched(typeof selector === 'number' ? delta : undefined)
      let url: string | undefined
      try {
        const opening = openingFrame
        openingFrame = undefined
        if (!opening && !boundary) await boundsReady
        if (pending.signal.aborted || closed || rangeFailed) return
        // A ruler click can precede the decoded bounds. Map it only once they are known.
        if (selector === scrubRequest) selector = `${rulerTime(parseFloat(selector))}s`
        const result = await (boundary ?? opening ?? readFrame({ frame: selector, ...(delta ? { offset: delta } : {}), signal: pending.signal }))
        if (pending.signal.aborted || closed || scrubbing || queuedScrub !== undefined && steps.target()) return
        if (queuedScrub === undefined && !scrubbing && result.available && result.frameTime !== undefined) {
          steps.resolve(result.frameIndex, result.frameTime)
        }
        if (pending.signal.aborted || closed) return
        if (!result.available || result.mime !== 'image/png' || result.frameTime === undefined) {
          throw new Error('Video frame timing unavailable')
        }
        url = URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
        const image = new Image()
        image.src = url
        await image.decode()
        if (pending.signal.aborted || closed || rangeFailed || scrubbing || (opening && error() !== undefined)) return
        inspected = { index: result.frameIndex, time: result.frameTime, image }
        const sample = result.frameIndex === undefined ? undefined : source.inspection?.sample?.(result.frameIndex)
        if (sample) playback?.rememberSample?.(sample, { image,
          sourceBox: { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight }, revision: 0, rendition: result }, source.inspection?.sample?.(0))
        setConfirmedFrame(result.frameIndex)
        if (inspectionUrl) URL.revokeObjectURL(inspectionUrl)
        inspectionUrl = url; url = undefined
        retryInspection = undefined
        setError(undefined)
        setReady(!loading && !mapped())
        // Show completed samples without rolling the requested ruler backward.
        if (queuedScrub === undefined && !scrubbing) {
          if (result.frameIndex !== undefined) seek(result.frameIndex)
          else {
            // Only a native, unretimed window has a known time-to-frame mapping.
            if (local) setFrame(clamp(Math.round(result.frameTime * source.fps)))
            setPosition(result.frameTime)
            setAtFirst(firstPicture(result.frameTime) || result.frameTime === 0)
            setAtLast(timedRange !== undefined && result.frameTime >= timedRange.last)
            remember()
          }
        }
        paint()
        if (opening) { steps.reset(); await boundsReady }
      } catch (cause) {
        if (!pending.signal.aborted && !closed && queuedScrub === undefined && !scrubbing && steps.nextSample() === undefined) {
          retryInspection = () => { boundsKey = ''; applyRange(); void inspect(selector, delta) }
          inspectionFailed(cause)
        }
      } finally {
        if (url) URL.revokeObjectURL(url)
        if (inspectionRequest === pending && !closed) {
          inspectionRequest = undefined
          if (queuedScrub !== undefined && !scrubbing) flushScrub()
          else {
            scrubRequest = undefined
            // A decoded frame can be inspected and stepped before the playback stream opens.
            if (steps.finish()) setPending(loading && !inspected)
            if (scrubbing) paint()
          }
        }
      }
    }
    step = (delta) => {
      if (steps.target() || (inspectionRequest && timedRange && !loading)) { steps.move(delta); return }
      if (source.inspection?.canSelectFrame && inspected === undefined && !mapped()) {
        void inspect(`${Math.max(0, clock())}s`, delta)
      } else if (source.inspection?.canSelectFrame) void inspect(inspected?.index ?? `${inspected?.time ?? position()}s`, delta)
      else void inspect(clamp(frame() + delta))
    }
    // The ruler stops one nominal frame before the cut. The last decoded timestamp
    // can be later (even 30 fps rounded to milliseconds), or earlier on sparse media.
    const rulerTime = (value: number) => {
      const range = options.range?.()
      if (!timedRange || range?.unit !== 'seconds' || options.previewRange?.()) return value
      if (value <= timedRange.start) return timedRange.start
      return value >= range.end - 1 / source.fps ? timedRange.last : value
    }
    seekTime = (time) => {
      const selector = `${time}s` as const
      if (!source.inspection?.canSelectFrame) { void inspect(selector); return }
      pause()
      scrubbing = false
      steps.start(selector, 0)
      clearTimeout(scrubTimer)
      if (scrubRequest !== undefined && inspectionRequest !== undefined) {
        if (selector === scrubRequest) { queuedScrub = undefined; return }
        if (queuedScrub !== selector) scrubAt = performance.now() + 110
        queuedScrub = selector
        // Distinct settled seeks cancel promptly; repeated commits let a sample finish.
        scrubTimer = setTimeout(flushScrub, Math.max(0, scrubAt - performance.now()))
      } else {
        queuedScrub = selector
        flushScrub()
      }
    }
    const nativeBounds = () => {
      const preview = options.previewRange?.()
      return preview ? { start: preview.start, last: Math.max(preview.start, preview.end - 1e-6) }
        : { start: timedRange?.start ?? bounds().start / source.fps,
          last: timedRange?.last ?? Math.max(bounds().start, bounds().end - 1) / source.fps }
    }
    let scrubEdge: 'first' | 'last' | undefined
    scrubTime = (value, edge) => {
      scrubEdge = edge
      pause()
      if (scrubRequest !== undefined && !options.previewRange?.()) {
        steps.reset()
        // Short commits can finish samples; a held native drag abandons the old read.
        if (!scrubbing) {
          clearTimeout(scrubTimer)
          scrubTimer = setTimeout(() => {
            cancelInspection()
            scrubbing = true
            paint()
          }, 110)
        }
      }
      else cancelInspection()
      scrubbing = true
      inspected = undefined
      setConfirmedFrame(undefined)
      const { start: lower, last: upper } = nativeBounds()
      const at = Math.max(lower, Math.min(upper, rulerTime(value)))
      if (element.readyState >= 1) element.currentTime = offset() + at
      setFrame(options.previewRange?.() ? Math.floor(at * source.fps) : clamp(at * source.fps))
      setPosition(at)
      setAtFirst(at <= lower); setAtLast(at >= upper)
      remember()
    }
    applyRange = () => {
      if (initialSelector !== undefined) return
      // Cleanup must not refresh a departing editor's range computations.
      currentPictureKey = pictureKey()
      const inspection = source.inspection
      if (!inspection?.canSelectFrame) {
        const { start, end } = bounds()
        if (end <= start) pause()
        if (frame() < start || frame() >= end) seek(frame())
        return
      }
      const range = options.range?.(), duration = inspection.duration ?? element.duration
      if (!Number.isFinite(duration)) return
      const count = inspection.frameCountKind === 'exact' ? inspection.frameCount : undefined
      const seconds = range?.unit === 'seconds'
      const start = Math.max(0, Math.min(seconds ? duration : count ?? Infinity, range?.start ?? 0))
      const end = Math.max(start, Math.min(seconds ? duration : count ?? Infinity, range?.end ?? (seconds ? duration : count ?? Infinity)))
      const key = `${seconds}:${start}:${end}:${duration}`
      if (key === boundsKey) return
      const changed = boundsKey !== '', at = inspected?.index ?? frame()
      const cursor = inspected?.time ?? position()
      const value = seconds ? local ? at / source.fps : cursor : at
      const inRange = value >= start && value < end
      const keep = inRange && (inspected ? seconds || inspected.index !== undefined
        : local !== undefined && !scrubbing && !element.seeking && picture() !== undefined)
      const useLast = scrubbing && scrubEdge ? scrubEdge === 'last' : value >= end
      rangeRead?.abort()
      if (changed) {
        pause(); cancelInspection()
        if (!keep) { inspected = undefined; setConfirmedFrame(undefined); setPicture(undefined) }
        else shownKey = currentPictureKey
        setPending(!keep)
      }
      boundsKey = key
      rangeFailed = false
      timedRange = undefined
      presented = undefined
      setFirstTime(undefined)
      setLastTime(undefined)
      setRangeFrameCount(undefined)
      if (local && count !== undefined) {
        const firstIndex = seconds ? Math.ceil(start * source.fps - 1e-6) : start
        const lastIndex = (seconds ? Math.ceil(end * source.fps - 1e-6) : end) - 1
        if (lastIndex >= firstIndex) {
          timedRange = { start: firstIndex / source.fps, last: lastIndex / source.fps,
            end: seconds ? end : end / source.fps, firstIndex, lastIndex }
          setFirstTime(timedRange.start)
          setLastTime(timedRange.last)
          setRangeFrameCount(lastIndex - firstIndex + 1)
          setPending(false)
          if (keep) { setAtFirst(at <= firstIndex); setAtLast(at >= lastIndex) }
          // A paused window cannot seek outside its buffer. Read the new edge by time.
          else if (changed && nativeFailed) void inspect(`${useLast ? timedRange.last : timedRange.start}s`)
          else if (!loading) seek(changed ? useLast ? lastIndex : firstIndex : at)
          return
        }
      }
      rangeRead = new AbortController()
      const { signal } = rangeRead
      const opening = !changed && !initialized && !wanted && (seconds ? (saved?.position ?? 0) < start
        : initialFrame < start || range !== undefined && initialFrame === start && !saved?.position)
      const show = opening || changed && !keep
      const frameTime = async (selector: number | `${number}s`, offset = 0, picture = false) => {
        signal.throwIfAborted()
        // The file probe checked every packet against this tick grid. Only fetch pixels we show.
        if (editor && !source.frames && typeof selector === 'number' && !picture && !offset)
          return { index: selector, time: stamp(selector), result: undefined }
        const key = `${selector}:${offset}`
        const cached = frameTimes.get(key)
        if (cached && !picture) return { ...cached, result: undefined }
        const result = await (selector === 0 && !offset && openingFrame ? openingFrame : readFrame({ frame: selector, offset, signal }))
        signal.throwIfAborted()
        if (!result.available || result.frameTime === undefined) throw new Error('Video range timing unavailable')
        const timing = { index: result.frameIndex, time: result.frameTime }
        earliest = Math.min(earliest, timing.time)
        frameTimes.set(key, timing)
        return { ...timing, result }
      }
      const upper = seconds ? end : duration
      const firstSelector = seconds ? `${start}s` as const : start
      const lastSelector = seconds || !Number.isFinite(end) ? `${Math.max(seconds ? start : 0, upper - 1e-6)}s` as const : Math.max(start, end - 1)
      const showFirst = show && (!useLast || firstSelector === lastSelector)
      // A time read selects the picture at or before the cut. Once a predecessor
      // is known, request its successor directly, including an exact cut on a PTS.
      const before = start - start * Number.EPSILON
      const first = (seconds && earliest < start ? frameTime(`${before}s`, 1, showFirst) : frameTime(firstSelector, 0, showFirst)).then(sample =>
        seconds && sample.time < start ? frameTime(`${sample.time}s`, 1, showFirst) : sample).then(sample => {
          if (!closed && !signal.aborted) setFirstTime(sample.time)
          return sample
        })
      const last = firstSelector === lastSelector ? first : frameTime(lastSelector, 0, show && useLast)
      // The boundary response already carries the paused picture. Only playback
      // and the kept count need the other edge and the successor timestamp.
      const selector = useLast ? lastSelector : firstSelector
      if (opening) initialized = true
      if (show) void requestFrame(selector, 0, (useLast ? last : first).then(sample => {
        if (!sample.result || seconds && (sample.time < start || sample.time >= end)) throw new Error('Video range contains no frames')
        return sample.result
      }))
      const finish = seconds || !Number.isFinite(end) || end === count ? Promise.resolve(upper)
        : count !== undefined ? frameTime(end).then(next => next.time)
        : last.then((last) => frameTime(`${last.time}s`, 1).then((next) => next.time > last.time ? next.time : duration))
      boundsReady = Promise.all([first, last, finish]).then(([lower, last, upper]) => {
        if (closed || signal.aborted) return
        if (lower.time >= upper || lower.time > last.time) throw new Error('Video range contains no frames')
        timedRange = { start: lower.time, last: last.time, end: upper, firstIndex: lower.index, lastIndex: last.index }
        setLastTime(last.time)
        setRangeFrameCount(last.index !== undefined && lower.index !== undefined ? last.index - lower.index + 1 : undefined)
        if (inspected) {
          setAtFirst(inspected.time <= lower.time); setAtLast(inspected.time >= last.time)
          if (keep) { setError(undefined); setReady(!loading && !mapped()) }
        }
      }).catch((cause) => {
        if (!closed && !signal.aborted) {
          rangeFailed = true
          retryInspection = () => { boundsKey = ''; applyRange(); void inspect(show ? selector : inspected?.index ?? `${cursor}s`) }
          inspectionFailed(cause)
        }
      })
    }
    const sync = (timestamp = clock()) => {
      if (closed || loading || element.seeking || inspected !== undefined || source.inspection?.canSelectFrame && timedRange === undefined) return
      if (options.previewRange?.()) {
        const { start, last } = nativeBounds()
        setPosition(Math.max(start, Math.min(last, timestamp)))
        setFrame(Math.floor(position() * source.fps))
        setAtFirst(position() <= start); setAtLast(position() >= last)
        remember()
        return
      }
      if (!mapped()) {
        // Media timestamps round to microseconds; a frame boundary must not seek back to itself.
        const at = Math.floor((timestamp - (local?.firstPicture ?? 0) + 1e-6) * rate()), { start, end } = bounds()
        if ((timedRange ? timestamp >= timedRange.end - 1e-6 : at >= end) || element.ended) {
          if (preferences.loop && wanted && end > start) {
            // Loop to the boundary, not the midpoint used to inspect a single frame.
            seek(start, timedRange?.start ?? start / rate())
            // seeked can paint before the next frame callback replaces the old timestamp.
            if (presented !== undefined) presented = timedRange?.start
            if (element.paused) void play().catch(() => {})
          }
          else { seek(Math.max(start, end - 1)); pause() }
        } else if (timedRange ? timestamp < timedRange.start - 1e-6 : at < start) {
          // A rounded native clock may still read just before the requested start
          // on seeked and timeupdate. Repeating that seek prevents the clock advancing.
          if (position() !== (timedRange?.start ?? start / source.fps)) seek(start)
        } else {
          // The moving ruler is approximate; paused inspection and stepping use decoded indexes.
          setFrame(clamp(at))
          setPosition(timestamp)
          setAtFirst(timedRange ? firstPicture(timestamp) : at <= start)
          setAtLast(timedRange ? timestamp >= timedRange.last : at >= end - 1)
        }
      }
      setPlaying(!element.paused)
      remember()
    }
    const loopEnd = () => timedRange?.end ?? bounds().end / rate()
    const scheduleBoundary = () => {
      clearBoundary()
      if (closed || loading || element.paused || element.seeking) return
      const end = loopEnd()
      if (!Number.isFinite(end)) return
      // Sparse video frames and timeupdate events can both arrive after the audio crosses the kept end.
      boundaryTimer = setTimeout(() => {
        boundaryTimer = undefined
        sync()
        scheduleBoundary()
      }, Math.max(1, (end - clock()) / element.playbackRate * 1000))
    }
    const present: VideoFrameRequestCallback = (_now, metadata) => {
      // An excluded picture can arrive early or survive a seek. Never paint it or let it restart a loop.
      const timestamp = metadata.mediaTime - offset()
      const outside = !options.previewRange?.() && (local || cropOffset !== undefined || wanted && preferences.loop) &&
        (timestamp < (local?.firstPicture ?? timedRange?.start ?? bounds().start / rate()) - 1e-6 || timestamp >= loopEnd() - 1e-6)
      sync(outside ? clock() : timestamp)
      if (!outside && !element.seeking) {
        if (playing() && options.range?.()) presented = timestamp
        paint()
      }
      if (!closed) request = element.requestVideoFrameCallback?.(present)
    }
    const configure = () => {
      element.volume = level; element.muted = preferences.muted
      // Native looping would include the frames outside the kept interval.
      element.loop = false
      element.playbackRate = playable === undefined ? source.fps / source.sourceFps : 1
    }
    const failed = (cause: unknown) => { if (!closed) { setError(cause); pause(); setPending(false); setReady(false) } }
    const playbackFailed = (cause: unknown) => {
      // A failed Play does not invalidate a decoded still. Leave it available for retry.
      if (!picture()) { failed(cause); return }
      pause()
      if (playable && loading) {
        playable = undefined
        setPending(false)
      }
    }
    const inspectionFailed = (cause: unknown) => {
      // An unanswered frame read says nothing about the pixels already shown.
      if (cause instanceof RequestFailure && (cause.status === undefined || cause.status >= 500)) return
      failed(cause)
    }
    const stopRefresh = source.inspection?.onRefresh?.(() => {
      if (closed || !retryInspection) return
      const retry = retryInspection
      retryInspection = undefined
      retry()
    })
    const switchStream = (url: string, proxy: boolean) => {
      // Replacing src rejects an outstanding play promise for the old decoder.
      intent++
      resumeAt = nativeFailed ? offset() + position() : element.currentTime
      windowed = proxy; loading = true; clearBoundary()
      sourceBox = source.sourceBox
      element.src = url; element.load()
    }
    const recover = (cause: unknown) => {
      if (closed || recovery) return
      if (!source.file || !fitsVideoRendition(source.inspection?.duration ?? local?.duration)) { failed(cause); return }
      // The caller supplies the complete incoming edit. Its clock starts at zero
      // and its pixels already include the upstream crop, unlike source windows.
      recovery = 'pending'; loading = true; intent++; clearBoundary()
      setSampling(undefined); setPending(true); setReady(false)
      element.pause()
      void source.file.fallback(controller.signal).then(file => {
        if (closed) { file.dispose(); return }
        resolved?.dispose(); resolved = file
        local = undefined; cropOffset = undefined; nativeFailed = false; windowed = false
        recovery = 'rendition'
        resumeAt = position()
        element.src = file.src; element.load()
      }).catch(failed)
    }
    const abandonWindows = () => {
      windows?.dispose()
      if (nativeFailed) recover(new Error('Video window unavailable'))
      else if (windowed && resolved) switchStream(resolved.src, false)
    }
    const demand = () => {
      const duration = local?.sourceDuration ?? source.inspection?.duration
      if (!wanted || !duration || !source.file?.windows || resolved?.smaller || loading) return
      if (!nativeFailed && (!local || Math.max(local.width, local.height) <= 1024)) return
      windows ??= source.file.windows(controller.signal, duration, url => switchStream(url, true), abandonWindows)
      if (nativeFailed) windows.require()
      windows.update(nativeFailed && !windowed ? offset() + position() : element.currentTime, true, offset() + (timedRange?.end ?? local?.duration ?? duration))
    }
    const unavailableFile = (cause: unknown) => {
      if (recovery === 'rendition') { failed(cause); return }
      if (!source.file?.windows || !(local?.sourceDuration ?? source.inspection?.duration) || nativeFailed) { recover(cause); return }
      nativeFailed = true; loading = false
      setSampling(undefined)
      applyRange(); setReady(true)
      if (!wanted && source.inspection?.canSelectFrame && !picture() && !inspectionRequest) {
        // Audio-only metadata bypasses the native seek that clamps the opening cursor.
        const at = local && timedRange ? time(clamp(frame())) : position()
        void inspect(`${at}s`)
      }
      if (wanted) void play().catch(() => {})
    }
    const start = async () => {
      if (!wanted || loading || closed) return
      const started = intent
      try { await element.play() } catch (cause) {
        // A quick Pause can reject the earlier play promise after playback has resumed.
        if (closed || started !== intent) return
        playbackFailed(cause)
        throw cause
      }
    }
    play = async () => {
      intent++
      wanted = true
      cancelInspection()
      // Crop already has the original stream. Play a contiguous Trim in place rather
      // than waiting for a second, fully encoded file. Keep exact paused reads.
      const frames = source.frames
      if (mapped() && editor && frames?.length && timedRange && !options.range && !loading
        && element.videoWidth === editor.width && element.videoHeight === editor.height
        && coversVideoTimeline(element.duration, editor.duration, source.fps)
        && frames.every((index, i) => index === frames[0]! + i)) {
        // The first kept picture may be slightly after the cut. Align both edges to
        // source ticks independently: rounding the duration can include the next picture.
        cropOffset = stamp(frames[0]!) - timedRange.start
        timedRange.end = stamp(frames[0]! + frames.length) - cropOffset
      }
      // A complete edited rendition stops at the engine's preview limit.
      if (mapped() && source.file && !fitsVideoRendition(source.inspection?.duration)) {
        if (!source.file.windows) { failed(new Error('Video windows unavailable')); return }
        if (loading) { setPending(true); return }
        nativeFailed = true
      }
      if (nativeFailed && !windowed) {
        setPending(true)
        await boundsReady
        if (!closed && wanted && !error()) demand()
        return
      }
      if (mapped()) {
        if (options.resolvePlayback === undefined) {
          const cause = new Error('Mapped video needs a playable rendition with matching audio')
          failed(cause); throw cause
        }
        setPending(true)
        resolving ??= options.resolvePlayback(source, controller.signal).then((result) => {
          if (closed || !wanted) return
          playable = result; loading = true; setReady(false)
          element.pause(); element.src = result.src; configure(); element.load()
        }).catch((cause) => {
          if (!closed && wanted) playbackFailed(cause)
          throw cause
        }).finally(() => {
          resolving = undefined
          if (!closed && !inspectionRequest && !playable) setPending(false)
        })
        await resolving
      }
      if (closed || !wanted) return
      if (loading && error() !== undefined) throw error()
      if (loading) { setPending(true); return }
      const { start: lower, end } = bounds()
      if (end <= lower) { pause(); return }
      setError(undefined); applyRange(); remember()
      await boundsReady
      if (closed || !wanted || error() !== undefined) return
      presented = undefined
      if (inspected !== undefined) {
        element.currentTime = offset() + Math.max(timedRange?.start ?? 0, inspected.time)
        inspected = undefined
        setConfirmedFrame(undefined)
        paint()
      }
      await start()
    }
    element.crossOrigin = 'anonymous'; element.preload = 'auto'; configure()
    const openFile = async (small: boolean) => {
      loading = true; setReady(false)
      setSampling(undefined)
      resolved?.dispose(); resolved = undefined
      sourceBox = source.sourceBox
      try {
        const file = await source.file!.load(controller.signal, () => {}, () => unavailableFile(element.error), small)
        if (closed) { file.dispose(); return }
        resolved = file
        element.src = file.src; element.load()
      } catch (cause) { unavailableFile(cause) }
    }
    element.onloadedmetadata = () => {
      // Chromium can accept the audio track without a video decoder. Its clock
      // then advances normally but no picture callback will ever arrive.
      if (source.file && (!element.videoWidth || !element.videoHeight)) {
        if (windowed) abandonWindows()
        else if (resolved?.smaller) void openFile(false)
        else unavailableFile(new Error('No decodable video track'))
        return
      }
      if (recovery === 'rendition' || windowed && !local) {
        // The engine already applied the crop, frame selection and retiming.
        playable = { src: element.src, sourceBox: { x: 0, y: 0, width: element.videoWidth, height: element.videoHeight } }
        configure()
      }
      if (local && (windowed || resolved?.smaller)) {
        const sx = element.videoWidth / local.width, sy = element.videoHeight / local.height
        if (!coversVideoTimeline(element.duration, local.sourceDuration, source.fps) || !sx || !sy
          || Math.abs(sx - sy) * Math.min(local.width, local.height) > 2) {
          if (windowed) abandonWindows(); else void openFile(false)
          return
        }
        const { x, y, width, height } = source.sourceBox
        sourceBox = { x: x * sx, y: y * sy, width: width * sx, height: height * sy }
      } else if (local && (!coversVideoTimeline(element.duration, local.sourceDuration, source.fps)
        || element.videoWidth !== local.width || element.videoHeight !== local.height)) {
        recover(new Error('Source does not match the preview clock')); return
      }
      if (playable !== undefined) {
        const count = source.frames?.length
        const box = playable.sourceBox
        // Audio padding may outlast the picture, but a short video is not a complete timeline.
        const expected = windowed || recovery ? source.inspection?.duration ?? source.local?.duration : count === undefined ? undefined : count / source.fps
        if (expected !== undefined && !coversVideoTimeline(element.duration, expected, source.fps)) {
          const cause = new Error('Video rendition does not cover the incoming timeline')
          if (windowed) abandonWindows()
          else if (recovery) failed(cause)
          else playbackFailed(cause)
          return
        }
        if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.x < 0 || box.y < 0
          || box.width <= 0 || box.height <= 0 || box.x + box.width > element.videoWidth || box.y + box.height > element.videoHeight) {
          playbackFailed(new Error('Video rendition picture is outside its returned pixels')); return
        }
      }
      if (local && resolved && !windowed) setSampling({ src: resolved.src, sourceBox })
      if (local?.firstPicture !== undefined) {
        const count = bounds().end
        timedRange = { start: 0, end: local.duration, last: time(count - 1), firstIndex: 0, lastIndex: count - 1 }
      }
      loading = false
      if (resumeAt !== undefined) { element.currentTime = resumeAt; resumeAt = undefined }
      else seek(frame(), timedRange && !frame() ? timedRange.start : undefined)
      if (!inspectionRequest) setPending(false)
      applyRange()
      setReady(!mapped())
      if (local) initialized = true
      if (!initialized && source.inspection?.canSelectFrame) {
        initialized = true
        const resume = wanted
        const opening = inspect(saved?.frame ?? `${saved?.position ?? 0}s`), openedAt = intent
        void opening.then(() => { if (resume && openedAt === intent && !closed) void play().catch(() => {}) })
        return
      }
      if (wanted) void play().catch(() => {})
    }
    element.onloadeddata = paint
    element.onseeked = () => { sync(); paint(); scheduleBoundary() }
    // Firefox can finish a loop seek, then wait on an already buffered frame for
    // 15 seconds. Re-seek the stopped clock once, without skipping a picture.
    element.onwaiting = () => {
      if (!options.range || !preferences.loop || retried || element.paused || element.seeking || element.readyState !== 2) return
      const at = element.currentTime, started = intent
      clearTimeout(recoveryTimer)
      recoveryTimer = setTimeout(() => {
        if (started !== intent || !wanted || !preferences.loop || element.paused || element.seeking
          || element.readyState !== 2 || element.currentTime !== at) return
        const buffered = element.buffered
        for (let i = 0; i < buffered.length; i++) {
          if (buffered.start(i) <= at && buffered.end(i) >= at + 1 / rate()) {
            retried = true
            element.currentTime = at
            break
          }
        }
      }, 200)
    }
    element.ontimeupdate = () => {
      sync()
      demand()
      scheduleBoundary()
    }
    element.onseeking = demand
    element.onplay = () => { retried = false; setPlaying(true); remember(); scheduleBoundary(); demand() }
    element.onratechange = scheduleBoundary
    element.onpause = () => {
      // A queued pause from the previous end can arrive after the loop has restarted.
      if (!element.paused || loading) return
      clearBoundary(); if (!element.ended) wanted = false; setPlaying(false); remember()
    }
    element.onended = () => sync()
    element.onerror = () => {
      if (recovery === 'pending') return
      if (recovery === 'rendition') { failed(element.error); return }
      if (windowed) { abandonWindows(); return }
      if (resolved?.smaller) { void openFile(false); return }
      if (playable && loading) { playbackFailed(element.error); return }
      unavailableFile(element.error)
    }
    if (initialSelector !== undefined) {
      loading = false
      void inspect(initialSelector)
    } else if (local && source.file) {
      request = element.requestVideoFrameCallback?.(present)
      void openFile(fitsVideoRendition(local.sourceDuration))
    } else {
      request = element.requestVideoFrameCallback?.(present)
      element.src = source.src
      // The inspection clock is independent of the browser's metadata request.
      if (!local && !wanted && source.inspection?.canSelectFrame && Number.isFinite(source.inspection.duration)) {
        if (!options.range && (saved?.frame ?? saved?.position ?? 0) === 0 && source.inspection.frameCountKind === 'exact') {
          openingFrame = readFrame({ frame: 0, signal: controller.signal })
        }
        applyRange()
        if (!initialized) {
          initialized = true
          void inspect(openingFrame ? 0 : saved?.frame ?? `${saved?.position ?? 0}s`)
        }
      }
      element.load()
    }
    const volume = (value: number) => {
      if (value > 0) level = Math.max(0, Math.min(1, value))
      preferences = { ...preferences, muted: value <= 0 }
      setVolume(level); setMuted(preferences.muted); configure(); remember()
    }
    controls = { volume, muted: (muted) => { preferences = { ...preferences, muted }; setMuted(muted); configure(); remember() },
      loop: (loop) => { preferences = { ...preferences, loop }; setLoop(loop); remember() } }
    onCleanup(() => {
      remember()
      const shown = picture()
      if (shown && shownFrame === frame() && shownPosition === position() && shownKey === currentPictureKey
        && (inspected !== undefined || !pending() && !element.seeking)) playback?.rememberPicture?.(shownKey, shown)
      closed = true; controller.abort(); rangeRead?.abort()
      setSampling(undefined)
      resolved?.dispose()
      stopRefresh?.()
      clearBoundary()
      clearTimeout(recoveryTimer)
      element.onwaiting = null
      cancelInspection()
      setStepping(undefined)
      if (inspectionUrl) URL.revokeObjectURL(inspectionUrl)
      if (request !== undefined) element.cancelVideoFrameCallback?.(request)
      element.onloadedmetadata = null; element.onloadeddata = null; element.onseeked = null; element.onratechange = null
      element.ontimeupdate = null; element.onplay = null; element.onpause = null; element.onended = null; element.onerror = null
      element.pause(); element.removeAttribute('src'); element.load()
      video = undefined
      pause = () => {}; applyRange = () => {}; remember = () => {}
      inspect = async () => {}; step = () => {}; seekTime = () => {}; scrubTime = () => {}
      controls = undefined
    })
  }))
  createEffect(on(() => options.range?.(), () => applyRange()))
  return { picture, sampling, frame, confirmedFrame, position, display, playing, volume, muted, loop, ready, pending, target, rangeFrameCount, error,
    atFirst: () => stepping()?.atBoundary(-1) ?? atFirst(), atLast: () => stepping()?.atBoundary(1) ?? atLast(),
    play: () => video === undefined ? Promise.reject(new Error('No video source')) : play(),
    pause: () => pause(),
    setRate: rate => { if (video) video.playbackRate = rate },
    seek: (frame) => { void inspect(frame) }, seekTime: (time) => seekTime(time), scrubTime: (time, edge) => scrubTime(time, edge), step: (delta) => step(delta), setVolume: (level) => controls?.volume(level),
    setMuted: (muted) => controls?.muted(muted), setLoop: (loop) => controls?.loop(loop) }
}

type PeekMedia = Awaited<ReturnType<typeof fetchPeekRendition>>
export interface VideoInspection {
  /** A proven immutable source sample and presentation, never a timeline identity. */
  sample?(index: number): VideoSample | undefined
  readonly container?: string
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
  readonly notice?: string
  readonly playback?: VideoNodePreview['videoSource']
  /** A healthy connection or changed file availability can answer a failed read. */
  readonly onRefresh?: (listener: () => void) => () => void
  /** Saved originals are independent of whether an item's browser rendition plays. */
  download?(index: number): NodePreview['download']
  request(kind: 'frame' | 'thumbs', options: RenditionOptions, sourceQuality?: boolean): Promise<RenditionResult>
  select(index: number, signal?: AbortSignal): Promise<PeekMedia & { readonly inspection: VideoInspection }>
  /** The first frame of video `index` as a still picture, for a strip of the videos in a list. */
  poster?(index: number, signal?: AbortSignal): Promise<RenditionResult>
}

export type VideoNodePreview = NodePreview & {
  readonly videoInspection?: VideoInspection
  readonly currentInspection?: Accessor<VideoInspection>
  /** Resolve only while a player is mounted; distant canvas nodes need just their poster. */
  readonly videoSource?: {
    readonly deferred?: boolean
    readonly originalUrl?: string
    readonly edited?: boolean
    readonly local?: { window: LocalVideoWindow; original: NonNullable<VideoNodePreview['videoSource']> }
    windows?(signal: AbortSignal, duration: number, switchTo: (src: string) => void, failed: () => void): ReturnType<typeof videoWindows>
    window?(signal: AbortSignal, position: number): Promise<Awaited<ReturnType<typeof resolveVideoSource>> & { readonly start: number }>
    load(signal: AbortSignal, onProgress: () => void, onFailure: () => void, smallPreview?: boolean): ReturnType<typeof resolveVideoSource>
    fallback(signal: AbortSignal): ReturnType<typeof resolveVideoSource>
    poster?(signal: AbortSignal): Promise<Blob>
  }
}
export const videoInspectionOf = (preview: NodePreview): VideoInspection | undefined =>
  (preview as VideoNodePreview).currentInspection?.() ?? (preview as VideoNodePreview).videoInspection

export function editedVideoSource(url: string, fetchFn?: FetchLike): NonNullable<VideoNodePreview['videoSource']> {
  return {
    edited: true,
    ...(typeof MediaSource !== 'undefined' && {
      windows: (signal, duration, switchTo, failed) => videoWindows(url, fetchFn, signal, duration, switchTo, failed),
    }),
    load: (signal, onProgress, onFailure) => resolveFragmentedVideoSource(url, { fetchFn, signal, onProgress, onFailure }),
    fallback: (signal) => resolveVideoSource(url, 'video/mp4', { fetchFn, signal }),
  }
}

export function fileVideoSource(url: string, mime: string, fetchFn?: FetchLike, accessSignal?: AbortSignal): NonNullable<VideoNodePreview['videoSource']> {
  const lifetime = (signal: AbortSignal) => accessSignal ? AbortSignal.any([signal, accessSignal]) : signal
  const playback = (signal: AbortSignal) => resolveVideoSource(assetRenditionUrl(url, 'video'), 'video/mp4', { fetchFn, signal: lifetime(signal) })
  return {
    ...(mime !== 'image/gif' && typeof MediaSource !== 'undefined' && {
      windows: (signal, duration, switchTo, failed) => videoWindows(url, fetchFn, lifetime(signal), duration, switchTo, failed),
    }),
    ...(mime !== 'image/gif' && { originalUrl: url }),
    load: mime === 'image/gif' ? playback : (signal, _, __, smallPreview = false) => resolveVideoSource(url, mime, { fetchFn, signal: lifetime(signal), smallPreview }),
    fallback: playback,
    poster: async (signal) => (await fetchMediaBlob(assetRenditionUrl(url, 'thumbnail'), { fetchFn, signal: lifetime(signal) })).blob,
  }
}

const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

type VideoFacts = Parameters<typeof fileVideoInspection>[0]
/** Keep a still for canvas and picker; resolving the original can consume the entire file. */
export async function originalVideoPreview(url: string, mime: string, facts: VideoFacts | Promise<VideoFacts>,
  fetchFn?: FetchLike, signal = new AbortController().signal,
  poster?: (signal: AbortSignal) => Promise<Blob>): Promise<VideoNodePreview & { image?: ImageBitmap; pendingFacts?: Promise<VideoFacts> }> {
  signal.throwIfAborted()
  const videoSource = { ...fileVideoSource(url, mime, fetchFn), ...(poster && { poster }), deferred: true }
  const source = { url: assetRenditionUrl(url, 'video'), ...(fetchFn && { fetch: fetchFn }) }
  const [currentInspection, setInspection] = createSignal(fileVideoInspection(undefined, source)!)
  void Promise.resolve(facts).then(known => {
    if (known && !signal.aborted) setInspection(fileVideoInspection(known, source)!)
  }, () => { /* Optional inspection never gates playback. */ })
  let image: ImageBitmap | undefined
  try {
    const poster = await videoSource.poster!(signal)
    image = await createImageBitmap(poster)
  } catch {
    signal.throwIfAborted()
    const frame = await currentInspection().request('frame', { frame: '0s', signal }).catch(() => undefined)
    if (frame?.available) image = await createImageBitmap(new Blob([frame.bytes], { type: frame.mime })).catch(() => undefined)
  }
  // GIF framing facts distinguish a still from an animation without pixel decoding.
  const gifFacts = mime === 'image/gif' ? await Promise.resolve(facts).catch(() => undefined) : undefined
  if (signal.aborted) { image?.close(); signal.throwIfAborted() }
  if (gifFacts?.frames === 1) return {
    kind: 'image', src: assetRenditionUrl(url, 'thumbnail'),
    ...(image && { image }), ...mediaDimensions(gifFacts),
  }
  const playback = mime === 'image/gif' ? { src: assetRenditionUrl(url, 'video'), mime: 'video/mp4' } : { src: url, mime }
  const videoInspection = currentInspection()
  const size = mediaDimensions(videoInspection)
  return { kind: 'video', ...playback, videoSource, videoInspection, currentInspection,
    ...(image && { image }), ...size, ...(!size && facts instanceof Promise && { pendingFacts: facts }) }
}

// An HTTP disconnect does not release the decoder's reader immediately. Share
// admission across edits of the same grant, dropping obsolete work before send.
const fileReads = new WeakMap<AbortSignal, { active: number; waiting: Set<() => void> }>()
const pendingFrames = new WeakMap<AbortSignal, Map<FetchLike | undefined, Map<string, { controller: AbortController; readers: number; result: Promise<RenditionResult> }>>>()

function joinGrantedFrame(grant: AbortSignal, transport: FetchLike | undefined, key: string, reader: AbortSignal | undefined,
  read: (signal: AbortSignal) => Promise<RenditionResult>): Promise<RenditionResult> {
  const signal = reader ? AbortSignal.any([grant, reader]) : grant
  signal.throwIfAborted()
  let transports = pendingFrames.get(grant)
  if (!transports) { transports = new Map(); pendingFrames.set(grant, transports) }
  let requests = transports.get(transport)
  if (!requests) { requests = new Map(); transports.set(transport, requests) }
  const pending = requests
  let entry = pending.get(key)
  if (!entry) {
    const controller = new AbortController()
    const result = readGrantedFrame(grant, controller.signal, read)
    entry = { controller, readers: 0, result }
    pending.set(key, entry)
  }
  const shared = entry
  shared.readers++
  return new Promise((resolve, reject) => {
    let finished = false
    const finish = () => {
      if (finished) return false
      finished = true
      signal.removeEventListener('abort', cancel)
      if (--shared.readers === 0) {
        if (pending.get(key) === shared) pending.delete(key)
        // Unsent work can leave admission; an issued HTTP read still drains.
        shared.controller.abort()
      }
      return true
    }
    const cancel = () => { if (finish()) reject(signal.reason) }
    signal.addEventListener('abort', cancel, { once: true })
    shared.result.then(result => { if (finish()) resolve(result) }, cause => { if (finish()) reject(cause) })
  })
}

async function readGrantedFrame(grant: AbortSignal, reader: AbortSignal, read: (signal: AbortSignal) => Promise<RenditionResult>) {
  const signal = AbortSignal.any([grant, reader])
  signal.throwIfAborted()
  let pool = fileReads.get(grant)
  if (!pool) { pool = { active: 0, waiting: new Set() }; fileReads.set(grant, pool) }
  const { waiting } = pool
  // Leave room in the engine's eight readers for other assets and clients.
  if (pool.active < 4) pool.active++
  else await new Promise<void>((resolve, reject) => {
    const cancel = () => { waiting.delete(admit); reject(signal.reason) }
    const admit = () => {
      waiting.delete(admit)
      signal.removeEventListener('abort', cancel)
      resolve()
    }
    waiting.add(admit)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    signal.throwIfAborted()
    const result = await read(signal)
    signal.throwIfAborted()
    return result
  } finally {
    const next = waiting.values().next().value
    if (next) next()
    else pool.active--
  }
}

/** Saved-file inspection uses the engine's decoded frame positions when available. */
export function fileVideoInspection(
  facts: Partial<Record<'width' | 'height' | 'frames' | 'fps' | 'duration', number>> | undefined,
  source?: { readonly url: string; readonly fetch?: (url: string, options?: RequestInit) => Promise<Response>;
    readonly signal?: AbortSignal;
    readonly sampleKey?: ((index: number) => string | undefined) | undefined;
    readonly onRefresh?: (listener: () => void) => () => void },
): VideoInspection | undefined {
  const fps = facts?.fps !== undefined && facts.fps > 0 ? facts.fps : undefined
  if (fps === undefined && source === undefined) return undefined
  const request: VideoInspection['request'] = async (kind, options, sourceQuality = false) => {
    if (kind !== 'frame' || source === undefined) return {
      available: false, status: 406, reason: 'unadvertised-rendition', error: 'This saved-file rendition is not available',
    }
    const read = (retrySignal?: AbortSignal) => fetchVideoFrameRendition(source.url, options.frame ?? 0, {
      sourceQuality,
      offset: options.offset,
      signal: source.signal ?? options.signal,
      retrySignal,
      fetchFn: source.fetch,
    })
    return source.signal
      ? joinGrantedFrame(source.signal, source.fetch, JSON.stringify([source.url, options.frame ?? 0, options.offset ?? 0, sourceQuality]), options.signal, read)
      : read()
  }
  return {
    sample: index => {
      const key = source?.sampleKey?.(index)
      return key === undefined || !source?.signal ? undefined : { grant: source.signal, transport: source.fetch, key }
    },
    ...(fps === undefined ? {} : { fps }),
    ...(facts?.duration === undefined ? {} : { duration: facts.duration }),
    ...(facts?.width === undefined || facts.height === undefined ? {} : { width: facts.width, height: facts.height }),
    ...(facts?.frames === undefined ? {} : { frameCount: facts.frames, frameCountKind: 'exact' }),
    index: 0, count: 1, canSelectFrame: source !== undefined,
    ...(source?.onRefresh === undefined ? {} : { onRefresh: source.onRefresh }),
    request,
    poster: (_, signal) => request('frame', { frame: 0, ...(signal && { signal }) }),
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
  downloadFor?: (nodeId: string) => NodePreview['download'],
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
    const playback = async (signal: AbortSignal, boundedOnly = false) => {
      if (!result.playback) throw new Error('Whole video playback is unavailable')
      const video = result.video!
      const source = await values.playback(video.query, video.descriptor, { signal, boundedOnly })
      if (!source) throw new Error('Video playback is unavailable')
      return source
    }
    const windowInfo = result.video?.renditions.find(info => info.kind === 'preview-window' && info.version === 'pts-v1'
      && info.parameters?.includes('start_ms') && info.parameters.includes('duration_ms'))
    const timing = videoTiming(result.video?.descriptor.meta)
    const window = windowInfo && timing.duration && timing.duration > 0 ? async (signal: AbortSignal, position: number) => {
      const video = result.video!
      const startMs = Math.max(0, Math.min(Math.floor(position * 1000), Math.ceil(timing.duration! * 1000) - 1))
      let durationMs = Math.min(30_000, Math.ceil(timing.duration! * 1000) - startMs)
      for (;;) {
        const part = await values.playbackWindow(video.query, video.descriptor, { startMs, durationMs }, { signal })
        signal.throwIfAborted()
        if (part.available) {
          const src = URL.createObjectURL(new Blob([part.bytes], { type: part.mime }))
          const dispose = () => { signal.removeEventListener('abort', dispose); URL.revokeObjectURL(src) }
          signal.addEventListener('abort', dispose, { once: true })
          return { src, mime: part.mime, nativeSeek: true, start: part.frameTime!, dispose }
        }
        if (part.status !== 404 || part.reason !== 'rendition_unavailable' || part.previewLimit !== 'bytes' || durationMs <= 1) {
          throw new Error(part.error)
        }
        durationMs = Math.max(1, Math.floor(durationMs / 2))
      }
    } : undefined
    const capability = (kind: 'frame' | 'thumbs') => result.video?.renditions.find(
      (rendition) => rendition.kind === kind && rendition.parameters?.includes(kind) === true,
    )
    const thumbs = capability('thumbs')
    const defaultCount = Number(thumbs?.defaults?.['thumbs'])
    const limit = thumbs?.limits?.['maxCount'] ?? defaultCount
    const thumbnailCount = Number.isSafeInteger(defaultCount) && defaultCount > 0 && Number.isSafeInteger(limit) && limit > 0
      ? Math.min(defaultCount, limit) : undefined
    return {
      ...timing,
      ...(typeof result.video?.descriptor.meta?.container === 'string' ? { container: result.video.descriptor.meta.container } : {}),
      index, count,
      ...(result.playback || window ? { playback: {
        ...(window && { deferred: !result.playback, window }),
        load: (signal: AbortSignal) => playback(signal),
        fallback: (signal: AbortSignal) => playback(signal, true),
        poster: async (signal: AbortSignal) => {
          const video = result.video!
          const poster = await values.rendition(video.query, 'poster', { descriptor: video.descriptor, signal })
          if (!poster.available) throw new Error(poster.error)
          return new Blob([poster.bytes], { type: poster.mime })
        },
      } } : {}),
      download: (selected) => {
        const place = placeOf(selected)
        return place?.element.length === 0 ? downloadFor?.(place.candidate.node) : undefined
      },
      ...(result.video?.notice === undefined ? {} : { notice: result.video.notice }),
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
