import { createMemo, createSignal } from 'solid-js'

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

/** Source units throughout. A new source clock starts at full extent. */
export function createRulerViewport(total: () => number, minimum: () => number) {
  const [requested, setRequested] = createSignal({ start: 0, span: Infinity, total: 0 })
  const view = createMemo(() => {
    const extent = total() || 1
    const next = requested()
    const span = next.total === extent ? clamp(next.span, Math.min(minimum(), extent), extent) : extent
    return { start: clamp(next.start, 0, extent - span), span }
  }, { start: 0, span: 1 }, { equals: (a, b) => a.start === b.start && a.span === b.span })
  const at = (fraction: number) => view().start + fraction * view().span
  const fraction = (value: number) => (value - view().start) / view().span
  const pan = (start: number) => setRequested({ start, span: view().span, total: total() })
  const zoom = (span: number, anchor: number, offset = 0.5) => {
    span = clamp(span, minimum(), total())
    setRequested({ start: anchor - offset * span, span, total: total() })
  }
  return { view, at, fraction, pan, zoom }
}
