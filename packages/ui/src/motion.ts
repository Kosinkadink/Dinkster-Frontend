import { productMotion, productMotionProgress } from '@dinkster/core'
import { createRenderEffect, createSignal, on, onCleanup } from 'solid-js'

/** Retain dismissed menu paint without delaying its action or focus restoration. */
export function createProductMenuPresence<T>(value: () => T | undefined) {
  const [present, setPresent] = createSignal<T>()
  const media = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = () => {
    if (media?.matches && value() === undefined) {
      clearTimeout(timer)
      setPresent(undefined)
    }
  }
  createRenderEffect(on(value, (current) => {
    clearTimeout(timer)
    if (current !== undefined) setPresent(() => current)
    else if (media?.matches || present() === undefined) setPresent(undefined)
    else timer = setTimeout(() => setPresent(undefined), productMotion.menuClose)
  }))
  media?.addEventListener('change', settle)
  onCleanup(() => {
    clearTimeout(timer)
    media?.removeEventListener('change', settle)
  })
  return { value: present, closing: () => value() === undefined && present() !== undefined }
}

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
