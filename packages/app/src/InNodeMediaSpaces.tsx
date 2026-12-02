import type { Json } from '@dinkster/core'
import { CanvasCropOverlay, CanvasEditorControls, CanvasEditorLine, CanvasEditorNote, CanvasEditorPicture, CanvasMediaPicture, CanvasTrimStrip, ProductButton, canvasEditorIcons, type CanvasCropBox } from '@dinkster/ui'
import { Show, createEffect, createMemo, createSignal } from 'solid-js'
import { cropBox, roundHalfUp, type EditedMedia, type MediaEdit } from './media-before-run.js'
import { useAppMessage } from './locale.js'

export interface MediaPictureSource {
  readonly src: string
  readonly video: boolean
  readonly media: EditedMedia
  readonly sourceFps?: number | undefined
  readonly duration?: number | undefined
  readonly count?: number | undefined
}

export interface MediaSpaceProps {
  readonly source: MediaPictureSource | undefined
  readonly regions?: readonly CanvasCropBox[] | undefined
  readonly field: (part: string) => Json | undefined
  readonly choice: (id: string) => string | undefined
  readonly fixed: (part: string) => boolean
  readonly commit: (values: Readonly<Record<string, number>>) => void
  readonly measured?: ((height: number) => void) | undefined
}

const number = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const RECTANGLE = ['x', 'y', 'width', 'height'] as const
const EDGES = ['left', 'top', 'right', 'bottom'] as const

export function CropSpace(props: MediaSpaceProps) {
  const message = useAppMessage()
  const [draft, setDraft] = createSignal<CanvasCropBox>()
  const [playing, setPlaying] = createSignal(false)
  const [frameIndex, setFrameIndex] = createSignal(0)
  const [failed, setFailed] = createSignal(false)
  createEffect(() => { props.source?.src; props.regions; setFailed(false); setPlaying(false); setFrameIndex(0); setDraft(undefined) })
  const size = () => ({ width: props.source?.media.width ?? number(props.field('last_width')) ?? 0,
    height: props.source?.media.height ?? number(props.field('last_height')) ?? 0 })
  const parts = () => props.choice('set_by') === 'rectangle' ? RECTANGLE : EDGES
  const known = () => ['rectangle', 'edges'].includes(props.choice('set_by') ?? 'edges')
  const edit = (): Extract<MediaEdit, { kind: 'crop' }> | undefined => {
    const numbers = parts().map((part) => number(props.field(part)))
    const multipleOf = number(props.field('multiple_of'))
    if (!known() || numbers.some((value) => value === undefined) || multipleOf === undefined) return undefined
    return { kind: 'crop', setBy: props.choice('set_by') === 'rectangle' ? 'rectangle' : 'edges',
      unit: props.field('unit') === 'percent' ? 'percent' : 'pixels',
      numbers: numbers as [number, number, number, number], multipleOf }
  }
  const kept = createMemo(() => {
    const current = edit(), dimensions = size()
    const region = props.regions?.[Math.min(frameIndex(), props.regions.length - 1)]
    if (!known() && region) return region
    return current && dimensions.width > 0 && dimensions.height > 0 ? cropBox(current, dimensions.width, dimensions.height) : undefined
  })
  const normalized = (): CanvasCropBox | undefined => {
    const box = kept(), dimensions = size()
    return typeof box !== 'object' ? undefined : { x: box.x / dimensions.width, y: box.y / dimensions.height,
      width: box.width / dimensions.width, height: box.height / dimensions.height }
  }
  const fixed = () => !props.source || !known() || parts().some(props.fixed)
  const note = () => {
    const box = kept(), dimensions = size()
    if (typeof box === 'string') return box
    if (!props.source || !box) return `${message('inNodeMedia.notKnown')}${dimensions.width > 0 ? ` (${dimensions.width} x ${dimensions.height})` : ''}`
    const text = message('inNodeCrop.size', { width: box.width, height: box.height, sourceWidth: dimensions.width, sourceHeight: dimensions.height })
    return !known() ? message('inNodeCrop.lastRun', { size: text }) : text
  }
  return <>
    <CanvasEditorPicture resizeLabel={message('inNodeEditor.pictureHeight')}
      {...(!props.source || failed() ? { message: message(failed() ? 'inNodeMedia.unavailable' : 'inNodeMedia.noPicture') } : {})}>
      <Show when={props.source}>{(source) => <CanvasMediaPicture src={source().src} video={source().video}
        sourceBox={source().media.box} frames={source().media.frames} sourceFps={source().sourceFps} fps={source().media.fps}
        playing={playing()} onFrame={setFrameIndex} onEnded={() => setPlaying(false)} onError={() => setFailed(true)}>
        <Show when={draft() ?? normalized()}>{(box) => <CanvasCropOverlay box={box()} label={message('cropWidget.open')} disabled={fixed()}
          onMove={setDraft} onEnd={(cancelled) => {
            const moved = draft()
            setDraft(undefined)
            if (!moved || cancelled || fixed()) return
            const dimensions = size(), percent = props.field('unit') === 'percent'
            const across = percent ? 100 : dimensions.width, down = percent ? 100 : dimensions.height
            const values = props.choice('set_by') === 'rectangle'
              ? [moved.x * across, moved.y * down, moved.width * across, moved.height * down]
              : [moved.x * across, moved.y * down, (1 - moved.x - moved.width) * across, (1 - moved.y - moved.height) * down]
            const step = percent ? 0.1 : 1
            props.commit(Object.fromEntries(parts().map((part, index) => [part, Number((roundHalfUp(values[index]! / step) * step).toFixed(1))])))
          }} />}</Show>
      </CanvasMediaPicture>}</Show>
    </CanvasEditorPicture>
    <CanvasEditorControls measured={props.measured}>
      <Show when={props.source?.video}><CanvasEditorLine><ProductButton data-media-playback="" fill="solid" icon={playing() ? canvasEditorIcons.pause : canvasEditorIcons.play}
        labels={[message('inNodeMedia.play'), message('inNodeMedia.pause')]} disabled={failed()}
        onClick={() => setPlaying(!playing())}>{message(playing() ? 'inNodeMedia.pause' : 'inNodeMedia.play')}</ProductButton></CanvasEditorLine></Show>
      <Show when={props.source}><CanvasEditorNote tone={!known() ? 'muted' : undefined}>{note()}</CanvasEditorNote></Show>
    </CanvasEditorControls>
  </>
}

export function TrimSpace(props: MediaSpaceProps) {
  const message = useAppMessage()
  const [draft, setDraft] = createSignal<{ start: number; end: number }>()
  const [playing, setPlaying] = createSignal(false)
  const [frameIndex, setFrameIndex] = createSignal(0)
  const [failed, setFailed] = createSignal(false)
  const frames = () => props.choice('unit') === 'frames'
  const fps = () => props.source?.media.fps ?? number(props.field('last_fps'))
  const total = () => frames() ? props.source?.count ?? ((props.source?.duration ?? number(props.field('last_duration'))) !== undefined && fps() !== undefined
    ? Math.round((props.source?.duration ?? number(props.field('last_duration'))) ! * fps()!) : undefined)
    : props.source?.duration ?? number(props.field('last_duration'))
  const startPart = () => frames() ? 'start_frame' : 'start_time'
  const lengthPart = () => frames() ? 'frame_count' : 'duration'
  const start = () => {
    const value = number(props.field(startPart()))
    return value === undefined ? undefined : Math.max(0, Math.min(total() ?? Infinity, value < 0 ? (total() ?? 0) + value : value))
  }
  const end = () => {
    const length = number(props.field(lengthPart())), from = start(), count = total()
    return length === undefined || from === undefined || count === undefined ? undefined : Math.min(count, length === 0 ? count : from + length)
  }
  const fixed = () => props.fixed(startPart()) || props.fixed(lengthPart()) || start() === undefined || end() === undefined || !(total()! > 0) || (frames() && !fps())
  const format = (value: number) => frames() ? message('inNodeTrim.frames', { value: Math.round(value) }) : message('inNodeTrim.seconds', { value: value.toFixed(2) })
  const unit = createMemo(() => props.choice('unit'))
  createEffect(() => { props.source; unit(); setDraft(undefined); setPlaying(false); setFailed(false) })
  const note = () => total() === undefined || start() === undefined || end() === undefined || (frames() && !fps())
    ? message('inNodeMedia.notKnown') : message('inNodeTrim.window', { start: format(draft()?.start ?? start()!), end: format(draft()?.end ?? end()!), total: format(total()!) })
  return <>
    <CanvasEditorPicture resizeLabel={message('inNodeEditor.pictureHeight')}
      {...(!props.source || failed() ? { message: message(failed() ? 'inNodeMedia.unavailable' : 'inNodeMedia.noPicture') } : {})}>
      <Show when={props.source}>{(source) => <CanvasMediaPicture src={source().src} video={true} sourceBox={source().media.box}
        frames={source().media.frames} sourceFps={source().sourceFps} fps={fps()} playing={playing()}
        start={frames() ? draft()?.start ?? start() ?? 0 : (draft()?.start ?? start() ?? 0) * (fps() ?? 1)}
        end={frames() ? draft()?.end ?? end() ?? 0 : (draft()?.end ?? end() ?? 0) * (fps() ?? 1)}
        onFrame={setFrameIndex} onEnded={() => setPlaying(false)} onError={() => setFailed(true)} />}</Show>
    </CanvasEditorPicture>
    <CanvasEditorControls measured={props.measured}><Show when={props.source}>
      <CanvasTrimStrip start={draft()?.start ?? start() ?? 0} end={draft()?.end ?? end() ?? 0} total={total() ?? 0}
        playhead={frames() ? frameIndex() : frameIndex() / (fps() ?? 1)}
        minimumSpan={frames() ? 1 : 0.01}
        disabled={fixed()} label={message('trimWidget.open')} format={format}
        onMove={(from, to) => {
          setPlaying(false)
          const step = frames() ? 1 : 0.01
          setDraft({ start: roundHalfUp(from / step) * step, end: roundHalfUp(to / step) * step })
        }} onEnd={(cancelled) => {
          const moved = draft()
          setDraft(undefined)
          if (!moved || cancelled || fixed()) return
          props.commit({ [startPart()]: moved.start, [lengthPart()]: moved.end >= (total() ?? Infinity) ? 0 : Number((moved.end - moved.start).toFixed(2)) })
        }} />
      <CanvasEditorLine><ProductButton data-media-playback="" fill="solid" icon={playing() ? canvasEditorIcons.pause : canvasEditorIcons.play}
        labels={[message('inNodeMedia.play'), message('inNodeMedia.pause')]} disabled={failed() || !fps() || start() === undefined || end() === undefined}
        onClick={() => setPlaying(!playing())}>{message(playing() ? 'inNodeMedia.pause' : 'inNodeMedia.play')}</ProductButton></CanvasEditorLine>
      <CanvasEditorNote tone={!props.source ? 'muted' : undefined}>{note()}</CanvasEditorNote>
    </Show></CanvasEditorControls>
  </>
}
