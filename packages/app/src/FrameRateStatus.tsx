import { createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import type { CanvasFrame } from '@dinkster/canvas'
import { useAppMessage } from './locale.js'

/** Canvas cadence and callback work, observed without requesting frames. */
export function FrameRateStatus(props: { onFrame?: ((listener: (frame: CanvasFrame) => void) => () => void) | undefined } = {}) {
  const message = useAppMessage()
  const [sample, setSample] = createSignal<{ fps: number; slowest: number; work: number }>()
  const [held, setHeld] = createSignal(true)
  const [visible, setVisible] = createSignal(!document.hidden)
  onMount(() => {
    const visibility = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', visibility)
    onCleanup(() => document.removeEventListener('visibilitychange', visibility))
  })
  createEffect(() => {
    const subscribe = props.onFrame
    setSample(undefined)
    setHeld(true)
    if (!visible() || subscribe === undefined) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let pointerDown = false
    let continuing = false
    let previous: number | undefined
    let start: number | undefined
    let intervals = 0
    let slowest = 0
    let peakWork = 0
    const reset = () => {
      previous = start = undefined
      intervals = slowest = peakWork = 0
    }
    const publish = () => {
      if (intervals > 0 && previous !== undefined && start !== undefined && previous > start) {
        setSample({ fps: Math.round(intervals * 1000 / (previous - start)), slowest, work: peakWork })
      }
    }
    const finish = () => {
      timer = undefined
      // A held gesture or scheduled animation can stall without becoming idle.
      if (pointerDown || continuing) return
      publish()
      setHeld(true)
      reset()
    }
    const endSoon = () => {
      clearTimeout(timer)
      timer = setTimeout(finish, 100)
    }
    const unsubscribe = subscribe(({ timestamp, work, painted, continuing: next }) => {
      continuing = next
      if (!painted) {
        if (!continuing && previous !== undefined) endSoon()
        return
      }
      setHeld(false)
      if (previous !== undefined) {
        intervals++
        slowest = Math.max(slowest, timestamp - previous)
      }
      peakWork = Math.max(peakWork, work.ended - work.started)
      start ??= timestamp
      previous = timestamp
      if (timestamp - start >= 1000) {
        publish()
        start = timestamp
        intervals = slowest = peakWork = 0
      }
      endSoon()
    })
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('canvas.graph-canvas')) pointerDown = true
    }
    const up = () => {
      pointerDown = false
      if (previous !== undefined) endSoon()
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    window.addEventListener('blur', up)
    onCleanup(() => {
      clearTimeout(timer)
      unsubscribe()
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      window.removeEventListener('blur', up)
    })
  })
  return <span class="status-frame-rate" data-testid="frame-rate" data-held={held() ? '' : undefined} aria-live="off">
    {sample() ? message('shell.status.frameRate', {
      fps: sample()!.fps,
      slowest: sample()!.slowest.toFixed(1),
      work: sample()!.work.toFixed(1),
    }) : message('shell.status.frameRateMeasuring')}
  </span>
}
