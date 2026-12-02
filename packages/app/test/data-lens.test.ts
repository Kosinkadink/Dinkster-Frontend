/**
 * Data lens derivation (data-lens.ts): node bodies re-skinned with the
 * bound execution's recorded data. Same honesty rules as companions -
 * exactness oracle for live values, 'varies' for disagreeing occurrences,
 * abstention for unknown instance paths - plus type/length descriptors for
 * values that never inline. Presentation only; nothing here mutates.
 */
import { describe, expect, it } from 'vitest'
import type { NodeProgress } from '@dinkster/core'
import { deriveDataPanels, recordedTextOutputForNode } from '../src/data-lens.js'
import '../src/locale.js'

const node = (id: string) => ({ id, isSubgraph: false })
const done = (outputs?: NodeProgress['outputs']): NodeProgress => ({
  state: 'done',
  ...(outputs !== undefined ? { outputs } : {}),
})
const int = (v: number) => ({ typeId: 'INT', value: v })

describe('deriveDataPanels: attribution honesty', () => {

  it('a node with no recorded occurrence reads "not run"', () => {
    const panels = deriveDataPanels({
      nodes: [node('a')],
      execNodes: {},
      runtimeIdsOf: (id) => [id],
      frozen: true,
    })
    expect(panels['a']).toEqual([{ label: '', text: 'not run', tone: 'muted' }])
  })

})

describe('deriveDataPanels: output rows', () => {
  it.each([false, true])('distinguishes unmade outputs from missing observations and mixed occurrences (subgraph: %s)', (isSubgraph) => {
    const args = {
      nodes: [{ id: 'a', isSubgraph, layout: { pins: [{ portId: 'images', direction: 'out' as const, label: 'video frames' }] } }],
      execNodes: { a: { state: 'done', outputs: { fps: { typeId: 'FLOAT', value: 24 } }, unmadeOutputs: ['images'] } satisfies NodeProgress },
      runtimeIdsOf: () => ['a'],
      frozen: true,
    }
    expect(deriveDataPanels(args)['a']).toEqual([
      { label: 'fps', port: 'fps', text: '24', tone: 'value' },
      { label: 'video frames', port: 'images', text: 'not needed', tone: 'unmade' },
    ])
    const mixed = { ...args, runtimeIdsOf: () => ['a', 'b'], execNodes: {
      ...args.execNodes, b: done({ images: { typeId: 'IMAGE' }, fps: { typeId: 'FLOAT', value: 24 } }),
    } }
    expect(deriveDataPanels(mixed)['a']).toContainEqual({ label: 'video frames', port: 'images', text: 'varies', tone: 'muted' })
  })

  it('inline scalars display as value rows named as their pins; frozen tabs are exact', () => {
    const pin = { portId: 'other_text', direction: 'out' as const, label: 'other text' }
    const panels = deriveDataPanels({
      nodes: [{ ...node('a'), layout: { pins: [pin, { ...pin, portId: 'out', label: 'out field', widgetTap: true as const }] } }],
      execNodes: { a: done({ out: int(42), other_text: { typeId: 'STRING', value: 'hi' } }) },
      runtimeIdsOf: (id) => [id],
      frozen: true,
    })
    expect(panels['a']).toEqual([
      { label: 'out', port: 'out', text: '42', tone: 'value' },
      { label: 'other text', port: 'other_text', text: 'hi', tone: 'value' },
    ])
  })

  it('live values are stale without an oracle, exact with a passing one', () => {
    const args = {
      nodes: [node('a')],
      execNodes: { a: done({ out: int(42) }) },
      runtimeIdsOf: (id: string) => [id],
      frozen: false,
    }
    expect(deriveDataPanels(args)['a']).toEqual([{ label: 'out', port: 'out', text: '42', tone: 'stale' }])
    expect(deriveDataPanels({ ...args, exactProducer: () => true })['a']).toEqual([
      { label: 'out', port: 'out', text: '42', tone: 'value' },
    ])
    expect(deriveDataPanels({ ...args, exactProducer: () => false })['a']).toEqual([
      { label: 'out', port: 'out', text: '42', tone: 'stale' },
    ])
  })

  it('non-inline outputs show their type descriptor with list length', () => {
    const panels = deriveDataPanels({
      nodes: [node('a')],
      execNodes: { a: done({ imgs: { typeId: 'list<seg-pack.SEGS>', length: 4 } }) },
      typeDisplayNames: new Map([['seg-pack.SEGS', 'SEGS']]),
      runtimeIdsOf: (id) => [id],
      frozen: true,
    })
    expect(panels['a']).toEqual([{
      label: 'imgs', port: 'imgs', text: 'list<SEGS> [4]', tone: 'muted', accessibleDescription: 'list<seg-pack.SEGS>',
    }])
  })

  it('projects exactly one unambiguous string through the data-lens truth source', () => {
    const context = {
      execNodes: { a: done({ text: { typeId: 'STRING', value: 'hello' }, count: int(2) }) },
      runtimeIdsOf: (id: string) => [id],
      frozen: false,
      exactProducer: () => false,
    }
    expect(recordedTextOutputForNode(node('a'), context)).toEqual({ text: 'hello', stale: true })
    expect(recordedTextOutputForNode(node('a'), { ...context, frozen: true })).toEqual({ text: 'hello' })
  })

  it('keeps exact numeric strings in Data rows without treating them as text results', () => {
    const digits = '18446744073709551615'
    const context = {
      execNodes: { a: done({ result: { typeId: 'INT', value: digits } }) },
      runtimeIdsOf: (id: string) => [id],
      frozen: true,
    }
    for (const typeId of ['INT', 'FLOAT', 'BOOLEAN']) {
      const numeric = { ...context, execNodes: { a: done({ result: { typeId, value: digits } }) } }
      expect(recordedTextOutputForNode(node('a'), numeric)).toBeNull()
      expect(deriveDataPanels({ ...numeric, nodes: [node('a')] })['a']).toEqual([
        { label: 'result', port: 'result', text: digits, tone: 'value' },
      ])
    }
    expect(recordedTextOutputForNode(node('a'), {
      ...context,
      execNodes: { a: done({ result: { typeId: 'STRING', value: digits } }) },
    })).toEqual({ text: digits })
    expect(recordedTextOutputForNode(node('a'), {
      ...context,
      execNodes: { a: done({
        result: { typeId: 'INT', value: digits },
        text: { typeId: 'STRING', value: 'literal text' },
      }) },
    })).toEqual({ text: 'literal text' })
    expect(recordedTextOutputForNode(node('a'), {
      ...context,
      execNodes: {
        a: done({ result: { typeId: 'STRING', value: digits } }),
        other: done({ result: { typeId: 'INT', value: digits } }),
      },
      runtimeIdsOf: () => ['a', 'other'],
    })).toBeNull()
  })

  it('suppresses ambiguous multiple-string and disagreeing-occurrence outputs', () => {
    const context = {
      execNodes: {
        a: done({ first: { typeId: 'STRING', value: 'one' }, second: { typeId: 'STRING', value: 'two' } }),
      },
      runtimeIdsOf: (id: string) => [id],
      frozen: true,
    }
    expect(recordedTextOutputForNode(node('a'), context)).toBeNull()
    expect(recordedTextOutputForNode(node('a'), {
      ...context,
      execNodes: {
        a: done({ text: { typeId: 'STRING', value: 'one' } }),
        'a[1]': done({ text: { typeId: 'STRING', value: 'two' } }),
      },
      runtimeIdsOf: () => ['a', 'a[1]'],
    })).toBeNull()
    expect(recordedTextOutputForNode(node('a'), {
      ...context,
      execNodes: {
        a: done({ first: { typeId: 'STRING', value: 'same' }, second: { typeId: 'STRING', value: 'one' } }),
        'a[1]': done({ first: { typeId: 'STRING', value: 'same' }, second: { typeId: 'STRING', value: 'two' } }),
      },
      runtimeIdsOf: () => ['a', 'a[1]'],
    })).toBeNull()
  })
})

describe('deriveDataPanels: multiple occurrences', () => {
  const two = (id: string) => (id === 'a' ? ['a', 'a[1]'] : [id])

  it('agreeing occurrences show the value plus a runs row', () => {
    const panels = deriveDataPanels({
      nodes: [node('a')],
      execNodes: { a: done({ out: int(7) }), 'a[1]': done({ out: int(7) }) },
      runtimeIdsOf: two,
      frozen: true,
    })
    expect(panels['a']).toEqual([
      { label: '', text: '2 runs', tone: 'muted' },
      { label: 'out', port: 'out', text: '7', tone: 'value' },
    ])
  })

  it('disagreeing occurrences say "varies", never one arbitrary iteration', () => {
    const panels = deriveDataPanels({
      nodes: [node('a')],
      execNodes: { a: done({ out: int(7) }), 'a[1]': done({ out: int(8) }) },
      runtimeIdsOf: two,
      frozen: true,
    })
    expect(panels['a']).toContainEqual({ label: 'out', port: 'out', text: 'varies', tone: 'muted' })
  })

  it('mixed occurrence states surface as "varies"', () => {
    const panels = deriveDataPanels({
      nodes: [node('a')],
      execNodes: { a: done(), 'a[1]': { state: 'running' } },
      runtimeIdsOf: two,
      frozen: true,
    })
    expect(panels['a']).toContainEqual({ label: '', text: 'state varies', tone: 'muted' })
  })
})

describe('deriveDataPanels: state rows', () => {
  it('non-done states surface; done is the silent default', () => {
    const panels = deriveDataPanels({
      nodes: [node('c'), node('r'), node('d')],
      execNodes: { c: { state: 'cached', outputs: { out: int(1) } }, r: { state: 'running' }, d: done() },
      runtimeIdsOf: (id) => [id],
      frozen: true,
    })
    expect(panels['c']).toContainEqual({ label: '', text: 'cached', tone: 'muted' })
    expect(panels['r']).toEqual([{ label: '', text: 'running', tone: 'muted' }])
    expect(panels['d']).toEqual([{ label: '', text: 'no recorded outputs', tone: 'muted' }])
  })

  it('skipped nodes show the engine reason', () => {
    const panels = deriveDataPanels({
      nodes: [node('a')],
      execNodes: { a: { state: 'skipped', skipReason: 'absent input' } },
      runtimeIdsOf: (id) => [id],
      frozen: true,
    })
    expect(panels['a']).toEqual([{ label: '', text: 'skipped: absent input', tone: 'muted' }])
  })

  it('describes lazy demand and cache misses as activity, not node state', () => {
    const panels = deriveDataPanels({
      nodes: [node('lazy'), node('miss')],
      execNodes: { miss: { state: 'running' } },
      activities: [
        {
          kind: 'lazy_demand',
          nodeId: 'lazy',
          round: 1,
          status: 'waiting',
          requestedInputs: ['on_true', 'on_false'],
          newInputs: ['on_false'],
          demandedInputs: ['on_true', 'on_false'],
          producerNodes: ['producer'],
        },
        {
          kind: 'cache_miss',
          nodeId: 'miss',
          reason: 'inputs-changed',
          changedInputs: ['seed'],
        },
      ],
      runtimeIdsOf: (id) => [id],
      frozen: true,
    })
    expect(panels['lazy']).toContainEqual({
      label: '',
      text: 'waiting on lazy inputs: on_true, on_false',
      tone: 'muted',
    })
    expect(panels['miss']).toContainEqual({
      label: '',
      text: 'cache miss (inputs changed)',
      tone: 'muted',
    })
  })
})
