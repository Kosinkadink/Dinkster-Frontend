import { createMemo, createSignal } from 'solid-js'

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

/** Store fractions so changing the source clock between seconds and frames preserves both edges. */
export function createRulerViewport(total: () => number, minimum: () => number, source: () => string | undefined) {
  const [requested, setRequested] = createSignal({ start: 0, span: 1, source: source() })
  const view = createMemo(() => {
    const extent = total() || 1
    const next = requested()
    const span = next.source === source() ? clamp(next.span * extent, Math.min(minimum(), extent), extent) : extent
    return { start: clamp(next.start * extent, 0, extent - span), span }
  }, { start: 0, span: 1 }, { equals: (a, b) => a.start === b.start && a.span === b.span })
  const at = (fraction: number) => view().start + fraction * view().span
  const fraction = (value: number) => (value - view().start) / view().span
  const zoom = (span: number, anchor: number, offset = 0.5) => {
    if (!total()) return
    span = clamp(span, minimum(), total())
    setRequested({ start: (anchor - offset * span) / total(), span: span / total(), source: source() })
  }
  const pan = (start: number) => zoom(view().span, start, 0)
  return { view, at, fraction, pan, zoom }
}
