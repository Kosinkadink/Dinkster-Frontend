import type { Json } from '@dinkster/core'
import type { WheelNavigationMode } from '@dinkster/canvas'
import { CANVAS_EDITOR_INSET, CanvasCropOverlay, CanvasEditorControls, CanvasEditorPicture, CanvasMediaPicture, CanvasMediaSummary, CanvasTrimStrip, fitCanvasEditorBox, type CanvasCropBox } from '@dinkster/ui'
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { cropBox, roundHalfUp, type EditedMedia, type LocalVideoWindow, type MediaEdit } from './media-before-run.js'
import { useAppMessage } from './locale.js'
import { formatTrimTime, ProductSlider, type CanvasThumbnailCache, type CanvasThumbnailWindow } from '@dinkster/ui'
import { createVideoOverlay, VideoControls } from './VideoControls.js'
import { createVideoTransport, type VideoInspection, type VideoPlaybackState, type VideoPlayableSource, type VideoTransport, type VideoTransportSource } from './video-preview.js'

export interface MediaPictureSource {
  readonly src: string
  readonly thumbnailSource?: string | undefined
  readonly fallbackSrc?: string | undefined
  readonly video: boolean
  /** A video frame rendition is an image, but retains video crop rounding. */
  readonly still?: boolean
  readonly media: EditedMedia
  readonly local?: LocalVideoWindow | undefined
  readonly editorClock?: VideoTransportSource['editorClock']
  readonly file?: VideoTransportSource['file']
  readonly sourceFps?: number | undefined
  readonly duration?: number | undefined
  readonly count?: number | undefined
  readonly inspection?: VideoInspection | undefined
  readonly resolvePlayback?: ((signal: AbortSignal) => Promise<VideoPlayableSource>) | undefined
}

export interface MediaSpaceProps {
  readonly source: MediaPictureSource | undefined
  readonly playback?: VideoPlaybackState | undefined
  readonly regions?: readonly CanvasCropBox[] | undefined
  readonly field: (part: string) => Json | undefined
  readonly choice: (id: string) => string | undefined
  readonly fixed: (part: string) => boolean
  readonly wireColor?: (part: string) => string | undefined
  readonly wireHint?: (part: string) => string | undefined
  readonly refuse?: (hint: string) => void
  readonly commit: (values: Readonly<Record<string, number>>) => void | Promise<unknown>
  readonly preview?: ((values: Readonly<Record<string, number>> | undefined, label?: { part: string; text: string }) => void) | undefined
  readonly measured?: ((height: number) => void) | undefined
}

const number = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const RECTANGLE = ['x', 'y', 'width', 'height'] as const
const EDGES = ['left', 'top', 'right', 'bottom'] as const

export function createEditorVideo(props: Pick<MediaSpaceProps, 'source' | 'playback'> & { inspectAt?: () => number | `${number}s` }, range?: () => { start: number; end: number; unit?: 'seconds' | 'frames' } | undefined,
  previewRange?: () => { start: number; end: number } | undefined) {
  const source = createMemo<VideoTransportSource | undefined>(() => {
    const incoming = props.source
    if (!incoming?.video || incoming.still || !incoming.sourceFps) return undefined
    return { src: incoming.src, sourceBox: incoming.media.box, sourceFps: incoming.sourceFps, fps: incoming.media.fps ?? incoming.sourceFps,
      local: incoming.local, file: incoming.file, editorClock: incoming.editorClock,
      ...(incoming.inspection === undefined ? {} : { inspection: incoming.inspection }),
      ...(incoming.media.frames === undefined ? {} : { frames: incoming.media.frames }) }
  })
  const transport = createVideoTransport({ source, playback: () => props.playback, ...(range ? { range } : {}),
    ...(props.inspectAt && { inspectAt: props.inspectAt }),
    ...(previewRange ? { previewRange } : {}),
    resolvePlayback: (_source, signal) => {
      const resolve = props.source?.resolvePlayback
      return resolve ? resolve(signal) : Promise.reject(new Error('Incoming video playback is unavailable'))
    } })
  return { source, transport }
}

function EditorVideoControls(props: { transport: VideoTransport; source: MediaPictureSource; scrub?: boolean }) {
  const message = useAppMessage()
  const video = props.transport
  const duration = () => props.source.duration ?? 0
  const timingKnown = () => props.source.inspection?.canSelectFrame ?? Boolean(props.source.sourceFps && props.source.media.fps)
  const available = () => video.picture() !== undefined && video.error() === undefined
    && (!video.pending() || video.target() !== undefined || (video.ready() && video.rangeFrameCount() !== undefined))
  return <div class="video-preview-controls">
    <VideoControls playing={video.playing()} disabled={!available()} target={video.target()}
      seekBar={<Show when={props.scrub}><ProductSlider variant="media" ariaLabel={message('videoPreview.position')} min={0} max={duration()}
        step={0.01} value={video.display() ?? video.position()} disabled={!available()} onInput={video.scrubTime} onCommit={video.seekTime} /></Show>}
      loading={video.pending() && !video.target()} position={video.position()} duration={duration()} precise={!video.playing()}
      frame={video.confirmedFrame()} inspection={props.source.inspection}
      onPlayPause={() => { if (video.playing()) video.pause(); else void video.play().catch(() => {}) }}
      step={{ timingKnown: timingKnown(), previousDisabled: !available() || video.atFirst(),
        nextDisabled: !available() || video.atLast(), onStep: video.step }}
      loop={video.loop()} onLoop={() => video.setLoop(!video.loop())}
      volume={video.muted() ? 0 : video.volume()} unmutedVolume={video.volume()} onVolumeInput={video.setVolume} />
  </div>
}

function createCropControls(props: MediaSpaceProps) {
  const message = useAppMessage()
  const preview = props.preview
  const [draft, setDraft] = createSignal<CanvasCropBox>()
  const [released, setReleased] = createSignal<CanvasCropBox>()
  createEffect(() => { props.source?.src; props.regions; setDraft(undefined); setReleased(undefined) })
  const size = () => ({ width: props.source?.media.width ?? number(props.field('last_width')) ?? 0,
    height: props.source?.media.height ?? number(props.field('last_height')) ?? 0 })
  const parts = () => props.choice('set_by') === 'rectangle' ? RECTANGLE : EDGES
  const known = () => ['rectangle', 'edges'].includes(props.choice('set_by') ?? 'edges')
  const edit = (): Extract<MediaEdit, { kind: 'crop' }> | undefined => {
    const numbers = parts().map((part) => number(draftValues()?.[part] ?? props.field(part)))
    const multipleOf = number(props.field('multiple_of'))
    if (!known() || numbers.some((value) => value === undefined) || multipleOf === undefined) return undefined
    return { kind: 'crop', setBy: props.choice('set_by') === 'rectangle' ? 'rectangle' : 'edges',
      unit: props.field('unit') === 'percent' ? 'percent' : 'pixels',
      numbers: numbers as [number, number, number, number], multipleOf }
  }
  const fixed = () => !props.source || !known() || parts().some(part => props.fixed(part) && !props.wireHint?.(part))
  const controls = createMemo(() => {
    const [left, top, right, bottom] = parts().map(part => props.wireHint?.(part))
    const rectangle = parts() === RECTANGLE
    const step = props.field('unit') === 'percent' ? 0.001 : undefined
    return {
      stepX: step ?? 1 / size().width, stepY: step ?? 1 / size().height,
      w: left ?? (rectangle ? right : undefined), e: right,
      n: top ?? (rectangle ? bottom : undefined), s: bottom,
      x: rectangle ? left : left ?? right, y: rectangle ? top : top ?? bottom,
      label: (edge: string) => edge === 'move' ? message('inNodeCrop.move') : message('inNodeCrop.resize', { edge: [
        edge.includes('n') ? message('arrange.top') : edge.includes('s') ? message('arrange.bottom') : '',
        edge.includes('w') ? message('arrange.left') : edge.includes('e') ? message('arrange.right') : '',
      ].join(' ').trim() }),
    }
  })
  let original: CanvasCropBox | undefined
  const draftValues = createMemo(() => {
    const moved = draft() ?? released()
    if (!moved || fixed()) return undefined
    const dimensions = size(), percent = props.field('unit') === 'percent'
    const across = percent ? 100 : dimensions.width, down = percent ? 100 : dimensions.height
    const values = props.choice('set_by') === 'rectangle'
      ? [moved.x * across, moved.y * down, moved.width * across, moved.height * down]
      : [moved.x * across, moved.y * down, (1 - moved.x - moved.width) * across, (1 - moved.y - moved.height) * down]
    const step = percent ? 0.1 : 1
    const result: Record<string, number> = {}
    const wired = parts().some(props.fixed)
    parts().forEach((part, index) => {
      if (wired && original) {
        if (props.fixed(part)) return
        const sameX = original.x === moved.x && Math.abs(original.width - moved.width) < Number.EPSILON
        const sameY = original.y === moved.y && Math.abs(original.height - moved.height) < Number.EPSILON
        if (index % 2 === 0 ? sameX : sameY) return
      }
      result[part] = Number((roundHalfUp(values[index]! / step) * step).toFixed(1))
    })
    return result
  })
  const kept = createMemo(() => {
    const current = edit(), dimensions = size()
    const region = props.regions?.[0]
    if (!known() && region) return region
    return current && dimensions.width > 0 && dimensions.height > 0 ? cropBox(current, dimensions.width, dimensions.height, props.source?.video ?? false) : undefined
  })
  const normalized = (): CanvasCropBox | undefined => {
    const box = kept(), dimensions = size()
    const current = edit()
    if (!current && typeof box === 'object') return { x: box.x / dimensions.width, y: box.y / dimensions.height,
      width: box.width / dimensions.width, height: box.height / dimensions.height }
    if (!current || dimensions.width <= 0 || dimensions.height <= 0) return undefined
    const [first, second, third, fourth] = current.numbers
    const across = current.unit === 'percent' ? 100 : dimensions.width
    const down = current.unit === 'percent' ? 100 : dimensions.height
    const raw = { x: first / across * dimensions.width, y: second / down * dimensions.height,
      width: (current.setBy === 'rectangle' ? third / across : 1 - (first + third) / across) * dimensions.width,
      height: (current.setBy === 'rectangle' ? fourth / down : 1 - (second + fourth) / down) * dimensions.height }
    const fitted = typeof box === 'object' && raw.x >= 0 && raw.y >= 0 && raw.width > 0 && raw.height > 0
      && raw.x + raw.width <= dimensions.width && raw.y + raw.height <= dimensions.height
      ? box : fitCanvasEditorBox(raw, dimensions)
    return { x: fitted.x / dimensions.width, y: fitted.y / dimensions.height, width: fitted.width / dimensions.width, height: fitted.height / dimensions.height }
  }
  createEffect(() => preview?.(draftValues()))
  onCleanup(() => preview?.(undefined))
  const note = () => {
    const box = kept()
    if (known() && props.source) {
      const fitted = normalized(), dimensions = size()
      return fitted ? message('inNodeCrop.kept', { width: Math.round(fitted.width * dimensions.width), height: Math.round(fitted.height * dimensions.height) }) : message('inNodeMedia.notKnown')
    }
    if (typeof box === 'string') return box
    if (!props.source || !box) return message('inNodeMedia.notKnown')
    const text = message('inNodeCrop.kept', { width: box.width, height: box.height })
    return !known() ? message('inNodeCrop.lastRun', { size: text }) : text
  }
  const overlay = () => <Show when={draft() ?? released() ?? normalized()}>{(box) =>
    <CanvasCropOverlay box={box()} label={message('cropWidget.open')} disabled={fixed()}
      controls={controls()} refuse={props.refuse}
      onMove={(next, before) => { original = before; setDraft(next === before ? undefined : next) }} onEnd={(cancelled) => {
        const moved = draft(), values = draftValues()
        if (!moved || !values || cancelled || fixed() || !Object.keys(values).length) { setDraft(undefined); return }
        setReleased(moved)
        setDraft(undefined)
        const accepted = props.commit(values)
        const settle = () => { if (released() === moved) setReleased(undefined) }
        void Promise.resolve(accepted).then(settle, settle)
      }} />}</Show>
  const summary = () => <CanvasMediaSummary incoming={message('inNodeCrop.incoming', size())} kept={note()} />
  return { overlay, summary }
}

export function CropSpace(props: MediaSpaceProps) {
  const message = useAppMessage()
  const crop = createCropControls(props)
  const [pictureFailed, setFailed] = createSignal(false)
  const video = createEditorVideo(props)
  const failed = () => pictureFailed() || video.transport.error() !== undefined
  createEffect(() => { props.source?.src; props.regions; setFailed(false) })
  return <>
    <CanvasEditorPicture resizeLabel={message('inNodeEditor.pictureHeight')}
      {...(!props.source || failed() ? { message: message(failed() ? 'inNodeMedia.unavailable' : 'inNodeMedia.noPicture') } : {})}>
      <Show when={props.source}>{(source) => <CanvasMediaPicture src={source().src} video={source().video && !source().still} inset={CANVAS_EDITOR_INSET} checker
        fallbackSrc={source().fallbackSrc}
        picture={video.source() ? video.transport.picture : undefined}
        sourceBox={source().media.box} frames={source().media.frames} sourceFps={source().sourceFps} fps={source().media.fps}
        onError={() => setFailed(true)}>
        {crop.overlay()}
      </CanvasMediaPicture>}</Show>
    </CanvasEditorPicture>
    <CanvasEditorControls measured={props.measured}>
      <Show when={props.source?.video}><EditorVideoControls transport={video.transport} source={props.source!} scrub /></Show>
      <Show when={props.source}>{crop.summary()}</Show>
    </CanvasEditorControls>
  </>
}

export function TrimSpace(props: MediaSpaceProps & {
  thumbnailCache?: CanvasThumbnailCache
  summarized?: boolean
  videoEdits?: boolean
  singleRange?: boolean
  settleUnit?: () => Promise<unknown>
  navigation?: WheelNavigationMode | false
}) {
  const message = useAppMessage()
  const trimming = createMemo(() => props.singleRange || !props.videoEdits || props.choice('trim') === 'on')
  const cropping = createMemo(() => !props.singleRange && props.videoEdits && props.choice('crop') === 'on')
  const crop = createMemo(() => cropping() ? createCropControls(props) : undefined)
  const preview = props.preview
  const [draft, setDraft] = createSignal<{ start: number; end: number }>()
  const [released, setReleased] = createSignal<{ start: number; end: number }>()
  const [thumbnails, setThumbnails] = createSignal<readonly string[]>([])
  const [thumbnailWindow, setThumbnailWindow] = createSignal<CanvasThumbnailWindow>()
  const [pictureFailed, setFailed] = createSignal(false)
  const frames = createMemo(() => props.choice('unit') === 'frames')
  const fps = createMemo(() => props.source ? props.source.media.fps ?? (frames() ? undefined : props.source.sourceFps) : number(props.field('last_fps')))
  const total = () => frames() ? props.source?.count ?? ((props.source?.duration ?? number(props.field('last_duration'))) !== undefined && fps() !== undefined
    ? Math.round((props.source?.duration ?? number(props.field('last_duration'))) ! * fps()!) : undefined)
    : props.source?.duration ?? number(props.field('last_duration'))
  const startPart = () => frames() ? 'start_frame' : 'start_time'
  const lengthPart = () => frames() ? 'frame_count' : 'duration'
  const offset = () => number(props.field(startPart()))
  const start = () => {
    const value = offset(), count = total()
    if (value === undefined) return undefined
    if (value < 0) return count === undefined ? undefined : Math.max(0, count + value)
    // Only fit a pasted range back into view if its start is outside the source.
    if (count === undefined || value < count) return value
    const gap = frames() ? 1 : 1 / (fps() ?? 100)
    return Math.max(0, count - Math.max(gap, number(props.field(lengthPart())) ?? 0))
  }
  const end = () => {
    const length = number(props.field(lengthPart())), from = start(), count = total()
    return length === undefined || from === undefined || count === undefined ? undefined
      : Math.min(count, length === 0 ? count : from + Math.max(frames() ? 1 : 1 / (fps() ?? 100), length))
  }
  const fixed = () => start() === undefined || end() === undefined || !(total()! > 0) || !fps()
  const from = createMemo(() => draft()?.start ?? released()?.start ?? start() ?? 0)
  // A rounded time draft can extend a few milliseconds beyond the last visible tick.
  const to = createMemo(() => Math.min(total() ?? Infinity, draft()?.end ?? released()?.end ?? end() ?? 0))
  // Choice selection arrives before its conversion formulas. Keep the last cut
  // until the new fields have settled, including on the first edit of a file.
  const [settledFrames, setSettledFrames] = createSignal(frames())
  createEffect(() => {
    const next = frames()
    if (!props.singleRange || !props.settleUnit || next === settledFrames()) return
    let current = true
    onCleanup(() => { current = false })
    void props.settleUnit().then(() => { if (current) setSettledFrames(next) })
  })
  const range = createMemo<{ start: number; end: number; unit: 'frames' | 'seconds' } | undefined>(previous => {
    if (props.singleRange && props.settleUnit && frames() !== settledFrames()) return previous
    const lower = released()?.start ?? start() ?? 0, upper = released()?.end ?? end() ?? 0
    // The loader executes frame cuts as time windows. Resolve the actual PTS
    // at each boundary rather than treating an average rate as a frame index.
    if (props.singleRange && frames() && fps()) return { start: lower / fps()!,
      end: upper === total() && props.source?.duration !== undefined ? props.source.duration : upper / fps()!, unit: 'seconds' }
    return { start: lower, end: upper, unit: frames() ? 'frames' : 'seconds' }
  })
  const video = createEditorVideo(props, () => trimming() ? range() : undefined, () => {
    const moved = draft(), scale = frames() ? fps()! : 1
    return moved ? { start: moved.start / scale, end: moved.end / scale } : undefined
  })
  const scale = () => props.singleRange && frames() ? fps() ?? 1 : 1
  const displayPlayhead = () => {
    const value = video.transport.display()
    return value === undefined ? undefined : value * scale()
  }
  const overlay = createVideoOverlay(video.transport.playing)
  // Crop handles need the entire picture, including its bottom edge.
  const onPicture = () => !props.singleRange && trimming() && !cropping()
  const failed = () => pictureFailed() || video.transport.error() !== undefined
  const draftValues = createMemo(() => {
    const moved = draft() ?? released()
    if (!moved || fixed()) return undefined
    const full = props.singleRange && moved.start === 0 && moved.end >= total()!
    const length = moved.end - moved.start
    // Suppress subtraction noise only if the saved duration reconstructs the exact end.
    const rounded = Number(length.toFixed(9))
    const savedStart = (offset() ?? 0) < 0 ? moved.start === start() ? offset()! : Number((moved.start - total()!).toFixed(9)) : moved.start
    return { ...(!props.fixed(startPart()) ? { [startPart()]: savedStart } : {}),
      ...(!props.fixed(lengthPart()) ? { [lengthPart()]: full ? 0 : moved.start + rounded === moved.end ? rounded : length } : {}) }
  })
  createEffect(() => {
    const draft = draftValues(), part = lengthPart()
    if (!trimming() || (draft?.[part] ?? props.field(part)) !== 0) return preview?.(draft)
    // The saved zero follows the end. Only the current picture can resolve it, not a previous file's last_duration.
    const known = props.source && (props.source.duration !== undefined || frames() && props.source.count !== undefined) && end() !== undefined
    const length = to() - from()
    const text = !known ? message('inNodeTrim.toEnd') : frames()
      ? message('inNodeTrim.toEndCount', { count: Math.round(length) })
      : message('inNodeTrim.toEndSeconds', { seconds: Number(length.toFixed(6)) })
    preview?.(draft, { part, text })
  })
  onCleanup(() => preview?.(undefined))
  const seek = (value: number) => { if (frames() && !props.singleRange) video.transport.seek(value); else video.transport.seekTime(value / scale()) }
  let scrubbed = 0
  const scrub = (value: number) => {
    scrubbed = value
    video.transport.scrubTime(frames() ? value / fps()! : value)
  }
  const format = (value: number) => frames() ? message('inNodeTrim.frames', { value: Math.round(value) }) : formatTrimTime(value)
  const unit = createMemo(() => props.choice('unit'))
  createEffect(() => { props.source; unit(); trimming(); setDraft(undefined); setReleased(undefined); setFailed(false) })
  const keptCount = () => {
    // The decoder resolves the committed range, not the pointer's draft.
    if (!draft() && video.source()?.inspection?.canSelectFrame) return video.transport.rangeFrameCount()
    if (frames() && props.source?.inspection?.frameCountKind === 'exact') return Math.round(to() - from())
    return undefined
  }
  const note = createMemo(() => {
    const count = keptCount()
    if (total() === undefined || start() === undefined || end() === undefined || !fps() || frames() && count === undefined) return { kept: message('inNodeMedia.notKnown') }
    if (count === 1) return { kept: message('inNodeTrim.oneFrame') }
    const key = count === undefined ? 'inNodeTrim.keptRange' : 'inNodeTrim.kept'
    const kept = message(key, { start: frames() ? Math.round(from()) : format(from()),
      end: frames() ? Math.round(to()) : format(to()), ...(count === undefined ? {} : { count }) })
    return { kept, compact: count === undefined ? undefined : message('inNodeTrim.keptCount', { count }) }
  })
  return <>
    <CanvasEditorPicture resizeLabel={message('inNodeEditor.pictureHeight')}
      {...(!props.source || failed() ? { message: message(failed() ? 'inNodeMedia.unavailable' : 'inNodeMedia.noPicture') } : {})}>
      <div class="video-preview-picture" data-controls={overlay.state()}
        onPointerEnter={overlay.enter} onPointerMove={overlay.reveal} onPointerDown={overlay.reveal}>
        <Show when={props.source}>{(source) => <CanvasMediaPicture src={video.transport.sampling()?.src ?? source().src}
          video={source().video && !source().still} sourceBox={video.transport.sampling()?.sourceBox ?? source().media.box}
          fallbackSrc={source().fallbackSrc}
          picture={video.source() ? video.transport.picture : undefined}
          thumbnailCache={props.thumbnailCache} thumbnailSource={source().thumbnailSource} thumbnailWindow={thumbnailWindow()}
          frames={source().media.frames} sourceFps={source().sourceFps} fps={fps()}
          onThumbnails={trimming() && (!source().local || video.transport.ready()) && !video.transport.playing() ? setThumbnails : undefined}
          inset={cropping() ? CANVAS_EDITOR_INSET : 0}
          onError={() => setFailed(true)}>{crop()?.overlay()}</CanvasMediaPicture>}</Show>
        <Show when={props.source?.video && onPicture()}><EditorVideoControls transport={video.transport} source={props.source!} /></Show>
      </div>
    </CanvasEditorPicture>
    <CanvasEditorControls measured={props.measured}><Show when={props.source}>
      <Show when={props.source?.video && !onPicture()}><EditorVideoControls transport={video.transport} source={props.source!} scrub={!trimming()} /></Show>
      <Show when={trimming()}><CanvasTrimStrip start={from()} end={to()} total={total() ?? 0} navigation={props.navigation}
        source={props.source?.thumbnailSource ?? props.source?.src}
        playhead={frames() && !props.singleRange ? video.transport.frame() : video.transport.position() * scale()}
        displayPlayhead={displayPlayhead()}
        thumbnails={thumbnails()} onWindow={window => {
          const previous = thumbnailWindow()
          if (previous?.start === window.start && previous.span === window.span) return
          setThumbnails([])
          setThumbnailWindow(window)
        }}
        startFixed={props.fixed(startPart())} endFixed={props.fixed(lengthPart())}
        followEnd={props.fixed(lengthPart()) && props.field(lengthPart()) === 0}
        startHint={props.wireHint?.(startPart())} endHint={props.wireHint?.(lengthPart())} refuse={props.refuse}
        startKnown={start() !== undefined} endKnown={end() !== undefined}
        startColor={props.wireColor?.(startPart())} endColor={props.wireColor?.(lengthPart())}
        minimumSpan={frames() ? 1 : 1 / (fps() ?? 100)} secondSpan={frames() ? fps() ?? 1 : 1}
        onSeek={!fixed() && !failed() ? scrub : undefined} onSeekEnd={() => seek(scrubbed)}
        disabled={fixed()} label={message(props.videoEdits ? 'trimWidget.source' : 'trimWidget.open')} format={format}
        onMove={(from, to, preview, handle) => {
          const step = frames() ? 1 : 0.01
          const places = frames() ? 0 : 2
          const snap = (value: number) => Number((roundHalfUp(value / step) * step).toFixed(places))
          setDraft({ start: handle === 'end' ? from : snap(from), end: handle === 'start' ? to : snap(to) })
          video.transport.scrubTime(frames() ? preview / fps()! : preview, handle === 'end' ? 'last' : 'first')
        }} onEnd={(cancelled) => {
          const moved = draft()
          if (!moved || cancelled || fixed()) {
            setDraft(undefined)
            if (moved) video.transport.seekTime(video.transport.position())
            return
          }
          setReleased(moved)
          setDraft(undefined)
          const accepted = props.commit(draftValues()!)
          const settle = () => { if (released() === moved) setReleased(undefined) }
          void Promise.resolve(accepted).then(settle, settle)
        }} /></Show>
      <Show when={trimming() && (offset() ?? 0) < 0 && start() !== undefined}>
        <CanvasMediaSummary incoming={message('inNodeTrim.relative', { offset: format(-(draftValues()?.[startPart()] ?? offset()!)), position: format(from()) })} kept="" />
      </Show>
      <Show when={trimming() && !props.summarized}><CanvasMediaSummary incoming={total() === undefined || frames() && props.source?.inspection?.frameCountKind !== 'exact'
        ? '' : message('inNodeTrim.incoming', { value: format(total()!) })} kept={note().kept} compact={note().compact} /></Show>
      {crop()?.summary()}
    </Show></CanvasEditorControls>
  </>
}
