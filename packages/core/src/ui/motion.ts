import components from '@dinkster/branding/components' with { type: 'json' }

export const productMotion = components.motion

/** Sample the shared product curve without tying canvas paint to CSS. */
export function productMotionProgress(progress: number, curve: readonly number[] = productMotion.curve): number {
  if (progress <= 0 || progress >= 1) return Math.max(0, Math.min(1, progress))
  const [x1, y1, x2, y2] = curve
  const coordinate = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3
  let low = 0
  let high = 1
  for (let step = 0; step < 16; step += 1) {
    const middle = (low + high) / 2
    if (coordinate(middle, x1!, x2!) < progress) low = middle
    else high = middle
  }
  return coordinate((low + high) / 2, y1!, y2!)
}
