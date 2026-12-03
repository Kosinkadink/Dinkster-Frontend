/**
 * Results lens derivation (data-lens.ts): each node's header mark and its
 * readable output rows from the bound execution. Same honesty rules as
 * companions - exactness oracle for live values, 'varies' for disagreeing
 * occurrences, abstention for unknown instance paths. Presentation only;
 * nothing here mutates.
 */
import { describe, expect, it } from 'vitest'
import type { NodeProgress } from '@dinkster/core'
import { deriveDataPanels, nodeResultFor, recordedTextOutputForNode } from '../src/data-lens.js'
import '../src/locale.js'

const node = (id: string) => ({ id, isSubgraph: false })
const done = (outputs?: NodeProgress['outputs']): NodeProgress => ({
  state: 'done',
  ...(outputs !== undefined ? { outputs } : {}),
})
const int = (v: number) => ({ typeId: 'INT', value: v })

describe('Results: a node that did not run', () => {
  it('has no mark and no rows, recorded or not attributable', () => {
    for (const context of [
      { execNodes: { other: done() }, runtimeIdsOf: (id: string) => [id], frozen: true },
      { execNodes: { a: done({ out: int(1) }) }, frozen: true },
    ]) {
      expect(nodeResultFor(node('a'), context)).toBeUndefined()
      expect(deriveDataPanels({ ...context, nodes: [node('a')] })['a']).toEqual([])
    }
  })
})

describe('deriveDataPanels: output rows', () => {
  it.each([false, true])('shows nothing for an unmade output and "varies" when only some occurrences made it (subgraph: %s)', (isSubgraph) => {
    const args = {
      nodes: [{ id: 'a', isSubgraph, layout: { pins: [{ portId: 'images', direction: 'out' as const, label: 'video frames' }] } }],
      execNodes: { a: { state: 'done', outputs: { fps: { typeId: 'FLOAT', value: 24 } }, unmadeOutputs: ['images'] } satisfies NodeProgress },
      runtimeIdsOf: () => ['a'],
      frozen: true,
    }
    expect(deriveDataPanels(args)['a']).toEqual([{ label: 'fps', port: 'fps', text: '24', tone: 'value' }])
    const mixed = { ...args, runtimeIdsOf: () => ['a', 'b'], execNodes: {
      ...args.execNodes, b: done({ images: { typeId: 'IMAGE', length: 2 }, fps: { typeId: 'FLOAT', value: 24 } }),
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

  it('a list reads as its count and a value that is neither shows nothing', () => {
    const panels = deriveDataPanels({
      nodes: [node('a')],
      execNodes: { a: done({ imgs: { typeId: 'list<IMAGE>', length: 48 }, model: { typeId: 'MODEL' } }) },
      runtimeIdsOf: (id) => [id],
      frozen: true,
    })
    expect(panels['a']).toEqual([{ label: 'imgs', port: 'imgs', text: '48 items', shortText: '48', tone: 'value' }])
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

  it('agreeing occurrences show the value and count their runs on the mark', () => {
    const context = {
      execNodes: { a: done({ out: int(7) }), 'a[1]': done({ out: int(7) }) },
      runtimeIdsOf: two,
      frozen: true,
    }
    expect(deriveDataPanels({ ...context, nodes: [node('a')] })['a']).toEqual([{ label: 'out', port: 'out', text: '7', tone: 'value' }])
    expect(nodeResultFor(node('a'), context)).toEqual({ mark: 'ran', runs: 2, words: 'ran' })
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
})
