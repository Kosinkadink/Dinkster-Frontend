import type { Json, JsonObject } from '@dinkster/core'
import { CANVAS_EDITOR_INSET, CanvasCropOverlay, CanvasEditorControls, CanvasEditorLine, CanvasEditorNumber, CanvasEditorPicture, CanvasFrameRuler, CanvasMediaPicture,
  CanvasMediaPlayback, CanvasShapeFrame, CanvasShapePath, CanvasShapePoints, CanvasShapeTint, fitCanvasEditorBox, type CanvasCropBox, type CanvasShape, type CanvasShapePoint } from '@dinkster/ui'
import { curveInterpolator, isCurveValue, type CurveValue } from '@dinkster/widgets'
import { Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, untrack, type JSX } from 'solid-js'
import type { MediaSpaceProps } from './InNodeMediaSpaces.js'
import { useAppMessage } from './locale.js'

const number = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const record = (value: Json | undefined) => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
/** Frames a second the picture plays a mask's frames at; the node counts frames, not seconds. */
const PLAY_RATE = 24

/** A position on one frame; a point not visible on it has no position there. */
type FramePoint = CanvasShapePoint & { readonly visible: boolean }

/**
 * A Points value's frames, scaled from the frame it was placed on to `frame`
 * as the node scales it; "x,y;x,y" text is one frame already at that size.
 */
export function readShapePoints(value: Json | undefined, frame?: { width: number; height: number }): readonly (readonly FramePoint[])[] | undefined {
  if (typeof value === 'string') {
    const points = value.split(';').map((pair) => pair.split(',').map((part) => Number(part.trim())))
    return points.every((pair) => pair.length === 2 && pair.every(Number.isFinite)) ? [points.map(([x, y]) => ({ x: x!, y: y!, visible: true }))] : undefined
  }
  const points = record(value), frames = points?.['frames']
  const width = number(points?.['width']), height = number(points?.['height'])
  if (!Array.isArray(frames) || !frames.length || !width || !height) return undefined
  const sx = frame ? frame.width / width : 1, sy = frame ? frame.height / height : 1
  const read = frames.map((items) => Array.isArray(items) ? items.map((item) => {
    const point = record(item), x = number(point?.['x']), y = number(point?.['y'])
    return x === undefined || y === undefined ? undefined : { x: x * sx, y: y * sy, visible: point!['visible'] !== false }
  }) : undefined)
  return read.every((items) => items?.every((point) => point !== undefined)) ? read as FramePoint[][] : undefined
}

/** One frame of points as a Points value placed on `frame`. */
function writeShapePoints(points: readonly CanvasShapePoint[], frame: { width: number; height: number }): Json {
  return { width: frame.width, height: frame.height, frames: [points.map((point) => ({ x: point.x, y: point.y, visible: true }))] }
}

/**
 * Where a shape following points sits on each frame, as the node places it:
 * each frame's first visible point, or, for a single frame, each of its
 * points in turn. A frame with none has no shape.
 */
export function shapePath(frames: readonly (readonly FramePoint[])[]): readonly (CanvasShapePoint | undefined)[] {
  const at = (point: FramePoint | undefined) => point?.visible ? { x: point.x, y: point.y } : undefined
  if (frames.length === 1) return frames[0]!.length ? frames[0]!.map(at) : [undefined]
  return frames.map((items) => at(items.find((point) => point.visible)))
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
  /** Points alone, as dots placed in order, rather than a mask's shape. */
  readonly points?: boolean | undefined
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
  const kind = createMemo(() => props.points ? 'points' : props.choice('shape') ?? 'solid')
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
  // Over time: the frame the picture shows.
  const [frameIndex, setFrameIndex] = createSignal(0)
  const src = createMemo(() => props.source?.src)
  createEffect(on([kind, src], () => { setPicked(undefined); setDraftPoints(undefined); setDraftBox(undefined); setFailed(false) }, { defer: true }))

  // Field reads rerun on any store change; equal values keep the picture from redrawing.
  const same = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)
  // A wired part comes from another node: the picture shows it once it is known and never edits it.
  const wired = (part: string) => props.wireColor?.(part) !== undefined
  const pointFrames = createMemo(() => readShapePoints(props.field('points'), frame()), undefined, { equals: same })
  const path = createMemo(() => {
    const frames = kind() === 'rectangle' || kind() === 'ellipse' ? readShapePoints(props.field('position'), frame()) : undefined
    return frames && shapePath(frames)
  }, undefined, { equals: same })
  const levels = createMemo(() => {
    // Levels are a pin: with nothing wired the node sets no level.
    if (props.choice('level') !== 'values' || !wired('values')) return undefined
    const values = props.field('values')
    const list = Array.isArray(values) ? values.map(number) : [number(values)]
    return list.length && list.every((value) => value !== undefined) ? { list: list as number[], each: Array.isArray(values) } : undefined
  }, undefined, { equals: same })
  // As the node counts them: wired points, positions or a list of levels set the frames.
  const fromWires = () => (kind() === 'polygon' && wired('points')) || ((kind() === 'rectangle' || kind() === 'ellipse') && wired('position'))
    || (props.choice('level') === 'values' && wired('values') && levels()?.each !== false)
  const typedPoints = () => {
    const frames = pointFrames()
    return frames && frames[0]!.map(({ x, y }) => ({ x, y }))
  }
  const line = (): readonly CanvasShapePoint[] | undefined => {
    const [sx, sy, ex, ey] = ['start_x', 'start_y', 'end_x', 'end_y'].map((part) => number(props.field(part)))
    return sx === undefined || sy === undefined || ex === undefined || ey === undefined ? undefined : [{ x: sx, y: sy }, { x: ex, y: ey }]
  }
  // A wired polygon shows the frame's own points; typed points are one frame.
  const shownPoints = () => {
    const frames = pointFrames()
    if (!frames) return undefined
    const current = frames[Math.min(frameIndex(), frames.length - 1)]!
    return (wired('points') ? current.filter((point) => point.visible) : current).map(({ x, y }) => ({ x, y }))
  }
  const points = createMemo(() => draftPoints() ?? (kind() === 'gradient' ? line() : shownPoints()) ?? [], undefined, { equals: same })
  const box = () => {
    const [x, y, width, height] = ['x', 'y', 'shape_width', 'shape_height'].map((part) => number(props.field(part)))
    if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
    // The node puts a centred shape's left edge at x less half its width, rounded down.
    return { x: centered() ? x - Math.floor(width / 2) : x, y: centered() ? y - Math.floor(height / 2) : y, width, height }
  }
  const editorBox = () => {
    const current = box(), size = frame()
    return current && size ? fitCanvasEditorBox(current, size) : undefined
  }
  const shape = createMemo((): CanvasShape | undefined => {
    const size = frame()
    if (!size) return undefined
    const moved = draftBox()
    if ((kind() === 'rectangle' || kind() === 'ellipse') && wired('position')) {
      const at = path()?.[frameIndex() % (path()?.length ?? 1)], current = box()
      if (!at || !current) return undefined
      const left = centered() ? Math.round(at.x) - Math.floor(current.width / 2) : Math.round(at.x)
      const top = centered() ? Math.round(at.y) - Math.floor(current.height / 2) : Math.round(at.y)
      return { kind: kind() as 'rectangle' | 'ellipse', x: left, y: top, width: current.width, height: current.height }
    }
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

  // The number of frames, and the node's growth and level at the frame shown.
  const frames = () => {
    if (props.points) return 1
    if (!fromWires()) return Math.max(1, Math.round(number(props.field('frames')) ?? 1))
    // Wired values not yet known show one frame.
    const counts = [kind() === 'polygon' && wired('points') ? pointFrames()?.length : undefined,
      wired('position') ? path()?.length : undefined, levels()?.each ? levels()!.list.length : undefined]
    return Math.max(1, ...counts.filter((count): count is number => count !== undefined))
  }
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
    const values = levels()
    if (props.choice('level') === 'values') return values ? values.list[values.each ? frameIndex() % values.list.length : 0]! : 1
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
    if (size) props.commit({ points: writeShapePoints(next, size) })
  }
  const point = () => { const index = picked(); return index === undefined ? undefined : points()[index] }
  const place = (change: Partial<CanvasShapePoint>) => {
    const index = picked()
    if (index === undefined || !points()[index]) return
    commitPoints(points().map((item, at) => at === index ? { ...item, ...change } : item))
  }

  const editor = (): JSX.Element => <Show when={frame()}>{(size) => <Switch>
    <Match when={kind() === 'points'}>
      <CanvasShapePoints frame={size()} points={points()} look="points" color={props.color} selected={picked()}
        disabled={fixed('points') || typedPoints() === undefined} label={message('inNodeShape.points')} removeLabel={message('inNodeShape.removePoint')}
        onSelect={setPicked} onMove={setDraftPoints}
        onEnd={(cancelled) => { const moved = draftPoints(); setDraftPoints(undefined); if (moved && !cancelled) commitPoints(moved) }}
        onAdd={(index, added) => { setPicked(index); commitPoints([...points().slice(0, index), added, ...points().slice(index)]) }}
        onRemove={(index) => { setPicked(undefined); commitPoints(points().filter((_, at) => at !== index)) }} />
    </Match>
    <Match when={kind() === 'polygon' && !wired('points')}>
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
    <Match when={(kind() === 'rectangle' || kind() === 'ellipse') && wired('position')}>
      <Show when={path()}>{(dots) => <CanvasShapePath frame={size()} points={dots()} current={frameIndex() % dots().length} />}</Show>
    </Match>
    <Match when={(kind() === 'rectangle' || kind() === 'ellipse') && editorBox()}>{(at) => <CanvasCropOverlay label={message('shapeWidget.open')} square={size()} shade={false}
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
        <Show when={fromImage() && props.source} fallback={<CanvasShapeFrame size={frame()!} inset={CANVAS_EDITOR_INSET}>{picture()}</CanvasShapeFrame>}>
          {(source) => <CanvasMediaPicture src={source().src} video={source().video} sourceBox={source().media.box} inset={CANVAS_EDITOR_INSET}
            frames={source().media.frames} sourceFps={source().sourceFps} fps={source().media.fps} onError={() => setFailed(true)}>
            {picture()}
          </CanvasMediaPicture>}
        </Show>
      </Show>
    </CanvasEditorPicture>
    <CanvasEditorControls measured={props.measured}>
      <Show when={(kind() === 'polygon' && !wired('points')) || kind() === 'points'}>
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
