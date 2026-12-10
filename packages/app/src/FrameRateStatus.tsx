import { createSignal, onCleanup, onMount } from 'solid-js'
import { useAppMessage } from './locale.js'

/** Page cadence and peak canvas callback work in each one-second sample. */
export function FrameRateStatus(props: { frameWork?: () => Readonly<{ started: number; ended: number }> | undefined } = {}) {
  const message = useAppMessage()
  const [sample, setSample] = createSignal<{ fps: number; slowest: number; work: number | undefined }>()
  onMount(() => {
    let frame: number | undefined
    let previous: number | undefined
    let start: number | undefined
    let intervals = 0
    let slowest = 0
    let peakWork = 0
    let lastWork: ReturnType<NonNullable<typeof props.frameWork>>
    const reset = () => {
      previous = start = undefined
      intervals = slowest = peakWork = 0
      lastWork = props.frameWork?.()
      setSample(undefined)
    }
    const tick = (timestamp: number) => {
      frame = undefined
      if (document.hidden) return
      const work = props.frameWork?.()
      if (work !== lastWork) {
        if (work !== undefined) peakWork = Math.max(peakWork, work.ended - work.started)
        lastWork = work
      }
      if (previous !== undefined) {
        intervals++
        slowest = Math.max(slowest, timestamp - previous)
      }
      start ??= timestamp
      previous = timestamp
      const elapsed = timestamp - start
      if (elapsed >= 1000) {
        setSample({ fps: Math.round(intervals * 1000 / elapsed), slowest, work: work === undefined ? undefined : peakWork })
        start = timestamp
        intervals = slowest = peakWork = 0
      }
      frame = requestAnimationFrame(tick)
    }
    const visibility = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      reset()
      if (!document.hidden) frame = requestAnimationFrame(tick)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    onCleanup(() => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', visibility)
    })
  })
  return <span data-testid="frame-rate" aria-live="off">
    {sample() ? message('shell.status.frameRate', {
      fps: sample()!.fps,
      slowest: sample()!.slowest.toFixed(1),
      work: sample()!.work?.toFixed(1) ?? '-',
    }) : message('shell.status.frameRateMeasuring')}
  </span>
}
