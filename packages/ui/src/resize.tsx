import { createEffect, createSignal, Show } from 'solid-js'
import { useFieldFocus } from './field-focus.js'

/** The target's CSS owns size limits; unavailable surfaces have no handle. */
export function ProductResizeHandle(props: {
  readonly target: () => HTMLElement
  readonly label: string
  readonly axis?: 'vertical' | 'both'
  readonly disabled?: boolean
  readonly onResize?: (size: { readonly width: number; readonly height: number }) => void
}) {
  useFieldFocus()
  const [dragging, setDragging] = createSignal(false)
  let drag: {
    readonly pointer: number
    readonly target: HTMLElement
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly scaleX: number
    readonly scaleY: number
  } | undefined
  const dimensions = (target: HTMLElement) => {
    const style = getComputedStyle(target)
    return { width: Number.parseFloat(style.width), height: Number.parseFloat(style.height) }
  }
  const resize = (target: HTMLElement, width: number, height: number): void => {
    if (props.axis !== 'vertical') target.style.width = `${Math.max(0, width)}px`
    target.style.height = `${Math.max(0, height)}px`
    props.onResize?.(dimensions(target))
  }
  const stopDragging = (): void => {
    drag = undefined
    setDragging(false)
  }
  createEffect(() => { if (props.disabled) stopDragging() })
  return <Show when={!props.disabled}>
    <button
      type="button"
      class="dinkster-resize-handle"
      data-axis={props.axis ?? 'both'}
      data-dragging={dragging() ? 'true' : undefined}
      aria-label={props.label}
      onPointerDown={(event) => {
        if (props.disabled || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus()
        const target = props.target()
        const rect = target.getBoundingClientRect()
        drag = { pointer: event.pointerId, target, x: event.clientX, y: event.clientY,
          ...dimensions(target), scaleX: rect.width / target.offsetWidth, scaleY: rect.height / target.offsetHeight }
        setDragging(true)
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!drag || drag.pointer !== event.pointerId || props.disabled) return
        resize(drag.target, drag.width + (event.clientX - drag.x) / drag.scaleX,
          drag.height + (event.clientY - drag.y) / drag.scaleY)
      }}
      onPointerUp={(event) => { if (drag?.pointer === event.pointerId) stopDragging() }}
      onPointerCancel={stopDragging}
      onLostPointerCapture={stopDragging}
      onKeyDown={(event) => {
        if (props.disabled) return
        const dx = props.axis === 'vertical' ? 0 : event.key === 'ArrowRight' ? 16 : event.key === 'ArrowLeft' ? -16 : 0
        const dy = event.key === 'ArrowDown' ? 16 : event.key === 'ArrowUp' ? -16 : 0
        if (dx === 0 && dy === 0) return
        event.preventDefault()
        const target = props.target()
        const size = dimensions(target)
        resize(target, size.width + dx, size.height + dy)
      }}
    >
      <Show when={props.axis !== 'vertical'}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 12 12 4M8 12 12 8" /></svg>
      </Show>
    </button>
  </Show>
}
