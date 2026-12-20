import { createSignal } from 'solid-js'

export type FrameTarget = { index: number } | { offset: number }

/** Keep one destination, independently of the picture the player can currently show. */
export function createFrameSteps(clamp: (index: number) => number, cancel: () => void, read: (index: number) => void) {
  const [target, setTarget] = createSignal<FrameTarget>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let lower = -Infinity, upper = Infinity
  const reset = () => {
    clearTimeout(timer)
    lower = -Infinity; upper = Infinity
    setTarget(undefined)
  }
  const move = (delta: number) => {
    const current = target()
    if (!current || 'offset' in current) {
      // Until a timestamp resolves, compose clamped shifts. Reversing after
      // hitting a cut must move away from it even when the net offset is zero.
      lower = clamp(lower + delta); upper = clamp(upper + delta)
      setTarget({ offset: (current?.offset ?? 0) + delta })
      return
    }
    const index = clamp(current.index + delta)
    if (index === current.index) return
    cancel()
    setTarget({ index })
    clearTimeout(timer)
    // A running engine decode can outlive HTTP abort. Wait past the 80 ms
    // hold repeat before replacing it, without delaying the first press.
    timer = setTimeout(() => read(index), 110)
  }
  const resolve = (base: number) => {
    const current = target()
    const index = current && 'offset' in current
      ? clamp(Math.max(lower, Math.min(upper, base + current.offset))) : clamp(base)
    if (current) setTarget({ index })
    return index
  }
  const atBoundary = (delta: number) => {
    const current = target()
    return current && 'index' in current && clamp(current.index + delta) === current.index
  }
  const start = (selector: number | `${number}s`, delta: number) => {
    reset()
    if (typeof selector === 'number') setTarget({ index: clamp(selector) })
    else if (delta) move(delta)
  }
  return { target, reset, move, resolve, start, atBoundary }
}
