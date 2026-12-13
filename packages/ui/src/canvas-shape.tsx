import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js'
import { fitCanvasEditorBox } from './canvas-media.js'
import { ProductContextMenu } from './menu.js'

/** A position in a frame, in the frame's pixels. */
export interface CanvasShapePoint { readonly x: number; readonly y: number }
export interface CanvasShapeSize { readonly width: number; readonly height: number }

/** What a mask shape covers, in the frame's pixels. */
export type CanvasShape =
  | { readonly kind: 'solid'; readonly value: number }
  | { readonly kind: 'polygon'; readonly points: readonly CanvasShapePoint[] }
  | { readonly kind: 'rectangle' | 'ellipse'; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  /** Full at `start`, empty at `end`, held beyond either end. */
  | { readonly kind: 'gradient'; readonly start: CanvasShapePoint; readonly end: CanvasShapePoint }

/** Watches an element's layout size, which the canvas zoom does not change. */
function layoutSize(element: () => Element, fallback: CanvasShapeSize) {
  const [size, setSize] = createSignal(fallback)
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0)
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element())
    onCleanup(() => observer.disconnect())
  })
  return size
}

/** A frame of the given size that fits its parent; the picture and the shape sit in it. */
export function CanvasShapeFrame(props: { size: CanvasShapeSize; inset?: number; children?: JSX.Element }) {
  let frame!: HTMLDivElement
  const resize = () => {
    const parent = frame.parentElement
    if (!parent) return
    const ratio = props.size.width / props.size.height, inset = props.inset ?? 0
    const width = Math.max(0, Math.min(parent.clientWidth - 2 * inset, (parent.clientHeight - 2 * inset) * ratio))
    frame.style.width = `${width}px`
    frame.style.height = `${width / ratio}px`
    frame.style.top = `${inset}px`
    frame.style.bottom = `${inset}px`
  }
  onMount(() => {
    const observer = new ResizeObserver(resize)
    if (frame.parentElement) observer.observe(frame.parentElement)
    onCleanup(() => observer.disconnect())
  })
  createEffect(resize)
  return <div ref={frame} class="dinkster-media-picture dinkster-shape-frame">{props.children}</div>
}

/** Points on the edge of a diamond of the given radius: the reach of growing a mask by that many pixels. */
function diamond(radius: number, scale: number): readonly CanvasShapePoint[] {
  const steps = Math.max(1, Math.min(64, Math.ceil(radius * scale)))
  return Array.from({ length: steps * 4 }, (_, index) => {
    const side = Math.floor(index / steps), along = (index % steps) / steps * radius
    const corners = [[radius - along, along], [-along, radius - along], [-radius + along, -along], [along, -radius + along]] as const
    const [x, y] = corners[side]!
    return { x, y }
  })
}

function shapePath(shape: CanvasShape, at: CanvasShapePoint): Path2D | undefined {
  const path = new Path2D()
  if (shape.kind === 'polygon') {
    if (shape.points.length < 3) return undefined
    shape.points.forEach((point, index) => index === 0 ? path.moveTo(point.x + at.x, point.y + at.y) : path.lineTo(point.x + at.x, point.y + at.y))
    path.closePath()
  } else if (shape.kind === 'rectangle') path.rect(shape.x + at.x, shape.y + at.y, shape.width, shape.height)
  else if (shape.kind === 'ellipse') path.ellipse(shape.x + shape.width / 2 + at.x, shape.y + shape.height / 2 + at.y, shape.width / 2, shape.height / 2, 0, 0, Math.PI * 2)
  else return undefined
  return path
}

/**
 * The mask a shape gives, tinted in `color`: grown or shrunk by `grow` pixels
 * as the node grows a mask (a step of one pixel across or along per pixel),
 * and its strength multiplied by `level`.
 */
export function CanvasShapeTint(props: { frame: CanvasShapeSize; shape: CanvasShape; grow?: number; level?: number; color: string }) {
  let canvas!: HTMLCanvasElement
  const size = layoutSize(() => canvas, { width: 1, height: 1 })
  createEffect(() => {
    const { width, height } = size(), frame = props.frame, shape = props.shape, grow = props.grow ?? 0, level = props.level ?? 1
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.max(1, Math.round(width * ratio)); canvas.height = Math.max(1, Math.round(height * ratio))
    const context = canvas.getContext('2d')
    if (!context) return
    const scale = canvas.width / frame.width
    const cover = document.createElement('canvas')
    cover.width = canvas.width; cover.height = canvas.height
    const mask = cover.getContext('2d')!
    mask.setTransform(scale, 0, 0, canvas.height / frame.height, 0, 0)
    if (shape.kind === 'solid') {
      mask.globalAlpha = Math.max(0, Math.min(1, shape.value))
      mask.fillRect(0, 0, frame.width, frame.height)
    } else if (shape.kind === 'gradient') {
      const dx = shape.end.x - shape.start.x, dy = shape.end.y - shape.start.y, length = Math.hypot(dx, dy)
      // Growing a ramp moves it towards its empty end by the reach of the grow along its direction.
      const shift = length > 0 ? grow * Math.max(Math.abs(dx), Math.abs(dy)) / length / length : 0
      const ramp = length > 0 ? mask.createLinearGradient(shape.start.x + dx * shift, shape.start.y + dy * shift, shape.end.x + dx * shift, shape.end.y + dy * shift) : undefined
      ramp?.addColorStop(0, props.color); ramp?.addColorStop(1, 'transparent')
      if (ramp) { mask.fillStyle = ramp; mask.fillRect(0, 0, frame.width, frame.height) }
    } else {
      const base = shapePath(shape, { x: 0, y: 0 })
      if (base) {
        mask.fill(base)
        const reach = grow === 0 ? [] : diamond(Math.abs(grow), scale)
        if (grow > 0) for (const at of reach) mask.fill(shapePath(shape, at)!)
        else if (grow < 0) {
          // Shrinking keeps only what no step out of the shape reaches.
          mask.globalCompositeOperation = 'destination-out'
          for (const at of reach) {
            const outside = new Path2D()
            outside.rect(-Math.abs(grow) - 1, -Math.abs(grow) - 1, frame.width + 2 * Math.abs(grow) + 2, frame.height + 2 * Math.abs(grow) + 2)
            outside.addPath(shapePath(shape, at)!)
            mask.fill(outside, 'evenodd')
          }
        }
      }
    }
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.globalAlpha = Math.max(0, Math.min(1, level))
    context.drawImage(cover, 0, 0)
    context.globalAlpha = 1
    context.globalCompositeOperation = 'source-in'
    context.fillStyle = props.color
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.globalCompositeOperation = 'source-over'
  })
  return <canvas ref={canvas} class="dinkster-shape-tint" aria-hidden="true" />
}

/** How near a point or an edge, in on-screen pixels, the pointer must be to take it. */
const REACH = 8

/**
 * Points drawn as round handles over a frame. A polygon is closed and a
 * path of points is open: pointing at an edge shows where a click puts a
 * point between its neighbours, and a click on empty space adds one after
 * the last. A line has two ends and nothing else: the first is full and
 * round, the second hollow.
 *
 * Pressing a handle picks it and dragging moves it; `onMove` gives the moved
 * points and `onEnd` follows when the drag ends. Delete or Backspace, or the
 * handle's menu, removes the picked point.
 */
export function CanvasShapePoints(props: {
  frame: CanvasShapeSize
  points: readonly CanvasShapePoint[]
  look: 'polygon' | 'points' | 'line'
  color: string
  selected?: number | undefined
  disabled?: boolean | undefined
  label: string
  removeLabel: string
  onSelect?: (index: number | undefined) => void
  onMove: (points: readonly CanvasShapePoint[]) => void
  onEnd: (cancelled: boolean) => void
  onAdd?: (index: number, point: CanvasShapePoint) => void
  onRemove?: (index: number) => void
}) {
  let svg!: SVGSVGElement
  const size = layoutSize(() => svg, { width: 1000, height: 1000 })
  const sx = () => size().width / props.frame.width, sy = () => size().height / props.frame.height
  const [hover, setHover] = createSignal<{ index: number; point: CanvasShapePoint }>()
  const points = createMemo(() => {
    if (props.disabled || !props.points.length) return props.points
    const x = Math.min(...props.points.map((point) => point.x)), y = Math.min(...props.points.map((point) => point.y))
    const right = Math.max(...props.points.map((point) => point.x)), bottom = Math.max(...props.points.map((point) => point.y))
    if (x >= 0 && y >= 0 && right <= props.frame.width && bottom <= props.frame.height) return props.points
    const width = Math.max(1, right - x), height = Math.max(1, bottom - y)
    const box = fitCanvasEditorBox({ x, y, width, height }, props.frame)
    return props.points.map((point) => ({ x: box.x + (point.x - x) * box.width / width, y: box.y + (point.y - y) * box.height / height }))
  })
  let drag: { id: number; index: number; moved: boolean } | undefined
  const local = (event: MouseEvent) => {
    const rect = svg.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / rect.width * props.frame.width, y: (event.clientY - rect.top) / rect.height * props.frame.height,
      // Frame pixels per on-screen pixel, so the reach is the same at every zoom.
      per: props.frame.width / (rect.width || 1) }
  }
  const pointAt = (at: ReturnType<typeof local>) => {
    let nearest: number | undefined, distance = REACH * at.per
    points().forEach((point, index) => {
      const away = Math.hypot(point.x - at.x, point.y - at.y)
      if (away <= distance) { nearest = index; distance = away }
    })
    return nearest
  }
  const edgeAt = (at: ReturnType<typeof local>) => {
    if (props.look === 'line' || points().length < 2) return undefined
    let found: { index: number; point: CanvasShapePoint } | undefined, distance = REACH * at.per
    points().forEach((a, index) => {
      // A path of points does not close: its last point has no edge after it.
      if (props.look === 'points' && index === points().length - 1) return
      const b = points()[(index + 1) % points().length]!
      const dx = b.x - a.x, dy = b.y - a.y, span = dx * dx + dy * dy
      if (span === 0) return
      const along = Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / span))
      const point = { x: a.x + dx * along, y: a.y + dy * along }
      const away = Math.hypot(point.x - at.x, point.y - at.y)
      if (away <= distance) { found = { index: index + 1, point }; distance = away }
    })
    return found
  }
  const whole = (point: CanvasShapePoint) => ({
    x: Math.round(Math.max(0, Math.min(props.frame.width, point.x))), y: Math.round(Math.max(0, Math.min(props.frame.height, point.y))) })
  const press = (event: PointerEvent) => {
    if (props.disabled || event.button !== 0) return
    event.preventDefault()
    svg.focus({ preventScroll: true })
    const at = local(event), index = pointAt(at)
    if (index !== undefined) {
      props.onSelect?.(index)
      drag = { id: event.pointerId, index, moved: false }
      svg.setPointerCapture(event.pointerId)
      return
    }
    if (props.look === 'line' || !props.onAdd) return
    const edge = edgeAt(at)
    setHover(undefined)
    props.onAdd(edge?.index ?? props.points.length, whole(edge?.point ?? at))
  }
  const track = (event: PointerEvent) => {
    if (props.disabled) return
    const at = local(event)
    if (drag && drag.id === event.pointerId) {
      drag.moved = true
      const index = drag.index
      props.onMove(points().map((point, at2) => at2 === index ? whole(at) : point))
      return
    }
    setHover(pointAt(at) === undefined ? edgeAt(at) : undefined)
  }
  const release = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    const moved = drag.moved
    drag = undefined
    if (moved) props.onEnd(event.type !== 'pointerup')
  }
  const remove = () => {
    const index = props.selected
    if (index !== undefined && props.onRemove) props.onRemove(index)
  }
  const polygon = () => points().map((point) => `${point.x * sx()},${point.y * sy()}`).join(' ')
  return <ProductContextMenu label={props.label} items={props.onRemove && props.selected !== undefined
    ? [{ label: props.removeLabel, intent: 'remove', onSelect: remove }] : []}>
    <svg ref={svg} class="dinkster-shape-points" viewBox={`0 0 ${size().width} ${size().height}`}
      role="application" aria-label={props.label} tabindex={props.disabled ? undefined : 0}
      data-disabled={props.disabled ? 'true' : undefined} data-look={props.look}
      onPointerDown={press} onPointerMove={track} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      onPointerLeave={() => setHover(undefined)}
      onContextMenu={(event) => {
        // Only a handle has a menu: right-clicking one picks it first.
        const index = props.disabled ? undefined : pointAt(local(event))
        if (index === undefined) { event.preventDefault(); event.stopPropagation(); return }
        props.onSelect?.(index)
        svg.focus({ preventScroll: true })
      }}
      on:keydown={(event) => {
        if (props.disabled || (event.key !== 'Delete' && event.key !== 'Backspace') || props.selected === undefined || !props.onRemove) return
        // The key is the picture's: the canvas behind it must not also delete the node.
        event.preventDefault()
        event.stopPropagation()
        remove()
      }}>
      <Switch>
        <Match when={props.look === 'polygon'}><polygon class="dinkster-shape-outline" points={polygon()} stroke={props.color} /></Match>
        <Match when={props.look === 'points'}><polyline class="dinkster-shape-outline" points={polygon()} stroke={props.color} /></Match>
        <Match when={points().length === 2}>
          <line class="dinkster-shape-line" x1={points()[0]!.x * sx()} y1={points()[0]!.y * sy()} x2={points()[1]!.x * sx()} y2={points()[1]!.y * sy()} />
        </Match>
      </Switch>
      <For each={points()}>{(point, index) => <circle class="dinkster-shape-handle" data-own-menu={props.onRemove ? '' : undefined}
        data-selected={index() === props.selected ? 'true' : undefined}
        data-hollow={props.look === 'line' && index() === 1 ? 'true' : undefined}
        cx={point.x * sx()} cy={point.y * sy()} r={index() === props.selected ? 6 : 5} />}</For>
      <Show when={!props.disabled && hover()}>{(at) => <g class="dinkster-shape-insert">
        <circle cx={at().point.x * sx()} cy={at().point.y * sy()} r="6" />
        <path d={`M${at().point.x * sx() - 3} ${at().point.y * sy()}h6M${at().point.x * sx()} ${at().point.y * sy() - 3}v6`} />
      </g>}</Show>
    </svg>
  </ProductContextMenu>
}

/** Where a shape goes on each frame, as faint dots; the dot of the frame shown is full. */
export function CanvasShapePath(props: { frame: CanvasShapeSize; points: readonly (CanvasShapePoint | undefined)[]; current?: number | undefined }) {
  let svg!: SVGSVGElement
  const size = layoutSize(() => svg, { width: 1000, height: 1000 })
  const sx = () => size().width / props.frame.width, sy = () => size().height / props.frame.height
  return <svg ref={svg} class="dinkster-shape-path" viewBox={`0 0 ${size().width} ${size().height}`} aria-hidden="true">
    <For each={props.points}>{(point, index) => <Show when={point}>{(at) =>
      <circle cx={at().x * sx()} cy={at().y * sy()} r={index() === props.current ? 3 : 2} data-current={index() === props.current ? 'true' : undefined} />}</Show>}</For>
  </svg>
}

/** A line to scrub the frames of a clip, from the first frame to the last. */
export function CanvasFrameRuler(props: { frame: number; count: number; label: string; disabled?: boolean; onSeek: (frame: number) => void }) {
  let knob!: HTMLSpanElement, played!: HTMLSpanElement
  createEffect(() => {
    const at = `${props.count > 1 ? props.frame / (props.count - 1) * 100 : 0}%`
    // The played part runs from the first frame to the dot, as Trim's kept part does.
    knob.style.left = at; played.style.left = '0'; played.style.width = at
  })
  let seeking: number | undefined
  const seekAt = (event: PointerEvent) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    props.onSeek(Math.max(0, Math.min(props.count - 1, Math.round((event.clientX - rect.left) / rect.width * (props.count - 1)))))
  }
  return <div class="dinkster-trim-ruler dinkster-frame-ruler" role="slider" tabindex={props.disabled ? -1 : 0} aria-label={props.label}
    aria-valuemin={0} aria-valuemax={props.count - 1} aria-valuenow={props.frame} aria-disabled={props.disabled}
    onPointerDown={(event) => {
      if (props.disabled || event.button !== 0) return
      event.preventDefault(); seeking = event.pointerId; event.currentTarget.setPointerCapture(event.pointerId); seekAt(event)
    }} onPointerMove={(event) => { if (seeking === event.pointerId) seekAt(event) }}
    onPointerUp={() => { seeking = undefined }} onPointerCancel={() => { seeking = undefined }}
    onKeyDown={(event) => {
      if (props.disabled || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      props.onSeek(Math.max(0, Math.min(props.count - 1, props.frame + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1))))
    }}>
    <span class="dinkster-trim-ruler-in" ref={played} />
    <span class="dinkster-trim-knob" ref={knob} />
  </div>
}
