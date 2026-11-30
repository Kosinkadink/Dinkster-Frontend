import { productMotionProgress } from '@dinkster/core'

/** Retarget from the last painted value; a preference change settles immediately. */
export function animateProductNumber(
  from: number,
  to: number,
  duration: number,
  publish: (value: number) => void,
): () => void {
  const media = typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)')
    : undefined
  let frame: number | undefined
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    media?.removeEventListener('change', settle)
  }
  const settle = () => {
    cancel()
    publish(to)
  }
  if (duration === 0 || from === to || media?.matches) {
    publish(to)
    return cancel
  }
  const started = performance.now()
  const tick = (now: number) => {
    const progress = Math.min(1, Math.max(0, (now - started) / duration))
    publish(from + (to - from) * productMotionProgress(progress))
    if (progress === 1) cancel()
    else frame = requestAnimationFrame(tick)
  }
  media?.addEventListener('change', settle)
  frame = requestAnimationFrame(tick)
  return cancel
}
