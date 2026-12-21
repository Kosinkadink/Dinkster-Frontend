import { expect, it, vi } from 'vitest'
import {
  dataRead, invalidateMountsStore, invalidateOnConnectionLifecycle,
  invalidateOnMountsChanged, watchData,
} from '../src/data-invalidation.js'

it('shares scan event and fallback refreshes without delaying completion, real changes, or reconnect', async () => {
  vi.useFakeTimers()
  const owner = {}
  let revision = 0
  const load = vi.fn(async () => revision)
  const read = dataRead(owner, 'mounts', [], load, { versioned: true, live: false })
  const availability = vi.fn(async () => [{ status: revision < 2 ? 'missing' : 'available' }])
  const files = dataRead(owner, 'project-availability', [], availability, { versioned: true })
  let pending = read()
  const stop = watchData(read, () => { pending = read() })
  try {
    expect(await pending).toBe(0)
    await files()
    revision = 1
    invalidateOnMountsChanged(owner, true)
    expect(await pending).toBe(1)
    expect(await files()).toEqual([{ status: 'missing' }])
    revision = 2
    for (let index = 0; index < 20; index++) {
      invalidateOnMountsChanged(owner, true)
      invalidateMountsStore(owner, { progressOnly: true })
      await files()
    }
    await vi.advanceTimersByTimeAsync(999)
    expect(load).toHaveBeenCalledTimes(2)
    expect(availability).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toBe(2)
    expect(load).toHaveBeenCalledTimes(3)
    expect(await files()).toEqual([{ status: 'available' }])
    invalidateOnMountsChanged(owner, true)
    await vi.advanceTimersByTimeAsync(1000)
    await files()
    expect(availability).toHaveBeenCalledTimes(3)
    revision = 3
    invalidateMountsStore(owner, { progressOnly: true })
    invalidateOnMountsChanged(owner, false)
    expect(await pending).toBe(3)
    await files()
    expect(availability).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1000)
    expect(load).toHaveBeenCalledTimes(5)
    revision = 4
    invalidateOnConnectionLifecycle(owner, 'reconnect')
    expect(await pending).toBe(4)
    expect(load).toHaveBeenCalledTimes(6)

    const slowOwner = {}
    let resolve!: (value: number) => void
    const slowLoad = vi.fn(() => new Promise<number>((done) => { resolve = done }))
    const slowRead = dataRead(slowOwner, 'mounts', [], slowLoad, { versioned: true, live: false })
    const original = slowRead()
    const reload = vi.fn(() => { void slowRead() })
    const stopSlow = watchData(slowRead, reload)
    try {
      invalidateOnMountsChanged(slowOwner, true)
      await vi.advanceTimersByTimeAsync(1000)
      invalidateMountsStore(slowOwner, { progressOnly: true })
      expect(slowLoad).toHaveBeenCalledTimes(1)
      expect(reload).not.toHaveBeenCalled()
      resolve(5)
      expect(await original).toBe(5)
      await Promise.resolve()
      expect(slowLoad).toHaveBeenCalledTimes(2)
    } finally { stopSlow() }
  } finally { stop(); vi.useRealTimers() }
})
