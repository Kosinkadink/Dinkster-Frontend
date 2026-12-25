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
import { occurrenceWalker } from '../src/companion.js'
import {
  asGraphDefId,
  asLinkId,
  asNetId,
  asNodeId,
  asPortId,
} from '../src/ids.js'
import { deriveMirrorEstimates, type MirrorEstimateOptions } from '../src/mirror/estimate.js'
import type { MirrorSpec, NodeSchema, OutputSpec } from '../src/schema/model.js'

/**
 * A fresh copy of the document for each read: the cases below change graphs
 * in place between reads, which a live document never does.
 */
const copyOf = (document: WorkflowDocument): WorkflowDocument => ({ ...document, graphs: { ...document.graphs } })
const docOf = (def: GraphDef): WorkflowDocument => ({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'estimate',
  root: def.id, graphs: { [def.id]: def }, view: { graphs: {} } }) as unknown as WorkflowDocument
const estimatesOf = (def: GraphDef, resolve: (type: string) => NodeSchema | undefined,
  options: MirrorEstimateOptions & { readonly occurrence?: { readonly document: WorkflowDocument; readonly instancePath: readonly string[] } } = {}) => {
  const { occurrence, ...rest } = options
  return deriveMirrorEstimates(occurrence === undefined ? docOf(def) : copyOf(occurrence.document), resolve,
    { graphId: def.id, instancePath: occurrence?.instancePath ?? [] }, rest)
}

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
  estimatesOf(def, resolve).get(nodeId)

describe('deriveMirrorEstimates', () => {
  it('uses the solved generic list element type without guessing unresolved integer kinds', () => {
    const generic = { kind: 'variable', templateId: 'T' } as const
    const list: NodeSchema = { ...intSchema, type: 'List',
      mirrorBindings: { items: { input: 'values', shape: 'list', members: true } },
      body: [
        { kind: 'group', id: 'values', keys: { kind: 'named', names: ['a', 'b', 'c'] }, grows: 'link', minMembers: 0,
          value: { kind: 'input', id: 'value', type: generic, optional: false } },
        { kind: 'output', id: 'list', type: { kind: 'list', element: generic }, mirror: { formula: 'items' } },
      ],
    }
    const gate: NodeSchema = { ...intSchema, type: 'Gate',
      mirrorBindings: { held: { input: 'value', shape: 'list', members: false } },
      body: [{ kind: 'input', id: 'value', type: generic, optional: false },
        { kind: 'output', id: 'value', type: generic, mirror: { formula: 'held' } }],
    }
    const def = graph({ id: 'g0', nodes: {
      a: source('a', 4), b: source('b', 19), c: source('c', 8),
      list: node('list', list.type, {}, ['a', 'b', 'c']), gate: node('gate', gate.type),
    }, links: {
      a: link('a', vsrc('a'), member('list', 'a')), b: link('b', vsrc('b'), member('list', 'b')),
      c: link('c', vsrc('c'), member('list', 'c')), gate: link('gate', port('list', 'list'), port('gate', 'value')),
    } })
    const lookup = (type: string) => type === list.type ? list : type === gate.type ? gate : resolve(type)
    expect(estimatesOf(def, lookup).get('gate')?.outputs).toEqual({ value: [4, 19, 8] })
    const unresolved = { ...def, links: { gate: def.links.gate! } }
    expect(estimatesOf(unresolved, lookup, { producerValue: () => [4, 19, 8] }).get('gate')).toBeUndefined()
    expect(estimatesOf(unresolved, lookup, { producerValue: () => [] }).get('gate')?.outputs).toEqual({ value: [] })
  })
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
        estimatesOf(detail, resolver, { occurrence: { document, instancePath: depth === 1 ? [owner] : [owner, 'detail'] },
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
      const nestedEstimate = (owner: string) => estimatesOf(detail, documentResolver(document, resolve), {
        occurrence: { document, instancePath: [owner, 'detail'] },
      }).get('math')?.outputs.float
      expect(nestedEstimate('first')).toBe(9.1)
      expect(nestedEstimate('second')).toBe(2.1)
      const arriving = (owner: string) => occurrenceWalker(copyOf(document), documentResolver(document, resolve))
        .sourcesOf({ graphId: detail.id, instancePath: [owner, 'detail'] }).get('math')?.get('values.a')
      expect(arriving('first')).toEqual({ kind: 'literal', value: 0.9 })
      expect(arriving('second')).toEqual({ kind: 'literal', value: 0.2 })
      Object.assign(document, { occurrenceTopologies: {} })
      expect(nestedEstimate('first')).toBe(2.1)
      expect(arriving('first')).toEqual({ kind: 'literal', value: 0.2 })
      expect(portrait.nodes.known!.values.steps).toBe(0.2)
    }
  })
  it('evaluates each output lazily over held primitives and the current member order', () => {
    const schema: NodeSchema = {
      ...intSchema,
      type: 'FormulaNode',
      mirrorBindings: {
        held: { input: 'value', shape: 'scalar', members: false },
        items: { input: 'values', shape: 'list', members: true },
        missing: { input: 'unknown', shape: 'scalar', members: false },
      },
      body: [
        { kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: true },
        { kind: 'input', id: 'unknown', type: { kind: 'wildcard' }, optional: true },
        { kind: 'group', id: 'values',
          value: { kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: true },
          keys: { kind: 'named', names: ['a', 'b', 'c'] }, grows: 'button', minMembers: 0,
        },
        { ...output('held', 'STRING'), mirror: { formula: 'held' } },
        { ...output('list', 'STRING'), mirror: { formula: 'items' } },
        { ...output('unknown', 'STRING'), mirror: { formula: 'missing' } },
        { ...output('lazy', 'INT'), mirror: { formula: '42 if True else missing' } },
      ],
    }
    const preview = (value: unknown, keys: string[] = ['b', 'a']) => estimatesOf(graph({
      id: 'g0', nodes: { f: node('f', schema.type, { value, 'values.a': false, 'values.b': 7, 'values.c': 'removed' }, keys) },
    }), () => schema).get('f')?.outputs
    expect(preview(null)).toEqual({ held: null, list: [7, false], lazy: 42 })
    expect(preview('text', ['a', 'b'])).toEqual({ held: 'text', list: [false, 7], lazy: 42 })
    expect(preview([1, null, true], [])).toEqual({ list: [], lazy: 42 })
    expect(preview({ asset: 'opaque' })).toEqual({ list: [7, false], lazy: 42 })
    const linked = graph({ id: 'g0', nodes: {
      f: node('f', schema.type), producer: node('producer', 'IntNode'),
    }, links: { l: link('l', port('producer', 'out'), port('f', 'value')) } })
    const resolve = (type: string) => type === schema.type ? schema : intSchema
    expect(estimatesOf(linked, resolve).get('f')?.outputs).toEqual({ list: [], lazy: 42 })
    expect(estimatesOf(linked, resolve, { producerValue: () => null }).get('f')?.outputs).toEqual({ held: null, list: [], lazy: 42 })

    const memberSchema: NodeSchema = { ...schema,
      mirrorBindings: { held: { input: 'values.value', shape: 'scalar', members: false } },
      body: [{ kind: 'group', id: 'values',
        keys: { kind: 'named', names: ['a', 'b', 'c'] }, grows: 'button', minMembers: 0,
        member: [
          { kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: true },
          { ...output('result', 'STRING'), mirror: { formula: 'str(held) + ":" + key() + ":" + str(index())' } },
        ],
      }],
    }
    expect(estimatesOf(graph({ id: 'g0', nodes: {
      f: node('f', memberSchema.type, { 'values.a.value': false, 'values.b.value': 7, 'values.c.value': 'removed' }, ['b', 'a']),
    } }), () => memberSchema).get('f')?.outputs).toEqual({
      'values.b.result': '7:b:0', 'values.a.result': 'False:a:1',
    })

    const producer: NodeSchema = { ...intSchema, type: 'GroupedProducer', body: [{
      kind: 'group', id: 'values', keys: { kind: 'named', names: ['a'] },
      grows: 'button', minMembers: 0,
      member: [output('float', 'FLOAT'), output('int', 'INT')],
    }] }
    const consumer: NodeSchema = { ...intSchema, type: 'Consumer',
      mirrorBindings: { held: { input: 'steps', shape: 'scalar', members: false } },
      body: [intSchema.body[0]!,
        { ...output('ordinary', 'INT'), mirror: { formula: 'steps * 2' } },
        { ...output('text', 'STRING'), mirror: { formula: 'str(held)' } },
      ],
    }
    const driven = graph({ id: 'g0', nodes: {
      producer: node('producer', producer.type, {}, ['a']), f: node('f', consumer.type, { steps: 9 }),
    }, links: { l: link('l', port('producer', 'values.a.float'), port('f', 'steps')) } })
    const resolveDriven = (type: string) => type === producer.type ? producer : consumer
    expect(estimatesOf(driven, resolveDriven, { producerValue: () => 7.9 }).get('f')?.outputs)
      .toEqual({ ordinary: 14, text: '7' })
    const integerDriven = { ...driven, links: { l: link('l', port('producer', 'values.a.int'), port('f', 'steps')) } }
    expect(estimatesOf(integerDriven, resolveDriven, { producerValue: () => 7 }).get('f')?.outputs)
      .toEqual({ ordinary: 14, text: '7' })
    const removedDriven = { ...driven, links: { l: link('l', port('producer', 'values.removed.int'), port('f', 'steps')) } }
    expect(estimatesOf(removedDriven, resolveDriven, { producerValue: () => 7 }).get('f')).toBeUndefined()
    const floatIdentity: NodeSchema = { ...knownIntSchema, type: 'KnownFloatNode', body: [
      { ...intSchema.body[0]!, type: { kind: 'concrete', name: 'FLOAT' } } as NodeSchema['body'][number],
      { ...output('out', 'FLOAT'), knownValue: { input: 'steps' } },
    ] }
    for (const from of [port('literal', 'out'), tap('literal', 'steps')]) {
      const literalDriven = graph({ id: 'g0', nodes: {
        literal: node('literal', floatIdentity.type, { steps: 7.9 }), f: node('f', consumer.type),
      }, links: { l: link('l', from, port('f', 'steps')) } })
      expect(estimatesOf(literalDriven, (type) => type === floatIdentity.type ? floatIdentity : consumer)
        .get('f')?.outputs).toEqual({ ordinary: 14, text: '7' })
    }

    const counted: NodeSchema = { ...intSchema, type: 'Counted',
      mirrorBindings: {
        held: { input: 'values.value', shape: 'scalar', members: false },
        items: { input: 'values.value', shape: 'list', members: true },
      },
      body: [
        { kind: 'input', id: 'count', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'group', id: 'values', keys: { kind: 'named', names: ['a', 'b'] },
          grows: { count: 'count' }, minMembers: 1, maxMembers: 2,
          member: [
            { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: true },
            { ...output('result', 'INT'), mirror: { formula: 'held' } },
          ],
        },
        { ...output('list', 'STRING'), mirror: { formula: 'items' } },
        { ...output('lazy', 'INT'), mirror: { formula: '42' } },
      ],
    }
    const countPreview = (count?: number) => estimatesOf(graph({ id: 'g0', nodes: {
      f: node('f', counted.type, { ...(count === undefined ? {} : { count }), 'values.a.value': 5, 'values.b.value': 11 }),
    } }), () => counted).get('f')?.outputs
    expect(countPreview(0)).toEqual({ list: [], lazy: 42 })
    expect(countPreview(1)).toEqual({ 'values.a.result': 5, list: [5], lazy: 42 })
    expect(countPreview(2)).toEqual({ 'values.a.result': 5, 'values.b.result': 11, list: [5, 11], lazy: 42 })
    for (const count of [undefined, -1, 1.5, 3]) expect(countPreview(count)).toEqual({ lazy: 42 })
  })

  it('keeps portable arithmetic previews but abstains only for evaluated floating-point sums', () => {
    const schema = mathSchema({ ...EXPRESSION_MIRROR, grammarVersion: 3 })
    const preview = (expression: string, a: number | boolean = 7) => estimatesOf(graph({
      id: 'g0',
      nodes: { math: node('math', schema.type, { expression, 'values.a': a }, ['a']) },
    }), () => schema).get('math')

    expect(preview('21 * 2')?.outputs).toEqual({ float: 42, int: 42, boolean: true })
    expect(preview('sum(a, 2)')?.outputs.int).toBe(9)
    expect(preview('sum(values)', false)?.outputs.int).toBe(0)
    expect(preview('sum(9007199254740992, 1) - 9007199254740992')?.outputs.int).toBe(1)
    expect(preview('a / 2', -7)?.outputs.float).toBe(-3.5)
    expect(preview('sum(a, 2)', 0.5)).toBeUndefined()
    expect(preview('sum(values)', 0.5)).toBeUndefined()
    expect(preview('sum(1e16, 1, -1e16)')).toBeUndefined()
    expect(preview('sum(1e16, 3, -1e16)')).toBeUndefined()
    expect(preview('sum(0.0, 1)')).toBeUndefined()
    expect(preview('42 if True else sum(1.0, 2)')?.outputs.int).toBe(42)
    expect(preview('int("ff", 16)')?.outputs.int).toBe(255)
    expect(preview('a +')?.error).toBe('ends too early')

    const producer: NodeSchema = { ...intSchema, type: 'FloatNode', body: [output('out', 'FLOAT')] }
    const linked = graph({ id: 'g0', nodes: {
      src: node('src', producer.type), math: node('math', schema.type, { expression: 'sum(a, 2)' }, ['a']),
    }, links: { l1: link('l1', port('src', 'out'), member('math', 'a')) } })
    const resolve = (type: string) => type === producer.type ? producer : schema
    expect(estimatesOf(linked, resolve, { producerValue: () => 1 }).get('math')).toBeUndefined()
    ;(linked.nodes['math']!.values as Record<string, unknown>)['expression'] = 'sum(a, a, 1, -a, -a)'
    expect(estimatesOf(linked, resolve, { producerValue: () => 4503599627370496 }).get('math')).toBeUndefined()
  })

  it('previews current Math Expression outputs only from the inputs the expression needs', () => {
    const schema: NodeSchema = {
      ...mathSchema({ ...EXPRESSION_MIRROR, grammarVersion: 2 }),
      body: [
        ...mathSchema().body.slice(0, 2),
        output('FLOAT', 'FLOAT'), output('INT', 'INT'), output('BOOL', 'BOOLEAN'),
      ],
    }
    const preview = (expression: string, a = -7) => estimatesOf(graph({
      id: 'g0',
      nodes: { math: node('math', schema.type, { expression, 'values.a': a }, ['a', 'b']) },
    }), () => schema).get('math')

    expect(preview('a / 2')).toEqual({ outputs: { FLOAT: -3.5, INT: -3, BOOL: true } })
    expect(preview('21 * 2')).toEqual({ outputs: { FLOAT: 42, INT: 42, BOOL: true } })
    expect(preview('sum(1e16, 1, -1e16)')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('sum(1e16, 3, -1e16)')).toEqual({ outputs: { FLOAT: 3, INT: 3, BOOL: true } })
    expect(preview('sum(1e16, -1e16, 1)')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('int()')).toEqual({ outputs: { FLOAT: 0, INT: 0, BOOL: false } })
    expect(preview('float()')).toEqual({ outputs: { FLOAT: 0, INT: 0, BOOL: false } })
    expect(preview('round(2.5, None)')).toEqual({ outputs: { FLOAT: 2, INT: 2, BOOL: true } })
    expect(preview('int("12")')).toEqual({ outputs: { FLOAT: 12, INT: 12, BOOL: true } })
    expect(preview('int("1" + "2")')).toEqual({ outputs: { FLOAT: 12, INT: 12, BOOL: true } })
    expect(preview('int("3" * 2)')).toEqual({ outputs: { FLOAT: 33, INT: 33, BOOL: true } })
    expect(preview('int(2 * "3")')).toEqual({ outputs: { FLOAT: 33, INT: 33, BOOL: true } })
    expect(preview('float("1" + ".25")')).toEqual({ outputs: { FLOAT: 1.25, INT: 1, BOOL: true } })
    expect(preview('1 if "3" * -2 == "" else 0')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('1 if "3" * False == "" else 0')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('float("\u0661\u0662")')).toBeUndefined()
    expect(preview('int("3" * 5000)')).toBeUndefined()
    expect(preview('int("3" * 2.0)')).toEqual({ outputs: {}, error: 'String repetition requires an integer count' })
    expect(preview('int("12"[-1])')).toEqual({ outputs: { FLOAT: 2, INT: 2, BOOL: true } })
    expect(preview('int(min("31"))')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('int(max("3", "12"))')).toEqual({ outputs: { FLOAT: 3, INT: 3, BOOL: true } })
    expect(preview('int("ff", 16)')).toEqual({ outputs: { FLOAT: 255, INT: 255, BOOL: true } })
    expect(preview('int("101", 2)')).toEqual({ outputs: { FLOAT: 5, INT: 5, BOOL: true } })
    expect(preview('int("-0x_10", 0)')).toEqual({ outputs: { FLOAT: -16, INT: -16, BOOL: true } })
    expect(preview('int("0b1", 16)')).toEqual({ outputs: { FLOAT: 177, INT: 177, BOOL: true } })
    expect(preview('int("010", 0)')).toEqual({ outputs: {}, error: 'Cannot convert string to int' })
    expect(preview('1 if "x" == "x" else 2')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('1 if "x" == 1 else 2')).toEqual({ outputs: { FLOAT: 2, INT: 2, BOOL: true } })
    expect(preview('1 if "ab" < "ac" <= "ad" else 2')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('1 if None != 0 else 2')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview("float(' -3.5e1 ')")).toEqual({ outputs: { FLOAT: -35, INT: -35, BOOL: true } })
    expect(preview('float("3.5")')).toEqual({ outputs: { FLOAT: 3.5, INT: 3, BOOL: true } })
    expect(preview('int("-1_234")')).toEqual({ outputs: { FLOAT: -1234, INT: -1234, BOOL: true } })
    expect(preview('int("3.5")')).toEqual({ outputs: {}, error: 'Cannot convert string to int' })
    expect(preview('float("0x10")')).toEqual({ outputs: {}, error: 'Cannot convert string to float' })
    expect(preview('int("\\x31")')).toBeUndefined()
    expect(preview('None or 3')).toEqual({ outputs: { FLOAT: 3, INT: 3, BOOL: true } })
    expect(preview('not None')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('1 if True else clamp(a, 0, 1)')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('1**5000')).toEqual({ outputs: { FLOAT: 1, INT: 1, BOOL: true } })
    expect(preview('not values')).toEqual({ outputs: { FLOAT: 0, INT: 0, BOOL: false } })
    expect(preview('values[False]')).toEqual({ outputs: { FLOAT: -7, INT: -7, BOOL: true } })
    expect(preview('values[True]')).toBeUndefined()
    expect(preview('a + b')).toBeUndefined()
    expect(preview('sum(values)')).toBeUndefined()
    expect(preview('a', 9007199254740992)).toBeUndefined()
    expect(preview('min(a)')).toEqual({ outputs: {}, error: 'Invalid expression: function min requires a sequence or multiple arguments' })
    expect(preview('a +')).toEqual({ outputs: {}, error: 'ends too early' })
    expect(preview('a + )')).toEqual({ outputs: {}, error: 'cannot read ")" here' })
    expect(preview('1 else 2')).toEqual({ outputs: {}, error: 'cannot read "else" here' })
    expect(preview('clamp(a, 0, 1)')).toEqual({ outputs: {}, error: "Unknown function 'clamp'" })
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
    const estimates = estimatesOf(def, resolve)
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
    expect(estimatesOf(linked, resolve, { producerValue }).get('m1')).toEqual({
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
    expect(estimatesOf(netDriven, resolve, { producerValue }).get('m1')).toEqual({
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
    const estimates = estimatesOf(def, resolve)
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
    const estimates = estimatesOf(def, resolve, {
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
    expect(estimatesOf(invalid, resolve)).toEqual(new Map([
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
    expect(estimatesOf(cyclic, resolve).size).toBe(0)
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
