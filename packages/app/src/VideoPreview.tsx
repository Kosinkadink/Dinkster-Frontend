import { formatMediaDimensions, mediaDimensions } from './media-dimensions.js'
import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup, useContext } from 'solid-js'
import { containRect, type NodePreview } from '@dinkster/canvas'
import { fetchMediaBlob, type DinksterConnection, type RenditionResult, type videoWindows } from '@dinkster/client'
import { CanvasItemStrip, ProductFieldError, ProductIconButton, ProductImage, ProductNotice } from '@dinkster/ui'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Info from 'lucide-solid/icons/info'
import Pause from 'lucide-solid/icons/pause'
import Play from 'lucide-solid/icons/play'
import { ProductIcon, ProductSlider } from '@dinkster/ui'
import { createVideoOverlay, VideoControls } from './VideoControls.js'
import { createFrameSteps } from './frame-steps.js'
import { createPreviewMenu, menuKey, PlayerMenu, type ShowAsset } from './PreviewMenu.js'
import { useAppMessage } from './locale.js'
import { createVideoTransport, DEFAULT_VIDEO_PREFERENCES, fitsVideoRendition, videoInspectionOf, watchVideoDisplay, type VideoInspection, type VideoNodePreview, type VideoPlaybackState, type VideoPreferences, type VideoTransportPicture, type VideoTransportSource } from './video-preview.js'
import type { MediaAudioPreferences } from './media-audio-preferences.js'

function StillFrameNotice() {
  const message = useAppMessage()
  return <div class="video-preview-still" role="status" aria-label={message('videoPreview.stillFrame')}>
    <ProductIcon icon={Info} />
    <span>{message('videoPreview.stillFrame')}</span>
    <span>{message('videoPreview.stillFrameCompact')}</span>
    <span>{message('videoPreview.stillFrameNarrow')}</span>
  </div>
}

export function VideoPreview(props: {
  readonly showAsset?: ShowAsset | undefined
  readonly connection?: Pick<DinksterConnection, 'status'> | undefined
  readonly nodeMenu?: boolean
  readonly previewBounds?: { readonly width: number; readonly height: number }
  readonly media: NodePreview
  readonly playback?: VideoPlaybackState | undefined
  readonly initialIndex?: number | undefined
  readonly onIndexChange?: ((index: number) => void) | undefined
  readonly onInspectionChange?: ((inspection: VideoInspection | undefined) => void) | undefined
  readonly preferences?: VideoPreferences | undefined
  readonly onPreferences?: ((preferences: VideoPreferences) => void) | undefined
  readonly audioPreferences?: MediaAudioPreferences | undefined
  readonly onActiveChange?: ((active: boolean) => void) | undefined
  readonly onDimensions?: (dimensions: { width: number; height: number }) => void
  /** The video's length in seconds, for a heading that shows it. */
  readonly onDuration?: ((seconds: number) => void) | undefined
  /** Whether the video starts by itself, from Settings; otherwise the preferences say. */
  readonly autoplay?: boolean | undefined
  /** The video's size and frame rate for a heading: "1280 x 720, 24 fps". */
  readonly onFacts?: ((facts: string | undefined) => void) | undefined
  /** What Download saves now: the video, or the frame shown while stepping. */
  readonly onDownload?: ((download: NonNullable<NodePreview['download']> | undefined) => void) | undefined
  readonly poster?: string | undefined
  /** The source's browser rendition, used only when direct video decoding fails. */
  readonly fallbackSrc?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly appView?: boolean
  readonly overview?: boolean
  /** A list of videos is chosen from a strip of their first frames, as the Preview node shows a list. */
  readonly strip?: boolean | undefined
}) {
  const message = useAppMessage()
  let video: HTMLVideoElement | undefined
  let playbackRate = 1
  let presentedTime: number | undefined
  let presentationRequest: number | undefined
  let focused = false
  let frameRequest: AbortController | undefined
  let frameSelector: number | `${number}s` | undefined
  let scrubTimer: ReturnType<typeof setTimeout> | undefined
  let scrubQuietTimer: ReturnType<typeof setTimeout> | undefined
  let queuedScrub: { source: VideoInspection; selector: `${number}s` } | undefined
  let thumbsRequest: AbortController | undefined
  let selectionRequest: AbortController | undefined
  let selection = 0
  let selectedUrl: string | undefined
  let selectedDispose: (() => void) | undefined
  let fallbackTime: number | undefined
  let fallbackRequest: AbortController | undefined
  let fallbackUrl: string | undefined
  let sourceRequest: AbortController | undefined
  let sourceDispose: (() => void) | undefined
  let segmentRequest: AbortController | undefined
  let segment: { start: number; end: number } | undefined
  let holdRequest: number | undefined
  const clock = (element = video) => {
    if (holding() || !element) return position()
    const time = element.currentTime + (segment?.start ?? 0)
    return segment && element.ended ? Math.max(time, position()) : time
  }
  let windows: ReturnType<typeof videoWindows> | undefined
  let original: string | undefined
  let windowed = false
  let nativeSeek = false
  let smaller = false
  let pictureArea: HTMLDivElement | undefined
  let playback: VideoPlaybackState | undefined
  let pictureSource: string | undefined
  let frameImage: HTMLImageElement | undefined
  let frameMemory: { inspection: VideoInspection; result: RenditionResult; url: string } | undefined
  const [retainedPicture, setRetainedPicture] = createSignal<VideoTransportPicture>()
  // Cleanup cannot refresh a departing editor's stale preference computations.
  let playbackPreferences = DEFAULT_VIDEO_PREFERENCES
  let restoring: VideoPlaybackState['current']
  let closing = false
  const [localPreferences, setLocalPreferences] = createSignal(DEFAULT_VIDEO_PREFERENCES)
  const preferences = () => props.preferences ?? localPreferences()
  const [inspection, setInspection] = createSignal<VideoInspection>()
  const playbackSource = () => inspection()?.playback ?? (props.media as VideoNodePreview).videoSource
  createEffect(() => props.onIndexChange?.(inspection()?.index ?? 0))
  createEffect(() => props.onInspectionChange?.(inspection()))
  // The first frame of each video in a list, loaded once per list; stepping keeps them.
  const [posters, setPosters] = createSignal<readonly { readonly src?: string }[]>()
  createEffect(on(() => props.strip === true ? props.media : undefined, (media) => {
    const listed = media === undefined ? undefined : videoInspectionOf(media)
    const poster = listed?.poster
    if (listed === undefined || poster === undefined || listed.count < 2) { setPosters(undefined); return }
    const controller = new AbortController()
    const urls: string[] = []
    setPosters(Array.from({ length: listed.count }, () => ({})))
    void (async () => {
      for (let index = 0; index < listed.count && !controller.signal.aborted; index++) {
        const result = await poster.call(listed, index, controller.signal).catch(() => undefined)
        if (controller.signal.aborted || result === undefined || !result.available) continue
        const url = URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
        urls.push(url)
        setPosters((items) => items?.map((item, at) => at === index ? { src: url } : item))
      }
    })()
    onCleanup(() => { controller.abort(); for (const url of urls) URL.revokeObjectURL(url) })
  }))
  const [src, setSrc] = createSignal<string>()
  const [incoming, setIncoming] = createSignal<string>()
  // Ordinary rendition changes keep the same video and scrubber. Only a live
  // handoff adds a player behind it, then promotes that already-playing element.
  const [front, setFront] = createSignal(0)
  const players = createMemo(() => incoming() ? [front() + 1, front()] : [front()])
  const [mime, setMime] = createSignal<string>()
  const [position, setPosition] = createSignal(0)
  const [duration, setDuration] = createSignal(0)
  const [playing, setPlaying] = createSignal(false)
  const [holding, setHolding] = createSignal(false)
  const edited = () => (props.media as VideoNodePreview).videoSource?.edited === true
  // A decoded poster already paints paused saved output; resolve video for Play or seeking.
  const onDemand = () => edited() || playbackSource()?.deferred === true
    || ((props.media as VideoNodePreview).videoSource !== undefined && props.media.image !== undefined)
  const [buffering, setBuffering] = createSignal(false)
  const [inspecting, setInspecting] = createSignal(false)
  const [display, setDisplay] = createSignal<number>()
  watchVideoDisplay(() => playing() && !buffering() && !inspecting() && !holding() ? video : undefined,
    time => setDisplay(time === undefined ? undefined : time + (segment?.start ?? 0)))
  const [frame, setFrame] = createSignal<string>()
  const [indexedFrame, setIndexedFrame] = createSignal<number>()
  // The last frame shown by stepping or scrubbing; the readout keeps it while the next one loads.
  const [shownFrame, setShownFrame] = createSignal<number>()
  const [thumbs, setThumbs] = createSignal<string>()
  const [hovering, setHovering] = createSignal(false)
  const [error, setError] = createSignal<'frame' | number>()
  const [decodeFailed, setDecodeFailed] = createSignal(false)
  const [color, setColor] = createSignal<string>()
  const [playbackColor, setPlaybackColor] = createSignal<string>()
  const [thumbColor, setThumbColor] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [boundedPreview, setBoundedPreview] = createSignal(false)
  const [savedPoster, setSavedPoster] = createSignal<string>()
  const [framePending, setFramePending] = createSignal(false)
  // The level unmuting returns to; the slider reads zero while muted.
  const [level, setLevel] = createSignal(1)
  const [rendered, setRendered] = createSignal<{ readonly width: number; readonly height: number }>()
  const [motion, setMotion] = createSignal<VideoTransportSource>()
  const local = createVideoTransport({ source: motion, playback: () => undefined })
  const total = () => boundedPreview() ? duration() : inspection()?.duration ?? duration()
  const lastFrame = () => inspection()?.frameCountKind === 'exact' ? (inspection()?.frameCount ?? Infinity) - 1 : Infinity
  const steps = createFrameSteps((index) => Math.max(0, Math.min(index, lastFrame())), () => {
    frameRequest?.abort()
    frameRequest = undefined
  }, (base, offset) => void requestFrame(inspection()!, base, offset))
  const canSelectFrame = () => inspection()?.canSelectFrame === true && !busy()
  // Without frame pictures from the engine, a known frame rate steps the video element itself.
  const localFps = () => inspection()?.canSelectFrame === true ? undefined : inspection()?.fps
  const frameAt = (time: number, fps: number) => Math.max(0, Math.min(Math.floor(time * fps + 1e-6), lastFrame()))
  const stepAvailable = () => canSelectFrame() || (localFps() !== undefined && !busy())
  // The frame on show while stepping; otherwise the playback time decides the ends.
  const steppedFrame = () => inspecting() ? indexedFrame() ?? shownFrame() : undefined
  const atFirstFrame = () => steps.atBoundary(-1) ?? (steppedFrame() ?? (position() > 0 ? 1 : 0)) <= 0
  // A frame from the engine is last only by an exact count; a time is last within one frame of the length.
  const atLastFrame = () => {
    if (steps.target()) return steps.atBoundary(1)!
    const frame = steppedFrame()
    if (frame !== undefined && frame >= lastFrame()) return true
    if (indexedFrame() !== undefined) return false
    if (inspection()?.canSelectFrame) return total() > 0 && position() >= total()
    const fps = inspection()?.fps
    return total() > 0 && position() + (fps ? 1 / fps : 0) >= total() - 1e-6
  }
  const canPlay = () => mime()?.startsWith('video/') !== false && (src() !== undefined || onDemand())
  const unavailable = () => decodeFailed() || (!canPlay() && !busy())
  const cancelHold = () => {
    if (holdRequest !== undefined) cancelAnimationFrame(holdRequest)
    holdRequest = undefined
    setHolding(false)
  }
  const loadWindow = (at: number): boolean => {
    const read = playbackSource()?.window
    if (!read || closing) return false
    cancelHold()
    sourceRequest ??= new AbortController()
    segmentRequest?.abort()
    const controller = segmentRequest = new AbortController()
    const signal = AbortSignal.any([sourceRequest.signal, controller.signal])
    setPosition(at); setBuffering(true)
    video?.pause()
    void read(signal, at).then(part => {
      if (signal.aborted) { part.dispose(); return }
      sourceDispose?.()
      sourceDispose = part.dispose
      segment = { start: part.start, end: Infinity }
      nativeSeek = true
      setMime(part.mime); setSrc(part.src)
    }).catch(() => {
      if (!signal.aborted) { setBuffering(false); setPlaying(false); setDecodeFailed(true) }
    }).finally(() => { if (segmentRequest === controller) segmentRequest = undefined })
    return true
  }
  const seekNative = (time: number, load = true) => {
    cancelHold()
    if (segment && (time < segment.start || (time >= segment.end && segment.end < total()))) {
      if (load) loadWindow(time)
      return
    }
    if (video) video.currentTime = Math.max(0, Math.min(time - (segment?.start ?? 0), video.duration || Infinity))
  }
  const changeStream = (url: string) => {
    if (video && !buffering() && !inspecting()) setPosition(video.currentTime)
    windowed = url !== original
    setBuffering(true)
    nativeSeek = true
    setMime('video/mp4')
    setSrc(url)
  }
  const offerStream = (url: string) => {
    if (original && video && !video.paused && !video.error && !buffering() && !video.seeking) setIncoming(url)
    else changeStream(url)
  }
  const startWindows = (required: boolean) => {
    const saved = playbackSource(), length = total()
    if (!saved?.windows || !sourceRequest || !(length > 0)) return false
    if (required) { abandonHandoff(); original = undefined; setBuffering(playing()) }
    windows ??= saved.windows(sourceRequest.signal, length, offerStream, () => {
      setIncoming(undefined)
      windows = undefined
      if (original && windowed) offerStream(original)
      else if (!original && !useFallback(true)) { setBuffering(false); setPlaying(false); setDecodeFailed(true) }
    })
    if (required) windows.require()
    windows.update(position(), playing())
    return true
  }
  const abandonHandoff = (retry = false) => {
    if (!incoming()) return
    windows?.dispose(); windows = undefined
    setIncoming(undefined)
    if (windowed && original) changeStream(original)
    else if (retry) startWindows(false)
  }
  createEffect(on([position, playing], ([time, active]) => {
    if (!active && incoming()) abandonHandoff(true)
    else windows?.update(time, active)
  }))
  // Warm the replacement behind the original. Changing a playing element's src
  // empties its audio queue even when both MP4 windows have already arrived.
  const prepareHandoff = (next: HTMLVideoElement, url: string) => {
    const current = video
    if (!current) { abandonHandoff(); return }
    let frame = 0
    const started = performance.now()
    const timeout = setTimeout(() => abandonHandoff(), 1000)
    onCleanup(() => {
      clearTimeout(timeout)
      cancelAnimationFrame(frame)
      if (video === current) current.volume = level()
      if (video !== next) { next.pause(); next.removeAttribute('src'); next.load() }
    })
    next.addEventListener('loadedmetadata', () => {
      if (url === original || (next.buffered.length && next.buffered.start(0) > 0)) next.currentTime = current.currentTime
    }, { once: true })
    next.addEventListener('canplay', () => {
      if (url !== incoming() || closing) return
      // Allow one audio packet for seek and decoder startup.
      const start = current.currentTime + current.playbackRate * 0.02
      next.currentTime = start
      let fade: number | undefined
      let drift = 0, samples = 0, since = 0
      const align = (now: number) => {
        if (url !== incoming() || closing) return
        if (current.paused || current.seeking || current !== video || next.paused) { abandonHandoff(); return }
        frame = requestAnimationFrame(align)
        const delta = current.currentTime - next.currentTime
        if (fade === undefined) {
          // Media clocks advance in blocks. Average over two typical picture
          // intervals, correcting only the inaudible decoder's clock.
          if (next.seeking || next.readyState < 3 || next.currentTime <= start) return
          if (!samples) since = now
          drift += delta
          samples++
          if (now - since < 80) return
          const lag = drift / samples
          drift = samples = 0
          // When the smaller buffer is running out, prefer a ramp within one
          // audio packet to unloading a playing decoder at the deadline.
          const recovering = url === original && now - started > 700
          if (Math.abs(lag) < (recovering ? 0.021 : 0.012)) {
            if (recovering || next.playbackRate === current.playbackRate) fade = now
            next.playbackRate = current.playbackRate
          } else next.playbackRate = current.playbackRate * (1 + Math.max(-0.2, Math.min(0.2, lag * 5)))
          return
        }
        // The browsers apply volume changes in separate audio blocks. Transfer
        // the level over a short ramp rather than cutting between them.
        if (next.readyState < 3 || Math.abs(delta) > 0.05) { abandonHandoff(); return }
        const mix = Math.min(1, (now - fade) / 60)
        next.volume = level() * mix
        current.volume = level() * (1 - mix)
        if (mix < 1) return
        cancelAnimationFrame(frame)
        clearTimeout(timeout)
        if (presentationRequest !== undefined) current.cancelVideoFrameCallback(presentationRequest)
        presentationRequest = undefined
        video = next
        windowed = url !== original
        nativeSeek = true
        batch(() => { setFront(id => id + 1); setIncoming(undefined); setSrc(url) })
        current.pause(); current.removeAttribute('src'); current.load()
        watchPlayer(next)
      }
      void next.play().then(() => { frame = requestAnimationFrame(align) }, () => {
        if (incoming() === url) abandonHandoff()
      })
    }, { once: true })
  }
  const useFallback = (windowsFailed = false): boolean => {
    const fallback = props.fallbackSrc
    const saved = playbackSource()
    if (segment) return false
    if (saved?.window) return loadWindow(position())
    if (windowed) {
      setIncoming(undefined)
      windows?.dispose(); windows = undefined; windowed = false
      if (original) { changeStream(original); return true }
      windowsFailed = true
    }
    if ((fallback === undefined && saved === undefined) || fallbackRequest !== undefined) return false
    if (!windowsFailed && !smaller && !edited() && startWindows(true)) return true
    if (saved && !smaller && total() && !fitsVideoRendition(total())) return false
    const controller = new AbortController()
    fallbackRequest = controller
    if (edited()) {
      if (video && !buffering() && !inspecting()) setPosition(video.currentTime)
      setBuffering(true)
      video?.pause()
      setSrc(undefined)
      video = undefined
      sourceDispose?.()
      sourceDispose = undefined
    } else {
      fallbackTime = position()
      // A replacement decoder starts paused. Keep the user's play intent until metadata arrives.
      if (windowsFailed) setBuffering(true)
      setBusy(true)
    }
    void (async () => {
      try {
        if (saved !== undefined) {
          const resolved = smaller ? await saved.load(controller.signal, settle, failPlayback) : await saved.fallback(controller.signal)
          if (controller.signal.aborted) { resolved.dispose(); return }
          sourceDispose?.()
          sourceDispose = resolved.dispose
          setBoundedPreview(!edited() && !smaller)
          smaller = false
          setMime(resolved.mime)
          setSrc(resolved.src)
          setDecodeFailed(false)
          return
        }
        const { blob } = await fetchMediaBlob(fallback!, {
          signal: controller.signal,
          errorMessage: 'Video rendition unavailable',
        })
        if (controller.signal.aborted) return
        // A local blob permits seeking even when the rendition endpoint has no byte ranges.
        fallbackUrl = URL.createObjectURL(blob)
        setMime('video/mp4')
        setSrc(fallbackUrl)
        setDecodeFailed(false)
      } catch {
        if (!controller.signal.aborted) { setBuffering(false); setPlaying(false); setDecodeFailed(true) }
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    })()
    return true
  }
  const source = createMemo(() => props.media.src)
  createEffect(on([decodeFailed, source], ([failed]) => {
    setSavedPoster(undefined)
    const saved = playbackSource()
    if (!failed || props.media.image !== undefined || saved?.poster === undefined) return
    const controller = new AbortController()
    let url: string | undefined
    void saved.poster(controller.signal).then((blob) => {
      if (controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      setSavedPoster(url)
    }).catch(() => {})
    onCleanup(() => { controller.abort(); if (url) URL.revokeObjectURL(url) })
  }))
  const failPlayback = (): void => {
    if (useFallback()) return
    setBuffering(false)
    video?.pause()
    if (presentationRequest !== undefined) video?.cancelVideoFrameCallback?.(presentationRequest)
    setPlaying(false)
    releaseFrame()
    releaseThumbs()
    setDecodeFailed(true)
    props.onActiveChange?.(focused)
  }
  const retainedPlayback = createMemo(() => props.playback)
  const autoplay = createMemo(() => props.autoplay ?? preferences().autoplay)
  const muted = () => props.overview === true || preferences().muted
  const clearFrame = (): void => {
    if (frame()) URL.revokeObjectURL(frame()!)
    frameImage = undefined
    frameMemory = undefined
    setFrame(undefined)
    setIndexedFrame(undefined)
  }
  const cancelFrame = (): void => {
    clearTimeout(scrubTimer)
    scrubTimer = undefined
    clearTimeout(scrubQuietTimer)
    scrubQuietTimer = undefined
    queuedScrub = undefined
    steps.reset()
    frameRequest?.abort()
    frameRequest = undefined
    setFramePending(false)
  }
  const releaseFrame = (): void => {
    cancelFrame()
    clearFrame()
  }
  const releaseThumbs = (): void => {
    thumbsRequest?.abort()
    thumbsRequest = undefined
    if (thumbs()) URL.revokeObjectURL(thumbs()!)
    setThumbs(undefined)
    setThumbColor(undefined)
  }
  const sync = (): void => {
    if (video === undefined || closing) return
    setDuration(Number.isFinite(video.duration) ? video.duration : 0)
    if (buffering() || holding()) return
    if (segment && playing() && video.ended) {
      if (clock() < segment.end - 0.001) holdPicture()
      else finishWindow()
      return
    }
    setPlaying(!video.paused)
    props.onActiveChange?.(focused || !video.paused)
    // Updating demand can replace the decoder synchronously at a window boundary.
    if (!inspecting()) setPosition(Math.min(total() || Infinity, clock()))
  }
  const trackPresentation = (): void => {
    if (!video?.requestVideoFrameCallback) return
    presentationRequest = video.requestVideoFrameCallback((_now, metadata) => {
      // The still owns its exact engine PTS; browser seeks round to microseconds.
      const time = metadata.mediaTime + (segment?.start ?? 0)
      if (!inspecting()) presentedTime = time
      if (!video?.seeking && Math.abs(time - position()) <= 1 / (inspection()?.fps ?? 25)) setRetainedPicture(undefined)
      trackPresentation()
    })
  }
  const watchPlayer = (element: HTMLVideoElement) => {
    sync()
    if (presentationRequest !== undefined) element.cancelVideoFrameCallback?.(presentationRequest)
    trackPresentation()
    const dimensions = { width: element.videoWidth, height: element.videoHeight }
    setRendered(dimensions)
  }
  const finishWindow = () => {
    const end = segment!.end
    cancelHold()
    if (end < total() - 0.001 || preferences().loop) loadWindow(end < total() - 0.001 ? end : 0)
    else { setPosition(end); setPlaying(false); props.onActiveChange?.(focused) }
  }
  // Chromium marks a sparse final picture ended before its timeline hold expires.
  // Calling play() there rewinds the MP4, so keep the picture and advance its clock.
  const holdPicture = () => {
    cancelHold()
    const start = position(), end = segment!.end, since = performance.now()
    setPlaying(true); setHolding(true)
    const advance = () => {
      const time = Math.min(end, start + (performance.now() - since) / 1000 * playbackRate)
      setPosition(time)
      if (time >= end) finishWindow()
      else holdRequest = requestAnimationFrame(advance)
    }
    holdRequest = requestAnimationFrame(advance)
  }
  const startPlayback = async (): Promise<void> => {
    if (!video) return
    setInspecting(false)
    setShownFrame(undefined)
    releaseFrame()
    setColor(playbackColor())
    setError(undefined)
    if (segment && video.ended && position() < segment.end - 0.001) { holdPicture(); return }
    try { await video.play() } catch { sync() }
  }
  // The slider owns the destination until the decoder has actually sought there.
  // Pausing the native element to wait must not cancel the user's Play intent.
  const settle = (): void => {
    if (!buffering() || closing || !video || video.error || !video.readyState || scrubTimer !== undefined) return
    const target = position() - (segment?.start ?? 0)
    const ranges = video.buffered
    if (target > 0 && !nativeSeek && !fallbackRequest) {
      let index = 0
      while (index < ranges.length && ranges.end(index) < target) index++
      if (index === ranges.length || ranges.start(index) > target) return
    }
    if (video.seeking) return
    if (Math.abs(video.currentTime - target) > 0.001) {
      video.currentTime = target
      return
    }
    // With metadata preloading the browser can wait for play() to decode the first frame.
    if (video.readyState < 2 && (target > 0 || !playing())) return
    setBuffering(false)
    if (playing()) void startPlayback()
  }
  const pause = (explicit = false): void => {
    if (explicit && playback?.intent) playback.intent.paused = true
    cancelHold()
    setPlaying(false)
    if (segmentRequest) { segmentRequest.abort(); segmentRequest = undefined; setBuffering(false) }
    if (windows && !windowed && !original) setBuffering(false)
    if (motion()) { setBuffering(false); local.pause() }
    video?.pause()
  }
  const play = async (): Promise<void> => {
    if (unavailable()) return
    cancelFrame()
    if (playbackSource()?.window && ((!src() && (sourceRequest !== undefined || !fitsVideoRendition(inspection()?.duration)))
      || (segment && (position() < segment.start || position() >= segment.end)))) {
      setPlaying(true); loadWindow(position() >= total() ? 0 : position()); return
    }
    if (!onDemand() || (!edited() && video && !video.error && !buffering())) return startPlayback()
    setPlaying(true)
    setBuffering(true)
    if (!sourceRequest) loadVideo()
    else if (edited()) settle()
  }
  const togglePlayback = () => {
    if (playback?.intent) playback.intent.paused = playing()
    if (playing()) pause(); else void play()
  }
  const [feedback, setFeedback] = createSignal<'play' | 'pause'>()
  let press: { x: number; y: number } | undefined
  const changePreference = (key: 'loop' | 'muted', value: boolean): void => {
    if (preferences()[key] === value) return
    const next = { ...preferences(), [key]: value }
    setLocalPreferences(next)
    props.onPreferences?.(next)
  }
  const changeVolume = (value: number): void => {
    if (value > 0) {
      setLevel(value)
      if (video) video.volume = value
    }
    changePreference('muted', value <= 0)
    props.audioPreferences?.setVolume(value)
  }
  const rememberPlayback = (): void => {
    if (playback === undefined || restoring !== undefined) return
    playback.current = {
      index: inspection()?.index ?? 0,
      position: inspecting() || buffering() ? position() : clock(),
      playing: playing(), level: level(), preferences: { ...playbackPreferences },
    }
  }
  createEffect(() => {
    const connection = props.connection
    if (!connection) return
    // Firefox can keep every HTTP slot occupied by buffered ranges from the
    // previous server, even after it exits. Release them on reconnect, not
    // while offline. The normal metadata handler resumes the saved clock.
    onCleanup(connection.status.subscribe(status => {
      if (status !== 'connected' || !video || !playback || !/^https?:/.test(video.currentSrc)) return
      // NETWORK_IDLE includes suspended partial downloads with an open socket.
      const buffered = video.buffered
      if (buffered.length === 1 && buffered.start(0) === 0 && buffered.end(0) >= video.duration) return
      rememberPlayback()
      restoring = playback.current
      video.load()
    }))
  })
  const rememberPicture = (): void => {
    if (framePending() || buffering()) return
    const shown = local.picture()
    if (!frameImage && shown) { playback?.rememberPicture?.(pictureSource ?? '', shown); return }
    const image = frameImage ?? (!frame() && !inspecting() && !video?.seeking ? video : undefined)
    if (!image) return
    const width = image instanceof HTMLVideoElement ? image.videoWidth : image.naturalWidth
    const height = image instanceof HTMLVideoElement ? image.videoHeight : image.naturalHeight
    playback?.rememberPicture?.(pictureSource ?? '', { image, sourceBox: { x: 0, y: 0, width, height }, revision: 0 })
  }
  const loadVideo = (): void => {
    const saved = playbackSource()!
    const controller = new AbortController()
    sourceRequest = controller
    const clip = saved.local, known = inspection()
    if (saved.window && saved.deferred && !fitsVideoRendition(known?.duration)) { loadWindow(position()); return }
    if (clip && known?.fps) {
      const fps = known.fps
      setMotion({ src: props.media.src!, file: { ...clip.original, fallback: saved.fallback }, local: clip.window, sourceBox: clip.window.box,
        fps, sourceFps: fps, inspection: { ...known, canSelectFrame: false } })
      return
    }
    if (edited() && known?.duration && !fitsVideoRendition(known.duration)) {
      if (!startWindows(true)) { setBuffering(false); setPlaying(false); setDecodeFailed(true) }
      return
    }
    // The projected player bounds include controls, so only a larger player needs a picture measurement.
    const fits = (bounds: typeof props.previewBounds) => !!bounds && bounds.width > 0 && bounds.height > 0 && Math.max(bounds.width, bounds.height) * window.devicePixelRatio <= 1024
    const small = (document.fullscreenElement !== pictureArea && fits(props.previewBounds)) || fits(pictureArea?.getBoundingClientRect())
    void saved.load(controller.signal, settle, () => {
      if (!controller.signal.aborted && !fallbackRequest) useFallback()
    }, small && fitsVideoRendition(known?.duration)).then((resolved) => {
      if (controller.signal.aborted) { resolved.dispose(); return }
      sourceDispose = resolved.dispose
      nativeSeek = resolved.nativeSeek === true
      smaller = resolved.smaller === true
      original = edited() ? undefined : resolved.src
      setMime(resolved.mime)
      setSrc(resolved.src)
      if (small && !edited() && !smaller && Math.max(known?.width ?? 0, known?.height ?? 0) > 1024) startWindows(false)
    }).catch(() => {
      if (!controller.signal.aborted && !useFallback()) setDecodeFailed(true)
    }).finally(() => { if (!controller.signal.aborted && fallbackRequest === undefined) setBusy(false) })
  }
  createEffect(on(local.error, cause => {
    if (!motion() || !cause || closing) return
    setBuffering(false); setPlaying(false); setDecodeFailed(true)
  }))
  createEffect(on([local.ready, level, muted, () => preferences().loop], ([ready, volume, silent, loop]) => {
    if (!motion() || !ready) return
    local.setVolume(volume); local.setMuted(silent); local.setLoop(loop)
  }))
  createEffect(on([local.ready, buffering, playing], ([ready, waiting, play]) => {
    if (!motion() || !ready || !waiting || !play) return
    local.setRate(playbackRate)
    if (inspecting() || local.position() !== position()) local.scrubTime(position())
    setInspecting(false); setShownFrame(undefined); releaseFrame()
    setBuffering(false)
    void local.play().catch(() => {})
  }))
  createEffect(on(local.playing, active => {
    if (!motion() || buffering() || local.error()) return
    if (active && error() === 'frame') setError(undefined)
    setPlaying(active); props.onActiveChange?.(focused || active)
  }))
  createEffect(on(local.position, time => {
    if (!motion() || buffering() || inspecting()) return
    presentedTime = time; setPosition(time)
  }))
  createEffect(on(local.picture, picture => { if (picture) setRetainedPicture(undefined) }))
  createEffect(on([source, retainedPlayback], () => {
    rememberPlayback()
    rememberPicture()
    setMotion(undefined)
    playback = retainedPlayback()
    const carried = playback?.continueSample?.(videoInspectionOf(props.media))
    pictureSource = source()
    setRetainedPicture(playback?.restorePicture?.(pictureSource ?? ''))
    restoring = playback?.current
    if (restoring !== undefined && playback?.intent?.paused) restoring = { ...restoring, playing: false }
    const audio = props.audioPreferences
    setLevel(audio?.level ?? restoring?.level ?? 1)
    if (restoring !== undefined || audio !== undefined) {
      const previous = preferences()
      const next = { ...(restoring?.preferences ?? previous), ...(audio === undefined ? {} : { muted: audio.muted }) }
      setLocalPreferences(next)
      if (previous.loop !== next.loop || previous.muted !== next.muted || previous.autoplay !== next.autoplay) {
        props.onPreferences?.(next)
      }
    }
    if (props.initialIndex !== undefined && props.initialIndex !== restoring?.index) {
      restoring = undefined
      setRetainedPicture(undefined)
    }
    selection++
    fallbackRequest?.abort()
    fallbackRequest = undefined
    if (fallbackUrl) URL.revokeObjectURL(fallbackUrl)
    fallbackUrl = undefined
    fallbackTime = undefined
    presentedTime = undefined
    playbackRate = 1
    if (presentationRequest !== undefined) video?.cancelVideoFrameCallback?.(presentationRequest)
    selectionRequest?.abort()
    releaseFrame()
    releaseThumbs()
    if (selectedUrl) URL.revokeObjectURL(selectedUrl)
    selectedDispose?.()
    selectedDispose = undefined
    selectedUrl = undefined
    sourceRequest?.abort()
    sourceRequest = undefined
    segmentRequest?.abort(); segmentRequest = undefined; segment = undefined
    cancelHold()
    setIncoming(undefined)
    windows = undefined; windowed = false; original = undefined
    nativeSeek = videoInspectionOf(props.media)?.playback !== undefined
    smaller = false
    sourceDispose?.()
    sourceDispose = undefined
    setBuffering(false)
    setPlaying(false)
    const saved = videoInspectionOf(props.media)?.playback ?? (props.media as VideoNodePreview).videoSource
    if (onDemand()) { video?.pause(); video = undefined }
    setInspection(videoInspectionOf(props.media))
    setSrc(saved === undefined ? props.media.src : undefined)
    setMime(saved?.window ? 'video/mp4' : props.media.mime ?? (props.media.image === undefined ? 'video/mp4' : 'image/png'))
    setPosition(restoring?.position ?? 0)
    setDuration(0)
    setRendered(undefined)
    setInspecting(false)
    setShownFrame(undefined)
    setError(undefined)
    setDecodeFailed(false)
    setBoundedPreview(false)
    setColor(props.media.colorTransform)
    setPlaybackColor(props.media.colorTransform)
    setBusy(saved !== undefined && !onDemand())
    if (onDemand()) {
      const resume = restoring?.playing ?? autoplay()
      const opening = restoring === undefined
      restoring = undefined
      if (resume) void play()
      else if (saved?.window && !inspection()?.canSelectFrame && position() > 0) loadWindow(position())
      else if (inspection() && (edited() || position() > 0)) {
        setFramePending(true)
        void requestFrame(inspection()!, carried ?? (opening && inspection()?.poster ? 0 : `${position()}s`), 0, opening)
      }
    } else if (saved) loadVideo()
    const index = props.initialIndex ?? restoring?.index
    if (index !== undefined && index !== (inspection()?.index ?? 0)) void select(index)
  }))
  createEffect(on(() => videoInspectionOf(props.media), (incoming) => {
    // A parent refresh still describes its own list item after another item was selected here.
    if ((incoming?.index ?? 0) === (inspection()?.index ?? 0)) setInspection(incoming)
  }))
  createEffect(on(() => props.fallbackSrc, () => {
    if (decodeFailed() || rendered()?.width === 0) useFallback()
  }))
  createEffect(() => {
    playbackPreferences = preferences()
    if (video === undefined) return
    video.loop = playbackPreferences.loop && !playbackSource()?.window
    video.muted = muted()
    video.volume = level()
  })
  createEffect(on(autoplay, (autoplay, previous) => {
    if (onDemand() && previous === undefined) return
    if (restoring !== undefined) return
    if (autoplay && canPlay()) void play()
    else pause()
  }))
  const flushScrub = (): void => {
    if (frameRequest || scrubTimer !== undefined || !queuedScrub) return
    void requestFrame(queuedScrub.source, queuedScrub.selector)
  }
  const seek = (selector: number | `${number}s`, delta = 0): void => {
    if (busy() || unavailable()) return
    cancelHold()
    if (motion() && typeof selector === 'string' && !delta && local.ready()) {
      const time = Number(selector.slice(0, -1))
      const resume = playing()
      setPosition(time)
      local.scrubTime(time)
      if (resume) { void local.play().catch(() => {}); return }
    }
    // A playing timeline seek stays in playback; only paused seeks inspect still frames.
    if (!edited() && playing() && typeof selector === 'string' && !delta) {
      setInspecting(false)
      setShownFrame(undefined)
      releaseFrame()
      setColor(playbackColor())
      const time = Number(selector.slice(0, -1))
      setPosition(time)
      if (video) seekNative(time)
      else if (onDemand()) {
        setBuffering(true)
        if (sourceRequest && playbackSource()?.window) loadWindow(time)
        else if (!sourceRequest) loadVideo()
      }
      return
    }
    if (buffering() && !edited()) pause()
    if (edited()) {
      if (typeof selector !== 'string' || delta) setPlaying(false)
      setBuffering(!motion() && sourceRequest !== undefined && typeof selector === 'string' && !delta)
    }
    setInspecting(true)
    if (motion()) local.pause()
    video?.pause()
    if (steps.target()) cancelFrame()
    steps.start(selector, delta)
    // Only a native seek can replace the still during a drag. Otherwise keep it until the next PNG arrives.
    if (video && !edited() && typeof selector === 'string' && !delta && video.readyState >= 2) {
      clearFrame()
      setColor(playbackColor())
    }
    if (typeof selector === 'string') {
      const time = Number(selector.slice(0, -1))
      if (!delta) setShownFrame(undefined)
      setPosition(time)
      if (video && !edited()) seekNative(time, !inspection()?.canSelectFrame)
      const fps = localFps()
      if (fps !== undefined) setShownFrame(frameAt(time, fps))
      if (!edited() && !video && onDemand() && (!sourceRequest || playbackSource()?.window)) {
        setBuffering(true)
        if (sourceRequest && playbackSource()?.window) loadWindow(time)
        else if (!sourceRequest) loadVideo()
      }
    }
    const source = inspection()
    if (!source?.canSelectFrame) {
      return
    }
    setFramePending(true)
    if (typeof selector === 'string' && !delta) {
      if (frameRequest && selector === frameSelector) {
        clearTimeout(scrubTimer)
        scrubTimer = undefined
        clearTimeout(scrubQuietTimer)
        scrubQuietTimer = undefined
        queuedScrub = undefined
        return
      }
      if (queuedScrub?.source === source && queuedScrub.selector === selector) return
      clearTimeout(scrubTimer)
      clearTimeout(scrubQuietTimer)
      queuedScrub = { source, selector }
      scrubTimer = setTimeout(() => {
        scrubTimer = undefined
        settle()
        flushScrub()
      }, 40)
      // Continuous input lets a sample finish; a settled new destination releases its old decoder.
      if (frameRequest) scrubQuietTimer = setTimeout(() => {
        scrubQuietTimer = undefined
        if (queuedScrub) void requestFrame(queuedScrub.source, queuedScrub.selector)
      }, 110)
    } else void requestFrame(source, selector, delta)
  }
  const requestFrame = async (source: VideoInspection, selector: number | `${number}s`, offset = 0, opening = false): Promise<void> => {
    queuedScrub = undefined
    clearTimeout(scrubTimer)
    scrubTimer = undefined
    clearTimeout(scrubQuietTimer)
    scrubQuietTimer = undefined
    frameRequest?.abort()
    const controller = new AbortController()
    frameRequest = controller
    frameSelector = selector
    offset = steps.dispatched(typeof selector === 'number' ? offset : undefined)
    // Relative steps belong to the queued timestamp, not to an earlier sample.
    const obsolete = () => controller.signal.aborted || frameRequest !== controller || (queuedScrub !== undefined && steps.target() !== undefined)
    try {
      const sample = typeof selector === 'number' ? source.sample?.(selector + offset) : undefined
      const cached = sample && playback?.restoreSample?.(sample)
      if (cached) setRetainedPicture(cached)
      const result = cached?.rendition ?? await (opening && source.poster
        ? source.poster(source.index, controller.signal)
        : source.request('frame', { frame: selector, ...(offset ? { offset } : {}), signal: controller.signal }))
      if (obsolete()) return
      if (steps.target() && result.available && result.frameTime !== undefined) {
        steps.resolve(result.frameIndex, result.frameTime)
      }
      if (!result.available || result.mime !== 'image/png' || result.frameTime === undefined) {
        if (!queuedScrub && steps.nextSample() === undefined) setError('frame')
        return
      }
      if (frame()) URL.revokeObjectURL(frame()!)
      frameImage = undefined
      const url = URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
      frameMemory = { inspection: source, result, url }
      setFrame(url)
      setIndexedFrame(result.frameIndex)
      if (!queuedScrub) {
        setShownFrame(result.frameIndex)
        const time = Math.max(0, result.frameTime)
        presentedTime = time
        // A buffering playback seek retains its destination until native decode settles.
        if (!buffering() || !edited() || typeof selector === 'number') {
          setPosition(opening && playbackSource()?.local && result.frameIndex === 0 ? 0 : time)
        }
        if (video && !edited()) seekNative(time, false)
      }
      if (edited()) settle()
      setColor(result.colorTransform)
      setError(undefined)
    } catch {
      if (!obsolete() && !queuedScrub && steps.nextSample() === undefined) setError('frame')
    } finally {
      if (frameRequest === controller) {
        frameRequest = undefined
        if (queuedScrub) flushScrub()
        else if (steps.finish()) setFramePending(false)
      }
    }
  }
  const step = (delta: number): void => {
    if (unavailable() || !stepAvailable()) return
    if (framePending()) {
      steps.move(delta)
      setInspecting(true)
      pause(true)
      setBuffering(false)
      return
    }
    const fps = localFps()
    if (fps !== undefined) {
      const current = inspecting() ? shownFrame() ?? frameAt(position(), fps) : frameAt(clock(), fps)
      const index = Math.max(0, Math.min(current + delta, lastFrame()))
      if (index === current) return
      pause(true)
      setInspecting(true)
      setShownFrame(index)
      setPosition(index / fps)
      // The middle of the frame's span, so the browser shows that frame and not its neighbour.
      if (video) seekNative((index + 0.5) / fps)
      return
    }
    const current = indexedFrame()
    // At the first or last frame the button does nothing, not even pause.
    if (current === undefined) {
      const time = presentedTime ?? clock()
      if (delta < 0 ? time <= 0 : total() > 0 && time >= total()) return
      pause(true)
      seek(`${time}s`, delta)
    } else {
      const index = Math.max(0, Math.min(current + delta, lastFrame()))
      if (index !== current) { pause(true); seek(current, delta) }
    }
  }
  createEffect(() => { if (total() > 0) props.onDuration?.(total()) })
  // A fallback or bounded stream may be smaller than the media it represents.
  createEffect(() => {
    const known = inspection()
    const file = (props.media as VideoNodePreview).videoSource
    const direct = playbackSource() ? file?.originalUrl : props.media.download?.previewOnly ? undefined : props.media.src
    const size = mediaDimensions(known) ?? (direct && src() === direct ? mediaDimensions(rendered()) : undefined)
    if (size) props.onDimensions?.(size)
    props.onFacts?.([
      size === undefined ? undefined : formatMediaDimensions(size.width, size.height),
      known?.fps === undefined ? undefined : message('videoPreview.fps', { rate: Number(known.fps.toFixed(3)) }),
    ].filter((part) => part !== undefined).join(', ') || undefined)
  })
  createEffect(() => {
    const known = inspection()
    const original = known?.download ? known.download(known.index) : props.media.download
    const poster = props.appView && mime() === 'image/png' && !decodeFailed() ? src() : undefined
    props.onDownload?.(original ?? (poster ? { src: poster, name: 'preview.png', previewOnly: true } : undefined))
  })
  const showThumbs = async (): Promise<void> => {
    setHovering(true)
    const source = inspection()
    if (unavailable() || busy() || source?.thumbnailCount === undefined || thumbs() !== undefined || thumbsRequest !== undefined) return
    const generation = selection
    const controller = new AbortController()
    thumbsRequest = controller
    try {
      const result = await source.request('thumbs', { thumbs: source.thumbnailCount, signal: controller.signal })
      if (controller.signal.aborted || generation !== selection) return
      if (!result.available || result.mime !== 'image/png') return
      setThumbs(URL.createObjectURL(new Blob([result.bytes], { type: result.mime })))
      setThumbColor(result.colorTransform)
    } catch {
      // The optional hover strip does not affect playback or frame selection.
    }
  }
  const select = async (index: number): Promise<void> => {
    const source = inspection()
    if (!source || index < 0 || index >= source.count) return
    setRetainedPicture(undefined)
    if (restoring !== undefined && restoring.index !== index) restoring = undefined
    const request = ++selection
    selectionRequest?.abort()
    const controller = new AbortController()
    selectionRequest = controller
    pause()
    sourceRequest?.abort(); sourceRequest = undefined
    sourceDispose?.(); sourceDispose = undefined
    segment = undefined
    video?.pause()
    releaseFrame()
    releaseThumbs()
    setBusy(true)
    setError(undefined)
    try {
      const result = await source.select(index, controller.signal)
      if (request !== selection) { result.playback?.dispose(); return }
      releaseThumbs()
      if (selectedUrl) URL.revokeObjectURL(selectedUrl)
      selectedDispose?.()
      selectedDispose = result.playback?.dispose
      selectedUrl = result.playback?.src ?? URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
      nativeSeek = result.playback?.nativeSeek === true
      setInspection(result.inspection)
      setDecodeFailed(false)
      const deferred = result.inspection.playback?.window && !result.playback
      setSavedPoster(deferred && result.mime.startsWith('image/') ? selectedUrl : undefined)
      setMime(deferred ? 'video/mp4' : result.mime)
      setSrc(deferred ? undefined : selectedUrl)
      presentedTime = undefined
      setPosition(0)
      setInspecting(false)
      setShownFrame(undefined)
      setColor(result.colorTransform)
      setPlaybackColor(result.colorTransform)
    } catch (error) {
      if (request !== selection) return
      if (error instanceof Error && 'videoNotice' in error && typeof error.videoNotice === 'string') {
        if (selectedUrl) URL.revokeObjectURL(selectedUrl)
        selectedDispose?.()
        selectedDispose = undefined
        selectedUrl = undefined
        setSrc(undefined)
        setMime(undefined)
        setInspection({ index, count: source.count, canSelectFrame: false, notice: error.videoNotice,
          request: source.request, select: source.select, ...(source.poster === undefined ? {} : { poster: source.poster }),
          ...(source.download === undefined ? {} : { download: source.download }) })
        setPosition(0)
        setInspecting(false)
        setShownFrame(undefined)
      } else setError(index + 1)
    } finally {
      if (request === selection) setBusy(false)
      if (selectionRequest === controller) selectionRequest = undefined
    }
  }
  onCleanup(() => {
    props.onFacts?.(undefined)
    rememberPlayback()
    rememberPicture()
    closing = true
    selection++
    sourceRequest?.abort()
    segmentRequest?.abort()
    cancelHold()
    sourceDispose?.()
    fallbackRequest?.abort()
    if (fallbackUrl) URL.revokeObjectURL(fallbackUrl)
    selectionRequest?.abort()
    video?.pause()
    if (presentationRequest !== undefined) video?.cancelVideoFrameCallback?.(presentationRequest)
    if (video) { video.removeAttribute('src'); video.load() }
    releaseFrame()
    releaseThumbs()
    if (selectedUrl) URL.revokeObjectURL(selectedUrl)
    selectedDispose?.()
    queueMicrotask(() => props.onActiveChange?.(false))
  })
  const host = useContext(PlayerMenu)
  const context = host ?? createPreviewMenu(props.showAsset)
  createEffect(on([() => props.media.src, () => inspection()?.index], context.reset))
  const overlay = createVideoOverlay(playing)
  const { reveal } = overlay
  const [captured, setCaptured] = createSignal(false)
  const [fullscreen, setFullscreen] = createSignal(false)
  const [fullscreenFailed, setFullscreenFailed] = createSignal(false)
  const toggleFullscreen = async () => {
    if (!pictureArea) return
    try {
      if (document.fullscreenElement === pictureArea) await document.exitFullscreen()
      else await pictureArea.requestFullscreen()
    } catch {
      setFullscreenFailed(true)
    }
  }
  const snapshot = () => {
    const player = video
    const known = inspection()
    const still = frame() && frameImage?.complete ? frameImage : undefined
    const canvas = local.picture() ? pictureArea?.querySelector('canvas') : undefined
    const pixels = still ?? canvas ?? (player && player.readyState >= 2 && !player.seeking ? player : undefined)
    const width = still?.naturalWidth ?? canvas?.width ?? player?.videoWidth ?? 0
    const height = still?.naturalHeight ?? canvas?.height ?? player?.videoHeight ?? 0
    const time = still || canvas ? position() : presentedTime ?? clock(player)
    const index = still ? indexedFrame() : undefined
    const reduced = width < (known?.width ?? width) || height < (known?.height ?? height)
    rememberPlayback()
    return { video: true, download: known?.download ? known.download(known.index) : props.media.download,
      ...(pixels && width && height && !framePending() && (!frame() || still) && { frame: { pixels, width, height, time, index,
        preview: boundedPreview() || reduced,
        ...(reduced && known?.canSelectFrame && !canvas && !edited() && (still || presentedTime !== undefined) && {
          original: async (signal: AbortSignal) => {
            const result = await known.request('frame', { frame: index ?? `${time}s`, signal }, true)
            if (!result.available || result.mime !== 'image/png' || result.frameTime !== time ||
                (index !== undefined && result.frameIndex !== index)) return
            return new Blob([result.bytes], { type: result.mime })
          },
        }),
      } }),
      rate: player?.playbackRate ?? playbackRate, change: (rate: number) => { playbackRate = rate; local.setRate(rate); if (video) video.playbackRate = rate } }
  }
  context.bind(snapshot)
  const showMenu = (root: HTMLElement, event: MouseEvent | KeyboardEvent) => {
    if (!host && !props.nodeMenu && !props.appView) return
    const pixels = pictureArea
    if (!pixels) return
    const bounds = pixels.getBoundingClientRect()
    const x = event instanceof MouseEvent ? event.clientX : bounds.left + bounds.width / 2
    const y = event instanceof MouseEvent ? event.clientY : bounds.top + bounds.height / 2
    const width = inspection()?.width ?? (video?.videoWidth || bounds.width)
    const height = inspection()?.height ?? (video?.videoHeight || bounds.height)
    const box = containRect(bounds, { width, height })
    if (!width || !height || x < box.x || y < box.y || x >= box.x + box.width || y >= box.y + box.height) return
    context.trigger(event, root)
  }
  return (
    <div class="video-preview" data-unavailable={unavailable()} data-poster={mime()?.startsWith('image/') === true || props.media.image !== undefined || savedPoster() !== undefined} data-refused={inspection()?.notice !== undefined} role="group" aria-label={message('videoPreview.controls')} aria-live="off" tabindex="0"
      onContextMenu={(event) => showMenu(event.currentTarget, event)}
      data-controls={context.isOpen() || captured() ? 'shown' : overlay.state(fullscreen())}
      onPointerEnter={(event) => { overlay.enter(event); void showThumbs() }}
      onPointerMove={reveal} onPointerDown={reveal}
      onPointerLeave={() => setHovering(false)}
      onFocusIn={() => { focused = true; void showThumbs(); props.onActiveChange?.(true) }}
      onFocusOut={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        focused = false
        setHovering(false)
        props.onActiveChange?.(playing())
      }}
      onKeyDown={(event) => {
        if (menuKey(event)) { showMenu(event.currentTarget, event); return }
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
        if (event.key === ',' || event.key === '.') { event.preventDefault(); event.stopPropagation(); step(event.key === ',' ? -1 : 1) }
        // With one video the arrows are left to the page, such as the viewer stepping through results.
        else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && (inspection()?.count ?? 0) > 1) {
          event.preventDefault(); event.stopPropagation(); void select((inspection()?.index ?? 0) + (event.key === 'ArrowLeft' ? -1 : 1))
        }
      }}>
      {!host && context.menu()}
      <Show when={!unavailable()} fallback={<Show when={playbackSource() !== undefined} fallback={<>
        <Show when={mime()?.startsWith('image/') === true && src()} fallback={
          <Show when={inspection()?.notice !== undefined} fallback={
            <ProductNotice tone="error">{message('videoPreview.cannotPlay')}</ProductNotice>
          }>
            <div class="video-preview-picture"><p class="app-preview-status" role="status">{message('videoPreview.cannotPreview')}</p></div>
          </Show>
        }>{(poster) => {
          let picture!: HTMLDivElement
          let image: HTMLImageElement | undefined
          const [placement, setPlacement] = createSignal<{ width: string; height: string; left: string; top: string }>()
          const measure = () => {
            if (image === undefined) return
            const fit = containRect({ x: 0, y: 0, width: picture.clientWidth, height: picture.clientHeight }, {
              width: image.naturalWidth, height: image.naturalHeight,
            })
            setPlacement({ width: `${fit.width}px`, height: `${fit.height}px`, left: `${fit.x}px`, top: `${fit.y}px` })
          }
          const observer = new ResizeObserver(measure)
          onCleanup(() => observer.disconnect())
          return <>
            <div class="video-preview-picture" ref={(element) => { picture = element; observer.observe(element) }}>
              <ProductImage place="viewer" src={poster()} alt={props.ariaLabel ?? message('videoPreview.preview')} checker
                placement={placement()} onLoad={(event) => { image = event.currentTarget; measure() }} />
            </div>
            <Show when={inspection()?.notice !== undefined} fallback={<ProductNotice tone="error">{message('videoPreview.cannotPlay')}</ProductNotice>}>
              <StillFrameNotice />
            </Show>
          </>
        }
        }</Show>
      </>}>
        <Show when={props.media.image !== undefined || savedPoster() !== undefined} fallback={
          <ProductNotice tone="info">{message('videoPreview.cannotPreview')}</ProductNotice>
        }>
          <div class="video-preview-picture"><ProductImage place="viewer" src={savedPoster()} image={props.media.image}
            alt={props.ariaLabel ?? message('videoPreview.preview')} onError={() => setSavedPoster(undefined)} /></div>
          <StillFrameNotice />
        </Show>
      </Show>}>
      <div ref={pictureArea} class="video-preview-picture"
        onPointerDown={(event) => {
          press = event.button === 0 && !event.target.closest('.video-preview-controls')
            ? { x: event.clientX, y: event.clientY } : undefined
        }}
        onClick={(event) => {
          const start = press
          press = undefined
          if (!start || event.defaultPrevented || busy() || !canPlay() || event.target.closest('.video-preview-controls')) return
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return
          event.stopPropagation()
          setFeedback(playing() ? 'pause' : 'play')
          togglePlayback()
        }}
        on:fullscreenchange={() => {
          setFullscreen(document.fullscreenElement === pictureArea)
          setFullscreenFailed(false)
          reveal()
        }}>
          <Show when={local.picture()}>{picture => <ProductImage place="viewer" src={undefined} image={picture().image}
            frame={picture().revision} sourceBox={picture().sourceBox} width={inspection()?.width} height={inspection()?.height}
            alt={props.ariaLabel ?? message('videoPreview.preview')} />}</Show>
          <Show when={onDemand() && !edited() && !src() && !frame()}>
            <ProductImage place="viewer" src={savedPoster()} image={savedPoster() ? undefined : props.media.image} alt={props.ariaLabel ?? message('videoPreview.preview')} />
          </Show>
          <For each={players()}>{id => {
            const active = () => id === front()
            const syncActive = () => { if (active()) sync() }
            return <ProductImage place="viewer" src={active() ? src() : incoming()} alt={props.ariaLabel ?? message('videoPreview.preview')} fallback={null}
            testId={props.appView ? 'app-preview-video' : undefined}
            video={{ ref: (element) => {
              // At zero Chromium switches to a silent clock, then jumps when
              // audio resumes. Keep the output clock running below -140 dB.
              element.volume = active() ? level() : level() * 1e-8
              element.onseeking = () => {
                if (element !== video) return
                if (incoming()) abandonHandoff(true)
                windows?.update(element.currentTime, playing())
              }
              element.setAttribute('disablepictureinpicture', '')
              element.onended = syncActive
              if (onDemand()) element.playbackRate = playbackRate
              if (!active()) { prepareHandoff(element, incoming()!); return }
              video = element
              if (edited() || playbackSource()?.window) {
                element.onprogress = element.oncanplay = element.onseeked = settle
              }
            }, poster: props.poster,
              preload: active() ? 'metadata' : 'auto',
              loop: preferences().loop && !playbackSource()?.window, muted: muted(),
              onLoadedMetadata: (event) => {
              if (event.currentTarget !== video) return
              if (event.currentTarget.videoWidth === 0) { failPlayback(); return }
              if (restoring !== undefined && restoring.index !== (inspection()?.index ?? 0)) return
              const resume = restoring
              restoring = undefined
              if (segment) {
                if (!Number.isFinite(event.currentTarget.duration) || event.currentTarget.duration <= 0) { failPlayback(); return }
                segment.end = Math.min(total(), segment.start + event.currentTarget.duration)
                if (Math.abs(segment.end - total()) < 0.001) segment.end = total()
                if (position() < segment.start || position() > segment.end
                  || (position() === segment.end && segment.end < total())) { failPlayback(); return }
              }
              if (resume !== undefined) seekNative(resume.position)
              if (buffering() && !edited() && position() !== clock()) seekNative(position())
              if (fallbackTime !== undefined) {
                event.currentTarget.currentTime = fallbackTime
                fallbackTime = undefined
              }
              watchPlayer(event.currentTarget)
              if (edited() || segment) { settle(); return }
              if (buffering()) {
                setBuffering(false)
                if (playing()) void startPlayback()
                return
              }
              // A new source is paused by default. Play may already be waiting for this metadata.
              if (event.currentTarget.paused && (resume?.playing ?? autoplay())) void play()
            }, onTimeUpdate: syncActive, onPlay: syncActive, onPause: syncActive }}
            onError={() => active() ? failPlayback() : abandonHandoff()} />
          }}</For>
        <Show when={retainedPicture()}>{(picture) => <ProductImage place="viewer" src={undefined} image={picture().image}
          sourceBox={picture().sourceBox} alt={props.ariaLabel ?? message('videoPreview.preview')} />}</Show>
        <Show when={frame()}>{(url) => <span class="video-preview-frame"><ProductImage place="viewer" loading="eager" draggable src={url()} alt={indexedFrame() === undefined ? message('videoPreview.preview') : message('videoPreview.frameImage', { frame: indexedFrame()! })}
          onLoad={(event) => {
            const remembered = frameMemory
            if (remembered?.url !== (event.currentTarget.currentSrc || event.currentTarget.src)) return
            frameImage = event.currentTarget
            const result = remembered?.result
            const sample = result?.available && result.frameIndex !== undefined ? remembered?.inspection.sample?.(result.frameIndex) : undefined
            if (sample && result) playback?.rememberSample?.(sample, { image: frameImage,
              sourceBox: { x: 0, y: 0, width: frameImage.naturalWidth, height: frameImage.naturalHeight }, revision: 0, rendition: result }, remembered?.inspection.sample?.(0))
            setRetainedPicture(undefined)
          }} onError={() => { releaseFrame(); setError('frame') }} /></span>}</Show>
        <Show when={!steps.target() && (buffering() || framePending())}><span class="video-preview-buffering" role="status">{message('videoPreview.loading')}</span></Show>
        <Show when={hovering() && thumbs()}>{(url) => <div class="video-preview-thumbs"><ProductImage place="viewer" loading="eager" draggable src={url()} alt={message('videoPreview.thumbnails', { count: inspection()?.thumbnailCount ?? 0 })} onError={releaseThumbs} /><Show when={thumbColor()}>{(label) => <span>{message('videoPreview.thumbnailColor', { transform: label() })}</span>}</Show></div>}</Show>
        <Show when={feedback()} keyed>{action =>
          <span class="video-preview-feedback" aria-hidden="true" onAnimationEnd={() => setFeedback(undefined)}>
            <ProductIcon icon={action === 'play' ? Play : Pause} />
          </span>
        }</Show>
        <div class="video-preview-controls" on:gotpointercapture={() => setCaptured(true)}
          on:lostpointercapture={() => { setCaptured(false); reveal() }}>
          <Show when={fullscreenFailed()}><ProductFieldError>{message('videoPreview.fullscreenFailed')}</ProductFieldError></Show>
          <VideoControls playing={playing()} disabled={!canPlay() || busy()} target={steps.target()}
            seekBar={<ProductSlider variant="media" ariaLabel={message('videoPreview.position')} min={0} max={total()} step={0.01} repeatBoundaryInput
              value={local.display() ?? display() ?? position()} disabled={busy() || total() <= 0} onInput={(value) => seek(`${value}s`)} />}
            fullscreen={fullscreen()} onFullscreen={document.fullscreenEnabled ? toggleFullscreen : undefined}
            position={position()} duration={total()} precise={inspecting()} frame={inspecting() ? shownFrame() : undefined}
            inspection={!inspecting() && (boundedPreview() || buffering()) ? undefined : inspection()}
            onPlayPause={togglePlayback}
            step={{
              timingKnown: inspection()?.canSelectFrame === true || inspection()?.fps !== undefined ? true : rendered() === undefined ? undefined : false,
              previousDisabled: !stepAvailable() || atFirstFrame(), nextDisabled: !stepAvailable() || atLastFrame(), onStep: step,
            }}
            loop={preferences().loop} onLoop={() => changePreference('loop', !preferences().loop)}
            volume={muted() ? 0 : level()} unmutedVolume={level()} onVolumeInput={props.overview !== true ? changeVolume : undefined} />
          <Show when={color()}>{(label) => <span class="video-preview-readout" data-testid="video-color-transform">{message('videoPreview.color', { transform: label() })}</span>}</Show>
        </div>
      </div>
      <Show when={boundedPreview() && !inspecting()}><ProductNotice tone="info">{message('videoPreview.savedFilePreview')}</ProductNotice></Show>
      </Show>
      <Show when={(inspection()?.count ?? 0) > 1}>
        <Show when={props.strip === true && posters()} fallback={
          <div class="video-preview-navigation" role="group" aria-label={message('videoPreview.outputs')}>
            <ProductIconButton fill="outline" icon={ChevronLeft} label={message('videoPreview.previousVideo')}
              disabled={busy() || inspection()!.index === 0} onClick={() => void select(inspection()!.index - 1)} />
            <span class="video-preview-position">{inspection()!.index + 1} / {inspection()!.count}</span>
            <ProductIconButton fill="outline" icon={ChevronRight} label={message('videoPreview.nextVideo')}
              disabled={busy() || inspection()!.index === inspection()!.count - 1} onClick={() => void select(inspection()!.index + 1)} />
          </div>
        }>{(items) =>
          <div class="video-preview-strip">
            <CanvasItemStrip label={message('videoPreview.outputs')} items={items()} index={inspection()!.index}
              itemLabel={(index) => message('videoPreview.video', { index: index + 1 })} onPick={(index) => void select(index)} />
          </div>
        }</Show>
      </Show>
      <Show when={error() !== undefined && (!unavailable() || typeof error() === 'number')}>
        <ProductFieldError>{error() === 'frame' ? message('videoPreview.cannotShowFrame') : message('videoPreview.cannotLoadVideo', { index: error()! })}</ProductFieldError>
      </Show>
      <Show when={busy()}><span role="status">{message('videoPreview.loading')}</span></Show>
    </div>
  )
}
