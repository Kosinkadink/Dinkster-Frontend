import { render } from 'solid-js/web'
import { expect, it, vi } from 'vitest'
import { FrameRateStatus } from '../src/FrameRateStatus.js'

it('reports interval cadence and each sample maximum, excluding hidden-tab pauses', () => {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++next, callback)
    return next
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let work: Readonly<{ started: number; ended: number }> | undefined
  const tick = (timestamp: number, duration?: number) => {
    if (duration !== undefined) work = { started: timestamp + 1, ended: timestamp + 1 + duration }
    const callbacks = [...frames.values()]
    frames.clear()
    for (const callback of callbacks) callback(timestamp)
  }
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <FrameRateStatus frameWork={() => work} />, root)
  try {
    expect(root.textContent).toBe('Measuring frame rate...')
    for (const [timestamp, duration] of [[0, 1], [900, 7], [930, 0.5], [970, 4], [1000, 2]] as const) tick(timestamp, duration)
    expect(root.textContent).toBe('4 FPS / slowest 900.0 ms / work peak 7.0 ms')
    for (const timestamp of [1250, 1500, 1750, 2000]) tick(timestamp)
    expect(root.textContent).toBe('4 FPS / slowest 250.0 ms / work peak 0.0 ms')
    tick(2010)
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    tick(49000)
    expect(root.textContent).toBe('Measuring frame rate...')
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    for (const [timestamp, duration] of [[50000, 1.5], [50100, 2.5], [51000, 1]] as const) tick(timestamp, duration)
    expect(root.textContent).toBe('2 FPS / slowest 900.0 ms / work peak 2.5 ms')
    work = undefined
    for (const timestamp of [51250, 51500, 51750, 52000]) tick(timestamp)
    expect(root.textContent).toBe('4 FPS / slowest 250.0 ms / work peak - ms')
  } finally {
    dispose()
    root.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
