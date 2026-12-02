/**
 * Inline scalar decode on per-output summaries (backend commit a58cdb6):
 * node_finished/node_cached detail.outputs entries may carry "value" for
 * types with a registered inline serializer. Contract: JSON-native scalars
 * pass through; anything else (null, arrays, objects, non-finite numbers)
 * is a smuggled wire and the FIELD is dropped, never the summary. Omission
 * means "not inline", never absence - absence rides node_skipped.
 */
import { describe, expect, it } from 'vitest'
import type { NodeProgress, NormalizedEvent } from '../src/events/contract.js'
import { DinksterNormalizer, nodeStatesFromDinksterJob, type DinksterRawJson } from '../src/events/dinkster.js'
import { asConnectionId } from '../src/ids.js'

const CONN = asConnectionId('conn-test')

function finish(detailOutputs: Record<string, unknown>, type = 'node_finished'): NodeProgress {
  const normalizer = new DinksterNormalizer(CONN, () => 0)
  const events: readonly NormalizedEvent[] = normalizer.normalize({
    type,
    clientId: 'client-a',
    jobId: 'job-1',
    runId: 'run-1',
    nodeId: 'n',
    detail: { outputs: detailOutputs },
  } as DinksterRawJson)
  const states = events.find((e) => e.kind === 'nodeStates')
  expect(states?.kind).toBe('nodeStates')
  return (states as Extract<NormalizedEvent, { kind: 'nodeStates' }>).nodes['n']!
}

describe('inline scalar values on output summaries', () => {
  it('keeps unmade outputs separate from values for completed and cached nodes', () => {
    const normalizer = new DinksterNormalizer(CONN, () => 0)
    for (const type of ['node_finished', 'node_cached', 'region_finished']) {
      const events = normalizer.normalize({
        type, clientId: 'client-a', jobId: 'job-1', runId: 'run-1', nodeId: 'n',
        detail: { iterations: 2, outputs: { fps: { typeId: 'FLOAT', value: 24 } }, unmadeOutputs: ['images'] },
      })
      const states = events.find((event) => event.kind === 'nodeStates')
      expect(states?.kind === 'nodeStates' && states.nodes['n']).toEqual({
        state: type === 'node_cached' ? 'cached' : 'done',
        outputs: { fps: { typeId: 'FLOAT', value: 24 } }, unmadeOutputs: ['images'],
      })
      expect(nodeStatesFromDinksterJob({
        nodeStates: { n: type === 'node_cached' ? 'cached' : 'completed' },
        outputs: { n: { fps: { typeId: 'FLOAT', value: 24 } } },
        unmadeOutputs: { n: ['images'] },
      })['n']).toEqual(states?.kind === 'nodeStates' && states.nodes['n'])
    }
  })

  it('passes through int/float/bool/string scalars on node_finished', () => {
    const p = finish({
      i: { typeId: 'INT', value: 42 },
      f: { typeId: 'FLOAT', value: 0.5 },
      b: { typeId: 'BOOLEAN', value: false },
      s: { typeId: 'STRING', value: 'hello' },
    })
    expect(p.state).toBe('done')
    expect(p.outputs).toEqual({
      i: { typeId: 'INT', value: 42 },
      f: { typeId: 'FLOAT', value: 0.5 },
      b: { typeId: 'BOOLEAN', value: false },
      s: { typeId: 'STRING', value: 'hello' },
    })
  })

})
