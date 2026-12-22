/**
 * Execution projection is tested at the app seam, not merely in core and
 * canvas: this is the production composition that supplies compile
 * provenance, the concrete navigation path, and aggregation together.
 */
import { describe, expect, it } from 'vitest'
import type { Scene } from '@dinkster/canvas'
import { asConnectionId, DinksterNormalizer, type NodeProgress } from '@dinkster/core'
import { ExecutionStore } from '@dinkster/client'
import { executionAtIterations } from '../src/region-iteration.js'
import {
  projectExecutionNodeStates,
  projectRegionIterationLabels,
  runningOverlayUpdates,
} from '../src/execution-projection.js'

// Projection only consumes scene node identity and subgraph-ness. Keeping the
// fixture intentionally narrow makes these tests describe attribution rather
// than duplicating the sizeable renderer layout contract.
const scene = (...nodes: Array<{ id: string; isSubgraph: boolean; regionKind?: 'repeat' }>): Scene => ({ nodes }) as unknown as Scene
const states = (...entries: Array<[string, NodeProgress]>): Record<string, NodeProgress> =>
  Object.fromEntries(entries)

describe('execution occurrence projection', () => {
  it('keeps live subgraph meters moving but re-derives previews when an output arrives with progress', () => {
    const store = new ExecutionStore()
    const normalizer = new DinksterNormalizer(asConnectionId('local'))
    const report = (step: number) => {
      for (const event of normalizer.normalize({ type: 'node_event', jobId: 'run', nodeId: 'group.sampler',
        event: 'progress', seq: step, data: { step, total: 10 } })) store.apply(event)
    }
    report(1)
    const initial = store.executions.get()
    const run = [...initial.values()][0]!
    const advance = runningOverlayUpdates(run, initial, scene({ id: 'group', isSubgraph: true }), [],
      { group: { state: 'running', value: 0.1 } })
    report(4)
    expect(advance(store.executions.get())?.group?.value).toBe(0.4)
    report(7)
    for (const event of normalizer.normalize({ type: 'node_finished', jobId: 'run', nodeId: 'preview', seq: 8,
      detail: { outputs: { image: { typeId: 'IMAGE' } } } })) store.apply(event)
    expect(advance(store.executions.get())).toBeUndefined()
  })

  it('preserves root-graph node projection', () => {
    const projected = projectExecutionNodeStates({
      states: states(['root', { state: 'running', value: 0.25 }]),
      scene: scene({ id: 'root', isSubgraph: false }),
      instancePath: [],
    })
    expect(projected).toEqual({ root: { state: 'running', value: 0.25 } })
  })

  it('ends the load highlight before output publication without hiding other loads or a retry', () => {
    const store = new ExecutionStore()
    const normalizer = new DinksterNormalizer(asConnectionId('local'))
    let seq = 0
    const receive = (nodeId: string, type: string, operationId?: string, operationState?: string) => {
      const message = { type, nodeId, seq: ++seq, jobId: 'loads', runId: 'loads',
        ...(operationId ? { event: 'log', data: { level: 'info', message: 'model', operationKind: 'loading', operationId, operationState } } : {}) }
      for (const event of normalizer.normalize(message)) store.apply(event)
    }
    const paint = () => {
      const run = [...store.executions.get().values()][0]!
      return projectExecutionNodeStates({ states: run.nodes, logs: run.logs, instancePath: [],
        scene: scene({ id: 'a', isSubgraph: false }, { id: 'b', isSubgraph: false }) })
    }
    receive('a', 'node_started')
    receive('a', 'node_event', 'first', 'running')
    receive('a', 'node_event', 'second', 'running')
    receive('b', 'node_started')
    receive('a', 'node_event', 'first', 'completed')
    expect(paint().a?.state).toBe('running')
    receive('a', 'node_event', 'second', 'completed')
    expect(paint().a).toBeUndefined()
    expect(paint().b?.state).toBe('running')
    receive('a', 'node_failed')
    expect(paint().a?.state).toBe('error')
    receive('a', 'node_started')
    expect(paint().a?.state).toBe('running')
  })

  it('decorates only the nested occurrence selected by the expanded view', () => {
    const projected = projectExecutionNodeStates({
      states: states(['run-left', { state: 'done' }], ['run-right', { state: 'error' }]),
      scene: scene({ id: 'leaf', isSubgraph: false }),
      instancePath: ['outer', 'left'],
      toSource: {
        'run-left': 'outer.left.leaf',
        'run-right': 'outer.right.leaf',
      },
    })
    expect(projected).toEqual({ leaf: { state: 'done' } })
  })

  it('aggregates all descendant states onto a collapsed instance', () => {
    const projected = projectExecutionNodeStates({
      states: states(['run-a', { state: 'done' }], ['run-b', { state: 'error' }]),
      scene: scene({ id: 'instance', isSubgraph: true }),
      instancePath: [],
      toSource: { 'run-a': 'instance.a', 'run-b': 'instance.nested.b' },
    })
    expect(projected).toEqual({ instance: { state: 'error' } })
  })

  it('projects expanded child progress through its backend display occurrence', () => {
    const child = {
      state: 'running' as const,
      parentRuntimeNodeId: 'parent',
      displayRuntimeNodeId: 'source',
    }
    const projected = projectExecutionNodeStates({
      states: states(['parent.0.0.output', child]),
      scene: scene({ id: 'source', isSubgraph: false }, { id: 'parent', isSubgraph: false }),
      instancePath: [],
      toSource: { parent: 'parent', source: 'source' },
    })
    expect(projected).toEqual({ source: child })
  })

  it('aggregates iteration body progress onto a region occurrence', () => {
    const projected = projectExecutionNodeStates({
      states: states(
        ['r[0]/body', { state: 'running', value: 0.25 }],
        ['r[1]/body', { state: 'running', value: 0.75 }],
      ),
      scene: scene({ id: 'r', isSubgraph: true, regionKind: 'repeat' }),
      instancePath: [],
    })
    expect(projected).toEqual({ r: { state: 'running', value: 0.5 } })
  })
})

describe('region iteration counter projection', () => {
  it('shows each selected occurrence without another iteration or linked use, defaults to failure or last completed after cancellation', () => {
    const store = new ExecutionStore()
    const execution = { connection: asConnectionId('local'), prompt: 'history' as never }
    for (const id of ['left', 'right', 'left[0]/inner', 'left[1]/inner']) {
      store.apply({ kind: 'regionExpanded', execution, timestamp: 1, runtimeNodeId: id, regionKind: 'repeat', binding: 'zip', iterations: 3 })
      for (const iteration of [0, 1, 2]) {
        store.apply({ kind: 'regionIteration', execution, timestamp: 2 + iteration, runtimeNodeId: id, iteration,
          state: iteration === 2 ? id === 'right' ? 'failed' : 'cancelled' : 'completed' })
      }
    }
    store.apply({ kind: 'nodeStates', execution, timestamp: 5, nodes: {
      'left[0]/inner[0]/value': { state: 'done', outputs: { value: { typeId: 'INT', value: 7 } } },
      'left[0]/inner[1]/value': { state: 'done', outputs: { value: { typeId: 'INT', value: 19 } } },
      'left[1]/inner[1]/value': { state: 'done', outputs: { value: { typeId: 'INT', value: 41 } } },
      'right[2]/value': { state: 'error' },
    } })
    const terminal = { ...[...store.executions.get().values()][0]!, status: 'cancelled' as const }
    const toSource = { 'left/inner/value': 'left.inner.value', 'right/value': 'right.value' }
    const projected = (selected: Record<string, number>) => projectExecutionNodeStates({
      states: executionAtIterations(terminal, selected).nodes,
      scene: scene({ id: 'value', isSubgraph: false }), instancePath: ['left', 'inner'], toSource,
    })
    expect(projected({})).toEqual({ value: { state: 'done', outputs: { value: { typeId: 'INT', value: 41 } } } })
    expect(projected({ left: 0, 'left[0]/inner': 0 })).toEqual({ value: { state: 'done', outputs: { value: { typeId: 'INT', value: 7 } } } })
    expect(projected({ left: 0 })).toEqual({ value: { state: 'done', outputs: { value: { typeId: 'INT', value: 19 } } } })
    expect(projected({ left: 2 })).toEqual({})
    expect(projectExecutionNodeStates({ states: executionAtIterations(terminal, { left: 0 }).nodes,
      scene: scene({ id: 'value', isSubgraph: false }), instancePath: ['right'], toSource })).toEqual({ value: { state: 'error' } })
    const opened = { ...scene(), nodes: [{ ...scene({ id: 'opened-value', isSubgraph: false }).nodes[0]!,
      source: { graphId: 'body', nodeId: 'value', instancePath: ['right'], frameId: 'right', offsetX: 0, offsetY: 0 } }] }
    expect(projectExecutionNodeStates({ states: executionAtIterations(terminal, {}).nodes,
      scene: opened, instancePath: [], toSource })).toEqual({ 'opened-value': { state: 'error' } })
  })

  const regionScene = (): Scene =>
    scene({ id: 'r', isSubgraph: true, regionKind: 'repeat' })

  it('keeps the selected iteration visible after either native Until stop', () => {
    for (const stoppedAtLimit of [true, false]) {
      const normalizer = new DinksterNormalizer(asConnectionId('local'))
      const store = new ExecutionStore()
      for (const raw of [
        { type: 'region_expanded', detail: { kind: 'repeat', binding: 'zip', iterations: null } },
        { type: 'region_finished', detail: { iterations: 5, stoppedAtLimit } },
      ]) {
        for (const event of normalizer.normalize({ ...raw, nodeId: 'r', jobId: 'until-run', runId: 'until-run' })) store.apply(event)
      }
      const execution = [...store.executions.get().values()][0]!
      for (const index of [4, 1]) {
        expect(projectRegionIterationLabels({
          regions: execution.regions,
          states: execution.nodes,
          scene: scene({ id: 'r', isSubgraph: true, regionKind: 'repeat' }),
          instancePath: [], terminal: true, selections: { r: index },
        })).toEqual({ r: `iteration ${index + 1} of 5` })
      }
    }
  })

  it('shows a fixed count and selects the highest running iteration', () => {
    expect(projectRegionIterationLabels({
      regions: { r: { kind: 'repeat', binding: 'zip', iterations: 4 } },
      states: states(
        ['r[1]/early', { state: 'running' }],
        ['r[3]/late', { state: 'running' }],
        ['r[2]/done', { state: 'done' }],
      ),
      scene: regionScene(),
      instancePath: [],
    })).toEqual({ r: 'iteration 4 of 4' })
  })

  it('shows an iteration without a total when the count is not known', () => {
    expect(projectRegionIterationLabels({
      regions: { r: { kind: 'repeat', binding: 'zip', iterations: null } },
      states: states(['r[2]/body', { state: 'running' }]),
      scene: regionScene(),
      instancePath: [],
    })).toEqual({ r: 'iteration 3' })
  })

  it('keeps the terminal iteration visible after running body states finish', () => {
    expect(projectRegionIterationLabels({
      regions: {
        r: { kind: 'repeat', binding: 'zip', iterations: 3, finishedIterations: 3 },
      },
      states: states(['r[2]/body', { state: 'done' }]),
      scene: regionScene(),
      instancePath: [],
    })).toEqual({ r: 'iteration 3 of 3' })
  })

  it('never borrows a finished nested region count for the outer occurrence', () => {
    expect(projectRegionIterationLabels({
      regions: {
        outer: { kind: 'repeat', binding: 'zip', iterations: 3 },
        'outer[0]/inner': { kind: 'repeat', binding: 'zip', iterations: 2, finishedIterations: 2 },
      },
      states: states(['outer[0]/inner[1]/body', { state: 'done' }]),
      scene: scene({ id: 'outer', isSubgraph: true, regionKind: 'repeat' }),
      instancePath: [],
    })).toEqual({})
  })
})
