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
}

const DOM_DELTA_LINE = 1
const DOM_DELTA_PAGE = 2
const WHEEL_LINE_PX = 16

function wheelPanDelta(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === DOM_DELTA_LINE) return delta * WHEEL_LINE_PX
  if (deltaMode === DOM_DELTA_PAGE) return delta * pageSize
  return delta
}

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

export type ZoomWheel = Pick<WheelNavigationInput, 'deltaY' | 'deltaMode' | 'ctrlKey'>

export function wheelZoomFactor({ deltaY, deltaMode, ctrlKey }: ZoomWheel, sensitivity = 0.0012): number {
  // Trackpad pinches arrive as Ctrl+pixel wheel events with deltaY = -100 * ln(scale).
  // Limit the boost to one wheel notch so physical Ctrl+wheel stays predictable.
  const wheel = Math.abs(deltaY) * sensitivity
  const step = ctrlKey && deltaMode === 0 ? Math.max(wheel, Math.min(Math.abs(deltaY) / 100, 100 * sensitivity)) : wheel
  return Math.exp(-Math.sign(deltaY) * step)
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
