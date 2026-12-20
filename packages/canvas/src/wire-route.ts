import { canvasPaintTokens } from './tokens.js'

export type WireStyle = 'curves' | 'straight' | 'linear' | 'soft-elbows'
type Point = readonly [number, number]
export interface WireSegment {
  readonly from: Point
  readonly to: Point
  readonly controls?: readonly [Point, Point]
}

export function linkControlOffset(x1: number, x2: number): number {
  return Math.max(canvasPaintTokens.link.minControlOffset, Math.abs(x2 - x1) * canvasPaintTokens.link.controlOffsetRatio)
}

/** One route for paint, picking and partial-wire animation. */
export function wireSegments(x1: number, y1: number, x2: number, y2: number, style: WireStyle, bendX?: number): readonly WireSegment[] {
  const a: Point = [x1, y1]
  const b: Point = [x2, y2]
  const p = canvasPaintTokens.link
  if (style === 'curves') {
    const dx = linkControlOffset(x1, x2)
    return [{ from: a, to: b, controls: [[x1 + dx, y1], [x2 - dx, y2]] }]
  }
  const m = bendX ?? (x1 + x2) / 2
  let points: readonly Point[]
  if (style === 'straight') points = [a, [x1 + p.squareExit, y1], [m, y1], [m, y2], [x2 - p.squareExit, y2], b]
  else if (style === 'linear') points = [a, [x1 + p.diagonalExit, y1], [x2 - p.diagonalExit, y2], b]
  else if (bendX !== undefined) points = [a, [m, y1], [m, y2], b]
  else if (x2 - x1 < p.softReturnThreshold) {
    const y = (y1 + y2) / 2
    points = [a, [x1 + p.softReturnExit, y1], [x1 + p.softReturnExit, y], [x2 - p.softReturnExit, y], [x2 - p.softReturnExit, y2], b]
  } else {
    const r = Math.min(p.softShoulder, (x2 - x1 - p.softExitReserve) / 2, Math.abs(y2 - y1) / 2)
    const direction = Math.sign(y2 - y1)
    points = [a, [m - r, y1], [m, y1 + direction * r], [m, y2 - direction * r], [m + r, y2], b]
  }
  const segments: WireSegment[] = []
  let from = a
  for (let i = 1; i < points.length; i++) {
    const corner = points[i]!
    const next = points[i + 1]
    if (style !== 'soft-elbows' || next === undefined) {
      segments.push({ from, to: corner })
      from = corner
      continue
    }
    const toward = (point: Point): Point => {
      const distance = Math.hypot(point[0] - corner[0], point[1] - corner[1])
      const k = Math.min(p.softCornerRatio, p.softCornerRadius / (distance === 0 ? 1 : distance))
      return [corner[0] + k * (point[0] - corner[0]), corner[1] + k * (point[1] - corner[1])]
    }
    const start = toward(points[i - 1]!)
    const end = toward(next)
    segments.push({ from, to: start })
    // Express the rounded quadratic as a cubic so picking and clipping use
    // the same control hull and subdivision as the default curves.
    segments.push({ from: start, to: end, controls: [mixPoint(start, corner, p.quadraticControlRatio), mixPoint(end, corner, p.quadraticControlRatio)] })
    from = end
  }
  return segments
}

function mixPoint(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

function appendSegment(ctx: CanvasRenderingContext2D, segment: WireSegment, progress?: number): void {
  const { from, to, controls } = segment
  if (controls === undefined) {
    const end = progress === undefined ? to : mixPoint(from, to, progress)
    ctx.lineTo(...end)
  } else if (progress === undefined || progress === 1) ctx.bezierCurveTo(...controls[0], ...controls[1], ...to)
  else {
    const a = mixPoint(from, controls[0], progress)
    const b = mixPoint(controls[0], controls[1], progress)
    const c = mixPoint(controls[1], to, progress)
    const ab = mixPoint(a, b, progress)
    const bc = mixPoint(b, c, progress)
    ctx.bezierCurveTo(...a, ...ab, ...mixPoint(ab, bc, progress))
  }
}

export function appendWirePath(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, style: WireStyle, progress?: number, bendX?: number): void {
  ctx.moveTo(x1, y1)
  // Preserve the allocation-free resting path for the default style.
  if (style === 'curves' && (progress === undefined || progress === 1)) {
    const dx = linkControlOffset(x1, x2)
    ctx.bezierCurveTo(x1 + dx, y1, x2 - dx, y2, x2, y2)
    return
  }
  const segments = wireSegments(x1, y1, x2, y2, style, bendX)
  if (progress === undefined || progress === 1 || style === 'curves') {
    for (const segment of segments) appendSegment(ctx, segment, progress)
    return
  }
  // Control-polygon lengths distribute animation across the route without
  // cutting across its corners. Every partial segment stays on its stroke.
  const lengths = segments.map(({ from, to, controls }) => {
    const points = controls === undefined ? [from, to] : [from, ...controls, to]
    let length = 0
    for (let i = 1; i < points.length; i++) length += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1])
    return length
  })
  let remaining = lengths.reduce((a, b) => a + b, 0) * progress
  for (let i = 0; i < segments.length; i++) {
    const length = lengths[i]!
    if (remaining <= 0) break
    appendSegment(ctx, segments[i]!, length === 0 ? 1 : Math.min(1, remaining / length))
    remaining -= length
  }
}
