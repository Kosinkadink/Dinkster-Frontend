import { For, Show, batch, createEffect, createSignal, onCleanup, onMount, type JSX } from 'solid-js'
import { containRect, wheelPanDelta, type WheelNavigationMode } from '@dinkster/canvas'
import { ProductIconButton } from './controls.js'
import { ProductMenu } from './menu.js'
import { formatMediaClock, formatMediaTimestamp } from './media-clock.js'
import { clamp, createRulerViewport } from './ruler-viewport.js'
import Search from 'lucide-solid/icons/search'
import { ProductImage } from './image.js'
import { formatProductString, useProductStrings } from './strings.js'
import Play from 'lucide-solid/icons/play'
import Pause from 'lucide-solid/icons/pause'

/** Capture a primary-pointer seek until release, with the caller owning its units. */
export function createRulerPointer(enabled: () => boolean, seekAt: (event: PointerEvent) => void, finish?: () => void) {
  let seeking: number | undefined
  return {
    reset: () => { seeking = undefined },
    onPointerDown: (event: PointerEvent & { currentTarget: Element }) => {
      if (!enabled() || event.button !== 0) return
      event.preventDefault(); seeking = event.pointerId; event.currentTarget.setPointerCapture(event.pointerId); seekAt(event)
    },
    onPointerMove: (event: PointerEvent) => { if (seeking === event.pointerId) seekAt(event) },
    onPointerUp: () => { if (seeking !== undefined) finish?.(); seeking = undefined },
    onPointerCancel: () => { if (seeking !== undefined) finish?.(); seeking = undefined },
  }
}

/** Transport stays on the picture rather than taking a row away from the timeline. */
export function CanvasMediaPlayback(props: {
  playing: boolean; disabled?: boolean; label: string; time: string; onClick: () => void
}) {
  return <><ProductIconButton data-media-playback="" icon={props.playing ? Pause : Play}
    label={props.label} disabled={props.disabled} onClick={props.onClick} />
    <span class="dinkster-media-clock">{props.time}</span></>
}

export function CanvasMediaSummary(props: { incoming: string; kept: string; compact?: string | undefined; stacked?: boolean }) {
  return <div class="dinkster-media-summary" data-stacked={props.stacked ? 'true' : undefined}>
    <span>{props.incoming}</span>
    <Show when={props.kept}><span>
      <Show when={props.compact} fallback={props.kept}>{short => <>
        <span data-summary-detail="">{props.kept}</span>
        <span data-summary-compact="" aria-hidden="true">{short()}</span>
      </>}</Show>
    </span></Show>
  </div>
}

export interface CanvasCropBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** Fit the editor's drawn box without changing the caller's stored numbers. */
export function fitCanvasEditorBox(box: CanvasCropBox, frame: { readonly width: number; readonly height: number }): CanvasCropBox {
  const width = Math.max(1, Math.min(frame.width, box.width)), height = Math.max(1, Math.min(frame.height, box.height))
  return { x: Math.max(0, Math.min(frame.width - width, box.x)), y: Math.max(0, Math.min(frame.height - height, box.y)), width, height }
}

/** A crop in fractions of the picture. Edges and corners resize; the inside moves. */
export function CanvasCropOverlay(props: {
  box: CanvasCropBox
  disabled?: boolean
  label: string
  controls?: Record<'n' | 's' | 'e' | 'w' | 'x' | 'y', string | undefined> & {
    stepX: number; stepY: number; label: (edge: string) => string
  }
  refuse?: ((hint: string) => void) | undefined
  /** Without the shade, what lies outside the box is not dimmed. */
  shade?: boolean
  /** The picture's size in pixels: with it, Shift keeps the box square. */
  square?: { readonly width: number; readonly height: number } | undefined
  /** Resizing a square stops at the frame without changing its aspect ratio. */
  bounded?: boolean
  onMove: (box: CanvasCropBox, original: CanvasCropBox) => void
  onEnd: (cancelled: boolean) => void
}) {
  let svg!: SVGSVGElement
  let drag: { id: number; edge: string; x: number; y: number; box: CanvasCropBox; warned?: boolean } | undefined
  const axes = (edge: string) => {
    const x = edge === 'move' ? 'x' : edge.includes('w') ? 'w' : edge.includes('e') ? 'e' : undefined
    const y = edge === 'move' ? 'y' : edge.includes('n') ? 'n' : edge.includes('s') ? 's' : undefined
    const horizontal = x && props.controls?.[x], vertical = y && props.controls?.[y]
    const freeX = x && !horizontal, freeY = y && !vertical
    const lock = !horizontal && !vertical ? undefined : freeX ? 'y' : freeY ? 'x' : 'both'
    return { horizontal, vertical, freeX, freeY, lock }
  }
  const point = (event: PointerEvent) => {
    const rect = svg.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }
  }
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || props.disabled) return
    const at = point(event)
    change(drag, at.x - drag.x, at.y - drag.y, event.shiftKey)
  }
  const change = (drag: { edge: string; box: CanvasCropBox; warned?: boolean }, dx: number, dy: number, shift: boolean) => {
    const box = drag.box
    const { horizontal, vertical, freeX, freeY } = axes(drag.edge)
    const hint = (dx && horizontal) || (dy && vertical)
    if (hint && !drag.warned) { props.refuse?.(hint); drag.warned = true }
    if (!freeX) dx = 0
    if (!freeY) dy = 0
    if (!dx && !dy) {
      if (props.controls) props.onMove(box, box)
      return
    }
    if (drag.edge === 'move') {
      props.onMove({ ...box, x: Math.max(0, Math.min(1 - box.width, box.x + dx)), y: Math.max(0, Math.min(1 - box.height, box.y + dy)) }, box)
      return
    }
    let left = box.x, top = box.y, right = left + box.width, bottom = top + box.height
    if (drag.edge.includes('w')) left = Math.max(0, Math.min(right - 0.001, left + dx))
    if (drag.edge.includes('e')) right = Math.min(1, Math.max(left + 0.001, right + dx))
    if (drag.edge.includes('n')) top = Math.max(0, Math.min(bottom - 0.001, top + dy))
    if (drag.edge.includes('s')) bottom = Math.min(1, Math.max(top + 0.001, bottom + dy))
    const square = props.square
    if (square && shift) {
      // Shift keeps the box as wide as it is tall in the picture's pixels; the side held still stays put.
      let across = drag.edge.length === 2 ? Math.max((right - left) * square.width, (bottom - top) * square.height)
        : drag.edge === 'e' || drag.edge === 'w' ? (right - left) * square.width : (bottom - top) * square.height
      if (props.bounded) {
        const availableWidth = drag.edge.includes('w') ? right : drag.edge.includes('e') ? 1 - left : 2 * Math.min((left + right) / 2, 1 - (left + right) / 2)
        const availableHeight = drag.edge.includes('n') ? bottom : drag.edge.includes('s') ? 1 - top : 2 * Math.min((top + bottom) / 2, 1 - (top + bottom) / 2)
        across = Math.min(across, availableWidth * square.width, availableHeight * square.height)
      }
      const wide = across / square.width, tall = across / square.height
      if (drag.edge.includes('w')) left = right - wide
      else if (drag.edge.includes('e')) right = left + wide
      else { const middle = (left + right) / 2; left = middle - wide / 2; right = middle + wide / 2 }
      if (drag.edge.includes('n')) top = bottom - tall
      else if (drag.edge.includes('s')) bottom = top + tall
      else { const middle = (top + bottom) / 2; top = middle - tall / 2; bottom = middle + tall / 2 }
    }
    props.onMove({ x: left, y: top, width: right - left, height: bottom - top }, box)
  }
  const end = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    drag = undefined
    props.onEnd(event.type !== 'pointerup')
  }
  // Use layout pixels so pictures with different aspect ratios keep the same grip shapes.
  const [size, setSize] = createSignal({ width: 1000, height: 1000 })
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(svg)
    onCleanup(() => observer.disconnect())
  })
  const x = () => props.box.x * size().width, y = () => props.box.y * size().height
  const width = () => props.box.width * size().width, height = () => props.box.height * size().height
  return <svg ref={svg} viewBox={`0 0 ${size().width} ${size().height}`} preserveAspectRatio="none" class="dinkster-crop-overlay"
    role={props.controls ? 'group' : 'img'} aria-label={props.label} data-disabled={props.disabled ? 'true' : undefined}
    onKeyDown={event => {
      const edge = (event.target as Element).getAttribute('data-edge')
      if (!props.controls || !edge || props.disabled || drag) return
      const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      if (!dx && !dy) return
      event.preventDefault(); event.stopPropagation()
      const step = event.shiftKey ? 10 : 1
      change({ edge, box: props.box }, dx * props.controls.stepX * step, dy * props.controls.stepY * step, false)
      props.onEnd(false)
    }}
    onPointerDown={(event) => {
      if (props.disabled || event.button !== 0 || drag) return
      const edge = (event.target as Element).getAttribute('data-edge')
      if (!edge) return
      event.preventDefault()
      const { horizontal, vertical, lock } = axes(edge)
      if (lock === 'both') { props.refuse?.((horizontal ?? vertical)!); return }
      const at = point(event)
      drag = { id: event.pointerId, edge, ...at, box: { ...props.box } }
      svg.setPointerCapture(event.pointerId)
    }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
    <path class="dinkster-crop-shade" data-hidden={props.shade === false ? 'true' : undefined} fill-rule="evenodd" d={`M0 0H${size().width}V${size().height}H0Z M${x()} ${y()}h${width()}v${height()}h${-width()}Z`} />
    <For each={['move', 'n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se']}>{(edge) => {
      const body = edge === 'move'
      const state = () => axes(edge)
      const cx = () => x() + (edge.includes('w') ? 0 : edge.includes('e') ? width() : width() / 2)
      const cy = () => y() + (edge.includes('n') ? 0 : edge.includes('s') ? height() : height() / 2)
      const w = () => state().lock === 'y' ? 13 : state().lock ? 8 : 5
      const h = () => state().lock === 'x' ? 13 : state().lock ? 8 : 5
      return <rect class={body ? 'dinkster-crop-box' : 'dinkster-crop-handle'} data-edge={edge} data-lock={state().lock}
        role={props.controls ? 'button' : undefined} tabindex={props.controls && !props.disabled ? 0 : undefined}
        aria-label={props.controls?.label(edge)} aria-description={state().horizontal ?? state().vertical}
        aria-disabled={props.controls ? props.disabled || state().lock === 'both' : undefined}
        x={body ? x() : cx() - w()/2} y={body ? y() : cy() - h()/2} width={body ? width() : w()} height={body ? height() : h()} />
    }}</For>
  </svg>
}

/** Clear space for the handles and the picture's resize bar, in layout px. */
export const CANVAS_EDITOR_INSET = 12

/** Fractions of the incoming clip, independent of the editor's chosen unit. */
export type CanvasThumbnailWindow = { start: number; span: number }

/** The viewport never writes to the selection or the transport. */
export function CanvasTrimStrip(props: {
  start: number; end: number; total: number; disabled?: boolean; label: string
  source?: string | undefined
  navigation?: WheelNavigationMode | false | undefined
  minimumSpan?: number
  secondSpan?: number
  playhead?: number | undefined
  displayPlayhead?: number | undefined
  thumbnails?: readonly string[] | undefined
  waveform?: { content: JSX.Element; fullLabel: string }
  onWindow?: (window: CanvasThumbnailWindow) => void
  startFixed?: boolean; endFixed?: boolean
  followEnd?: boolean
  startHint?: string | undefined; endHint?: string | undefined
  refuse?: ((hint: string) => void) | undefined
  startColor?: string | undefined; endColor?: string | undefined
  startKnown?: boolean; endKnown?: boolean
  format: (value: number) => string
  onSeek?: ((value: number) => void) | undefined
  onSeekEnd?: (() => void) | undefined
  onMove: (start: number, end: number, preview: number, handle: 'start' | 'end' | 'move') => void
  onEnd: (cancelled: boolean) => void
}) {
  const strings = useProductStrings()
  let svg!: SVGSVGElement
  const [knob, setKnob] = createSignal<HTMLSpanElement>()
  const [width, setWidth] = createSignal(1000)
  const displayed = () => props.displayPlayhead ?? props.playhead!
  const gap = () => props.minimumSpan ?? 0.001
  // Audio can select zero samples. The drag increment still has to be positive.
  const minimumLength = () => props.waveform ? 0 : gap()
  const { view, at, fraction, zoom, pan } = createRulerViewport(() => props.total, gap, () => props.source)
  createEffect(() => {
    if (props.total > 0) props.onWindow?.({ start: at(0) / props.total, span: view().span / props.total })
  })
  const visible = (value: number) => fraction(value) >= -1e-8 && fraction(value) <= 1 + 1e-8
  const multiplier = (value: number) => `${Number(value.toFixed(2))}\u00d7`
  const thumbnailWidth = () => width() / (props.onWindow ? stripLength : props.thumbnails!.length)
  const clock = (value: number) => {
    const seconds = value / (props.secondSpan ?? 1)
    return view().span < (props.secondSpan ?? 1) * 10 ? formatMediaTimestamp(seconds) : formatMediaClock(seconds, 0)
  }
  const pointer = (x: number) => {
    const rect = svg.getBoundingClientRect()
    return (x - rect.left) / rect.width
  }
  createEffect(() => {
    const element = knob()
    if (element) element.style.left = `${fraction(displayed()) * 100}%`
  })
  onMount(() => {
    // The layout width, not the on-screen one: the canvas zoom must not
    // change how many units a grip spans.
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width || 1000))
    observer.observe(svg)
    onCleanup(() => observer.disconnect())
  })
  let drag: { id: number; handle: string; origin: number; start: number; end: number } | undefined
  let animation = 0
  onCleanup(() => cancelAnimationFrame(animation))
  const snap = (value: number) => Math.round(value / gap()) * gap()
  const locked = (handle: string) => props.disabled || (handle === 'seek' ? !props.onSeek : handle === 'end' ? props.endFixed : props.startFixed)
  const hint = (handle: string) => handle === 'seek' ? undefined : handle === 'end' ? props.endHint : props.startHint
  const blocked = (handle: string) => {
    if (!locked(handle)) return false
    const text = hint(handle)
    if (text) props.refuse?.(text)
    return true
  }
  const change = (handle: string, value: number, from = props.start, to = props.end) => {
    if (handle === 'seek') seek(value)
    else if (handle !== 'end' && props.followEnd) {
      const start = clamp(snap(value), 0, props.total - minimumLength())
      props.onMove(start, props.total, start, 'start')
    }
    else if (handle === 'move' || (handle === 'start' && props.endFixed)) {
      const start = clamp(snap(value), 0, props.total - (to - from))
      props.onMove(start, start + to - from, start, 'move')
    } else if (handle === 'end') {
      const end = clamp(snap(value), from + minimumLength(), props.total)
      props.onMove(from, end, Math.max(from, end - gap()), 'end')
    } else {
      const start = clamp(snap(value), 0, to - minimumLength())
      props.onMove(start, to, start, 'start')
    }
  }
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || props.disabled) return
    cancelAnimationFrame(animation)
    const x = pointer(event.clientX)
    const { handle, start, end, origin } = drag
    if (handle === 'seek') return seek(at(x))
    const edge = handle === 'end' ? end : start
    const update = () => {
      if (!drag || locked(handle)) return
      const value = edge + (at(x) - origin)
      change(handle, value, start, end)
      const offset = handle === 'move' ? x : fraction(value)
      const direction = offset < 0 ? -1 : offset > 1 ? 1 : 0
      if (direction && (direction < 0 ? at(0) > 0 : at(1) < props.total)) {
        animation = requestAnimationFrame(() => { pan(at(direction * 0.015)); update() })
      }
    }
    update()
  }
  const end = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    const handle = drag.handle
    drag = undefined
    cancelAnimationFrame(animation)
    if (handle === 'seek') props.onSeekEnd?.()
    else props.onEnd(event.type !== 'pointerup')
  }
  const position = (value: number) => clamp(fraction(value), 0, 1) * width()
  const seek = (value: number) => props.onSeek?.(clamp(snap(value), props.start, Math.max(props.start, props.end - gap())))
  const seekAt = (event: PointerEvent) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    seek(at((event.clientX - rect.left) / rect.width))
  }
  // A second finger turns a tap into a pinch before the transport seeks.
  let pendingTap: PointerEvent | undefined
  const rulerPointer = createRulerPointer(() => !!props.onSeek && !pinch, event => {
    if (event.type === 'pointerdown' && event.pointerType === 'touch') { pendingTap = event; return }
    pendingTap = undefined
    seekAt(event)
  }, () => {
    if (pendingTap) seek(at(pointer(pendingTap.clientX)))
    pendingTap = undefined
    props.onSeekEnd?.()
  })
  let overviewOffset = 0
  let edge: string | null = null
  const resize = (side: string, value: number) => {
    if (side === 'start') zoom(at(1) - Math.max(0, value), at(1), 1)
    else zoom(Math.min(props.total, value) - at(0), at(0), 0)
  }
  const overview = createRulerPointer(() => !pinch, event => {
    const rect = (event.currentTarget as Element).getBoundingClientRect()
    const value = (event.clientX - rect.left) / rect.width * props.total
    if (event.type === 'pointerdown') {
      edge = (event.target as Element).getAttribute('data-edge')
      overviewOffset = edge || visible(value) ? value - at(edge === 'end' ? 1 : 0) : view().span / 2
      if (edge) return
    }
    if (edge) resize(edge, value - overviewOffset)
    else pan(value - overviewOffset)
  })
  let pinch: { width: number; span: number; anchor: number } | undefined
  const ownsNavigation = () => props.total > 0 && props.navigation !== false
  const pinchZoom = (event: TouchEvent) => {
    const [left, right] = Array.from(event.touches)
    if (!ownsNavigation() || !left || !right) { pinch = undefined; return }
    event.preventDefault(); event.stopPropagation()
    pendingTap = undefined
    rulerPointer.reset()
    overview.reset()
    if (drag) { drag = undefined; cancelAnimationFrame(animation); props.onEnd(true) }
    const offset = clamp(pointer((left.clientX + right.clientX) / 2), 0, 1)
    const distance = Math.max(1, Math.hypot(left.clientX - right.clientX, left.clientY - right.clientY))
    pinch ??= { width: distance, span: view().span, anchor: at(offset) }
    zoom(pinch.span * pinch.width / distance, pinch.anchor, offset)
  }
  return <div class="dinkster-trim-strip" data-own-zoom={ownsNavigation() || undefined}
    on:touchstart={pinchZoom} on:touchmove={pinchZoom} on:touchend={pinchZoom} on:touchcancel={pinchZoom}
    on:wheel={event => {
      if (!ownsNavigation()) return
      event.preventDefault(); event.stopPropagation()
      const rect = svg.getBoundingClientRect()
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      const modified = event.ctrlKey || event.metaKey
      const delta = wheelPanDelta(horizontal ? event.deltaX : event.deltaY, event.deltaMode, rect.width)
      if (!modified && (horizontal || event.shiftKey || props.navigation === 'pan')) {
        pan(at(delta / rect.width))
      } else {
        const offset = clamp((event.clientX - rect.left) / rect.width, 0, 1)
        zoom(view().span * Math.exp(delta * (modified ? 0.01 : 0.004)), at(offset), offset)
      }
    }}>
    <div class="dinkster-trim-ruler" role="slider" tabindex={props.onSeek ? 0 : -1} aria-label={props.label}
      aria-valuemin={props.start} aria-valuemax={props.end} aria-valuenow={props.playhead ?? props.start}
      aria-valuetext={props.format(props.playhead ?? props.start)} aria-disabled={!props.onSeek}
      onPointerDown={rulerPointer.onPointerDown}
      onPointerMove={rulerPointer.onPointerMove}
      onPointerUp={rulerPointer.onPointerUp}
      onPointerCancel={rulerPointer.onPointerCancel}
      onKeyDown={(event) => {
        if (!props.onSeek || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
        event.preventDefault(); seek((props.playhead ?? props.start) + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? props.secondSpan ?? 1 : gap()))
        props.onSeekEnd?.()
      }}>
      <For each={width() >= 420 ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1]}>{tick => <span>{clock(at(tick))}</span>}</For>
      <Show when={props.playhead !== undefined && visible(displayed())}><span class="dinkster-trim-knob" ref={setKnob} /></Show>
    </div>
    <svg ref={svg} viewBox={`0 0 ${width()} 30`} preserveAspectRatio="none" role="group" aria-label={props.label}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        const handle = (event.target as Element).getAttribute('data-handle')
        if (!handle || blocked(handle)) return
        event.preventDefault()
        if (drag || pinch) return
        drag = { id: event.pointerId, handle, origin: at(pointer(event.clientX)), start: props.start, end: props.end }
        svg.setPointerCapture(event.pointerId)
      }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onKeyDown={(event) => {
        const handle = (event.target as Element).getAttribute('data-handle')
        if (!handle || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
        event.preventDefault(); event.stopPropagation()
        if (blocked(handle)) return
        const edge = () => handle === 'end' ? props.end : props.start
        batch(() => {
          change(handle, edge() + (event.key === 'ArrowLeft' ? -1 : 1) * gap() * (event.shiftKey ? 10 : 1))
          if (!visible(edge())) pan(edge() - view().span / 2)
          props.onEnd(false)
        })
      }}>
      <rect class="dinkster-trim-track" width={width()} height="30" />
      <Show when={props.waveform}>{(waveform) =>
        <svg width={width()} height="30" overflow="hidden" pointer-events="none">
          <foreignObject x={fraction(0) * width()} width={props.total / view().span * width()} height="30">
            {waveform().content}
          </foreignObject>
        </svg>}
      </Show>
      <For each={props.thumbnails}>{(src, index) => <image href={src} x={thumbnailWidth() * index()}
        width={thumbnailWidth()} height="30" preserveAspectRatio="xMidYMid meet" />}</For>
      <rect class="dinkster-trim-cut" width={position(props.start)} height="30" />
      <rect class="dinkster-trim-cut" x={position(props.end)} width={Math.max(0, width() - position(props.end))} height="30" />
      <Show when={props.startKnown !== false && props.endKnown !== false}>
        <rect class="dinkster-trim-kept" data-handle="move" tabindex={locked('move') ? -1 : 0} aria-description={props.startHint}
          data-fixed={locked('move')} x={position(props.start)} width={Math.max(0, position(props.end) - position(props.start))} height="30" />
        <path class="dinkster-trim-outline" d={`M${position(props.start)} 1H${position(props.end)} M${position(props.start)} 29H${position(props.end)}`} />
      </Show>
      <Show when={props.playhead !== undefined && visible(displayed())}>
        <line class="dinkster-trim-playhead" x1={position(displayed())} x2={position(displayed())} y1="0" y2="30" />
        <Show when={props.onSeek}><line class="dinkster-trim-playhead" data-handle="seek"
          x1={position(displayed())} x2={position(displayed())} y1="0" y2="30" /></Show>
      </Show>
      <For each={['start', 'end'] as const}>{(handle) => {
        const x = () => position(props[handle]) - (handle === 'start' ? 8 : 0)
        return <Show when={visible(props[handle]) && (handle === 'start' ? props.startKnown !== false : props.endKnown !== false)}>
        <rect class="dinkster-trim-handle" data-handle={handle} data-fixed={locked(handle)} tabindex={locked(handle) && !hint(handle) ? -1 : 0} aria-description={hint(handle)}
          role="slider" aria-label={formatProductString(handle === 'start' ? strings.trimStart : strings.trimEnd, { label: props.label })} aria-disabled={locked(handle)} aria-valuenow={props[handle]}
          aria-valuemin={0} aria-valuemax={props.total} aria-valuetext={props.format(props[handle])}
          x={x() - (handle === 'start' ? 6 : 0)} width="14" height="30" fill="transparent" />
        <rect class="dinkster-trim-tab" x={x()} width="8" height="30" rx="2"
          fill={handle === 'start' ? props.startColor : props.endColor} />
        <path class="dinkster-trim-grip" d={hint(handle) ? `M${x()+2} 12v-2a2 2 0 0 1 4 0v2 M${x()+1} 12h6v6h-6z` : `M${x()+4} 9v12`} />
      </Show>}}</For>
    </svg>
    <Show when={props.total > 0 && props.startKnown !== false && props.endKnown !== false}>
      <svg class="dinkster-trim-overview" role="group" aria-label={strings.trimZoom} viewBox={`0 0 ${width()} 16`} preserveAspectRatio="none"
        onPointerDown={overview.onPointerDown} onPointerMove={overview.onPointerMove} onPointerUp={overview.onPointerUp} onPointerCancel={overview.onPointerCancel}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
          event.preventDefault()
          const side = (event.target as Element).getAttribute('data-edge')
          const direction = event.key === 'ArrowLeft' ? -1 : 1
          if (side) resize(side, at(side === 'end' ? 1 : 0) + direction * (event.shiftKey ? gap() : Math.max(gap(), view().span / 10)))
          else pan(at(direction / 4))
        }}>
        <rect class="dinkster-trim-track" width="100%" height="100%" />
        <rect class="dinkster-trim-mark" x={`${props.start / props.total * 100}%`} width={`${(props.end - props.start) / props.total * 100}%`} height="100%" />
        <rect class="dinkster-trim-window" role="slider" aria-label={strings.trimPan} tabindex={view().span < props.total ? 0 : -1}
          aria-valuemin={0} aria-valuemax={props.total - view().span} aria-valuenow={at(0)} aria-valuetext={props.format(at(0))}
          x={`${at(0) / props.total * 100}%`} width={`${view().span / props.total * 100}%`} height="100%" />
        <For each={['start', 'end'] as const}>{side => {
          const left = side === 'start'
          const value = () => at(left ? 0 : 1)
          const x = () => value() / props.total * width() - (left ? 8 : 0)
          return <>
            <rect class="dinkster-trim-handle" data-edge={side} role="slider" tabindex={0}
              aria-label={formatProductString(left ? strings.trimStart : strings.trimEnd, { label: strings.trimPan })}
              aria-valuemin={left ? 0 : at(0) + gap()} aria-valuemax={left ? at(1) - gap() : props.total}
              aria-valuenow={value()} aria-valuetext={props.format(value())}
              x={x() - (left ? 8 : 0)} y="-4" width="16" height="24" fill="transparent" />
            <rect class="dinkster-trim-tab" x={x()} y="-1" width="8" height="18" rx="2" />
            <path class="dinkster-trim-grip" d={`M${x()+4} 4v8`} />
          </>
        }}</For>
      </svg>
      <div class="dinkster-trim-zoom">
        <span>{clock(view().span)}</span>
        <ProductMenu icon={Search} density="panel" align="end" label={strings.trimZoom} title={strings.trimZoom}
          labelContent={multiplier(props.total / view().span)} items={[
            { label: strings.trimFit, onSelect: () => zoom((props.end - props.start) * 1.5, (props.start + props.end) / 2) },
            { label: props.waveform?.fullLabel ?? strings.trimFull, onSelect: () => zoom(props.total, 0) },
            ...[2, 4, 8, 16].filter(level => level * gap() <= props.total).map(level => ({
              label: multiplier(level), onSelect: () => {
                const offset = visible(displayed()) ? fraction(displayed()) : 0.5
                zoom(props.total / level, at(offset), offset)
              },
            })),
          ]} />
      </div>
    </Show>
  </div>
}

/** Fits an owned image to an editor, leaving overlays in the same pixel space. */
export function CanvasMediaSurface(props: {
  image: CanvasImageSource | undefined
  sourceBox: CanvasCropBox
  frame?: number | undefined
  checker?: boolean | undefined
  inset?: number | undefined
  children?: JSX.Element
}) {
  let frame!: HTMLDivElement
  const [size, setSize] = createSignal<{ width: number; height: number }>()
  onMount(() => {
    const parent = frame.parentElement
    if (!parent) return
    const observer = new ResizeObserver(() => setSize({ width: parent.clientWidth, height: parent.clientHeight }))
    observer.observe(parent)
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    const bounds = size()
    if (!bounds) return
    const ratio = props.sourceBox.width / props.sourceBox.height, inset = props.inset ?? 0
    const width = Math.max(0, Math.min(bounds.width - 2 * inset, (bounds.height - 2 * inset) * ratio))
    frame.style.width = `${width}px`
    frame.style.height = `${width / ratio}px`
    frame.style.top = `${inset}px`
  })
  return <div ref={frame} class="dinkster-media-picture">
    <ProductImage place="editor" src={undefined} image={props.image} sourceBox={props.sourceBox}
      frame={props.frame} checker={props.checker} alt="" fallback={null} />{props.children}
  </div>
}

export type CanvasMediaBlobLoader = (url: string, signal: AbortSignal) => Promise<Blob>

let defaultCanvasMediaBlobLoader: CanvasMediaBlobLoader | undefined

/** Wire the canonical `@dinkster/client` media blob loader so `@dinkster/ui` performs no direct network I/O. */
export function setCanvasMediaBlobLoader(loader: CanvasMediaBlobLoader | undefined): void {
  defaultCanvasMediaBlobLoader = loader
}

const stripLength = 10
export type CanvasThumbnailCache = Map<string, readonly string[]>

/** Draws only the upstream kept pixels and frames, without creating a new file. */
export function CanvasMediaPicture(props: {
  src: string; video: boolean; sourceBox: CanvasCropBox
  fallbackSrc?: string | undefined
  loadFallbackBlob?: CanvasMediaBlobLoader | undefined
  /** Use the player's pixels instead of creating a second playback element. */
  picture?: (() => { readonly image: CanvasImageSource; readonly sourceBox: CanvasCropBox; readonly revision: number } | undefined) | undefined
  frames?: readonly number[] | undefined; sourceFps?: number | undefined; fps?: number | undefined
  playing?: boolean; start?: number; end?: number; seek?: number | undefined; children?: JSX.Element
  checker?: boolean
  /** Layout px kept clear around the picture, so an overlay can draw past its edges. */
  inset?: number
  thumbnailCache?: CanvasThumbnailCache | undefined
  thumbnailSource?: string | undefined
  thumbnailWindow?: CanvasThumbnailWindow | undefined
  onThumbnails?: ((frames: readonly string[]) => void) | undefined
  onError?: () => void; onFrame?: (index: number) => void
}) {
  let currentFrame = 0
  const [media, setMedia] = createSignal<HTMLVideoElement | HTMLImageElement>()
  const [pictureFrame, setPictureFrame] = createSignal(0)
  const [playbackSrc, setPlaybackSrc] = createSignal(props.src)
  let retry: () => boolean = () => false
  createEffect(() => {
    const source = props.src, fallback = props.video ? props.fallbackSrc : undefined
    const loader = props.loadFallbackBlob ?? defaultCanvasMediaBlobLoader
    const controller = new AbortController()
    let url: string | undefined, requested = false
    setPlaybackSrc(source)
    retry = () => {
      if (!fallback || !loader || requested) return false
      requested = true
      void loader(fallback, controller.signal).then((blob) => {
        if (controller.signal.aborted) return
        // The rendition endpoint has no byte ranges; a local blob permits seeking.
        url = URL.createObjectURL(blob)
        setPlaybackSrc(url)
      }).catch(() => { if (!controller.signal.aborted) props.onError?.() })
      return true
    }
    onCleanup(() => { controller.abort(); if (url) URL.revokeObjectURL(url) })
  })
  const draw = () => {
    const element = media()
    if (!element) return
    if (element instanceof HTMLVideoElement ? element.readyState < 2 : element.naturalWidth === 0) return
    setPictureFrame((revision) => revision + 1)
  }
  createEffect(() => {
    if (props.picture !== undefined) return
    const source = playbackSrc(), video = props.video
    const element = video ? document.createElement('video') : new Image()
    setMedia(element)
    element.crossOrigin = 'anonymous'
    const failed = () => { if (!retry()) props.onError?.() }
    let videoFrame: number | undefined
    if (element instanceof HTMLVideoElement) {
      element.muted = true; element.preload = 'auto'
      // A seek can finish before drawImage sees the decoded frame.
      const paint = () => {
        draw()
        videoFrame = element.requestVideoFrameCallback(paint)
      }
      videoFrame = element.requestVideoFrameCallback(paint)
      element.onloadeddata = () => {
        if (!element.videoWidth || !element.videoHeight) { failed(); return }
        element.currentTime = (props.frames?.[Math.floor(props.seek ?? props.start ?? 0)] ?? props.seek ?? props.start ?? 0) / (props.sourceFps ?? 1); draw()
      }
      element.onseeked = draw
    } else element.onload = draw
    element.onerror = failed
    element.src = source
    onCleanup(() => {
      if (element instanceof HTMLVideoElement) {
        if (videoFrame !== undefined) element.cancelVideoFrameCallback(videoFrame)
        element.onloadeddata = null
        element.onseeked = null
        element.pause(); element.removeAttribute('src'); element.load()
      }
      element.onload = null; element.onerror = null
      setMedia(undefined)
    })
  })
  createEffect(() => {
    const src = playbackSrc(), frames = props.frames, box = props.sourceBox, rate = props.sourceFps ?? props.fps
    const receive = props.onThumbnails
    if (!receive) return
    if (!props.video || !rate) { receive([]); return }
    const { start, span } = props.thumbnailWindow ?? { start: 0, span: 1 }
    const sample = (index: number, count: number) => Math.min(count - 1, Math.floor((start + (index + 0.5) / stripLength * span) * count))
    // Only the sampled indices affect this strip. Never retain the full frame map or a decoder.
    const cache = props.thumbnailCache
    const key = JSON.stringify([props.thumbnailSource ?? props.src, props.fallbackSrc, box, rate,
      frames ? Array.from({ length: stripLength }, (_, index) => frames[sample(index, frames.length)]) : [start, span]])
    const images = [...(cache?.get(key) ?? [])]
    const publish = () => {
      const strip = [...images]
      if (cache && strip.length) {
        cache.delete(key)
        cache.set(key, strip)
        if (cache.size > 32) cache.delete(cache.keys().next().value!)
      }
      receive(strip)
    }
    publish()
    if (images.length === stripLength) return
    const video = document.createElement('video')
    const rect = { x: 0, y: 0, width: 80, height: 45 }
    const fit = containRect(rect, box)
    video.crossOrigin = 'anonymous'; video.muted = true; video.preload = 'auto'
    const sampleTime = (index: number) => {
      if (!frames) return (start + (index + 0.5) / stripLength * span) * video.duration
      return frames[sample(index, frames.length)]! / rate
    }
    const seek = () => { video.currentTime = sampleTime(images.length) }
    // Even a small thumbnail can block on GPU readback. Transfer just one
    // decoded frame at a time and wait for its JPEG before seeking again.
    let worker: Worker | undefined
    let frame = requestAnimationFrame(() => { video.src = src })
    const release = () => {
      cancelAnimationFrame(frame)
      worker?.terminate()
      worker = undefined
      video.onerror = null; video.onloadeddata = null; video.onseeked = null; video.removeAttribute('src'); video.load()
    }
    const append = ({ data }: MessageEvent<string | null>) => {
      if (!worker) return
      if (!data) return release()
      images.push(data)
      while (images.length < stripLength && sampleTime(images.length) === sampleTime(images.length - 1)) images.push(data)
      if (images.length < stripLength) seek()
      else release()
      publish()
    }
    video.onerror = release
    video.onloadeddata = seek
    video.onseeked = () => {
      frame = requestAnimationFrame(async () => {
        let image: VideoFrame | ImageBitmap | undefined
        try {
          if (!worker) {
            worker = new Worker(new URL('./trim-thumbnail-worker.ts', import.meta.url), { type: 'module' })
            worker.onmessage = append
            worker.onerror = release
          }
          image = typeof VideoFrame === 'undefined' ? await createImageBitmap(video) : new VideoFrame(video)
          worker?.postMessage({ image, box, rect, fit }, [image])
        } catch {
          release()
        } finally {
          image?.close()
        }
      })
    }
    onCleanup(release)
  })
  createEffect(() => {
    props.sourceBox; props.frames; props.end
    currentFrame = props.start ?? 0
    props.onFrame?.(currentFrame)
    const element = media()
    if (element instanceof HTMLVideoElement && element.readyState >= 2)
      element.currentTime = (props.frames?.[Math.floor(currentFrame)] ?? currentFrame) / (props.sourceFps ?? 1)
    draw()
  })
  createEffect(() => {
    const at = props.seek, element = media()
    if (at === undefined) return
    currentFrame = at
    if (element instanceof HTMLVideoElement && element.readyState >= 2)
      element.currentTime = (props.frames?.[Math.floor(at)] ?? at) / (props.sourceFps ?? 1)
    props.onFrame?.(at)
  })
  createEffect(() => {
    const element = media()
    if (!props.playing || !(element instanceof HTMLVideoElement)) return
    const lower = props.start ?? 0, end = props.end ?? props.frames?.length ?? Math.floor(element.duration * (props.sourceFps ?? 1))
    const start = currentFrame >= lower && currentFrame < end ? currentFrame : lower
    const began = performance.now(), rate = props.fps ?? props.sourceFps ?? 1
    let animation = 0, previous = -1
    const tick = (now: number) => {
      if (end <= lower) return
      const index = lower + Math.floor((start - lower + (now - began) * rate / 1000) % (end - lower))
      if (index !== previous && !element.seeking) {
        previous = index
        currentFrame = index
        props.onFrame?.(index)
        element.currentTime = (props.frames?.[index] ?? index) / (props.sourceFps ?? rate)
      }
      animation = requestAnimationFrame(tick)
    }
    animation = requestAnimationFrame(tick)
    onCleanup(() => cancelAnimationFrame(animation))
  })
  return <CanvasMediaSurface image={props.picture?.()?.image ?? media()} sourceBox={props.picture?.()?.sourceBox ?? props.sourceBox}
    frame={props.picture?.()?.revision ?? pictureFrame()}
    checker={props.checker} inset={props.inset}>{props.children}</CanvasMediaSurface>
}
