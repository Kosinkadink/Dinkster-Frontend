import { createSignal } from 'solid-js'

export type FrameTarget = { index: number } | { offset: number }

/** Keep one destination, independently of the picture the player can currently show. */
export function createFrameSteps(clamp: (index: number) => number, cancel: () => void, read: (index: number) => void) {
  const [target, setTarget] = createSignal<FrameTarget>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let sample: number | undefined
  let direction = 0, sampleAt = 0
  let lower = -Infinity, upper = Infinity
  const reset = () => {
    clearTimeout(timer)
    sample = undefined
    direction = 0
    lower = -Infinity; upper = Infinity
    setTarget(undefined)
  }
  const sampleLatest = (index: number) => {
    sample = index
    read(index)
  }
  const nextSample = () => {
    const current = target()
    if (sample !== undefined && current && 'index' in current && current.index !== sample) return current.index
    return undefined
  }
  const finish = () => {
    const next = nextSample()
    if (next !== undefined) {
      clearTimeout(timer)
      sampleLatest(next)
      return false
    }
    reset()
    return true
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
    setTarget({ index })
    clearTimeout(timer)
    if (direction !== delta) {
      cancel()
      // Once sampling, coalesce a reversal without waiting for another hold.
      sampleAt = performance.now() + (sample === undefined ? 320 : 80)
      sample = undefined
      direction = delta
    }
    // A held button repeats every 80 ms. Let one slow sample finish, then
    // skip straight to the latest target. Release and reversal take priority.
    if (sample === undefined && performance.now() >= sampleAt) sampleLatest(index)
    else timer = setTimeout(() => {
      cancel()
      if (performance.now() >= sampleAt) sampleLatest(index)
      else {
        direction = 0
        read(index)
      }
    }, 110)
  }
  const resolve = (base: number) => {
    if (sample !== undefined) return base
    const current = target()
    const index = current && 'offset' in current
      ? clamp(Math.max(lower, Math.min(upper, base + current.offset))) : clamp(base)
    setTarget({ index })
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
  return { target, reset, move, resolve, start, atBoundary, finish, nextSample }
}
