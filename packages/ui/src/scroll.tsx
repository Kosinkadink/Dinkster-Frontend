import { createEffect, createSignal, onCleanup, onMount } from 'solid-js'

type Axis = 'x' | 'y'

// The drawn thumb never gets shorter than this, as the browser's did.
const MINIMUM_THUMB = 24
// A held track click repeats like the browser's: a pause, then a page per step.
const REPEAT_DELAY = 300
const REPEAT_INTERVAL = 60
// The browser pages by most of the visible length, keeping some context.
const PAGE_SHARE = 0.875

let anchors = 0

const measurements = new Set<() => () => void>()
let measurementFrame = 0
export function scheduleMeasurement(read: () => () => void): void {
  measurements.add(read)
  if (measurementFrame !== 0) return
  measurementFrame = requestAnimationFrame(() => {
    measurementFrame = 0
    const reads = [...measurements]
    measurements.clear()
    const writes = reads.map((measure) => measure())
    for (const write of writes) write()
  })
}

interface AxisParts {
  readonly bar: HTMLDivElement
  readonly thumb: HTMLDivElement
}

/**
 * Draws Dinkster's scrollbar for one scrolling element and hides the
 * browser's bar on it. Render it right after the element, which it then
 * finds itself, or give the element as `target`. A popover or floating
 * surface hosts it as its last child with `inside`, so the bars share its
 * layer and count as inside it. The element keeps
 * its own size, layout and overflow rules, and wheel, touch and keyboard
 * scrolling. The bars follow it by CSS anchor positioning and overlay its
 * inline end; a surface that must keep that space clear pads for
 * `--dinkster-scrollbar-size`. A two-axis surface uses a
 * `dinkster-scroll-frame` around its `dinkster-scroll-viewport` and bars,
 * with `outside` to keep scrolling content clipped before both rails.
 * `page` draws the document's bar at the right
 * edge of the window.
 */
export function ProductScrollbar(props: {
  readonly target?: () => HTMLElement | undefined
  readonly inside?: boolean
  readonly page?: boolean
  readonly outside?: boolean
}) {
  let y!: HTMLDivElement
  let yThumb!: HTMLDivElement
  let x!: HTMLDivElement
  let xThumb!: HTMLDivElement
  // Without a target, the element is the one just before the bars, or their
  // parent with `inside`; it is found again when the content around them changes.
  const [found, setFound] = createSignal<HTMLElement>()
  const find = (): void => {
    setFound(((props.inside ? y.parentElement : y.previousElementSibling) as HTMLElement | null) ?? undefined)
  }
  onMount(() => {
    if (props.page || props.target !== undefined) return
    find()
    const parent = y.parentElement
    if (parent === null) return
    const changes = new MutationObserver(find)
    changes.observe(parent, { childList: true })
    onCleanup(() => changes.disconnect())
  })
  createEffect(() => {
    const target = props.page ? document.documentElement : props.target !== undefined ? props.target() : found()
    if (target === undefined) return
    onCleanup(bindScrollbars(target, props.page === true, props.outside === true, { bar: y, thumb: yThumb }, { bar: x, thumb: xThumb }))
  })
  return <>
    <div ref={y} class="dinkster-scrollbar" data-axis="y" data-page={props.page ? '' : undefined} aria-hidden="true" hidden>
      <div ref={yThumb} class="dinkster-scrollbar-thumb" />
    </div>
    <div ref={x} class="dinkster-scrollbar" data-axis="x" data-page={props.page ? '' : undefined} aria-hidden="true" hidden>
      <div ref={xThumb} class="dinkster-scrollbar-thumb" />
    </div>
  </>
}

function bindScrollbars(target: HTMLElement, page: boolean, outside: boolean, y: AxisParts, x: AxisParts): () => void {
  const anchor = `--dinkster-scroll-${anchors += 1}`
  target.dataset['dinksterScroll'] = ''
  if (!page) {
    target.style.setProperty('anchor-name', anchor)
    for (const part of [y, x]) part.bar.style.setProperty('position-anchor', anchor)
  }
  const source: HTMLElement | Window = page ? window : target
  const visible = { x: false, y: false }
  let repeat: ReturnType<typeof setTimeout> | undefined

  const scrollRange = (axis: Axis): number => axis === 'y'
    ? target.scrollHeight - target.clientHeight
    : target.scrollWidth - target.clientWidth
  const scrollPosition = (axis: Axis): number => axis === 'y' ? target.scrollTop : target.scrollLeft
  const parts = (axis: Axis): AxisParts => axis === 'y' ? y : x
  const trackLength = (axis: Axis): number => axis === 'y' ? parts(axis).bar.clientHeight : parts(axis).bar.clientWidth
  const measure = (): (() => void) => {
    const style = getComputedStyle(target)
    const shown = target.isConnected && style.display !== 'none'
    const height = target.clientHeight
    const width = target.clientWidth
    const rangeY = target.scrollHeight - height
    const rangeX = target.scrollWidth - width
    const showY = shown && (page || /^(?:auto|scroll)$/u.test(style.overflowY)) && rangeY >= 1
    const showX = shown && (page || /^(?:auto|scroll)$/u.test(style.overflowX)) && rangeX >= 1
    const barSize = Number.parseFloat(style.getPropertyValue('--dinkster-scrollbar-size')) || 0
    const placement = style.position === 'fixed' || target.contains(y.bar) ? 'fixed' : 'absolute'
    const layer = Number.parseInt(style.zIndex, 10)
    const top = Number.parseFloat(style.borderTopWidth) || 0
    const right = Number.parseFloat(style.borderRightWidth) || 0
    const bottom = Number.parseFloat(style.borderBottomWidth) || 0
    const left = Number.parseFloat(style.borderLeftWidth) || 0
    const thumb = (viewport: number, range: number, position: number, corner: boolean) => {
      const track = Math.max(0, viewport - (corner && !page && !outside ? barSize : 0))
      const length = range > 0 ? Math.min(track, Math.max(MINIMUM_THUMB, track * viewport / (viewport + range))) : track
      return { length, offset: range > 0 ? (track - length) * Math.min(1, Math.max(0, position / range)) : 0 }
    }
    const vertical = thumb(height, rangeY, target.scrollTop, showX)
    const horizontal = thumb(width, rangeX, target.scrollLeft, showY)
    return () => {
      visible.y = showY
      visible.x = showX
      y.bar.hidden = !showY
      x.bar.hidden = !showX
      if (!page) {
        y.bar.dataset['placement'] = x.bar.dataset['placement'] = placement
        y.bar.style.zIndex = x.bar.style.zIndex = Number.isNaN(layer) ? '' : String(layer)
        y.bar.style.top = `calc(anchor(top) + ${top}px)`
        y.bar.style.right = `calc(anchor(right) + ${right}px${outside ? ' - var(--dinkster-scrollbar-size)' : ''})`
        y.bar.style.bottom = `calc(anchor(bottom) + ${bottom}px${showX && !outside ? ' + var(--dinkster-scrollbar-size)' : ''})`
        x.bar.style.left = `calc(anchor(left) + ${left}px)`
        x.bar.style.right = `calc(anchor(right) + ${right}px${showY && !outside ? ' + var(--dinkster-scrollbar-size)' : ''})`
        x.bar.style.bottom = `calc(anchor(bottom) + ${bottom}px${outside ? ' - var(--dinkster-scrollbar-size)' : ''})`
      }
      y.thumb.style.height = `${vertical.length}px`
      y.thumb.style.top = `${vertical.offset}px`
      x.thumb.style.width = `${horizontal.length}px`
      x.thumb.style.left = `${horizontal.offset}px`
    }
  }
  const schedule = (): void => scheduleMeasurement(measure)

  // Content can grow or shrink without the element changing size, so its
  // children are watched as well as the element itself.
  const resized = new ResizeObserver(schedule)
  const watchChildren = (): void => {
    resized.disconnect()
    resized.observe(target)
    if (page) resized.observe(document.body)
    for (const child of Array.from((page ? document.body : target).children))
      if (child !== y.bar && child !== x.bar) resized.observe(child)
    schedule()
  }
  const added = new MutationObserver(watchChildren)
  added.observe(page ? document.body : target, { childList: true })
  watchChildren()
  source.addEventListener('scroll', schedule, { passive: true })
  target.addEventListener('input', schedule)
  // Content that arrives with a movement overflows only while it moves, and its end changes no size.
  target.addEventListener('animationend', schedule)
  window.addEventListener('resize', schedule)

  const stopRepeat = (): void => {
    if (repeat !== undefined) clearTimeout(repeat)
    repeat = undefined
  }
  const unbindPointer: Array<() => void> = []
  for (const axis of ['y', 'x'] as const) {
    const { bar, thumb } = parts(axis)
    const along = (event: PointerEvent): number => axis === 'y' ? event.clientY : event.clientX
    // Screen distance per layout pixel, for a bar under a zoomed canvas.
    const scale = (): number => {
      const rect = bar.getBoundingClientRect()
      const size = axis === 'y' ? bar.offsetHeight : bar.offsetWidth
      return size > 0 ? (axis === 'y' ? rect.height : rect.width) / size : 1
    }
    const scrollTo = (position: number): void => {
      if (axis === 'y') target.scrollTop = position
      else target.scrollLeft = position
    }
    const down = (event: PointerEvent): void => {
      if (event.button !== 0 || !visible[axis]) return
      event.preventDefault()
      event.stopPropagation()
      bar.setPointerCapture(event.pointerId)
      const thumbRect = thumb.getBoundingClientRect()
      const start = axis === 'y' ? thumbRect.top : thumbRect.left
      const end = axis === 'y' ? thumbRect.bottom : thumbRect.right
      const pointer = along(event)
      if (pointer >= start && pointer <= end) {
        bar.dataset['dragging'] = 'true'
        const origin = scrollPosition(axis)
        const factor = scrollRange(axis) / Math.max(1, (trackLength(axis) - (axis === 'y' ? thumb.offsetHeight : thumb.offsetWidth)) * scale())
        const move = (moved: PointerEvent): void => {
          if (moved.pointerId === event.pointerId) scrollTo(origin + (along(moved) - pointer) * factor)
        }
        const finish = (): void => {
          delete bar.dataset['dragging']
          bar.removeEventListener('pointermove', move)
          bar.removeEventListener('lostpointercapture', finish)
        }
        bar.addEventListener('pointermove', move)
        bar.addEventListener('lostpointercapture', finish)
        return
      }
      // Pressing the track pages toward the pointer until the thumb reaches it.
      const direction = pointer < start ? -1 : 1
      let goal = pointer
      const step = (): void => {
        const rect = thumb.getBoundingClientRect()
        const reached = direction < 0 ? (axis === 'y' ? rect.top : rect.left) <= goal : (axis === 'y' ? rect.bottom : rect.right) >= goal
        if (reached) return stopRepeat()
        const viewport = axis === 'y' ? target.clientHeight : target.clientWidth
        scrollTo(scrollPosition(axis) + direction * Math.max(1, viewport * PAGE_SHARE))
      }
      const follow = (moved: PointerEvent): void => { if (moved.pointerId === event.pointerId) goal = along(moved) }
      const release = (): void => {
        stopRepeat()
        bar.removeEventListener('pointermove', follow)
        bar.removeEventListener('lostpointercapture', release)
      }
      bar.addEventListener('pointermove', follow)
      bar.addEventListener('lostpointercapture', release)
      step()
      const again = (): void => {
        step()
        if (repeat !== undefined) repeat = setTimeout(again, REPEAT_INTERVAL)
      }
      repeat = setTimeout(again, REPEAT_DELAY)
    }
    const end = (event: PointerEvent): void => {
      if (bar.hasPointerCapture(event.pointerId)) bar.releasePointerCapture(event.pointerId)
    }
    // Sibling and fixed inside rails can bypass the target's native scroll chain.
    const wheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.defaultPrevented) return
      const style = getComputedStyle(target)
      const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize)
      const unit = (axis: Axis): number => event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? line : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? axis === 'y' ? target.clientHeight : target.clientWidth : 1
      const shift = event.shiftKey && event.deltaX === 0
      const dx = shift ? event.deltaY : event.deltaX
      const dy = shift ? 0 : event.deltaY
      const left = target.scrollLeft
      const top = target.scrollTop
      target.scrollBy({
        left: visible.x ? dx * unit('x') : 0,
        top: visible.y ? dy * unit('y') : 0,
        behavior: 'instant',
      })
      if (target.scrollLeft !== left || target.scrollTop !== top
        || (visible.x && dx !== 0 && style.overscrollBehaviorX !== 'auto')
        || (visible.y && dy !== 0 && style.overscrollBehaviorY !== 'auto')) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    if (!page) bar.addEventListener('wheel', wheel, { passive: false })
    bar.addEventListener('pointerdown', down)
    bar.addEventListener('pointerup', end)
    bar.addEventListener('pointercancel', end)
    unbindPointer.push(() => {
      bar.removeEventListener('wheel', wheel)
      bar.removeEventListener('pointerdown', down)
      bar.removeEventListener('pointerup', end)
      bar.removeEventListener('pointercancel', end)
    })
  }

  return () => {
    measurements.delete(measure)
    stopRepeat()
    resized.disconnect()
    added.disconnect()
    source.removeEventListener('scroll', schedule)
    target.removeEventListener('input', schedule)
    target.removeEventListener('animationend', schedule)
    window.removeEventListener('resize', schedule)
    for (const unbind of unbindPointer) unbind()
    delete target.dataset['dinksterScroll']
    if (!page) target.style.removeProperty('anchor-name')
  }
}
