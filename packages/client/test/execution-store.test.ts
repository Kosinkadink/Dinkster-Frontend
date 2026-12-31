/**
 * ExecutionStore replay tests: five recorded normalized event streams pin
 * the store's terminal state per scenario without a protocol adapter.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DinksterNormalizer, asConnectionId, asPromptId, type NormalizedEvent } from '@dinkster/core'
import { ExecutionStore } from '../src/index.js'

const fixtures = JSON.parse(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'fixtures/recorded-store-events.json'), 'utf8',
)) as Record<string, StreamFixture>

interface StreamFixture {
  readonly scenario: string
  readonly submits: readonly { status: number; body: Record<string, unknown> }[]
  readonly events: readonly NormalizedEvent[]
}

const readStream = (name: string): StreamFixture =>
  structuredClone(fixtures[name]!)

function replay(name: string): { store: ExecutionStore; fixture: StreamFixture } {
  const fixture = readStream(name)
  const store = new ExecutionStore()
  for (const event of fixture.events) store.apply(event)
  return { store, fixture }
}

const promptIdOf = (f: StreamFixture, i = 0): string =>
  f.submits[i]!.body['prompt_id'] as string

describe('reported progress lines', () => {
  it('retains actual reports and their first arrival across later output and node exit', () => {
    const store = new ExecutionStore()
    const connection = asConnectionId('local')
    const execution = { connection, prompt: asPromptId('reports') }
    let now = 1000
    const normalizer = new DinksterNormalizer(connection, () => now)
    const receive = (wire: Parameters<typeof normalizer.normalize>[0]): void => {
      for (const event of normalizer.normalize(wire)) store.apply(event)
    }
    receive({ type: 'run_started', jobId: 'reports' })
    receive({ type: 'node_event', jobId: 'reports', nodeId: 'sampler', event: 'log', seq: 7, data: { level: 'info', message: 'Before progress' } })
    receive({ type: 'node_event', jobId: 'reports', nodeId: 'sampler', event: 'progress', data: { step: 2, total: 17, text: 'Sampling' } })
    now = 2600
    receive({ type: 'node_event', jobId: 'reports', nodeId: 'decoder', event: 'progress', data: { step: 3, text: 'Decoding' } })
    now = 4000
    receive({ type: 'node_event', jobId: 'reports', nodeId: 'sampler', event: 'progress', data: { step: 8, total: 17, text: 'Refining' } })
    store.apply({ kind: 'nodeStates', execution, timestamp: 5000, snapshot: true, nodes: { sampler: { state: 'running', value: 0.1 } } })
    expect(store.get(execution)?.progressReports).toEqual({
      sampler: { step: 8, total: 17, text: 'Refining', startedAt: 1000, updatedAt: 4000, initialStep: 2, afterLogSeq: 7 },
      decoder: { step: 3, text: 'Decoding', startedAt: 2600, updatedAt: 2600, initialStep: 3, afterLogSeq: 7 },
    })
    now = 7000
    receive({ type: 'node_finished', jobId: 'reports', nodeId: 'sampler' })
    expect(store.get(execution)?.progressReports?.['sampler']).toEqual({
      step: 8, total: 17, text: 'Refining', startedAt: 1000, updatedAt: 4000, initialStep: 2, afterLogSeq: 7, endedAt: 7000,
    })
    expect(store.get(execution)?.logs.map((log) => log.message)).toEqual(['Before progress'])
    now = 8000
    receive({ type: 'node_started', jobId: 'reports', nodeId: 'sampler' })
    receive({ type: 'node_event', jobId: 'reports', nodeId: 'sampler', event: 'progress', data: { step: 1, total: 3 } })
    expect(store.get(execution)?.progressReports?.['sampler']).toEqual({
      step: 1, total: 3, startedAt: 8000, updatedAt: 8000, initialStep: 1, afterLogSeq: 7,
    })
  })
})

describe('connection queue status', () => {
  it('settles cancelled iteration children without changing completed outputs or sibling rounds', () => {
    const store = new ExecutionStore()
    const connection = asConnectionId('local')
    const execution = { connection, prompt: asPromptId('failed-repeat') }
    const normalizer = new DinksterNormalizer(connection, () => 17)
    const receive = (wire: Parameters<typeof normalizer.normalize>[0]): void => {
      for (const event of normalizer.normalize(wire)) store.apply(event)
    }
    receive({ type: 'region_expanded', jobId: 'failed-repeat', nodeId: 'r', detail: { kind: 'repeat', binding: 'zip', iterations: 4 } })
    for (const id of ['r[0]/active', 'r[0]/finished', 'r[0]/nested[2]/active', 'r[1]/failed', 'r[10]/active']) {
      receive({ type: 'node_started', jobId: 'failed-repeat', nodeId: id })
    }
    receive({ type: 'node_finished', jobId: 'failed-repeat', nodeId: 'r[0]/finished', detail: { outputs: { value: { typeId: 'INT', value: 19 } } } })
    receive({ type: 'node_failed', jobId: 'failed-repeat', nodeId: 'r[1]/failed' })
    receive({ type: 'region_iteration_finished', jobId: 'failed-repeat', nodeId: 'r', detail: { iteration: 1, status: 'failed' } })
    receive({ type: 'region_iteration_finished', jobId: 'failed-repeat', nodeId: 'r', detail: { iteration: 0, status: 'cancelled' } })
    receive({ type: 'region_iteration_finished', jobId: 'failed-repeat', nodeId: 'r', detail: { iteration: 2, status: 'completed' } })
    const state = store.get(execution)!
    expect(state.regions['r']!.iterationStates).toEqual({ 0: 'cancelled', 1: 'failed', 2: 'completed' })
    expect(state.roundFinishedAt).toEqual({ 'r[2]': 17 })
    expect(state.nodes).toMatchObject({
      'r[0]/active': { state: 'skipped' },
      'r[0]/finished': { state: 'done', outputs: { value: { typeId: 'INT', value: 19 } } },
      'r[0]/nested[2]/active': { state: 'skipped' },
      'r[1]/failed': { state: 'error' },
      'r[10]/active': { state: 'running' },
    })
  })

  it('retires unfinished siblings only when their own job fails, including across reconnect', () => {
    const store = new ExecutionStore()
    const connection = asConnectionId('local')
    const execution = { connection, prompt: asPromptId('decode') }
    const normalizer = new DinksterNormalizer(connection, () => 17)
    const receive = (wire: Parameters<typeof normalizer.normalize>[0]): void => {
      for (const event of normalizer.normalize(wire)) store.apply(event)
    }
    for (const jobId of ['decode', 'other']) receive({ type: 'node_started', jobId, nodeId: 'slow' })
    receive({ type: 'node_finished', jobId: 'decode', nodeId: 'source', detail: { outputs: { out: { typeId: 'INT', value: 42 } } } })
    receive({ type: 'node_failed', jobId: 'decode', nodeId: 'bad' })
    expect(store.get(execution)?.nodes['slow']?.state).toBe('running')
    receive({ type: 'job_state', jobId: 'decode', state: 'failed', error: { nodeId: 'bad', message: 'decode failed' },
      nodeStates: { source: 'completed', slow: 'interrupted', recovered: 'completed', bad: 'failed' },
    })
    expect(store.get(execution)?.nodes['slow']).toBeUndefined()
    store.apply({ kind: 'nodeStates', execution, timestamp: 18, snapshot: true, nodes: { slow: { state: 'running' }, cached: { state: 'cached' } } })
    expect(store.get(execution)?.nodes).toEqual({
      source: { state: 'done', outputs: { out: { typeId: 'INT', value: 42 } } },
      bad: { state: 'error' }, cached: { state: 'cached' }, recovered: { state: 'done' },
    })
    expect(store.get(execution)?.errors[0]?.message).toBe('decode failed')
    expect(store.get({ connection, prompt: asPromptId('other') })?.nodes['slow']?.state).toBe('running')
  })

  it('keeps cancellation distinct from failure and stops late node progress', () => {
    const store = new ExecutionStore()
    const connection = asConnectionId('local')
    const execution = { connection, prompt: asPromptId('cancel-me') }
    const normalizer = new DinksterNormalizer(connection)
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.apply({ kind: 'nodeStates', execution, timestamp: 2, nodes: {
      active: { state: 'running', value: 0.35 }, finished: { state: 'done' },
    } })
    for (const event of normalizer.normalize({ type: 'job_state', jobId: 'cancel-me', state: 'cancelled' })) store.apply(event)
    store.apply({ kind: 'nodeStates', execution, timestamp: 4, nodes: { active: { state: 'running', value: 0.9 } } })
    store.markLost(execution)
    expect(store.get(execution)).toMatchObject({
      status: 'cancelled', nodes: { active: { state: 'skipped' }, finished: { state: 'done' } }, errors: [],
    })
    expect(store.isProvisionallyLost(execution)).toBe(false)
  })

  it('keeps exact native queue counts per connection across empty and missing updates', () => {
    const store = new ExecutionStore()
    const first = asConnectionId('first')
    const second = asConnectionId('second')
    const firstNormalizer = new DinksterNormalizer(first)
    const secondNormalizer = new DinksterNormalizer(second)
    for (const event of firstNormalizer.normalize({ type: 'queue_state', queued: 5 })) store.apply(event)
    for (const event of secondNormalizer.normalize({ type: 'queue_state', queued: 2 })) store.apply(event)
    expect(store.queueRemaining.get()).toEqual(new Map([[first, 5], [second, 2]]))
    for (const event of firstNormalizer.normalize({ type: 'queue_state', queued: 0 })) store.apply(event)
    for (const event of secondNormalizer.normalize({ type: 'queue_state' })) store.apply(event)
    expect(store.queueRemaining.get()).toEqual(new Map([[first, 0], [second, 2]]))
    expect(store.executions.get().size).toBe(0)
  })
})

it('names refused secrets and repairs only existing refusals on that connection without erasing history', () => {
  const store = new ExecutionStore()
  const local = asConnectionId('local')
  const remote = asConnectionId('remote')
  const artifact = { prompt: { caption: { class_type: 'Caption', inputs: { credential: 'caption-service' } } } } as never
  const refuse = (connection: typeof local, prompt: string) => {
    const ref = { connection, prompt: asPromptId(prompt) }
    store.apply({ kind: 'error', execution: ref, runtimeNodeId: 'caption', timestamp: 1,
      detail: { exceptionType: 'execution', exceptionMessage: 'The service refused this secret.', traceback: [],
        hints: [{ code: 'secret-rejected', inputId: 'credential', message: 'The service refused this secret.' }] } })
    // Socket errors can arrive before the submission returns its compiled artifact.
    store.register(ref, artifact)
    return ref
  }
  const first = refuse(local, 'first')
  const other = refuse(remote, 'other')
  expect(store.get(first)!.errors[0]!.message).toBe('The service refused the secret "caption-service".')
  expect(store.get(first)!.errors[0]!.runtime!.hints![0]!.message).toBe('The service refused the secret "caption-service".')
  store.resolveSecretErrors(local, 'different-service')
  expect(store.get(first)!.resolvedSecretErrors).toBeUndefined()
  const sameConnection = refuse(local, 'same-connection')
  store.resolveSecretErrors(local, 'caption-service', { execution: first, runtimeId: 'another', inputId: 'credential' })
  store.resolveSecretErrors(local, 'caption-service', { execution: first, runtimeId: 'caption', inputId: 'other' })
  expect(store.get(first)!.resolvedSecretErrors).toBeUndefined()
  store.resolveSecretErrors(local, 'caption-service', { execution: first, runtimeId: 'caption', inputId: 'credential' })
  expect(store.get(first)!.resolvedSecretErrors).toEqual([store.get(first)!.errors[0]])
  expect(store.get(first)!.errors).toHaveLength(1)
  expect(store.get(sameConnection)!.resolvedSecretErrors).toBeUndefined()
  expect(store.get(other)!.resolvedSecretErrors).toBeUndefined()
  store.resolveSecretErrors(local, 'caption-service')
  expect(store.get(first)!.resolvedSecretErrors).toEqual(store.get(first)!.errors)
  expect(store.get(first)!.status).toBe('error')
  expect(store.get(first)!.errors).toHaveLength(1)
  expect(store.get(other)!.resolvedSecretErrors).toBeUndefined()
  const next = refuse(local, 'next')
  expect(store.get(next)!.resolvedSecretErrors).toBeUndefined()
})

describe('attributed previews', () => {
  const C0 = asConnectionId('c0')
  const exec = (prompt: string) => ({ connection: C0, prompt: asPromptId(prompt) })

  function storeWith(prompts: readonly string[]): ExecutionStore {
    const store = new ExecutionStore()
    for (const p of prompts) {
      store.apply({ kind: 'started', execution: exec(p), timestamp: 0 })
    }
    return store
  }

  const frame = (prompt: string, node: string | undefined, byte: number, timestamp = 1) => ({
    kind: 'preview' as const,
    execution: exec(prompt),
    timestamp,
    ...(node !== undefined ? { runtimeNodeId: node } : {}),
    channel: 'comfy/preview-image',
    payload: new Uint8Array([byte]).buffer,
  })

  it('stores attributed frames per runtime node; newer replaces same node only', () => {
    const store = storeWith(['p1'])
    store.apply(frame('p1', '3', 1, 1))
    store.apply(frame('p1', '5', 2, 2))
    store.apply(frame('p1', '3', 9, 3))
    const state = store.get(exec('p1'))!
    expect(Object.keys(state.previews).sort()).toEqual(['3', '5'])
    expect(new Uint8Array(state.previews['3']!['']!.payload as ArrayBuffer)[0]).toBe(9)
    expect(new Uint8Array(state.previews['5']!['']!.payload as ArrayBuffer)[0]).toBe(2)
    expect(state.lastPreview).toBeUndefined()
  })

  it('keeps unattributed frames on lastPreview, not in previews', () => {
    const store = storeWith(['p1'])
    store.apply(frame('p1', undefined, 7))
    const state = store.get(exec('p1'))!
    expect(state.previews).toEqual({})
    expect(new Uint8Array(state.lastPreview!.payload as ArrayBuffer)[0]).toBe(7)
  })

  it('concurrent executions cannot cross-contaminate previews', () => {
    const store = storeWith(['p1', 'p2'])
    store.apply(frame('p1', '3', 1))
    store.apply(frame('p2', '3', 2))
    expect(new Uint8Array(store.get(exec('p1'))!.previews['3']!['']!.payload as ArrayBuffer)[0]).toBe(1)
    expect(new Uint8Array(store.get(exec('p2'))!.previews['3']!['']!.payload as ArrayBuffer)[0]).toBe(2)
  })

  describe('frame rings', () => {
    const ringFrame = (
      node: string,
      byte: number,
      ring: { frameIndex?: number; frameCount?: number; fps?: number },
      timestamp = 1,
    ) => ({ ...frame('p1', node, byte, timestamp), ...ring })

    const slotByte = (store: ExecutionStore, node: string, slot: number): number =>
      new Uint8Array(
        store.get(exec('p1'))!.previewRings![node]!['']!.frames[slot]!.payload as ArrayBuffer,
      )[0]!

    it('assembles a ring keyed by frameIndex and replaces slots in place', () => {
      const store = storeWith(['p1'])
      store.apply(ringFrame('3', 10, { frameIndex: 0, frameCount: 4, fps: 16 }, 1))
      store.apply(ringFrame('3', 11, { frameIndex: 2, frameCount: 4, fps: 16 }, 2))
      store.apply(ringFrame('3', 12, { frameIndex: 0, frameCount: 4, fps: 16 }, 3))
      const ring = store.get(exec('p1'))!.previewRings!['3']!['']!
      expect(ring.frameCount).toBe(4)
      expect(ring.fps).toBe(16)
      expect(Object.keys(ring.frames).sort()).toEqual(['0', '2'])
      expect(slotByte(store, '3', 0)).toBe(12)
      expect(slotByte(store, '3', 2)).toBe(11)
      // The plain single-image preview still tracks the latest frame.
      expect(new Uint8Array(store.get(exec('p1'))!.previews['3']!['']!.payload as ArrayBuffer)[0]).toBe(12)
    })

    it('a changed frameCount resets accumulated slots', () => {
      const store = storeWith(['p1'])
      store.apply(ringFrame('3', 1, { frameIndex: 0, frameCount: 4, fps: 16 }))
      store.apply(ringFrame('3', 2, { frameIndex: 1, frameCount: 8, fps: 16 }))
      const ring = store.get(exec('p1'))!.previewRings!['3']!['']!
      expect(ring.frameCount).toBe(8)
      expect(Object.keys(ring.frames)).toEqual(['1'])
    })

    it('a still frame without ring addressing drops the stale ring', () => {
      const store = storeWith(['p1'])
      store.apply(ringFrame('3', 1, { frameIndex: 0, frameCount: 4, fps: 16 }, 1))
      store.apply(frame('p1', '3', 9, 2))
      const state = store.get(exec('p1'))!
      expect(state.previewRings!['3']).toBeUndefined()
      expect(new Uint8Array(state.previews['3']!['']!.payload as ArrayBuffer)[0]).toBe(9)
    })

    it.each(['completed', 'interrupted', 'error'] as const)(
      'a terminal execution (%s) releases its rings but keeps the stills',
      (kind) => {
        const store = storeWith(['p1'])
        store.apply(ringFrame('3', 1, { frameIndex: 0, frameCount: 4, fps: 16 }, 1))
        store.apply(
          kind === 'error'
            ? {
                kind, execution: exec('p1'), timestamp: 2,
                detail: { exceptionType: 'Boom', exceptionMessage: 'boom', traceback: [] },
              }
            : { kind, execution: exec('p1'), timestamp: 2 },
        )
        const state = store.get(exec('p1'))!
        expect(state.previewRings).toBeUndefined()
        expect(state.previews['3']).toBeDefined()
      },
    )

    it('retains independently indexed untimed image batches after completion, but releases timed animation', () => {
      const store = storeWith(['p1'])
      store.apply({ ...ringFrame('3', 11, { frameIndex: 0, frameCount: 2 }), stream: 'image_a' })
      store.apply({ ...ringFrame('3', 12, { frameIndex: 1, frameCount: 2 }), stream: 'image_a' })
      store.apply({ ...ringFrame('3', 21, { frameIndex: 0, frameCount: 3 }), stream: 'image_b' })
      store.apply({ ...ringFrame('3', 99, { frameIndex: 0, frameCount: 4, fps: 16 }), stream: 'animation' })
      store.apply({ kind: 'completed', execution: exec('p1'), timestamp: 2 })
      store.apply({ ...ringFrame('3', 23, { frameIndex: 2, frameCount: 3 }, 3), stream: 'image_b' })
      const streams = store.get(exec('p1'))!.previewRings!['3']!
      expect(Object.keys(streams).sort()).toEqual(['image_a', 'image_b'])
      expect(streams.image_a!.frameCount).toBe(2)
      expect(Object.keys(streams.image_a!.frames)).toEqual(['0', '1'])
      expect(streams.image_b!.frameCount).toBe(3)
      expect(Object.keys(streams.image_b!.frames)).toEqual(['0', '2'])
      expect(new Uint8Array(streams.image_a!.frames[0]!.payload as ArrayBuffer)[0]).toBe(11)
      expect(new Uint8Array(streams.image_b!.frames[2]!.payload as ArrayBuffer)[0]).toBe(23)
    })

    it('evicts completed image batches under the preview budget without rebuilding them from late frames', () => {
      const store = storeWith(['p1', 'p2', 'p3'])
      for (const [index, prompt] of ['p1', 'p2', 'p3'].entries()) {
        store.apply({ ...frame(prompt, '3', 1), stream: 'image_a', frameIndex: 0, frameCount: 2,
          payload: new ArrayBuffer(32 * 1024 * 1024) })
        store.apply({ kind: 'completed', execution: exec(prompt), timestamp: index + 2 })
      }
      expect(store.get(exec('p1'))!.previewRings).toBeUndefined()
      expect(store.get(exec('p2'))!.previewRings!['3']!.image_a!.frameCount).toBe(2)
      expect(store.get(exec('p3'))!.previewRings!['3']!.image_a!.frameCount).toBe(2)
      store.apply({ ...frame('p1', '3', 2, 5), stream: 'image_a', frameIndex: 1, frameCount: 2 })
      expect(store.get(exec('p1'))!.previewRings).toBeUndefined()
    })

  })

  describe('multi-stream frames', () => {
    const streamFrame = (
      node: string,
      byte: number,
      stream: string,
      ring: { frameIndex?: number; frameCount?: number; fps?: number } = {},
      timestamp = 1,
    ) => ({ ...frame('p1', node, byte, timestamp), stream, ...ring })

    it('retains one still per stream on the same node', () => {
      const store = storeWith(['p1'])
      store.apply(streamFrame('3', 1, 'video', {}, 1))
      store.apply(streamFrame('3', 2, 'audio', {}, 2))
      store.apply(streamFrame('3', 3, 'video', {}, 3))
      const node = store.get(exec('p1'))!.previews['3']!
      expect(Object.keys(node).sort()).toEqual(['audio', 'video'])
      expect(new Uint8Array(node['video']!.payload as ArrayBuffer)[0]).toBe(3)
      expect(new Uint8Array(node['audio']!.payload as ArrayBuffer)[0]).toBe(2)
    })

    it('a still on one stream never drops another stream\'s ring', () => {
      const store = storeWith(['p1'])
      store.apply(streamFrame('3', 1, 'video', { frameIndex: 0, frameCount: 4, fps: 16 }, 1))
      store.apply(streamFrame('3', 2, 'audio', {}, 2))
      const state = store.get(exec('p1'))!
      expect(state.previewRings!['3']!['video']!.frameCount).toBe(4)
      expect(new Uint8Array(state.previews['3']!['audio']!.payload as ArrayBuffer)[0]).toBe(2)
    })

  })
})

describe('bounded execution activity', () => {
  const C0 = asConnectionId('c0')
  const execution = (prompt: string) => ({ connection: C0, prompt: asPromptId(prompt) })
  const activity = (prompt: string, index: number) => ({
    kind: 'activity' as const,
    execution: execution(prompt),
    timestamp: index,
    activity: {
      kind: 'cache_miss' as const,
      nodeId: `node-${index}`,
      reason: 'first-seen',
    },
  })

  it('isolates activity from foreign and previous runs', () => {
    const store = new ExecutionStore()
    store.apply(activity('previous', 1))
    store.apply(activity('foreign', 2))
    store.apply(activity('current', 3))
    expect(store.get(execution('current'))!.activities).toEqual([activity('current', 3).activity])
    expect(store.get(execution('previous'))!.activities).toEqual([activity('previous', 1).activity])
    expect(store.get(execution('foreign'))!.activities).toEqual([activity('foreign', 2).activity])
  })
})

describe('execution semantics display facts', () => {
  const C0 = asConnectionId('c0')
  const execution = { connection: C0, prompt: asPromptId('semantics') }

  it('keeps one blocked reason per node and child progress under its parent', () => {
    const store = new ExecutionStore()
    store.apply({
      kind: 'nodeBlocked', execution, timestamp: 1, runtimeNodeId: 'parent.0.0.child',
      blocked: { origin: 'source/value', message: 'source produced no value', displayRuntimeNodeId: 'parent' },
    })
    store.apply({
      kind: 'nodeBlocked', execution, timestamp: 2, runtimeNodeId: 'parent.0.0.child',
      blocked: { origin: 'alternate/value', message: 'latest root absence', displayRuntimeNodeId: 'parent' },
    })
    store.apply({
      kind: 'nodeExpanded', execution, timestamp: 3, runtimeNodeId: 'parent.0.0.child',
      expansion: { children: ['parent.0.0.child/left', 'parent.0.0.child/right'], childCount: 2, displayRuntimeNodeId: 'parent' },
    })
    store.apply({
      kind: 'nodeStates', execution, timestamp: 4,
      nodes: {
        'parent/left': { state: 'done', parentRuntimeNodeId: 'parent', displayRuntimeNodeId: 'parent' },
        'parent/right': { state: 'running', parentRuntimeNodeId: 'parent', displayRuntimeNodeId: 'parent' },
      },
    })
    const state = store.get(execution)!
    expect(state.blockedNodes).toEqual({
      'parent.0.0.child': { origin: 'alternate/value', message: 'latest root absence', displayRuntimeNodeId: 'parent' },
    })
    expect(state.expandedNodes['parent.0.0.child']).toEqual({
      children: ['parent.0.0.child/left', 'parent.0.0.child/right'], childCount: 2, displayRuntimeNodeId: 'parent',
    })
    expect(state.nodes['parent/left']?.state).toBe('done')
    expect(state.nodes['parent/right']?.state).toBe('running')
    expect(state.nodes['parent/right']).toMatchObject({
      parentRuntimeNodeId: 'parent', displayRuntimeNodeId: 'parent',
    })
  })
})

describe('bounded execution value diagnostics', () => {
  const C0 = asConnectionId('c0')
  const execution = { connection: C0, prompt: asPromptId('diagnostics') }
  const alpha = (index: number) => ({
    code: 'alpha_dropped' as const,
    nodeId: 'outer[0]/inner[2]/composite',
    outputId: `output-${index}`,
    inputIds: ['foreground', 'mask'],
  })
  const event = (diagnostics: readonly ReturnType<typeof alpha>[], timestamp = 1) => ({
    kind: 'valueDiagnostics' as const,
    execution,
    timestamp,
    diagnostics,
  })

  it('deduplicates live and replayed diagnostics while preserving nested runtime ids', () => {
    const store = new ExecutionStore()
    store.apply(event([alpha(1), alpha(1)]))
    store.apply(event([alpha(1)], 2))
    expect(store.get(execution)!.valueDiagnostics).toEqual([alpha(1)])
  })

  it('keeps coercion loss distinct from output loss while deduplicating both on replay', () => {
    const store = new ExecutionStore()
    const output = { ...alpha(1), inputIds: ['foreground'] }
    const coercion = { code: output.code, nodeId: output.nodeId, outputId: output.outputId, inputId: 'foreground' }
    for (const timestamp of [1, 2]) {
      store.apply({ kind: 'valueDiagnostics', execution, timestamp, diagnostics: [output, coercion] })
    }
    expect(store.get(execution)!.valueDiagnostics).toEqual([output, coercion])
  })

  it('does not change terminal status or cached node state', () => {
    const store = new ExecutionStore()
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 1,
      nodes: { 'outer[0]/inner[2]/composite': { state: 'cached' } },
    })
    store.apply({ kind: 'completed', execution, timestamp: 2 })
    store.apply(event([alpha(1)], 3))
    const state = store.get(execution)!
    expect(state.status).toBe('completed')
    expect(state.nodes['outer[0]/inner[2]/composite']!.state).toBe('cached')
    expect(state.endedAt).toBe(2)
    expect(state.errors).toEqual([])
  })
})

describe('bounded execution logs', () => {
  const C0 = asConnectionId('c0')
  const execution = (prompt: string) => ({ connection: C0, prompt: asPromptId(prompt) })
  const log = (prompt: string, index: number, extra: Record<string, unknown> = {}) => ({
    kind: 'log' as const,
    execution: execution(prompt),
    timestamp: index,
    level: 'info' as const,
    message: `line ${index}`,
    seq: index,
    ...extra,
  })

  it('appends log entries in arrival order with metadata preserved', () => {
    const store = new ExecutionStore()
    store.apply(log('run', 1))
    store.apply(log('run', 2, {
      runtimeNodeId: 'sampler',
      origin: 'logging',
      logger: 'dinkster.engine',
      pythonLevel: 'ERROR',
      seq: 9,
    }))
    const state = store.get(execution('run'))!
    expect(state.logs).toEqual([
      { level: 'info', message: 'line 1', timestamp: 1, seq: 1 },
      {
        level: 'info',
        message: 'line 2',
        timestamp: 2,
        runtimeNodeId: 'sampler',
        origin: 'logging',
        logger: 'dinkster.engine',
        pythonLevel: 'ERROR',
        seq: 9,
      },
    ])
    expect(state.logsDropped).toBe(0)
  })

  it('applies a record with a given seq exactly once regardless of arrival clock', () => {
    const store = new ExecutionStore()
    store.apply(log('run', 1, { seq: 4 }))
    // Same record normalized by another window: same seq, later arrival clock.
    store.apply(log('run', 99, { seq: 4 }))
    store.apply(log('run', 2, { seq: 5 }))
    store.apply(log('run', 3, { seq: 5 }))
    const state = store.get(execution('run'))!
    expect(state.logs.map((entry) => entry.seq)).toEqual([4, 5])
    expect(state.logsDropped).toBe(0)
  })

  it('an unseen lower seq arriving late fills its gap in seq order', () => {
    const store = new ExecutionStore()
    store.apply(log('run', 1, { seq: 4 }))
    store.apply(log('run', 2, { seq: 6 }))
    // The live socket dropped seq 5; a replay delivers it after seq 6.
    store.apply(log('run', 100, { seq: 5 }))
    // A second delivery of the gap-fill is still a duplicate.
    store.apply(log('run', 101, { seq: 5 }))
    const state = store.get(execution('run'))!
    expect(state.logs.map((entry) => entry.seq)).toEqual([4, 5, 6])
    expect(state.logsDropped).toBe(0)
  })

  it('prefers backend emit time over normalizer arrival time', () => {
    const store = new ExecutionStore()
    store.apply(log('run', 5, { emittedAt: 1755772800250 }))
    expect(store.get(execution('run'))!.logs[0]!.timestamp).toBe(1755772800250)
  })

  it('retains at most 2000 log entries per run in FIFO order and counts drops', () => {
    const store = new ExecutionStore()
    for (let index = 0; index < 2005; index += 1) store.apply(log('run', index))
    const state = store.get(execution('run'))!
    expect(state.logs).toHaveLength(2000)
    expect(state.logs[0]!.message).toBe('line 5')
    expect(state.logs[1999]!.message).toBe('line 2004')
    expect(state.logsDropped).toBe(5)
  })

  it('isolates logs between runs', () => {
    const store = new ExecutionStore()
    store.apply(log('a', 1))
    store.apply(log('b', 2))
    expect(store.get(execution('a'))!.logs).toHaveLength(1)
    expect(store.get(execution('b'))!.logs).toHaveLength(1)
  })
})

describe('CL4 terminal transition hardening', () => {
  const execution = { connection: asConnectionId('c0'), prompt: asPromptId('terminal') }

  it('keeps authoritative terminal states absorbing while hydrating output', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'completed', execution, timestamp: 1 })
    store.apply({ kind: 'started', execution, timestamp: 2 })
    store.apply({ kind: 'nodeOutput', execution, timestamp: 3, runtimeNodeId: '1', output: { value: 7 } })
    expect(store.get(execution)!.status).toBe('completed')
    expect(store.get(execution)!.outputs['1']).toEqual({ value: 7 })
  })

  it('allows an authoritative terminal result to supersede inferred loss', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.markLost(execution, 2)
    store.apply({ kind: 'completed', execution, timestamp: 3 })
    expect(store.get(execution)!.status).toBe('completed')
  })

  it('CL4 a live started event revives a provisionally lost run and retracts the warning', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.markLost(execution, 2)
    expect(store.get(execution)!.errors.some((d) => d.code === 'execution.lost')).toBe(true)
    store.apply({ kind: 'started', execution, timestamp: 3 })
    const state = store.get(execution)!
    expect(state.status).toBe('running')
    expect(state.endedAt).toBeUndefined()
    expect(state.errors.some((d) => d.code === 'execution.lost')).toBe(false)
  })

  it('FR-5 live node progress revives a provisionally lost run like started does', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.markLost(execution, 2)
    // A resumed run's first event after a gap can be a node update - there
    // is never a second run_started to trigger the started revival path.
    store.apply({ kind: 'nodeStates', execution, timestamp: 3, nodes: { n1: { state: 'running' } } })
    const state = store.get(execution)!
    expect(state.status).toBe('running')
    expect(state.endedAt).toBeUndefined()
    expect(state.nodes['n1']).toEqual({ state: 'running' })
    expect(state.errors.some((d) => d.code === 'execution.lost')).toBe(false)
  })

  it('keeps execution attribution through detail-less progress and a runtime failure', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 2,
      nodes: { sample: { state: 'running', executionArm: 'comfyui', provider: 'vision.depth.v3', pack: 'vision-pack', worker: 'render-box' } },
    })
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 3,
      nodes: { sample: { state: 'running', value: 0.5, max: 2 } },
    })
    expect(store.get(execution)!.nodes['sample']).toEqual({
      state: 'running',
      value: 0.5,
      max: 2,
      executionArm: 'comfyui',
      provider: 'vision.depth.v3',
      pack: 'vision-pack',
      worker: 'render-box',
    })
    store.apply({
      kind: 'error',
      execution,
      timestamp: 4,
      runtimeNodeId: 'sample',
      detail: {
        exceptionType: 'RuntimeError',
        exceptionMessage: 'failed',
        traceback: [],
      },
    })
    expect(store.get(execution)!.nodes['sample']).toEqual({
      state: 'error',
      executionArm: 'comfyui',
      provider: 'vision.depth.v3',
      pack: 'vision-pack',
      worker: 'render-box',
    })
  })

  it('FR-6 a snapshot merges conservatively: fills gaps, upgrades to terminal, never regresses', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 2,
      nodes: { done: { state: 'done' }, live: { state: 'running', value: 0.5, max: 10 } },
    })
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 3,
      snapshot: true,
      nodes: {
        done: { state: 'running' }, // stale: fetched before the live terminal
        live: { state: 'running' }, // stale: no progress detail
        gap: { state: 'done' }, // finished during the WS gap: only here
        upgraded: { state: 'running', executionArm: 'native', worker: 'local' },
      },
    })
    const nodes = store.get(execution)!.nodes
    expect(nodes['done']).toEqual({ state: 'done' }) // never regressed
    expect(nodes['live']).toEqual({ state: 'running', value: 0.5, max: 10 }) // progress kept
    expect(nodes['gap']).toEqual({ state: 'done' }) // gap filled
    expect(nodes['upgraded']).toEqual({ state: 'running', executionArm: 'native', worker: 'local' }) // unknown node filled
    // A snapshot terminal upgrades a live running state (the gap-fill case).
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 4,
      snapshot: true,
      nodes: { upgraded: { state: 'done' } },
    })
    expect(store.get(execution)!.nodes['upgraded']).toEqual({
      state: 'done',
      executionArm: 'native',
      worker: 'local',
    })
    // LIVE events keep overwrite semantics: a rerun legitimately moves
    // done -> running, which a snapshot must never do.
    store.apply({ kind: 'nodeStates', execution, timestamp: 5, nodes: { done: { state: 'running' } } })
    expect(store.get(execution)!.nodes['done']).toEqual({ state: 'running' })
  })

  it('FR-6 a bare terminal snapshot never strips live output summaries or skip provenance', () => {
    // The backend updates nodeStates before publishing the engine event, so
    // a fetched record can carry BARE terminal states while the live wire
    // already delivered the enriched ones - and HTTP/WS ordering can invert.
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 2,
      nodes: {
        rich: { state: 'done', outputs: { sum: { typeId: 'INT', value: 7 } } },
        why: { state: 'skipped', skipOrigin: 'p/out', skipReason: 'no value' },
        bare: { state: 'done' },
      },
    })
    store.apply({
      kind: 'nodeStates',
      execution,
      timestamp: 3,
      snapshot: true,
      nodes: {
        rich: { state: 'done' }, // bare: must not strip the live summary
        why: { state: 'skipped' }, // bare: must not strip provenance
        // descriptor-enriched: fills what the bare live event never carried
        bare: { state: 'done', outputs: { out: { typeId: 'STRING' } } },
      },
    })
    const nodes = store.get(execution)!.nodes
    expect(nodes['rich']).toEqual({ state: 'done', outputs: { sum: { typeId: 'INT', value: 7 } } })
    expect(nodes['why']).toEqual({ state: 'skipped', skipOrigin: 'p/out', skipReason: 'no value' })
    expect(nodes['bare']).toEqual({ state: 'done', outputs: { out: { typeId: 'STRING' } } })
  })

  it('CL4 an authoritative terminal after inferred loss retracts the lost warning', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution, timestamp: 1 })
    store.markLost(execution, 2)
    store.apply({ kind: 'completed', execution, timestamp: 3 })
    expect(store.get(execution)!.errors.some((d) => d.code === 'execution.lost')).toBe(false)
  })
})

describe('recorded stream replay', () => {
  it('success: completed, all touched nodes terminal, outputs captured', () => {
    const { store, fixture } = replay('success')
    const state = store.get({ connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture)) })!
    expect(state.status).toBe('completed')
    expect(state.errors).toEqual([])
    for (const [id, p] of Object.entries(state.nodes)) {
      expect(['done', 'cached'], `node ${id} ended '${p.state}'`).toContain(p.state)
    }
    expect(Object.keys(state.outputs).length).toBeGreaterThan(0)
  })

  it('cached: both executions tracked independently and completed', () => {
    const { store, fixture } = replay('cached')
    const first = store.get({ connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture, 0)) })!
    const second = store.get({ connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture, 1)) })!
    expect(first.status).toBe('completed')
    expect(second.status).toBe('completed')
    expect(Object.values(second.nodes).some((p) => p.state === 'cached')).toBe(true)
  })

  it('runtime_error: status error, node marked, detail preserved', () => {
    const { store, fixture } = replay('runtime_error')
    const state = store.get({ connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture)) })!
    expect(state.status).toBe('error')
    expect(state.errors).toHaveLength(1)
    const err = state.errors[0]!
    expect(err.origin).toBe('runtime')
    expect(err.runtime?.exceptionType.length).toBeGreaterThan(0)
    expect(err.runtime?.traceback.length).toBeGreaterThan(0)
    expect(err.anchor?.execution?.prompt).toBe(promptIdOf(fixture))
    const failed = (err.data as { runtimeId?: string } | undefined)?.runtimeId
    expect(failed).toBeDefined()
    expect(state.nodes[failed!]?.state).toBe('error')
  })

  it('interrupted: status interrupted, no error diagnostics', () => {
    const { store, fixture } = replay('interrupted')
    const state = store.get({ connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture)) })!
    expect(state.status).toBe('interrupted')
    expect(state.errors).toEqual([])
    expect(state.endedAt).toBeDefined()
  })

  it('retains admission refusal codes and consumer inputs without claiming node execution', () => {
    const { store } = replay('validation_error')
    expect(store.executions.get().size).toBe(0)
    const connection = asConnectionId('validation')
    const ref = { connection, prompt: asPromptId('refused') }
    const normalizer = new DinksterNormalizer(connection)
    const artifact = {
      prompt: {},
      provenance: {
        toSource: { consumer: 'nested.target' },
        inputSources: { consumer: { first: { node: 'target', port: 'left' }, second: { node: 'target', port: 'right' } } },
      },
    } as never
    for (const earlyRegistration of [false, true]) {
      const queued = new ExecutionStore()
      if (earlyRegistration) queued.register(ref, artifact)
      for (const event of normalizer.normalize({ type: 'job_state', jobId: 'refused', state: 'failed', error: {
        kind: 'validation', diagnostics: [
          { code: 'list-into-scalar', severity: 'error', nodeId: 'consumer', inputId: 'first', message: 'Engine list refusal' },
          { code: 'scalar-into-list', severity: 'error', nodeId: 'consumer', inputId: 'second', message: 'Engine single refusal' },
        ],
      } })) queued.apply(event)
      if (!earlyRegistration) queued.register(ref, artifact)
      expect(queued.get(ref)).toMatchObject({
        status: 'error', nodes: { consumer: { state: 'error' } },
        errors: [
          { code: 'validation.list-into-scalar', origin: 'validation', message: 'Engine list refusal',
            anchor: { execution: ref, occurrence: { instancePath: ['nested'], node: 'target' }, port: { node: 'target', port: 'left' } } },
          { code: 'validation.scalar-into-list', origin: 'validation', message: 'Engine single refusal',
            anchor: { execution: ref, occurrence: { instancePath: ['nested'], node: 'target' }, port: { node: 'target', port: 'right' } } },
        ],
      })
      expect(queued.get(ref)?.startedAt).toBeUndefined()
      normalizer.reset()
    }
  })

  it('register after events (fast/cached run) merges, never clobbers state', () => {
    // Events can outrun the submission HTTP response: replay the whole
    // stream FIRST, then register. Event-derived state must survive.
    const { store, fixture } = replay('success')
    const ref = { connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture)) }
    const before = store.get(ref)!
    expect(before.status).toBe('completed')
    store.register(ref, { prompt: {} } as never)
    const after = store.get(ref)!
    expect(after.status).toBe('completed')
    expect(after.nodes).toEqual(before.nodes)
    expect(after.outputs).toEqual(before.outputs)
    expect(after.artifact).toBeDefined()
  })

  it.each(['absent', 'unregistered'] as const)('restores a revalidated completed result while retaining received warning logs: %s', (mode) => {
    const store = new ExecutionStore()
    const ref = { connection: asConnectionId('c0'), prompt: asPromptId('restored') }
    const artifact = { prompt: { producer: { class_type: 'Float', inputs: {} } } } as never
    const artifacts = [{
      nodeId: 'producer',
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'value.json',
      size: 3,
      mediaType: 'application/json',
      virtualPath: 'output/value.json',
    }]
    if (mode === 'unregistered') {
      store.apply({ kind: 'log', execution: ref, timestamp: 15, seq: 1,
        runtimeNodeId: 'producer', level: 'warning', code: 'unpack_count_mismatch',
        message: 'Expected 3 items; received 1' })
      store.apply({ kind: 'completed', execution: ref, timestamp: 20 })
    }
    store.restoreCompleted({
      ref,
      artifact,
      nodes: {},
      outputs: { producer: { value: 7.5 } },
      artifacts,
      submittedBy: { principalId: 'user-1', kind: 'human' },
      jobRef: 'job-restored',
      sourceDocument: `blake3:${'b'.repeat(64)}`,
      queuedAt: 10,
      endedAt: 20,
    })

    const restored = store.get(ref)!
    expect(restored).toMatchObject({
      status: 'completed',
      artifact,
      outputs: { producer: { value: 7.5 } },
      submittedBy: { principalId: 'user-1', kind: 'human' },
      jobRef: 'job-restored',
      queuedAt: 10,
      endedAt: 20,
    })
    expect(restored.artifacts).toEqual(artifacts)
    expect(restored.artifactsHydrated).toBe(true)
    expect(restored.previews).toEqual({})
    expect(restored.activities).toEqual([])
    expect(restored.logs.map((entry) => entry.message)).toEqual(
      mode === 'unregistered' ? ['Expected 3 items; received 1'] : [],
    )
    expect(restored.warnings?.map((warning) => warning.message) ?? []).toEqual(
      mode === 'unregistered' ? ['Expected 3 items; received 1'] : [],
    )
    const liveRef = { connection: ref.connection, prompt: asPromptId('live') }
    store.register(liveRef, artifact, 30)
    const otherRef = { connection: asConnectionId('c1'), prompt: ref.prompt }
    const proven = { ref, artifact, nodes: {}, outputs: restored.outputs, artifacts,
      jobRef: 'job-restored', sourceDocument: `blake3:${'b'.repeat(64)}`, queuedAt: 10, endedAt: 20 }
    store.restoreCompleted({ ...proven, ref: otherRef })
    store.invalidateRestored(ref.connection)
    expect(store.get(ref)).toBeUndefined()
    expect(store.get(liveRef)?.status).toBe('queued')
    expect(store.get(otherRef)?.outputs).toEqual(restored.outputs)
    store.restoreCompleted(proven)
    expect(store.get(ref)?.outputs).toEqual(restored.outputs)
  })

  it('hydrateOutputs merges history outputs without overwriting live ones', () => {
    const { store, fixture } = replay('success')
    const ref = { connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture)) }
    const liveOutputs = store.get(ref)!.outputs
    const liveNodeId = Object.keys(liveOutputs)[0]!
    store.hydrateOutputs(ref, {
      [liveNodeId]: { images: [{ filename: 'stale-from-history.png' }] },
      extraNode: { text: ['hydrated'] },
    })
    const after = store.get(ref)!
    expect(after.outputs[liveNodeId]).toEqual(liveOutputs[liveNodeId]) // live wins
    expect(after.outputs['extraNode']).toEqual({ text: ['hydrated'] })
  })

  it('hydrates completed execution artifacts without changing output descriptors', () => {
    const { store, fixture } = replay('success')
    const ref = { connection: asConnectionId('c0'), prompt: asPromptId(promptIdOf(fixture)) }
    const outputs = store.get(ref)!.outputs
    expect(store.get(ref)!.artifactsHydrated).toBe(false)
    const artifacts = [{
      nodeId: 'save-video',
      digest: `blake3:${'a'.repeat(64)}`,
      name: 'result.webm',
      size: 4043,
      mediaType: 'video/webm',
      virtualPath: 'output/result.webm',
    }]
    store.hydrateArtifacts(ref, artifacts)
    const after = store.get(ref)!
    expect(after.artifacts).toEqual(artifacts)
    expect(after.artifacts).not.toBe(artifacts)
    expect(after.artifactsHydrated).toBe(true)
    expect(after.outputs).toEqual(outputs)
  })

  it('identical prompt ids on different connections are distinct executions', () => {
    const store = new ExecutionStore()
    const onA = { connection: asConnectionId('a'), prompt: asPromptId('p1') }
    const onB = { connection: asConnectionId('b'), prompt: asPromptId('p1') }
    store.apply({ kind: 'started', execution: onA, timestamp: 0 })
    store.apply({ kind: 'started', execution: onB, timestamp: 1 })
    store.apply({ kind: 'completed', execution: onB, timestamp: 2 })
    expect(store.executions.get().size).toBe(2)
    expect(store.get(onA)!.status).toBe('running') // b's terminal event never bled over
    expect(store.get(onB)!.status).toBe('completed')
  })

  it('retains region expansion and terminal counts by runtime region id', () => {
    const store = new ExecutionStore()
    const execution = { connection: asConnectionId('a'), prompt: asPromptId('region-run') }
    store.apply({
      kind: 'regionExpanded',
      execution,
      timestamp: 1,
      runtimeNodeId: 'r',
      regionKind: 'repeat',
      binding: 'zip',
      iterations: 3,
    })
    store.apply({
      kind: 'regionIteration',
      execution,
      timestamp: 2,
      runtimeNodeId: 'r',
      iteration: 0,
      state: 'running',
    })
    store.apply({
      kind: 'regionIteration',
      execution,
      timestamp: 3,
      runtimeNodeId: 'r',
      iteration: 0,
      state: 'completed',
    })
    store.apply({
      kind: 'regionIteration',
      execution,
      timestamp: 4,
      runtimeNodeId: 'r',
      iteration: 1,
      state: 'running',
    })
    expect(store.get(execution)!.roundFinishedAt).toEqual({ 'r[0]': 3 })
    store.apply({
      kind: 'regionFinished',
      execution,
      timestamp: 5,
      runtimeNodeId: 'r',
      iterations: 3,
    })
    expect(store.get(execution)!.regions).toEqual({
      r: {
        kind: 'repeat',
        binding: 'zip',
        iterations: 3,
        finishedIterations: 3,
        iterationStates: { 0: 'completed', 1: 'running' },
      },
    })
  })

})

describe('bounded execution retention', () => {
  const C0 = asConnectionId('c0')
  const exec = (prompt: string, connection = C0) => ({ connection, prompt: asPromptId(prompt) })

  const bigFrame = (prompt: string, bytes: number, timestamp = 1) => ({
    kind: 'preview' as const,
    execution: exec(prompt),
    timestamp,
    runtimeNodeId: '1',
    channel: 'comfy/preview-image',
    payload: new ArrayBuffer(bytes),
  })

  const MIB = 1024 * 1024

  it('strips preview frames from older terminal executions beyond the byte budget', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution: exec('p1'), timestamp: 1 })
    store.apply(bigFrame('p1', 40 * MIB, 2))
    store.apply({ kind: 'preview', execution: exec('p1'), timestamp: 2, channel: 'comfy/preview-image', payload: new ArrayBuffer(1 * MIB) })
    store.apply({ kind: 'completed', execution: exec('p1'), timestamp: 3 })
    store.apply({ kind: 'started', execution: exec('p2'), timestamp: 4 })
    store.apply(bigFrame('p2', 40 * MIB, 5))
    store.apply({ kind: 'completed', execution: exec('p2'), timestamp: 6 })
    const p1 = store.get(exec('p1'))!
    const p2 = store.get(exec('p2'))!
    expect(p1.previews).toEqual({})
    expect(p1.lastPreview).toBeUndefined()
    expect(p1.status).toBe('completed') // stripped, not evicted
    expect(p2.previews['1']).toBeDefined()
  })

  it('never strips preview frames from in-flight executions', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution: exec('running'), timestamp: 1 })
    store.apply(bigFrame('running', 80 * MIB, 2))
    store.apply({ kind: 'started', execution: exec('t1'), timestamp: 3 })
    store.apply(bigFrame('t1', 40 * MIB, 4))
    store.apply({ kind: 'completed', execution: exec('t1'), timestamp: 5 })
    store.apply({ kind: 'started', execution: exec('t2'), timestamp: 6 })
    store.apply(bigFrame('t2', 40 * MIB, 7))
    store.apply({ kind: 'completed', execution: exec('t2'), timestamp: 8 })
    expect(store.get(exec('running'))!.previews['1']).toBeDefined()
    expect(store.get(exec('t1'))!.previews).toEqual({})
    expect(store.get(exec('t2'))!.previews['1']).toBeDefined()
  })

  it('never evicts a provisionally lost execution', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution: exec('lost'), timestamp: 0 })
    store.markLost(exec('lost'), 1)
    for (let i = 0; i < 205; i++) {
      store.apply({ kind: 'started', execution: exec(`p${i}`), timestamp: i + 2 })
      store.apply({ kind: 'completed', execution: exec(`p${i}`), timestamp: i + 2 })
    }
    expect(store.get(exec('lost'))).toBeDefined()
    expect(store.isProvisionallyLost(exec('lost'))).toBe(true)
    // A later live event still revives it after eviction churn.
    store.apply({ kind: 'started', execution: exec('lost'), timestamp: 300 })
    expect(store.get(exec('lost'))!.status).toBe('running')
    expect(store.isProvisionallyLost(exec('lost'))).toBe(false)
  })

  it('retained executions survive entry-cap eviction until released', () => {
    const store = new ExecutionStore()
    store.apply({ kind: 'started', execution: exec('pinned'), timestamp: 0 })
    store.apply({ kind: 'completed', execution: exec('pinned'), timestamp: 0 })
    store.retain(exec('pinned'))
    for (let i = 0; i < 210; i++) {
      store.apply({ kind: 'started', execution: exec(`p${i}`), timestamp: i + 1 })
      store.apply({ kind: 'completed', execution: exec(`p${i}`), timestamp: i + 1 })
    }
    expect(store.get(exec('pinned'))).toBeDefined()
    store.release(exec('pinned'))
    store.apply({ kind: 'started', execution: exec('after'), timestamp: 500 })
    expect(store.get(exec('pinned'))).toBeUndefined() // oldest evictable once unpinned
  })

  /** The exact wire frame the server would send for one preview event. */
  const wirePreviewFrame = (
    jobId: string,
    bytes: number,
    nodeId?: string,
    ring?: { readonly stream: string; readonly frameIndex: number; readonly frameCount: number; readonly fps?: number },
  ): ArrayBuffer => {
    const header = new TextEncoder().encode(JSON.stringify({
      type: 'node_event', event: 'preview', jobId,
      ...(nodeId !== undefined ? { nodeId } : {}),
      data: { mime: 'image/jpeg', ...(ring ?? {}) },
    }))
    const frame = new Uint8Array(4 + header.length + bytes)
    new DataView(frame.buffer).setUint32(0, header.length, false)
    frame.set(header, 4)
    return frame.buffer
  }

  it('a mid-run join is admitted unconfirmed, confirmed by a start, and settles normally', () => {
    const store = new ExecutionStore()
    const normalizer = new DinksterNormalizer(C0)
    // First contact with a run another window submitted can be a preview.
    for (const event of normalizer.normalize(wirePreviewFrame('joined', 1024, '1'))) store.apply(event)
    expect(store.get(exec('joined'))).toBeDefined()
    store.apply({ kind: 'completed', execution: exec('joined'), timestamp: Date.now() })
    expect(store.get(exec('joined'))!.status).toBe('completed')
    // A resumed run's start confirms an entry first seen through chatter:
    // confirmed running entries are protected from cap eviction.
    for (const event of normalizer.normalize(wirePreviewFrame('confirmed', 1024, '1'))) store.apply(event)
    store.apply({ kind: 'started', execution: exec('confirmed'), timestamp: Date.now() })
    const base = Date.now() + 1_000_000
    for (let i = 0; i < 300; i++) {
      store.apply({ kind: 'started', execution: exec(`c${i}`), timestamp: base + i })
      store.apply({ kind: 'completed', execution: exec(`c${i}`), timestamp: base + i })
    }
    expect(store.get(exec('confirmed'))!.status).toBe('running')
  })

  it('never evicts queued or running executions even when over the cap', () => {
    const store = new ExecutionStore()
    for (let i = 0; i < 205; i++) {
      store.apply({ kind: 'started', execution: exec(`p${i}`), timestamp: i })
    }
    expect(store.executions.get().size).toBe(205)
    for (let i = 0; i < 205; i++) {
      expect(store.get(exec(`p${i}`))!.status).toBe('running')
    }
  })
})
