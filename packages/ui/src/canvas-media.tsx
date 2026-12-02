import { For, Show, createEffect, createSignal, onCleanup, onMount, type JSX } from 'solid-js'

export interface CanvasCropBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** A crop in fractions of the picture. Edges and corners resize; the inside moves. */
export function CanvasCropOverlay(props: {
  box: CanvasCropBox
  disabled?: boolean
  label: string
  onMove: (box: CanvasCropBox) => void
  onEnd: (cancelled: boolean) => void
}) {
  let svg!: SVGSVGElement
  let drag: { id: number; edge: string; x: number; y: number; box: CanvasCropBox } | undefined
  const point = (event: PointerEvent) => {
    const rect = svg.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }
  }
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || props.disabled) return
    const at = point(event), box = drag.box, dx = at.x - drag.x, dy = at.y - drag.y
    if (drag.edge === 'move') {
      props.onMove({ ...box, x: Math.max(0, Math.min(1 - box.width, box.x + dx)), y: Math.max(0, Math.min(1 - box.height, box.y + dy)) })
      return
    }
    let left = box.x, top = box.y, right = left + box.width, bottom = top + box.height
    if (drag.edge.includes('w')) left = Math.max(0, Math.min(right - 0.001, left + dx))
    if (drag.edge.includes('e')) right = Math.min(1, Math.max(left + 0.001, right + dx))
    if (drag.edge.includes('n')) top = Math.max(0, Math.min(bottom - 0.001, top + dy))
    if (drag.edge.includes('s')) bottom = Math.min(1, Math.max(top + 0.001, bottom + dy))
    props.onMove({ x: left, y: top, width: right - left, height: bottom - top })
  }
  const end = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    drag = undefined
    props.onEnd(event.type !== 'pointerup')
  }
  const x = () => props.box.x * 1000, y = () => props.box.y * 1000
  const width = () => props.box.width * 1000, height = () => props.box.height * 1000
  return <svg ref={svg} viewBox="0 0 1000 1000" preserveAspectRatio="none" class="dinkster-crop-overlay"
    role="img" aria-label={props.label} data-disabled={props.disabled ? 'true' : undefined}
    onPointerDown={(event) => {
      if (props.disabled || event.button !== 0) return
      const edge = (event.target as Element).getAttribute('data-edge')
      if (!edge) return
      event.preventDefault()
      const at = point(event)
      drag = { id: event.pointerId, edge, ...at, box: { ...props.box } }
      svg.setPointerCapture(event.pointerId)
    }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
    <path class="dinkster-crop-shade" fill-rule="evenodd" d={`M0 0H1000V1000H0Z M${x()} ${y()}h${width()}v${height()}h${-width()}Z`} />
    <rect class="dinkster-crop-box" data-edge="move" x={x()} y={y()} width={width()} height={height()} />
    <For each={['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se']}>{(edge) => {
      const cx = () => x() + (edge.includes('w') ? 0 : edge.includes('e') ? width() : width() / 2)
      const cy = () => y() + (edge.includes('n') ? 0 : edge.includes('s') ? height() : height() / 2)
      return <rect class="dinkster-crop-handle" data-edge={edge} x={cx() - 13} y={cy() - 13} width="26" height="26" />
    }}</For>
  </svg>
}

/** A selected interval, with draggable ends and a ruler in the caller's unit. */
export function CanvasTrimStrip(props: {
  start: number; end: number; total: number; disabled?: boolean; label: string
  minimumSpan?: number
  playhead?: number | undefined
  format: (value: number) => string
  onMove: (start: number, end: number) => void
  onEnd: (cancelled: boolean) => void
}) {
  let svg!: SVGSVGElement
  const [width, setWidth] = createSignal(1000)
  onMount(() => {
    const observer = new ResizeObserver(() => setWidth(svg.getBoundingClientRect().width || 1000))
    observer.observe(svg)
    onCleanup(() => observer.disconnect())
  })
  let drag: { id: number; end: boolean } | undefined
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || props.disabled) return
    const rect = svg.getBoundingClientRect()
    const value = Math.max(0, Math.min(props.total, (event.clientX - rect.left) / rect.width * props.total))
    const gap = props.minimumSpan ?? 0.001
    props.onMove(drag.end ? props.start : Math.max(0, Math.min(value, props.end - gap)),
      drag.end ? Math.min(props.total, Math.max(props.start + gap, value)) : props.end)
  }
  const end = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    drag = undefined
    props.onEnd(event.type !== 'pointerup')
  }
  const position = (value: number) => props.total > 0 ? value / props.total * width() : 0
  return <div class="dinkster-trim-strip">
    <svg ref={svg} viewBox={`0 0 ${width()} 24`} preserveAspectRatio="none" role="img" aria-label={props.label}
      onPointerDown={(event) => {
        if (props.disabled || event.button !== 0) return
        const handle = (event.target as Element).getAttribute('data-handle')
        if (!handle) return
        event.preventDefault()
        drag = { id: event.pointerId, end: handle === 'end' }
        svg.setPointerCapture(event.pointerId)
      }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
      <rect class="dinkster-trim-track" width={width()} y="4" height="16" />
      <rect class="dinkster-trim-kept" x={position(props.start)} width={position(props.end - props.start)} y="4" height="16" />
      <Show when={props.playhead !== undefined}><line class="dinkster-trim-playhead"
        x1={position(props.playhead!)} x2={position(props.playhead!)} y1="4" y2="20" /></Show>
      <For each={['start', 'end'] as const}>{(handle) => <rect class="dinkster-trim-handle" data-handle={handle}
        x={Math.max(0, Math.min(width() - 8, position(props[handle]) - 4))} width="8" height="24" />}</For>
    </svg>
    <div class="dinkster-trim-ruler"><For each={[0, 0.5, 1]}>{(at) => <span>{props.format(at * props.total)}</span>}</For></div>
  </div>
}

/** Draws only the upstream kept pixels and frames, without creating a new file. */
export function CanvasMediaPicture(props: {
  src: string; video: boolean; sourceBox: CanvasCropBox
  frames?: readonly number[] | undefined; sourceFps?: number | undefined; fps?: number | undefined
  playing?: boolean; start?: number; end?: number; children?: JSX.Element
  onEnded?: () => void; onError?: () => void; onFrame?: (index: number) => void
}) {
  let canvas!: HTMLCanvasElement
  let frame!: HTMLDivElement
  let currentFrame = 0
  const [media, setMedia] = createSignal<HTMLVideoElement | HTMLImageElement>()
  const resize = () => {
    const parent = frame.parentElement
    if (!parent) return
    const ratio = props.sourceBox.width / props.sourceBox.height
    const width = Math.min(parent.clientWidth, parent.clientHeight * ratio)
    frame.style.width = `${width}px`
    frame.style.height = `${width / ratio}px`
  }
  onMount(() => {
    const observer = new ResizeObserver(resize)
    if (frame.parentElement) observer.observe(frame.parentElement)
    resize()
    onCleanup(() => observer.disconnect())
  })
  const draw = () => {
    const element = media()
    if (!element) return
    if (element instanceof HTMLVideoElement ? element.readyState < 2 : element.naturalWidth === 0) return
    const box = props.sourceBox
    canvas.width = Math.max(1, Math.round(box.width)); canvas.height = Math.max(1, Math.round(box.height))
    canvas.getContext('2d')?.drawImage(element, box.x, box.y, box.width, box.height, 0, 0, canvas.width, canvas.height)
  }
  createEffect(() => {
    const source = props.src, video = props.video
    const element = video ? document.createElement('video') : new Image()
    setMedia(element)
    element.crossOrigin = 'anonymous'
    if (element instanceof HTMLVideoElement) {
      element.muted = true; element.preload = 'auto'
      element.onloadeddata = () => { element.currentTime = (props.frames?.[Math.floor(props.start ?? 0)] ?? props.start ?? 0) / (props.sourceFps ?? 1); draw() }
      element.onseeked = draw
    } else element.onload = draw
    element.onerror = () => props.onError?.()
    element.src = source
    onCleanup(() => {
      if (element instanceof HTMLVideoElement) { element.pause(); element.removeAttribute('src'); element.load() }
      element.onload = null; element.onerror = null
      setMedia(undefined)
    })
  })
  createEffect(() => {
    props.sourceBox; props.frames; props.end
    currentFrame = props.start ?? 0
    props.onFrame?.(currentFrame)
    const element = media()
    if (element instanceof HTMLVideoElement && element.readyState >= 2)
      element.currentTime = (props.frames?.[Math.floor(currentFrame)] ?? currentFrame) / (props.sourceFps ?? 1)
    resize(); draw()
  })
  createEffect(() => {
    const element = media()
    if (!props.playing || !(element instanceof HTMLVideoElement)) return
    const start = Math.max(props.start ?? 0, currentFrame), end = props.end ?? props.frames?.length ?? Infinity
    const began = performance.now(), rate = props.fps ?? props.sourceFps ?? 1
    let animation = 0, previous = -1
    const tick = (now: number) => {
      const index = Math.floor(start + (now - began) * rate / 1000)
      if (index >= end || (props.frames === undefined && index / (props.sourceFps ?? rate) >= element.duration)) {
        currentFrame = props.start ?? 0
        props.onEnded?.()
        return
      }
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
  return <div ref={frame} class="dinkster-media-picture">
    <canvas ref={canvas} />{props.children}
  </div>
}
