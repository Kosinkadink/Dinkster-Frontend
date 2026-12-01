import { MoveDiagonal2, MoveVertical } from 'lucide-solid'
import { ProductIconButton } from './controls.js'

/** A product-drawn corner handle; the target's CSS still owns its size limits. */
export function ProductResizeHandle(props: {
  readonly target: () => HTMLElement
  readonly label: string
  readonly axis?: 'vertical' | 'both'
  readonly disabled?: boolean
}) {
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
  }
  return <span class="dinkster-resize-handle" data-axis={props.axis ?? 'both'}>
    <ProductIconButton
      label={props.label}
      icon={props.axis === 'vertical' ? MoveVertical : MoveDiagonal2}
      disabled={props.disabled}
      onPointerDown={(event) => {
        if (props.disabled || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus()
        const target = props.target()
        const rect = target.getBoundingClientRect()
        drag = { pointer: event.pointerId, target, x: event.clientX, y: event.clientY,
          ...dimensions(target), scaleX: rect.width / target.offsetWidth, scaleY: rect.height / target.offsetHeight }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!drag || drag.pointer !== event.pointerId || props.disabled) return
        resize(drag.target, drag.width + (event.clientX - drag.x) / drag.scaleX,
          drag.height + (event.clientY - drag.y) / drag.scaleY)
      }}
      onPointerUp={(event) => { if (drag?.pointer === event.pointerId) drag = undefined }}
      onPointerCancel={() => { drag = undefined }}
      onLostPointerCapture={() => { drag = undefined }}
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
    />
  </span>
}
