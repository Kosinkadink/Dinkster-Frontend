import type { Json, JsonObject } from '@dinkster/core'
import { CanvasCropOverlay, CanvasEditorControls, CanvasEditorLine, CanvasEditorNumber, CanvasEditorPicture, CanvasFrameRuler, CanvasMediaPicture,
  CanvasMediaPlayback, CanvasShapeFrame, CanvasShapePoints, CanvasShapeTint, type CanvasCropBox, type CanvasShape, type CanvasShapePoint } from '@dinkster/ui'
import { curveInterpolator, isCurveValue, type CurveValue } from '@dinkster/widgets'
import { Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, untrack, type JSX } from 'solid-js'
import type { MediaSpaceProps } from './InNodeMediaSpaces.js'
import { useAppMessage } from './locale.js'

const number = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const record = (value: Json | undefined) => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
/** Frames a second the picture plays a mask's frames at; the node counts frames, not seconds. */
const PLAY_RATE = 24

/** Points as Create Mask has typed them, "x,y;x,y", or a Points value's first frame. */
export function readShapePoints(value: Json | undefined): readonly CanvasShapePoint[] | undefined {
  if (typeof value === 'string') {
    const points = value.split(';').map((pair) => pair.split(',').map((part) => Number(part.trim())))
    return points.every((pair) => pair.length === 2 && pair.every(Number.isFinite)) ? points.map(([x, y]) => ({ x: x!, y: y! })) : undefined
  }
  const frames = record(value)?.['frames']
  if (Array.isArray(frames)) {
    const frame = frames[0]
    if (!Array.isArray(frame)) return undefined
    const points = frame.map((point) => record(point) && { x: number(record(point)!['x']), y: number(record(point)!['y']) })
    return points.every((point) => point?.x !== undefined && point.y !== undefined) ? points as CanvasShapePoint[] : undefined
  }
  return undefined
}

/** The points written back in the form the field already holds. */
function writeShapePoints(points: readonly CanvasShapePoint[], like: Json | undefined, frame: { width: number; height: number }): Json {
  if (record(like))
    return { width: frame.width, height: frame.height, frames: [points.map((point) => ({ x: point.x, y: point.y, visible: true }))] }
  return points.map((point) => `${point.x},${point.y}`).join(';')
}

/** A curve as the editor stores it, or as a pack declares its default: `[position, value]` pairs. */
function readCurve(value: Json | undefined): CurveValue | undefined {
  if (isCurveValue(value)) return value
  const declared = record(value)?.['points']
  if (!Array.isArray(declared)) return undefined
  const points = declared.map((point) => Array.isArray(point) ? { position: number(point[0]), value: number(point[1]) } : undefined)
  if (!points.length || points.some((point) => point?.position === undefined || point.value === undefined)) return undefined
  const curve = { points: points as { position: number; value: number }[], interpolation: record(value)!['interpolation'] }
  return isCurveValue(curve) ? curve : undefined
}

export interface ShapeSpaceProps extends Omit<MediaSpaceProps, 'commit'> {
  /** The mask colour the shape is tinted in. */
  readonly color: string
  readonly commit: (values: Readonly<Record<string, Json>>) => void
}

/**
 * Create Mask's picture: the frame at the node's size, or its wired image
 * when a chosen file is known before a run, with the shape tinted on it.
 * Dragging writes the shape's own fields; each drag or removal is one edit.
 */
export function ShapeSpace(props: ShapeSpaceProps) {
  const message = useAppMessage()
  // Memos, so an edit elsewhere in the node keeps the picture and what is picked in it.
  const kind = createMemo(() => props.choice('shape') ?? 'solid')
  const fromImage = createMemo(() => props.choice('size') === 'image')
  const frame = createMemo(() => {
    const width = fromImage() ? props.source?.media.width : number(props.field('frame_width'))
    const height = fromImage() ? props.source?.media.height : number(props.field('frame_height'))
    return width && height && width > 0 && height > 0 ? { width, height } : undefined
  }, undefined, { equals: (a, b) => a?.width === b?.width && a?.height === b?.height })
  const centered = () => props.field('origin') !== 'top left'
  const [picked, setPicked] = createSignal<number>()
  const [draftPoints, setDraftPoints] = createSignal<readonly CanvasShapePoint[]>()
  const [draftBox, setDraftBox] = createSignal<CanvasCropBox>()
  const [failed, setFailed] = createSignal(false)
  const src = createMemo(() => props.source?.src)
  createEffect(on([kind, src], () => { setPicked(undefined); setDraftPoints(undefined); setDraftBox(undefined); setFailed(false) }, { defer: true }))

  const typedPoints = () => readShapePoints(props.field('points'))
  // Field reads rerun on any store change; equal values keep the picture from redrawing.
  const same = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)
  const points = createMemo(() => draftPoints() ?? (kind() === 'gradient' ? line() : typedPoints()) ?? [], undefined, { equals: same })
  const line = (): readonly CanvasShapePoint[] | undefined => {
    const [sx, sy, ex, ey] = ['start_x', 'start_y', 'end_x', 'end_y'].map((part) => number(props.field(part)))
    return sx === undefined || sy === undefined || ex === undefined || ey === undefined ? undefined : [{ x: sx, y: sy }, { x: ex, y: ey }]
  }
  const box = () => {
    const [x, y, width, height] = ['x', 'y', 'shape_width', 'shape_height'].map((part) => number(props.field(part)))
    if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
    // The node puts a centred shape's left edge at x less half its width, rounded down.
    return { x: centered() ? x - Math.floor(width / 2) : x, y: centered() ? y - Math.floor(height / 2) : y, width, height }
  }
  const shape = createMemo((): CanvasShape | undefined => {
    const size = frame()
    if (!size) return undefined
    const moved = draftBox()
    switch (kind()) {
      case 'solid': return { kind: 'solid', value: number(props.field('value')) ?? 1 }
      case 'polygon': return { kind: 'polygon', points: points() }
      case 'gradient': {
        const ends = points()
        return ends.length === 2 ? { kind: 'gradient', start: ends[0]!, end: ends[1]! } : undefined
      }
      case 'rectangle': case 'ellipse': {
        const current = moved ? { x: moved.x * size.width, y: moved.y * size.height, width: moved.width * size.width, height: moved.height * size.height } : box()
        return current && { kind: kind() as 'rectangle' | 'ellipse', ...current }
      }
      default: return undefined
    }
  }, undefined, { equals: same })

  // Over time: the frame the picture shows, with the node's growth and level at that frame.
  const frames = () => Math.max(1, Math.round(number(props.field('frames')) ?? 1))
  const [frameIndex, setFrameIndex] = createSignal(0)
  const [playing, setPlaying] = createSignal(false)
  createEffect(() => { if (frameIndex() > frames() - 1) setFrameIndex(frames() - 1) })
  createEffect(() => {
    if (!playing() || frames() < 2) return
    // Read untracked: each frame it sets must not restart this effect, or a restarted loop escapes its cleanup.
    const began = performance.now(), from = untrack(frameIndex), count = frames()
    let animation = requestAnimationFrame(function tick(now) {
      setFrameIndex((from + Math.floor((now - began) * PLAY_RATE / 1000)) % count)
      animation = requestAnimationFrame(tick)
    })
    onCleanup(() => cancelAnimationFrame(animation))
  })
  const level = createMemo(() => {
    const curve = readCurve(props.field('level'))
    if (!curve) return 1
    const position = frameIndex() / Math.max(1, frames() - 1)
    const start = curve.points[0]!.position, end = curve.points.at(-1)!.position
    return curveInterpolator(curve)(start * (1 - position) + end * position)
  })
  const grow = createMemo(() => (number(props.field('grow')) ?? 0) * frameIndex())

  const fixed = (...parts: string[]) => parts.some(props.fixed)
  const commitPoints = (next: readonly CanvasShapePoint[]) => {
    const size = frame()
    if (size) props.commit({ points: writeShapePoints(next, props.field('points'), size) })
  }
  const point = () => { const index = picked(); return index === undefined ? undefined : points()[index] }
  const place = (change: Partial<CanvasShapePoint>) => {
    const index = picked()
    if (index === undefined || !points()[index]) return
    commitPoints(points().map((item, at) => at === index ? { ...item, ...change } : item))
  }

  const editor = (): JSX.Element => <Show when={frame()}>{(size) => <Switch>
    <Match when={kind() === 'polygon'}>
      <CanvasShapePoints frame={size()} points={points()} look="polygon" color={props.color} selected={picked()}
        disabled={fixed('points') || typedPoints() === undefined} label={message('shapeWidget.open')} removeLabel={message('inNodeShape.removePoint')}
        onSelect={setPicked} onMove={setDraftPoints}
        onEnd={(cancelled) => { const moved = draftPoints(); setDraftPoints(undefined); if (moved && !cancelled) commitPoints(moved) }}
        onAdd={(index, added) => { setPicked(index); commitPoints([...points().slice(0, index), added, ...points().slice(index)]) }}
        // A polygon keeps three points; the node refuses fewer.
        onRemove={(index) => { if (points().length <= 3) return; setPicked(undefined); commitPoints(points().filter((_, at) => at !== index)) }} />
    </Match>
    <Match when={kind() === 'gradient'}>
      <CanvasShapePoints frame={size()} points={points()} look="line" color={props.color}
        disabled={fixed('start_x', 'start_y', 'end_x', 'end_y') || line() === undefined} label={message('shapeWidget.open')} removeLabel={message('inNodeShape.removePoint')}
        onMove={setDraftPoints} onEnd={(cancelled) => {
          const moved = draftPoints()
          setDraftPoints(undefined)
          if (moved?.length === 2 && !cancelled) props.commit({ start_x: moved[0]!.x, start_y: moved[0]!.y, end_x: moved[1]!.x, end_y: moved[1]!.y })
        }} />
    </Match>
    <Match when={(kind() === 'rectangle' || kind() === 'ellipse') && box()}>{(at) => <CanvasCropOverlay label={message('shapeWidget.open')} square={size()} shade={false}
      disabled={fixed('x', 'y', 'shape_width', 'shape_height')}
      box={draftBox() ?? { x: at().x / size().width, y: at().y / size().height, width: at().width / size().width, height: at().height / size().height }}
      onMove={setDraftBox} onEnd={(cancelled) => {
        const moved = draftBox()
        setDraftBox(undefined)
        if (!moved || cancelled) return
        const width = Math.max(1, Math.round(moved.width * size().width)), height = Math.max(1, Math.round(moved.height * size().height))
        const left = Math.round(moved.x * size().width), top = Math.round(moved.y * size().height)
        props.commit({ x: centered() ? left + Math.floor(width / 2) : left, y: centered() ? top + Math.floor(height / 2) : top, shape_width: width, shape_height: height })
      }} />}</Match>
  </Switch>}</Show>

  const picture = (): JSX.Element => <>
    <Show when={shape()}>{(current) => <CanvasShapeTint frame={frame()!} shape={current()} grow={grow()} level={level()} color={props.color} />}</Show>
    {editor()}
    <Show when={frames() > 1}>
      <CanvasMediaPlayback playing={playing()} time={message('inNodeShape.frame', { frame: frameIndex() + 1, count: frames() })}
        label={message(playing() ? 'inNodeMedia.pause' : 'inNodeMedia.play')} onClick={() => setPlaying(!playing())} />
    </Show>
  </>
  const noPicture = () => fromImage() ? !props.source || failed() : frame() === undefined
  return <>
    <CanvasEditorPicture resizeLabel={message('inNodeEditor.pictureHeight')}
      {...(noPicture() ? { message: message(failed() ? 'inNodeMedia.unavailable' : fromImage() ? 'inNodeMedia.noPicture' : 'inNodeMedia.notKnown') } : {})}>
      <Show when={!noPicture()}>
        <Show when={fromImage() && props.source} fallback={<CanvasShapeFrame size={frame()!}>{picture()}</CanvasShapeFrame>}>
          {(source) => <CanvasMediaPicture src={source().src} video={source().video} sourceBox={source().media.box}
            frames={source().media.frames} sourceFps={source().sourceFps} fps={source().media.fps} onError={() => setFailed(true)}>
            {picture()}
          </CanvasMediaPicture>}
        </Show>
      </Show>
    </CanvasEditorPicture>
    <CanvasEditorControls measured={props.measured}>
      <Show when={kind() === 'polygon'}>
        <CanvasEditorLine dimmed={point() === undefined} readOnly={fixed('points')}>
          <CanvasEditorNumber label={message('inNodeShape.x')} value={point()?.x} min={0} max={frame()?.width ?? Infinity} onChange={(x) => place({ x })} />
        </CanvasEditorLine>
        <CanvasEditorLine dimmed={point() === undefined} readOnly={fixed('points')}>
          <CanvasEditorNumber label={message('inNodeShape.y')} value={point()?.y} min={0} max={frame()?.height ?? Infinity} onChange={(y) => place({ y })} />
        </CanvasEditorLine>
      </Show>
      <Show when={frames() > 1}>
        <CanvasFrameRuler frame={frameIndex()} count={frames()} label={message('inNodeShape.frames')}
          onSeek={(at) => { setPlaying(false); setFrameIndex(at) }} />
      </Show>
    </CanvasEditorControls>
  </>
}
