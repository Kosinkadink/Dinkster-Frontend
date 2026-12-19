/**
 * Companion-value source resolution: link/net-driven inputs resolve to
 * either a document-static literal (a primitive's stored value - always exact) or
 * a runtime producer (node output pair the host peeks against the bound
 * execution). Pure derivation over one GraphDef: no schemas, no execution,
 * no diagnostics - malformed chains just yield no companion.
 */
import { describe, expect, it } from 'vitest'
import { occurrenceWalker, type OccurrenceTapValue } from '../src/companion.js'
import type { GraphDef, Json, WorkflowDocument } from '../src/format/document.js'
import { boundarySample, resolveBoundarySample } from './fixtures/boundary-sample.js'
import type { NodeSchema } from '../src/schema/model.js'
import {
  asGraphDefId,
  asLinkId,
  asNetId,
  asNodeId,
  asPortId,
  asRerouteId,
} from '../src/ids.js'

const port = (node: string, portId: string) => ({ node: asNodeId(node), port: asPortId(portId) })
const tap = (node: string, inputId: string) => ({ node: asNodeId(node), tap: asPortId(inputId) })
const rr = (id: string) => ({ reroute: asRerouteId(id) })
const node = (id: string, type = 'T', values: Readonly<Record<string, Json>> = {}) =>
  ({ id: asNodeId(id), type, values })
const reroute = (id: string) => ({ id: asRerouteId(id) })
const link = (id: string, from: object, to: object) =>
  ({ id: asLinkId(id), from, to }) as GraphDef['links'][string]

function graph(partial: Omit<Partial<GraphDef>, 'id'> & { id: string }): GraphDef {
  return {
    name: 'g',
    nodes: {},
    links: {},
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
    ...partial,
    id: asGraphDefId(partial.id),
  }
}

// One graph as the whole workflow, read at its only occurrence.
const sourcesOf = (def: GraphDef, resolve: (type: string) => NodeSchema | undefined = () => undefined, tapValue?: OccurrenceTapValue) =>
  occurrenceWalker({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'companion', root: def.id, graphs: { [def.id]: def },
    view: { graphs: {} } } as unknown as WorkflowDocument, resolve).sourcesOf({ graphId: def.id, instancePath: [] }, tapValue)
const sourceOf = (def: GraphDef, nodeId: string, portId: string) => sourcesOf(def).get(nodeId)?.get(portId)
const producer = (node: string, output: string) => ({ kind: 'producer', node, output, graphId: 'g0', instancePath: [] })

const primitiveSchema = (typeName = 'INT'): NodeSchema => ({
  type: 'Primitive',
  displayName: 'Primitive',
  category: '',
  source: 'v3',
  isOutputNode: false,
  body: [
    { kind: 'input', id: 'value', type: { kind: 'concrete', name: typeName }, optional: true },
    {
      kind: 'output',
      id: 'result',
      type: { kind: 'concrete', name: typeName },
      knownValue: { input: 'value' },
    },
  ],
})

describe('occurrenceWalker in one graph', () => {
  it("resolves a direct link from a primitive to the primitive's stored value", () => {
    const def = graph({
      id: 'g0',
      nodes: { p: node('p', 'Primitive', { value: 7 }), n1: node('n1') },
      links: { l1: link('l1', port('p', 'result'), port('n1', 'steps')) },
    })
    const schema = primitiveSchema()
    expect(sourcesOf(def, (type) => type === 'Primitive' ? schema : undefined).get('n1')?.get('steps'))
      .toEqual({ kind: 'literal', value: 7 })
  })

  it.each([[0, 7], ['', 'changed']] as const)('uses a schema-aware fallback for unstored tap value %j and stored state still wins', (fallback, stored) => {
    const def = graph({
      id: 'g0',
      nodes: { source: node('source'), sink: node('sink') },
      links: { l1: link('l1', tap('source', 'value'), port('sink', 'in')) },
    })
    expect(sourcesOf(def).get('sink')?.get('in')).toBeUndefined()
    expect(sourcesOf(def, undefined, (_place, nodeId, inputId) =>
      nodeId === 'source' && inputId === 'value' ? fallback : undefined,
    ).get('sink')?.get('in')).toEqual({ kind: 'literal', value: fallback })
    ;(def.nodes['source']!.values as Record<string, Json>)['value'] = stored
    expect(sourcesOf(def, undefined, () => fallback).get('sink')?.get('in'))
      .toEqual({ kind: 'literal', value: stored })
  })

  it('gives no literal for a tap on a field under an option that is not chosen', () => {
    const FLOAT = { kind: 'concrete', name: 'FLOAT' } as const
    const schema: NodeSchema = {
      type: 'Options', displayName: 'Options', category: '', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'choice', id: 'mode', required: true, shared: [],
        options: [
          { key: 'fixed', rows: [{ kind: 'input', id: 'amount', type: FLOAT, optional: false, widget: { widgetType: 'FLOAT', options: {}, default: 0.8 } }] },
          { key: 'none', rows: [] },
        ],
      }],
    }
    const def = graph({
      id: 'g0',
      nodes: { opt: { ...node('opt', 'Options', { 'mode.amount': 0.65 }), dynamic: { mode: { selected: 'fixed' } } }, sink: node('sink') },
      links: { l1: link('l1', tap('opt', 'mode.amount'), port('sink', 'value')) },
    })
    const resolve = (type: string) => (type === 'Options' ? schema : undefined)
    expect(sourcesOf(def, resolve).get('sink')?.get('value')).toEqual({ kind: 'literal', value: 0.65 })
    ;(def.nodes['opt'] as { dynamic: object }).dynamic = { mode: { selected: 'none' } }
    expect(sourcesOf(def, resolve).get('sink')?.get('value')).toBeUndefined()
  })

  it('resolves a node-output link to a runtime producer', () => {
    const def = graph({
      id: 'g0',
      nodes: { producer: node('producer'), consumer: node('consumer') },
      links: { l1: link('l1', port('producer', 'out'), port('consumer', 'in')) },
    })
    expect(sourceOf(def, 'consumer', 'in')).toEqual(producer('producer', 'out'))
  })

  it.each([
    ['INT', 7],
    ['FLOAT', 1.25],
    ['STRING', 'hello'],
    ['BOOLEAN', true],
  ] as const)('resolves a declared %s identity output to its typed literal', (typeName, value) => {
    const def = graph({
      id: 'g0',
      nodes: {
        primitive: node('primitive', 'Primitive', { value }),
        consumer: node('consumer'),
      },
      links: { l1: link('l1', port('primitive', 'result'), port('consumer', 'in')) },
    })
    const schema = primitiveSchema(typeName)
    const resolved = sourcesOf(def, (nodeType) => nodeType === 'Primitive' ? schema : undefined).get('consumer')?.get('in')
    expect(resolved).toEqual({ kind: 'literal', value })
    expect(typeof (resolved as { value: unknown }).value).toBe(typeof value)
  })

  it('follows a mixed primitive, reroute, net, and identity chain', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        root: node('root', 'Primitive', { value: 12 }),
        first: node('first', 'Primitive'),
        second: node('second', 'Primitive'),
        consumer: node('consumer'),
      },
      reroutes: { r1: reroute('r1'), r2: reroute('r2') },
      links: {
        l1: link('l1', port('root', 'result'), rr('r1')),
        l2: link('l2', rr('r1'), port('first', 'value')),
        l3: link('l3', port('second', 'result'), rr('r2')),
        l4: link('l4', rr('r2'), port('consumer', 'in')),
      },
      nets: {
        net1: {
          id: asNetId('net1'),
          name: 'identity',
          source: port('first', 'result'),
          sinks: [port('second', 'value')],
        } as GraphDef['nets'][string],
      },
    })
    const schema = primitiveSchema()
    expect(sourcesOf(def, () => schema).get('consumer')?.get('in'))
      .toEqual({ kind: 'literal', value: 12 })
  })

  it('preserves an executed producer source behind a declared identity output', () => {
    const def = graph({
      id: 'g0',
      nodes: {
        producer: node('producer'),
        primitive: node('primitive', 'Primitive'),
        consumer: node('consumer'),
      },
      links: {
        l1: link('l1', port('producer', 'out'), port('primitive', 'value')),
        l2: link('l2', port('primitive', 'result'), port('consumer', 'in')),
      },
    })
    const schema = primitiveSchema()
    expect(sourcesOf(def, (type) => type === 'Primitive' ? schema : undefined).get('consumer')?.get('in'))
      .toEqual(producer('producer', 'out'))
  })

  it('abstains when declared identity outputs form a graph cycle', () => {
    const def = graph({
      id: 'g0',
      nodes: { a: node('a', 'Primitive'), b: node('b', 'Primitive'), consumer: node('consumer') },
      links: {
        l1: link('l1', port('a', 'result'), port('b', 'value')),
        l2: link('l2', port('b', 'result'), port('a', 'value')),
        l3: link('l3', port('a', 'result'), port('consumer', 'in')),
      },
    })
    const schema = primitiveSchema()
    expect(sourcesOf(def, () => schema).get('consumer')?.get('in'))
      .toBeUndefined()
  })

  it('resolves net sinks to the net source producer', () => {
    const def = graph({
      id: 'g0',
      nodes: { producer: node('producer'), a: node('a'), b: node('b') },
      nets: {
        net1: {
          id: asNetId('net1'),
          name: 'net1',
          source: port('producer', 'out'),
          sinks: [port('a', 'in'), port('b', 'in')],
        } as GraphDef['nets'][string],
      },
    })
    expect(sourceOf(def, 'a', 'in')).toEqual(producer('producer', 'out'))
    expect(sourceOf(def, 'b', 'in')).toEqual(producer('producer', 'out'))
  })

})

describe('occurrenceWalker', () => {
  // One subgraph two levels deep, used twice: an image reaches the first use
  // and a mask the second, and the second use's result feeds a sink.
  const reused = (): WorkflowDocument => {
    const document = boundarySample(2)
    const root = document.graphs['root']!
    const use = (id: string, selected: string) => ({ ...root.nodes[id]!, dynamic: { ...root.nodes[id]!.dynamic, source: { selected } } })
    return { ...document, graphs: { ...document.graphs, root: { ...root,
      nodes: { ...root.nodes, first: use('first', 'image'), second: use('second', 'mask') },
      links: {
        a: link('a', port('imageA', 'image'), port('first', 'source')),
        b: link('b', port('maskB', 'mask'), port('second', 'source')),
        c: link('c', port('second', 'result'), port('sink', 'number')),
      },
    } } }
  }
  const walker = occurrenceWalker(reused(), resolveBoundarySample)
  const inner = (use: string) => ({ graphId: 'detail', instancePath: [use, 'detail'] })

  it('reads each use of a shared subgraph through its own walls, in both directions', () => {
    expect(walker.sourceOf({ ...inner('first'), endpoint: tap('sample', 'source') }))
      .toEqual({ kind: 'producer', node: 'imageA', output: 'image', graphId: 'root', instancePath: [] })
    expect(walker.sourceOf({ ...inner('second'), endpoint: tap('sample', 'source') }))
      .toEqual({ kind: 'producer', node: 'maskB', output: 'mask', graphId: 'root', instancePath: [] })
    // A field promoted to each use reads that use's own value.
    expect(walker.sourceOf({ ...inner('second'), endpoint: tap('sample', 'strength') })).toEqual({ kind: 'literal', value: 0.8 })
    expect(walker.sourceOf({ ...inner('first'), endpoint: tap('sample', 'strength') })).toEqual({ kind: 'literal', value: 0.2 })
    // Out of a use, a wire continues inside the occurrence it came from.
    expect(walker.sourceOf({ graphId: 'root', instancePath: [], endpoint: tap('sink', 'number') }))
      .toEqual({ kind: 'producer', node: 'sample', output: 'result', graphId: 'detail', instancePath: ['second', 'detail'] })
    // The definition alone has no outside to read from.
    expect(walker.sourceOf({ graphId: 'detail', instancePath: [], endpoint: tap('sample', 'source') })).toBeUndefined()
  })

  it('gives a node the kind its own use chose', () => {
    expect(walker.nodeOf({ ...inner('first'), nodeId: 'sample' })?.node.dynamic?.['source']).toEqual({ selected: 'image' })
    expect(walker.nodeOf({ ...inner('second'), nodeId: 'sample' })?.node.dynamic?.['source']).toEqual({ selected: 'mask' })
  })
})
