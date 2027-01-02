import { createEffect, createSignal, on, type JSX } from 'solid-js'

export function ProductSlider(props: {
  readonly value: number
  readonly min: number
  readonly max: number
  readonly step?: number
  readonly variant?: 'media'
  readonly id?: string
  readonly ariaLabel?: string
  readonly ariaLabelledBy?: string
  readonly ariaDescribedBy?: string | undefined
  readonly disabled?: boolean
  /** Home and End can select a boundary even when its value is unchanged. */
  readonly repeatBoundaryInput?: boolean
  readonly onInput: (value: number) => void
  readonly onCommit?: (value: number, previousValue: number) => void
}) {
  const [value, setValue] = createSignal(props.value)
  const [pointerFocus, setPointerFocus] = createSignal(false)
  let track: HTMLDivElement | undefined
  let rail: HTMLSpanElement | undefined
  let fill: HTMLSpanElement | undefined
  let thumb: HTMLSpanElement | undefined
  let dragging = false
  let dragStartValue = props.value

  const unit = (): number => props.step && props.step > 0 ? props.step : 1
  const normalize = (candidate: number): number => {
    const bounded = Math.min(props.max, Math.max(props.min, candidate))
    if (bounded === props.min || bounded === props.max) return bounded
    const stepped = props.min + Math.round((bounded - props.min) / unit()) * unit()
    return Number(Math.min(props.max, Math.max(props.min, stepped)).toFixed(12))
  }
  createEffect(on(
    () => [props.value, props.min, props.max] as const,
    ([next]) => setValue(Math.min(props.max, Math.max(props.min, next))),
  ))
  const update = (candidate: number, repeat = false): number | undefined => {
    if (props.disabled === true) return undefined
    const next = normalize(candidate)
    if (next === value() && !repeat) return undefined
    setValue(next)
    props.onInput(next)
    return next
  }
  const updatePointer = (event: PointerEvent): void => {
    if (!rail) return
    // The rail, not the whole control: a host may inset the rail so the thumb stays whole at its ends.
    const rect = rail.getBoundingClientRect()
    if (rect.width <= 0) return
    update(props.min + Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * (props.max - props.min))
  }
  const keydown: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent> = (event) => {
    setPointerFocus(false)
    const previousValue = value()
    const changes: Record<string, number | undefined> = {
      ArrowRight: unit(),
      ArrowUp: unit(),
      ArrowLeft: -unit(),
      ArrowDown: -unit(),
      PageUp: unit() * 10,
      PageDown: -unit() * 10,
    }
    const change = changes[event.key]
    if (change !== undefined) {
      event.preventDefault()
      const next = update(value() + change)
      if (next !== undefined) props.onCommit?.(next, previousValue)
    } else if (event.key === 'Home') {
      event.preventDefault()
      const next = update(props.min, props.repeatBoundaryInput)
      if (next !== undefined) props.onCommit?.(next, previousValue)
    } else if (event.key === 'End') {
      event.preventDefault()
      const next = update(props.max, props.repeatBoundaryInput)
      if (next !== undefined) props.onCommit?.(next, previousValue)
    }
  }
  const percent = (): number => props.max > props.min ? ((value() - props.min) / (props.max - props.min)) * 100 : 0

  createEffect(() => {
    const position = `${percent()}%`
    if (fill) fill.style.width = position
    if (thumb) thumb.style.left = position
  })

  return (
    <div
      ref={track}
      class="product-slider"
      data-variant={props.variant}
      id={props.id}
      data-disabled={props.disabled === true ? '' : undefined}
      role="slider"
      tabindex={props.disabled ? undefined : 0}
      aria-label={props.ariaLabel}
      aria-labelledby={props.ariaLabelledBy}
      aria-describedby={props.ariaDescribedBy}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      aria-valuenow={value()}
      aria-orientation="horizontal"
      aria-disabled={props.disabled}
      data-pointer-focus={pointerFocus() ? 'true' : undefined}
      onBlur={() => setPointerFocus(false)}
      onKeyDown={keydown}
      onPointerDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setPointerFocus(true)
        dragging = true
        dragStartValue = value()
        track?.setPointerCapture?.(event.pointerId)
        updatePointer(event)
        track?.focus()
      }}
      onPointerMove={(event) => { if (dragging) updatePointer(event) }}
      onPointerUp={(event) => {
        event.stopPropagation()
        dragging = false
        track?.releasePointerCapture?.(event.pointerId)
        if (value() !== dragStartValue) props.onCommit?.(value(), dragStartValue)
      }}
      onPointerCancel={() => {
        dragging = false
        if (props.onCommit !== undefined) setValue(props.value)
      }}
    >
      <span ref={rail} class="product-slider-rail" aria-hidden="true">
        <span ref={fill} class="product-slider-fill" />
        <span ref={thumb} class="product-slider-thumb" />
      </span>
    </div>
  )
}
