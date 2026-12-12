import { render } from 'solid-js/web'
import { expect, it, vi } from 'vitest'
import type { CanvasFrame } from '@dinkster/canvas'
import { FrameRateStatus } from '../src/FrameRateStatus.js'

it('observes painted cadence without idle work, retaining gesture stalls and excluding idle and hidden gaps', () => {
  vi.useFakeTimers()
  const request = vi.fn()
  vi.stubGlobal('requestAnimationFrame', request)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let listener: ((frame: CanvasFrame) => void) | undefined
  const onFrame = (next: (frame: CanvasFrame) => void) => {
    listener = next
    return () => { listener = undefined }
  }
  const tick = (timestamp: number, duration = 0, continuing = false, painted = true) => {
    listener?.({ timestamp, work: { started: timestamp + 1, ended: timestamp + 1 + duration }, continuing, painted })
  }
  const root = document.createElement('div')
  const canvas = document.createElement('canvas')
  canvas.className = 'graph-canvas'
  root.append(canvas)
  document.body.append(root)
  const status = document.createElement('div')
  root.append(status)
  const dispose = render(() => <FrameRateStatus onFrame={onFrame} />, status)
  const readout = () => status.querySelector('span')!
  try {
    expect(status.textContent).toBe('Measuring frame rate...')
    expect(vi.getTimerCount()).toBe(0)
    canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    tick(0, 1)
    vi.advanceTimersByTime(900)
    tick(900, 7)
    // A slow held drag must not be mistaken for an idle gap.
    tick(930, 0.5)
    tick(970, 4)
    tick(1000, 2)
    expect(status.textContent).toBe('4 FPS / slowest 900.0 ms / work peak 7.0 ms')
    window.dispatchEvent(new PointerEvent('pointerup'))
    vi.advanceTimersByTime(100)
    expect(readout().hasAttribute('data-held')).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(request).not.toHaveBeenCalled()
    // A short burst is measured over its actual span, not a whole second.
    tick(20000, 2)
    tick(20020, 8)
    tick(20100, 1)
    expect(readout().hasAttribute('data-held')).toBe(false)
    vi.advanceTimersByTime(100)
    expect(status.textContent).toBe('20 FPS / slowest 80.0 ms / work peak 8.0 ms')
    tick(30000, 12)
    vi.advanceTimersByTime(100)
    expect(status.textContent).toBe('20 FPS / slowest 80.0 ms / work peak 8.0 ms')
    tick(31000, 2, true)
    tick(31020, 3, true)
    vi.advanceTimersByTime(100)
    expect(readout().hasAttribute('data-held')).toBe(false)
    // Canceling an animation can leave a final callback that paints nothing.
    tick(31040, 9, false, false)
    vi.advanceTimersByTime(100)
    expect(readout().hasAttribute('data-held')).toBe(true)
    expect(status.textContent).toBe('50 FPS / slowest 20.0 ms / work peak 3.0 ms')
    expect(vi.getTimerCount()).toBe(0)
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    tick(49000)
    expect(listener).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    for (const [timestamp, duration] of [[50000, 1.5], [50100, 2.5], [51000, 1]] as const) tick(timestamp, duration)
    expect(status.textContent).toBe('2 FPS / slowest 900.0 ms / work peak 2.5 ms')
  } finally {
    dispose()
    root.remove()
    expect(listener).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
