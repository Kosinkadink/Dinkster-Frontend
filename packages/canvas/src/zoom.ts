/** Shared zoom limits and curve for every canvas navigation surface. */
export const MIN_SCALE = 0.05
export const MAX_SCALE = 4

export type WheelNavigationMode = 'zoom' | 'pan'

export interface WheelNavigationViewport {
  readonly x: number
  readonly y: number
  readonly scale: number
}

export interface WheelNavigationInput {
  readonly screenX: number
  readonly screenY: number
  readonly deltaX: number
  readonly deltaY: number
  readonly deltaMode: number
  readonly pageWidth: number
  readonly pageHeight: number
  readonly ctrlKey: boolean
  readonly controlKeyDown: boolean
}

const DOM_DELTA_LINE = 1
const DOM_DELTA_PAGE = 2
const WHEEL_LINE_PX = 16

export function wheelPanDelta(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === DOM_DELTA_LINE) return delta * WHEEL_LINE_PX
  if (deltaMode === DOM_DELTA_PAGE) return delta * pageSize
  return delta
}

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

export type ZoomWheel = Pick<WheelNavigationInput, 'deltaY' | 'deltaMode' | 'ctrlKey' | 'controlKeyDown'>

export function wheelZoomFactor({ deltaY, deltaMode, ctrlKey, controlKeyDown }: ZoomWheel, sensitivity = 0.0012): number {
  // Trackpad pinches arrive as Ctrl+pixel wheel events with deltaY = -100 * ln(scale).
  // A linear exponent preserves scale when the browser batches gesture events.
  const pinch = ctrlKey && deltaMode === 0 && !controlKeyDown
  return Math.exp(-deltaY * (pinch ? 0.01 : sensitivity))
}

/** Wheel ctrlKey alone cannot distinguish a pinch from a held Control key. */
export function trackControlKey(target: Window) {
  let down = false
  const update = (event: KeyboardEvent | PointerEvent) => { down = event.ctrlKey }
  const clear = () => { down = false }
  target.addEventListener('keydown', update, true)
  target.addEventListener('keyup', update, true)
  target.addEventListener('pointerdown', update, true)
  target.addEventListener('pointermove', update, true)
  target.addEventListener('blur', clear)
  return {
    isDown: () => down,
    dispose() {
      target.removeEventListener('keydown', update, true)
      target.removeEventListener('keyup', update, true)
      target.removeEventListener('pointerdown', update, true)
      target.removeEventListener('pointermove', update, true)
      target.removeEventListener('blur', clear)
    },
  }
}

/** Apply one wheel event using the selected graph/image navigation policy. */
export function wheelNavigationViewport(
  viewport: WheelNavigationViewport,
  input: WheelNavigationInput,
  mode: WheelNavigationMode,
): WheelNavigationViewport {
  if (mode === 'pan' && !input.ctrlKey) {
    return {
      x: viewport.x - wheelPanDelta(input.deltaX, input.deltaMode, input.pageWidth),
      y: viewport.y - wheelPanDelta(input.deltaY, input.deltaMode, input.pageHeight),
      scale: viewport.scale,
    }
  }
  const scale = clampScale(viewport.scale * wheelZoomFactor(input))
  return {
    x: input.screenX - ((input.screenX - viewport.x) / viewport.scale) * scale,
    y: input.screenY - ((input.screenY - viewport.y) / viewport.scale) * scale,
    scale,
  }
}
