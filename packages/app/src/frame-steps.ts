import { createSignal } from 'solid-js'

export type FrameTarget = { index: number } | { offset: number }

/** Keep one destination, independently of the picture the player can currently show. */
export function createFrameSteps(clamp: (index: number) => number, cancel: () => void, read: (base: number | `${number}s`, offset: number) => void) {
  const [target, setTarget] = createSignal<FrameTarget>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let sample: number | undefined
  let confirmed: number | undefined
  let confirmedTime: number | undefined
  let pendingOffset = 0
  let direction = 0, sampleAt = 0
  let lower = -Infinity, upper = Infinity
  const reset = () => {
    clearTimeout(timer)
    sample = undefined
    confirmed = undefined
    confirmedTime = undefined
    pendingOffset = 0
    direction = 0
    lower = -Infinity; upper = Infinity
    setTarget(undefined)
  }
  const sampleLatest = (index: number) => {
    sample = index
    if (confirmed === undefined && confirmedTime !== undefined) read(`${confirmedTime}s`, index)
    else read(confirmed ?? index, index - (confirmed ?? index))
  }
  const nextSample = () => {
    const current = target()
    if (confirmed === undefined && confirmedTime !== undefined && pendingOffset) return pendingOffset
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
    pendingOffset += delta
    lower = clamp(lower + delta); upper = clamp(upper + delta)
    if (!current || 'offset' in current) {
      // Until a timestamp resolves, compose clamped shifts. Reversing after
      // hitting a cut must move away from it even when the net offset is zero.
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
        read(confirmed ?? index, index - (confirmed ?? index))
      }
    }, 110)
  }
  const dispatched = (offset = pendingOffset) => {
    pendingOffset = 0
    lower = -Infinity; upper = Infinity
    return offset
  }
  const resolve = (base: number | undefined, time?: number) => {
    confirmed = base
    confirmedTime = time
    if (base === undefined) {
      sample = 0
      if (target() || pendingOffset) setTarget({ offset: pendingOffset })
      return undefined
    }
    sample = base
    if (!target() && !pendingOffset) return base
    const index = clamp(Math.max(lower, Math.min(upper, base + pendingOffset)))
    setTarget({ index })
    return index
  }
  const atBoundary = (delta: number) => {
    const current = target()
    return current && 'index' in current && clamp(current.index + delta) === current.index
  }
  const start = (selector: number | `${number}s`, delta: number) => {
    reset()
    if (typeof selector === 'number') setTarget({ index: clamp(selector + delta) })
    else if (delta) move(delta)
  }
  return { target, reset, move, dispatched, resolve, start, atBoundary, finish, nextSample }
}
