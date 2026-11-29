/**
 * Expression-mirror estimate derivation: nodes declaring a supported
 * expression mirror get display-only scalar estimates when every variable
 * input resolves to an eligible scalar (resident literal, proven producer
 * value, or upstream mirror). Evaluation failures become producer preview
 * errors; unresolved inputs, cycles, and non-scalar results stay absent.
 */
import { describe, expect, it } from 'vitest'
import type { GraphDef, WorkflowDocument } from '../src/format/document.js'
import { documentResolver } from '../src/compile/compile.js'
import { companionSourcesOf } from '../src/companion.js'
import {
  asGraphDefId,
  asLinkId,
  asNetId,
  asNodeId,
  asPortId,
} from '../src/ids.js'
import { deriveMirrorEstimates } from '../src/mirror/estimate.js'
import type { MirrorSpec, NodeSchema, OutputSpec } from '../src/schema/model.js'

const port = (node: string, portId: string) => ({ node: asNodeId(node), port: asPortId(portId) })
/** Document address of one `values` group member: its flattened id (`values.a`). */
const member = (node: string, key: string) => port(node, `values.${key}`)
const tap = (node: string, inputId: string) => ({ node: asNodeId(node), tap: asPortId(inputId) })
/** A primitive holding a literal: its known-value output passes on its stored field. */
const vsrc = (id: string) => port(id, 'out')
const source = (id: string, value: unknown) => node(id, 'KnownIntNode', { steps: value })
const link = (id: string, from: object, to: object) =>
  ({ id: asLinkId(id), from, to }) as GraphDef['links'][string]

const node = (id: string, type: string, values: Record<string, unknown> = {}, memberIds?: string[]) =>
  ({
    id: asNodeId(id),
    type,
    values,
    ...(memberIds ? { dynamic: { values: { members: memberIds } } } : {}),
  }) as GraphDef['nodes'][string]

function graph(partial: Omit<Partial<GraphDef>, 'id'> & { id: string; sources?: GraphDef['nodes'] }): GraphDef {
  const { sources, ...rest } = partial
  return {
    name: 'g',
    links: {},
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
    ...rest,
    nodes: { ...rest.nodes, ...sources },
    id: asGraphDefId(partial.id),
  }
}

const output = (id: string, type: string): OutputSpec => ({
  kind: 'output',
  id,
  type: { kind: 'concrete', name: type },
})

const EXPRESSION_MIRROR: MirrorSpec = {
  kind: 'expression',
  precision: 'bounded',
  tolerance: { relative: 1e-12 },
  grammarVersion: 1,
}

/** MathExpression-shaped schema: expression widget + a..z values family. */
const mathSchema = (mirror: MirrorSpec | null = EXPRESSION_MIRROR): NodeSchema => ({
  type: 'dinkster.math.expression',
  displayName: 'Math Expression',
  category: 'math',
  source: 'v3',
  isOutputNode: false,
  ...(mirror ? { mirror } : {}),
  body: [
    {
      kind: 'input',
      id: 'expression',
      type: { kind: 'concrete', name: 'STRING' },
      optional: false,
      widget: { widgetType: 'STRING', options: {}, default: 'a + b' },
    },
    {
      kind: 'group',
      id: 'values',
      value: { kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: false },
      keys: { kind: 'named', names: 'abcdefghijklmnopqrstuvwxyz'.split('') },
      grows: 'link',
      minMembers: 1,
    },
    output('float', 'FLOAT'),
    output('int', 'INT'),
    output('boolean', 'BOOLEAN'),
  ],
})

/** Plain producer/consumer schema with an INT widget input and one output. */
const intSchema: NodeSchema = {
  type: 'IntNode',
  displayName: 'Int',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: [
    {
      kind: 'input',
      id: 'steps',
      type: { kind: 'concrete', name: 'INT' },
      optional: false,
      widget: { widgetType: 'INT', options: {}, default: 4 },
    },
    output('out', 'INT'),
  ],
}

const knownIntSchema: NodeSchema = {
  ...intSchema,
  type: 'KnownIntNode',
  body: [
    intSchema.body[0]!,
    { ...output('out', 'INT'), knownValue: { input: 'steps' } },
  ],
}

const schemas = new Map<string, NodeSchema>([
  ['dinkster.math.expression', mathSchema()],
  ['IntNode', intSchema],
  ['KnownIntNode', knownIntSchema],
])
const resolve = (type: string): NodeSchema | undefined => schemas.get(type)

const estimateOf = (def: GraphDef, nodeId = 'm1') =>
  deriveMirrorEstimates(def, resolve).get(nodeId)

describe('deriveMirrorEstimates', () => {
  it('uses boundary deliveries rather than dormant values in each entered occurrence', () => {
    for (const depth of [1, 2]) {
      const detail = graph({ id: 'detail', nodes: {
        math: node('math', 'dinkster.math.expression', { expression: 'a * 10 + 0.1', 'values.a': 0.3 }, ['a']),
      }, boundary: { body: [
        { kind: 'input', id: 'gain', promoted: true, binds: { kind: 'port', node: asNodeId('math'), port: asPortId('values.a') } },
      ] } })
      const portrait = graph({ id: 'portrait', nodes: { detail: node('detail', '#detail', { gain: 0.6 }) }, boundary: { body: [
        { kind: 'input', id: 'amount', promoted: true, binds: { kind: 'port', node: asNodeId('detail'), port: asPortId('gain') } },
      ] } })
      const key = depth === 1 ? 'gain' : 'amount'
      const root = graph({ id: 'root', nodes: {
        first: node('first', depth === 1 ? '#detail' : '#portrait', { [key]: 0.2 }),
        second: node('second', depth === 1 ? '#detail' : '#portrait', { [key]: 0.8 }),
        outside: source('outside', 0.9),
      }, links: { l1: link('l1', vsrc('outside'), port('first', key)) } })
      const document = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'mirror', root: 'root',
        graphs: { root, detail, ...(depth === 2 ? { portrait } : {}) }, view: { graphs: {} } } as unknown as WorkflowDocument
      const resolver = documentResolver(document, resolve)
      const estimate = (owner: string, producerValue?: (nodeId: string, outputId: string, path?: readonly string[]) => number | undefined) =>
        deriveMirrorEstimates(detail, resolver, { occurrence: { document, instancePath: depth === 1 ? [owner] : [owner, 'detail'] },
          ...(producerValue === undefined ? {} : { producerValue }) }).get('math')?.outputs.float
      expect(estimate('first')).toBe(9.1)
      expect(estimate('second')).toBe(8.1)
      Object.assign(root, { nodes: { ...root.nodes, outside: node('outside', 'IntNode', { steps: 0.9 }) } })
      expect(estimate('first')).toBeUndefined()
      expect(estimate('first', (id, output, path) => id === 'outside' && output === 'out' && path?.length === 0 ? 0.7 : undefined)).toBe(7.1)
      expect(estimate('second')).toBe(8.1)
      Object.assign(root, { links: {} })
      expect(estimate('first')).toBe(2.1)
      expect(root.nodes.first!.values[key]).toBe(0.2)
      expect(detail.nodes.math!.values['values.a']).toBe(0.3)

      Object.assign(root, { nodes: { ...root.nodes, outside: source('outside', 0.9) }, links: { l1: link('l1', vsrc('outside'), port('first', key)) } })
      Object.assign(detail, { reroutes: { junction: { id: 'junction' } },
        links: { downstream: link('downstream', { reroute: 'junction' }, port('math', 'values.a')) },
        boundary: { body: [{ ...detail.boundary!.body[0], binds: { kind: 'port', node: asNodeId('math'), port: asPortId('values.a'), viaReroute: 'junction' } }] } })
      expect(estimate('first')).toBe(9.1)
      Object.assign(root, { nodes: { ...root.nodes, outside: node('outside', 'IntNode', { steps: 0.9 }) } })
      expect(estimate('first')).toBeUndefined()

      Object.assign(detail, { reroutes: {}, links: {}, boundary: { body: [
        { kind: 'input', id: 'gain', promoted: true, binds: { kind: 'port', node: asNodeId('math'), port: asPortId('values.a') } },
      ] } })
      Object.assign(root, { nodes: { ...root.nodes, outside: source('outside', 0.9) }, links: {} })
      Object.assign(portrait, { nodes: { ...portrait.nodes, known: source('known', 0.2), literal: source('literal', 0.9) },
        links: { child: link('child', vsrc('known'), port('detail', 'gain')) } })
      Object.assign(document, { graphs: { ...document.graphs, portrait }, occurrenceTopologies: { first: {
        owner: { instancePath: [], node: asNodeId('first') }, bodyGraph: asGraphDefId('portrait'), nextOrdinal: 1,
        links: { local: { id: asLinkId('local'), from: { kind: 'body', endpoint: vsrc('literal') }, to: { kind: 'body', endpoint: port('known', 'steps') } } },
      } } })
      Object.assign(root, { nodes: { ...root.nodes, first: node('first', '#portrait'), second: node('second', '#portrait') } })
      const nestedEstimate = (owner: string) => deriveMirrorEstimates(detail, documentResolver(document, resolve), {
        occurrence: { document, instancePath: [owner, 'detail'] },
      }).get('math')?.outputs.float
      expect(nestedEstimate('first')).toBe(9.1)
      expect(nestedEstimate('second')).toBe(2.1)
      const arriving = (owner: string) => companionSourcesOf(detail, undefined, undefined, documentResolver(document, resolve), {
        document, instancePath: [owner, 'detail'],
      }).get('math')?.get('values.a')
      expect(arriving('first')).toEqual({ kind: 'literal', value: 0.9 })
      expect(arriving('second')).toEqual({ kind: 'literal', value: 0.2 })
      Object.assign(document, { occurrenceTopologies: {} })
      expect(nestedEstimate('first')).toBe(2.1)
      expect(arriving('first')).toEqual({ kind: 'literal', value: 0.2 })
      expect(portrait.nodes.known!.values.steps).toBe(0.2)
    }
  })

  it('computes all three scalar outputs from primitive literals', () => {
    const def = graph({
      id: 'g0',
      nodes: { m1: node('m1', 'dinkster.math.expression', { expression: 'a + b' }, ['a', 'b']) },
      sources: { v1: source('v1', 2), v2: source('v2', 3.5) },
      links: {
        l1: link('l1', vsrc('v1'), member('m1', 'a')),
        l2: link('l2', vsrc('v2'), member('m1', 'b')),
      },
    })
    expect(estimateOf(def)).toEqual({ outputs: { float: 5.5, int: 5, boolean: true } })
  })

  it('classifies integer-valued numbers as ints (prompt JSON semantics)', () => {
    const def = graph({
      id: 'g0',
      nodes: { m1: node('m1', 'dinkster.math.expression', { expression: 'a // b' }, ['a', 'b']) },
      sources: { v1: source('v1', 7), v2: source('v2', 2) },
      links: {
        l1: link('l1', vsrc('v1'), member('m1', 'a')),
        l2: link('l2', vsrc('v2'), member('m1', 'b')),
      },
    })
    expect(estimateOf(def)?.outputs['int']).toBe(3)
  })

  it('resolves widget taps through stored values and widget defaults', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        src: node('src', 'IntNode'),
        m1: node('m1', 'dinkster.math.expression', { expression: 'a * a' }, ['a']),
      },
      links: { l1: link('l1', tap('src', 'steps'), member('m1', 'a')) },
    })
    // No stored value: the INT widget's declared default (4) applies.
    expect(estimateOf(def)?.outputs['int']).toBe(16)
    ;(def.nodes['src']!.values as Record<string, unknown>)['steps'] = 9
    expect(estimateOf(def)?.outputs['int']).toBe(81)
  })

  it('treats schema-declared primitive identity chains as exact mirror inputs', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        source: node('source', 'KnownIntNode', { steps: 2 }),
        identity: node('identity', 'KnownIntNode'),
        m1: node('m1', 'dinkster.math.expression', { expression: 'a + 0.5' }, ['a']),
        m2: node('m2', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']),
      },
      links: {
        l1: link('l1', port('source', 'out'), port('identity', 'steps')),
        l2: link('l2', port('identity', 'out'), member('m1', 'a')),
        l3: link('l3', port('m1', 'float'), member('m2', 'a')),
      },
    })
    const estimates = deriveMirrorEstimates(def, resolve)
    expect(estimates.get('m1')?.outputs['float']).toBe(2.5)
    expect(estimates.get('m2')?.outputs['float']).toBe(3.5)
  })

  it('yields no estimate when a producer output has no current value or upstream mirror', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        src: node('src', 'IntNode'),
        m1: node('m1', 'dinkster.math.expression', { expression: 'a + b' }, ['a', 'b']),
      },
      sources: { v1: source('v1', 2) },
      links: {
        l1: link('l1', vsrc('v1'), member('m1', 'a')),
        l2: link('l2', port('src', 'out'), member('m1', 'b')),
      },
    })
    expect(estimateOf(def)).toBeUndefined()
  })

  it('reports structural expression errors before unresolved inputs', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        src: node('src', 'IntNode'),
        m1: node('m1', 'dinkster.math.expression', { expression: 'a +' }, ['a']),
      },
      links: { l1: link('l1', port('src', 'out'), member('m1', 'a')) },
    })
    expect(estimateOf(def)).toEqual({
      outputs: {},
      error: 'Invalid expression: unexpected token',
    })
  })

  it('uses provenance-approved producer values through links and nets', () => {
    const linked = graph({
      id: 'g0',
      nodes: {
        src: node('src', 'IntNode'),
        m1: node('m1', 'dinkster.math.expression', { expression: 'a / 2' }, ['a']),
      },
      links: { l1: link('l1', port('src', 'out'), member('m1', 'a')) },
    })
    const producerValue = (nodeId: string, outputId: string) =>
      nodeId === 'src' && outputId === 'out' ? 7 : undefined
    expect(deriveMirrorEstimates(linked, resolve, { producerValue }).get('m1')).toEqual({
      outputs: { float: 3.5, int: 3, boolean: true },
    })

    const netDriven = graph({
      ...linked,
      id: 'g1',
      links: {},
      nets: {
        n1: {
          id: asNetId('n1'),
          name: 'scalar',
          source: port('src', 'out'),
          sinks: [member('m1', 'a')],
        } as GraphDef['nets'][string],
      },
    })
    expect(deriveMirrorEstimates(netDriven, resolve, { producerValue }).get('m1')).toEqual({
      outputs: { float: 3.5, int: 3, boolean: true },
    })
  })

  it('propagates integer, float, and boolean outputs through an unordered three-mirror chain', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        third: node('third', 'dinkster.math.expression', { expression: 'not a' }, ['a']),
        first: node('first', 'dinkster.math.expression', { expression: 'a + 0.5' }, ['a']),
        second: node('second', 'dinkster.math.expression', { expression: 'a * 2' }, ['a']),
      },
      sources: { v1: source('v1', 2) },
      links: {
        l1: link('l1', vsrc('v1'), member('first', 'a')),
        l2: link('l2', port('first', 'float'), member('second', 'a')),
        l3: link('l3', port('second', 'boolean'), member('third', 'a')),
      },
    })
    const estimates = deriveMirrorEstimates(def, resolve)
    expect(estimates.get('first')?.outputs).toEqual({ float: 2.5, int: 2, boolean: true })
    expect(estimates.get('second')?.outputs).toEqual({ float: 5, int: 5, boolean: true })
    expect(estimates.get('third')?.outputs).toEqual({ float: 0, int: 0, boolean: false })
  })

  it('prefers a current producer value over that producer local estimate', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        first: node('first', 'dinkster.math.expression', { expression: 'a * 2' }, ['a']),
        second: node('second', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']),
      },
      sources: { v1: source('v1', 2) },
      links: {
        l1: link('l1', vsrc('v1'), member('first', 'a')),
        l2: link('l2', port('first', 'float'), member('second', 'a')),
      },
    })
    const estimates = deriveMirrorEstimates(def, resolve, {
      producerValue: (nodeId, outputId) =>
        nodeId === 'first' && outputId === 'float' ? 9 : undefined,
    })
    expect(estimates.get('first')?.outputs['float']).toBe(4)
    expect(estimates.get('second')?.outputs['float']).toBe(10)
  })

  it('retains an invalid producer error while clearing its downstream cone and abstaining on cycles', () => {
    const invalid = graph({
      id: 'g0',
      nodes: {
        first: node('first', 'dinkster.math.expression', { expression: 'a / 0' }, ['a']),
        second: node('second', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']),
      },
      sources: { v1: source('v1', 2) },
      links: {
        l1: link('l1', vsrc('v1'), member('first', 'a')),
        l2: link('l2', port('first', 'float'), member('second', 'a')),
      },
    })
    expect(deriveMirrorEstimates(invalid, resolve)).toEqual(new Map([
      ['first', { outputs: {}, error: 'Division by zero' }],
    ]))

    const cyclic = graph({
      id: 'g1',
      nodes: {
        first: node('first', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']),
        second: node('second', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']),
      },
      links: {
        l1: link('l1', port('second', 'float'), member('first', 'a')),
        l2: link('l2', port('first', 'float'), member('second', 'a')),
      },
    })
    expect(deriveMirrorEstimates(cyclic, resolve).size).toBe(0)
  })

  it('does not let a disabled upstream mirror feed a downstream mirror', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        first: node('first', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']),
        second: node('second', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']),
      },
      sources: { v1: source('v1', 2) },
      links: {
        l1: link('l1', vsrc('v1'), member('first', 'a')),
        l2: link('l2', port('first', 'float'), member('second', 'a')),
      },
    })
    expect(deriveMirrorEstimates(def, resolve, { enabled: (nodeId) => nodeId !== 'first' }).size).toBe(0)
  })

  it('yields no estimate for non-scalar or non-numeric resident values', () => {
    for (const bad of ['text', null, [1, 2], { a: 1 }]) {
      const def = graph({
        id: 'g0',
        nodes: { m1: node('m1', 'dinkster.math.expression', { expression: 'a + 1' }, ['a']) },
        sources: { v1: source('v1', bad) },
        links: { l1: link('l1', vsrc('v1'), member('m1', 'a')) },
      })
      expect(estimateOf(def)).toBeUndefined()
    }
  })

  it('returns a canonical preview error when evaluation fails', () => {
    const deeplyNested = '('.repeat(2000) + 'a' + ')'.repeat(2000)
    for (const expression of ['a +', 'a / b', 'a + c', deeplyNested]) {
      const def = graph({
        id: 'g0',
        nodes: { m1: node('m1', 'dinkster.math.expression', { expression }, ['a', 'b']) },
        sources: { v1: source('v1', 1), v2: source('v2', 0) },
        links: {
          l1: link('l1', vsrc('v1'), member('m1', 'a')),
          l2: link('l2', vsrc('v2'), member('m1', 'b')),
        },
      })
      expect(estimateOf(def)).toEqual({
        outputs: {},
        error: expect.any(String),
      })
    }
  })

  it('omits the int output when the result exceeds exact JSON range', () => {
    const def = graph({
      id: 'g0',
      nodes: { m1: node('m1', 'dinkster.math.expression', { expression: 'a ** b' }, ['a', 'b']) },
      sources: { v1: source('v1', 2), v2: source('v2', 60) },
      links: {
        l1: link('l1', vsrc('v1'), member('m1', 'a')),
        l2: link('l2', vsrc('v2'), member('m1', 'b')),
      },
    })
    const outputs = estimateOf(def)?.outputs
    expect(outputs).toBeDefined()
    expect(outputs!['int']).toBeUndefined()
    expect(outputs!['float']).toBe(2 ** 60)
    expect(outputs!['boolean']).toBe(true)
  })

})
