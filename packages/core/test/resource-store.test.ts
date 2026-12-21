import { describe, expect, it } from 'vitest'
import {
  createResourceStore,
  createSerialMutation,
  keepResourceEqual,
} from '../src/resource-store.js'

describe('ResourceStore', () => {
  it('bounds idle keys without detaching watchers or splitting pending reads', async () => {
    const store = createResourceStore()
    const owner = {}
    let notifications = 0
    const stop = store.subscribeKey(owner, 'visible', () => notifications++)
    store.seedValue({ owner, key: 'visible' }, 'selected')
    const read = store.sharedRead(owner, 'pending', async () => 1)
    const pending = read()
    for (const prefix of ['first', 'second']) {
      for (let i = 0; i < 2000; i++) {
        const key = `${prefix}:${i}`
        const release = store.subscribeKey(owner, key, () => {})
        store.seedValue({ owner, key }, i)
        release()
      }
      expect([...store.inspectEntries(owner)]).toHaveLength(258)
      expect(read()).toBe(pending)
      expect(store.getEntry(owner, 'visible')?.answer?.value).toBe('selected')
    }
    store.invalidateKeys(owner, key => key === 'visible')
    expect(notifications).toBe(1)
    stop()
    await pending
    expect([...store.inspectEntries(owner)]).toHaveLength(256)
  })

  it('retains answers per owner and key and supports conditional versionedRead 304 reuse', async () => {
    const store = createResourceStore()
    const owner = {}
    let calls = 0
    const read = store.versionedRead(owner, 'items', async (ctx) => {
      calls += 1
      if (ctx.etag === '"v1"') {
        return { kind: 'not-modified', etag: '"v1"', version: '1' }
      }
      return {
        kind: 'fresh',
        value: { rows: ['a', 'b'] },
        etag: '"v1"',
        version: '1',
      }
    })

    const first = await read()
    expect(first).toEqual({ rows: ['a', 'b'] })
    expect(calls).toBe(1)

    // While valid, returns cached reference without hitting network
    const second = await read()
    expect(second).toBe(first)
    expect(calls).toBe(1)

    // Invalidate without dropping ETag, triggering 304 conditional read
    store.invalidateKeys(owner, (key) => key === 'items')
    const third = await read()
    expect(third).toBe(first)
    expect(calls).toBe(2)
  })

  it('preserves structural reference equality via keepResourceEqual', () => {
    const prev = { a: 1, nested: ['x', 'y'] }
    const nextSame = { a: 1, nested: ['x', 'y'] }
    const nextDiff = { a: 1, nested: ['x', 'z'] }
    expect(keepResourceEqual(prev, nextSame)).toBe(prev)
    const merged = keepResourceEqual(prev, nextDiff) as typeof prev
    expect(merged).not.toBe(prev)
    expect(merged.nested).toEqual(['x', 'z'])
  })
})

describe('createSerialMutation', () => {
  it('serializes concurrent tasks strictly and recovers after rejections', async () => {
    const queue = createSerialMutation()
    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const p1 = queue.run(async () => {
      order.push('start-1')
      await firstGate
      order.push('fail-1')
      throw new Error('conflict')
    })
    const p2 = queue.run(async () => {
      order.push('run-2')
      return 42
    })

    expect(queue.pendingCount()).toBe(2)
    releaseFirst()
    await expect(p1).rejects.toThrow('conflict')
    await expect(p2).resolves.toBe(42)
    expect(queue.pendingCount()).toBe(0)
    expect(order).toEqual(['start-1', 'fail-1', 'run-2'])
  })
})
