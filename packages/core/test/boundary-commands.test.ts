/**
 * Boundary-editing commands: the deterministic, undoable write path for a
 * subgraph definition's boundary items. Commands are schema-blind
 * (structural validation only), identical edits are no-ops, and undo
 * restores the exact previous boundary.
 */
import { describe, expect, it } from 'vitest'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { DocumentStore } from '../src/commands/store.js'
import { loadDocument } from '../src/format/migrate.js'
import type { Boundary, BoundaryItem, GraphDef, Json, WorkflowDocument } from '../src/format/document.js'
import { asGraphDefId, asLineageId, asLinkId, asNodeId, asPortId, asRerouteId } from '../src/ids.js'
import { documentResolver } from '../src/compile/compile.js'
import { deriveBoundarySchema } from '../src/schema/derive-boundary.js'
import type { NodeSchema } from '../src/schema/model.js'
import { createMenuRegistry, type MenuActionItem } from '../src/menus/contract.js'
import { coreMenuContributions } from '../src/menus/core-items.js'
import { boundaryOf, boundaryItems } from '../src/format/document.js'
import { checkDocument } from '../src/invariants.js'

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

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

function doc(graphs: Record<string, GraphDef>, root = 'g0'): WorkflowDocument {
  return {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: asLineageId('lin1'),
    root: asGraphDefId(root),
    graphs,
    view: { graphs: {} },
  }
}

const node = (id: string, extra: Record<string, unknown> = {}) => ({
  id: asNodeId(id),
  type: 'Batch',
  values: {},
  ...extra,
})

/** Subgraph def 'sub' with one inner node and the given boundary inputs. */
function subDoc(inputs: BoundaryItem[], outputs: BoundaryItem[] = []): WorkflowDocument {
  return doc({
    g0: graph({ id: 'g0', name: 'root' }),
    sub: graph({
      id: 'sub',
      name: 'sub',
      nodes: { n1: node('n1', { dynamic: { items: { members: ['m0'], seq: 1 } } }) },
      boundary: boundaryOf(inputs, outputs),
    }),
  })
}

const portItem = (id: string): BoundaryItem => ({
  id,
  binds: {
    kind: 'port',
    node: asNodeId('n1'),
    port: asPortId('items.m0.tag'),
  },
})

const makeStore = (d: WorkflowDocument) => new DocumentStore(d, coreCommandRegistry())

it('replaces gone input targets on a live reconnect, preserving live targets and exact Undo', () => {
  const binding = (node: string) => ({ kind: 'port' as const, node: asNodeId(node), port: asPortId('value') })
  for (const primary of ['gone', 'n1']) {
    const original = subDoc([{ id: 'value', displayName: 'Saved value', binds: binding(primary),
      alsoBinds: [binding(primary === 'gone' ? 'n1' : 'gone'), binding('also-gone')] }],
    [{ id: 'result', binds: binding('gone') }])
    const document = { ...original, graphs: { ...original.graphs, sub: { ...original.graphs.sub!,
      keepUnusedPins: true, nodes: { ...original.graphs.sub!.nodes, replacement: node('replacement') } } } }
    const store = makeStore(document)
    expect(store.dispatch({ command: 'boundary.addBinding', params: {
      graphId: 'sub', itemId: 'value', node: 'replacement', port: 'value',
    } }).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([
      { kind: 'input', id: 'value', displayName: 'Saved value', binds: binding('n1'), alsoBinds: [binding('replacement')] },
    ])
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')).toEqual(boundaryItems(document.graphs.sub!.boundary, 'outputs'))
    const connected = store.doc
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(document)
    expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(connected)
  }
})

it('removes a last inside wire and all linked uses in one Undo, but keeps a surviving branch', () => {
  const endpoint = (node: string, port: string) => ({ node: asNodeId(node), port: asPortId(port) })
  const link = (id: string, target: string) => ({ id: asLinkId(id), from: endpoint('source', 'out'), to: endpoint(target, 'input') })
  const first = { kind: 'port' as const, ...endpoint('first', 'in') }
  const second = { kind: 'port' as const, ...endpoint('second', 'in') }
  const document = doc({
    g0: graph({ id: 'g0', nodes: { source: node('source'), a: node('a', { type: '#sub' }), b: node('b', { type: '#sub' }), control: node('control') },
      links: { feedA: link('feedA', 'a'), feedB: link('feedB', 'b'), keep: link('keep', 'control') } }),
    sub: graph({ id: 'sub', nodes: { first: node('first'), second: node('second') },
      boundary: boundaryOf([{ id: 'input', binds: first, alsoBinds: [second] }], []) }),
  })
  const store = makeStore(document)
  const remove = (id: string) => {
    const outcome = store.dispatch({ command: 'node.remove', params: { graphId: 'sub', nodeIds: [id] } })
    expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
  }
  remove('first')
  expect(store.doc.graphs.sub!.boundary).toEqual(document.graphs.sub!.boundary)
  expect(store.doc.graphs.g0!.links).toEqual(document.graphs.g0!.links)
  const before = store.doc
  remove('second')
  expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([])
  expect(store.doc.graphs.g0!.links).toEqual({ keep: document.graphs.g0!.links.keep })
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(before)
  expect(store.dispatch({ command: 'boundary.setKeepUnusedPins', params: { graphId: 'sub', keep: true } }).ok).toBe(true)
  remove('second')
  const retained = store.doc
  expect(retained.graphs.g0!.links).toEqual(before.graphs.g0!.links)
  expect(retained.graphs.sub!.boundary).toEqual(before.graphs.sub!.boundary)
  expect(store.dispatch({ command: 'boundary.setKeepUnusedPins', params: { graphId: 'sub', keep: false } }).ok).toBe(true)
  expect(store.doc.graphs.g0!.links).toEqual({ keep: document.graphs.g0!.links.keep })
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(retained)

  const waiting = makeStore({ ...document, graphs: { ...document.graphs, sub: { ...document.graphs.sub!,
    boundary: boundaryOf([{ id: 'input', binds: { kind: 'unbound', type: { kind: 'wildcard' } } }], []) } } })
  const disconnect = (id: string) => waiting.dispatch({ command: 'link.disconnect', params: { graphId: 'g0', linkId: id } })
  expect(disconnect('feedA').ok).toBe(true)
  const pending = waiting.doc
  expect(boundaryItems(pending.graphs.sub!.boundary, 'inputs')).toHaveLength(1)
  expect(disconnect('feedB').ok).toBe(true)
  expect(boundaryItems(waiting.doc.graphs.sub!.boundary, 'inputs')).toEqual([])
  expect(waiting.undo()).toBe(true)
  expect(waiting.doc).toEqual(pending)
})

describe('disconnected boundary cleanup', () => {
  it('removes only unbound pins and every shared outside wire atomically, preserving wired order and exact Undo', () => {
    const unused = (id: string): BoundaryItem => ({ id, binds: { kind: 'unbound', type: { kind: 'concrete', name: 'STRING' } } })
    const original = subDoc([portItem('kept-first'), unused('unused-in'), portItem('kept-last')], [unused('unused-out'),
      { id: 'rerouted', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'STRING' }, viaReroute: asRerouteId('dot') } }, portItem('kept-out')])
    const endpoint = (node: string, port: string) => ({ node: asNodeId(node), port: asPortId(port) })
    const root = graph({ id: 'g0', nodes: {
      a: node('a', { type: '#sub' }), b: node('b', { type: '#sub' }), c: node('c', { type: '#sub' }), source: node('source'), sink: node('sink'),
    }, links: {
      inA: { id: 'inA' as never, from: endpoint('source', 'out'), to: endpoint('a', 'unused-in') },
      inB: { id: 'inB' as never, from: endpoint('source', 'out'), to: endpoint('b', 'unused-in') },
      outA: { id: 'outA' as never, from: endpoint('a', 'unused-out'), to: endpoint('sink', 'in') },
      kept: { id: 'kept' as never, from: endpoint('source', 'out'), to: endpoint('a', 'kept-first') },
    }, nets: {
      sourceNet: { id: 'sourceNet' as never, name: 'unused output', source: endpoint('b', 'unused-out'), sinks: [endpoint('sink', 'other')] },
      sinkNet: { id: 'sinkNet' as never, name: 'mixed sinks', source: endpoint('source', 'other'), sinks: [endpoint('c', 'unused-in'), endpoint('sink', 'kept')] },
    } })
    const store = makeStore({ ...original, root: asGraphDefId('top'), graphs: { ...original.graphs,
      sub: { ...original.graphs.sub!, keepUnusedPins: true, reroutes: { dot: { id: asRerouteId('dot') } } },
      g0: { ...root, keepUnusedPins: true, boundary: boundaryOf([{ id: 'forwarded', binds: { kind: 'port', node: asNodeId('a'), port: asPortId('unused-in') } }], []) },
      top: graph({ id: 'top', nodes: { outer: node('outer', { type: '#g0' }), producer: node('producer') },
        links: { parent: { id: 'parent' as never, from: endpoint('producer', 'out'), to: endpoint('outer', 'forwarded') } } }),
    }, view: { graphs: { sub: { nodes: {}, boundaryPinHeights: { inputs: { 'unused-in': 83 }, outputs: { 'unused-out': 147, rerouted: 221 } } } } },
      occurrenceTopologies: { outer: {
        owner: { instancePath: [], node: asNodeId('outer') }, bodyGraph: asGraphDefId('g0'), nextOrdinal: 0,
        links: { local: { id: 'local' as never, from: { kind: 'body', endpoint: endpoint('source', 'local') },
          to: { kind: 'body', endpoint: endpoint('b', 'unused-in') } } },
        suppressedDeliveries: [{ kind: 'link', linkId: 'inB' as never }, { kind: 'projectedLeg', delivery: { kind: 'link', graph: asGraphDefId('top'), linkId: 'parent' as never },
          route: [{ graph: asGraphDefId('g0'), boundaryId: 'forwarded', binding: { kind: 'port', node: asNodeId('a'), port: asPortId('unused-in') } }] }],
      } },
    })
    const before = store.doc
    expect(checkDocument(before).filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
    const outcome = store.dispatch({ command: 'boundary.removeDisconnected', params: { graphId: 'sub' } })
    expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs').map((item) => item.id)).toEqual(['kept-first', 'kept-last'])
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs').map((item) => item.id)).toEqual(['rerouted', 'kept-out'])
    expect(store.doc.graphs.sub!.nodes).toEqual(before.graphs.sub!.nodes)
    expect(store.doc.graphs.g0!.links).toEqual({ kept: root.links.kept })
    expect(store.doc.graphs.g0!.nets).toEqual({ sinkNet: { ...root.nets.sinkNet, sinks: [endpoint('sink', 'kept')] } })
    expect(boundaryItems(store.doc.graphs.g0!.boundary, 'inputs')[0]!.binds).toEqual(unused('unused-in').binds)
    expect(store.doc.occurrenceTopologies!.outer!.links).toEqual({})
    expect(store.doc.occurrenceTopologies!.outer!.suppressedDeliveries).toEqual([{ kind: 'link', linkId: 'inB' }])
    expect(store.doc.view.graphs.sub!.boundaryPinHeights).toEqual({ inputs: {}, outputs: { rerouted: 221 } })
    const after = store.doc
    expect(store.dispatch({ command: 'boundary.removeDisconnected', params: { graphId: 'sub' } }).ok).toBe(true)
    expect(store.doc).toEqual(after)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
    expect(store.canUndo).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// batch atomicity
// ---------------------------------------------------------------------------

describe('boundary commands in a batch', () => {
  it('a failing sub-command rolls back the whole batch', () => {
    const store = makeStore(subDoc([portItem('p')]))
    const out = store.dispatch({
      command: 'batch',
      params: {
        invocations: [
          {
            command: 'boundary.renameItem',
            params: { graphId: 'sub', side: 'inputs', itemId: 'p', displayName: 'Label' },
          },
          {
            command: 'boundary.renameItem',
            params: { graphId: 'sub', side: 'inputs', itemId: 'missing', displayName: 'Label' },
          },
        ],
      },
    })
    expect(out.ok).toBe(false)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.displayName).toBeUndefined()
    expect(store.canUndo).toBe(false)
  })

})

// ---------------------------------------------------------------------------
// boundary item lifecycle
// ---------------------------------------------------------------------------

describe('boundary item lifecycle commands', () => {
  it('gives repeated output exposures distinct labels without changing an explicit name', () => {
    const schema: NodeSchema = { type: 'Batch', displayName: 'Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'result', displayName: 'int', type: { kind: 'concrete', name: 'INT' } }] }
    const store = new DocumentStore(subDoc([]), coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => () => schema }))
    const expose = (displayName?: string) => store.dispatch({ command: 'boundary.addItem', params: {
      graphId: 'sub', side: 'outputs', node: 'n1', port: 'result', ...(displayName === undefined ? {} : { displayName }),
    } })
    const names = () => deriveBoundarySchema(store.doc.graphs.sub!, () => schema).schema!.body
      .filter((row) => row.kind === 'output').map((row) => row.displayName)
    expect(expose().ok).toBe(true)
    expect(expose('int 2').ok).toBe(true)
    expect(expose().ok).toBe(true)
    expect(names()).toEqual(['int', 'int 2', 'int 3'])
    expect(store.undo()).toBe(true)
    expect(names()).toEqual(['int', 'int 2'])
    expect(expose('int').ok).toBe(true)
    expect(names().at(-1)).toBe('int')
  })

  it('retargets a whole construct without changing its exposed identity, deterministically and undoably', () => {
    const exposure: BoundaryItem = {
      id: 'publicImages',
      displayName: 'Images',
      binds: { kind: 'construct', node: asNodeId('n1'), port: asPortId('items') },
    }
    const initial = subDoc([exposure, {
      id: 'other',
      binds: { kind: 'port', node: asNodeId('n1'), port: asPortId('other.image') },
    }])
    const original = {
      ...initial,
      graphs: { ...initial.graphs, sub: { ...initial.graphs.sub!, nodes: {
        ...initial.graphs.sub!.nodes, replacement: node('replacement'),
      } } },
    }
    const invocation = { command: 'boundary.setBinding', params: {
      graphId: 'sub', side: 'inputs', itemId: 'publicImages', node: 'replacement', port: 'pictures', construct: true,
    } }
    const store = makeStore(original)
    const beforeReplacement = store.doc
    expect(store.dispatch(invocation).ok).toBe(true)
    const expected = { ...exposure, kind: 'input', binds: { kind: 'construct', node: 'replacement', port: 'pictures' } }
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]).toEqual(expected)
    const replay = new DocumentStore(original, coreCommandRegistry(), 200, undefined, () => ({ kind: 'shared-replay' }))
    expect(replay.dispatch(invocation).ok).toBe(true)
    expect(replay.doc).toEqual(store.doc)
    const revision = store.revision
    expect(store.dispatch(invocation).ok).toBe(true)
    expect(store.revision).toBe(revision)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(beforeReplacement)
    expect(store.redo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]).toEqual(expected)
    const before = store.doc
    const conflict = store.dispatch({ ...invocation, params: { ...invocation.params, node: 'n1', port: 'other' } })
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) expect(conflict.diagnostics[0]!.code).toBe('boundary.constructOwned')
    expect(store.doc).toBe(before)
    for (const invalid of [{ tap: 'value' }, { viaReroute: 'junction' }, { construct: 'construct' }]) {
      expect(store.dispatch({ ...invocation, params: { ...invocation.params, ...invalid } }).ok).toBe(false)
      expect(store.doc).toBe(before)
    }
    const fanout = { command: 'boundary.addBinding', params: {
      graphId: 'sub', itemId: 'publicImages', node: 'n1', port: 'items', construct: true,
    } }
    expect(store.dispatch(fanout).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]).toEqual({
      ...expected, alsoBinds: [{ kind: 'construct', node: 'n1', port: 'items' }],
    })
    expect(replay.dispatch(fanout).ok).toBe(true)
    expect(replay.doc).toEqual(store.doc)
    const withFanout = store.doc
    for (const invalid of [{ port: 'other' }, { viaReroute: 'junction' }]) {
      expect(store.dispatch({ ...fanout, params: { ...fanout.params, ...invalid } }).ok).toBe(false)
      expect(store.doc).toBe(withFanout)
    }
    expect(store.dispatch(fanout).ok).toBe(false)
    expect(store.doc).toBe(withFanout)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
  })

  it('preserves explicit junction attachments through add, rebind, undo, and redo', () => {
    const initial = subDoc([])
    const sub = initial.graphs.sub!
    const store = makeStore({ ...initial, graphs: { ...initial.graphs, sub: {
      ...sub,
      reroutes: { first: { id: asRerouteId('first') }, second: { id: asRerouteId('second') } },
      links: {
        firstLeg: { id: 'firstLeg' as never, from: { reroute: asRerouteId('first') }, to: { node: asNodeId('n1'), port: asPortId('left') } },
        secondLeg: { id: 'secondLeg' as never, from: { reroute: asRerouteId('second') }, to: { node: asNodeId('n1'), port: asPortId('right') } },
      },
    } } })
    const authoredLinks = store.doc.graphs.sub!.links
    const params = { graphId: 'sub', side: 'inputs', itemId: 'junction', node: 'n1', port: 'left', viaReroute: 'first' }
    expect(store.dispatch({ command: 'boundary.addItem', params }).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'left', viaReroute: 'first' })
    const revision = store.revision
    expect(store.dispatch({ command: 'boundary.setBinding', params }).ok).toBe(true)
    expect(store.revision).toBe(revision)
    const replacement = { ...params, port: 'right', viaReroute: 'second' }
    expect(store.dispatch({ command: 'boundary.setBinding', params: replacement }).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'right', viaReroute: 'second' })
    expect(store.doc.graphs.sub!.links).toEqual(authoredLinks)
    expect(store.undo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.binds.viaReroute).toBe('first')
    expect(store.redo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.binds.viaReroute).toBe('second')
    const additional = { graphId: 'sub', itemId: 'junction', node: 'n1', port: 'left', viaReroute: 'first' }
    for (const viaReroute of ['', 7]) {
      const before = JSON.stringify(store.doc)
      expect(store.dispatch({ command: 'boundary.addBinding', params: { ...additional, viaReroute } }).ok).toBe(false)
      expect(JSON.stringify(store.doc)).toBe(before)
    }
    expect(store.dispatch({ command: 'boundary.addBinding', params: additional }).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.alsoBinds).toEqual([{ kind: 'port', node: 'n1', port: 'left', viaReroute: 'first' }])
    expect(store.doc.graphs.sub!.links).toEqual(authoredLinks)
    expect(store.undo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.alsoBinds).toBeUndefined()
    expect(store.redo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.alsoBinds?.[0]?.viaReroute).toBe('first')
    const before = JSON.stringify(store.doc)
    for (const invalid of [
      { ...replacement, viaReroute: '' },
      { ...replacement, viaReroute: 7 },
    ]) {
      const outcome = store.dispatch({ command: 'boundary.setBinding', params: invalid as unknown as Json })
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) expect(outcome.diagnostics[0]!.code).toBe('params.invalid')
      expect(JSON.stringify(store.doc)).toBe(before)
    }
  })

  it('adds, re-points, unbinds, and restores an output-side widget tap atomically', () => {
    const field = (id: string) => ({ kind: 'input', id, type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: {}, default: 0 } })
    const schema = { type: 'Batch', displayName: 'Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [field('value'), field('other'),
        { kind: 'group', id: 'items', value: field('tag'), keys: { kind: 'numbered', prefix: 'm', start: 0, pad: 0 }, grows: 'button', minMembers: 0 },
        { kind: 'choice', id: 'mode', required: true, shared: [], options: [{ key: 'size', rows: [field('width')] }] },
        { kind: 'section', id: 'limits', displayName: 'Limits', rows: [field('step')], collapsedByDefault: true },
      ] } as NodeSchema
    const store = new DocumentStore(subDoc([], [portItem('out')]), coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: (current) => documentResolver(current, (type) => type === 'Batch' ? schema : undefined) }))
    for (const tap of ['items.m0.tag', 'mode.width', 'step']) {
      const before = store.doc
      for (const command of ['boundary.addItem', 'boundary.setBinding']) {
        const refused = store.dispatch({ command, params: { graphId: 'sub', side: 'outputs', node: 'n1', tap, itemId: 'out' } })
        expect(refused.ok).toBe(false)
        expect(refused.diagnostics.some((diagnostic) => diagnostic.code === 'boundary.tapUnsupported')).toBe(true)
        expect(store.doc).toBe(before)
      }
    }
    const add = store.dispatch({
      command: 'boundary.addItem',
      params: { graphId: 'sub', side: 'outputs', node: 'n1', tap: 'value', itemId: 'widget' },
    })
    expect(add.ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')[1]).toEqual({
      kind: 'output',
      id: 'widget',
      binds: { kind: 'widgetTap', node: 'n1', tap: 'value' },
    })

    const set = store.dispatch({
      command: 'boundary.setBinding',
      params: { graphId: 'sub', side: 'outputs', itemId: 'out', node: 'n1', tap: 'other' },
    })
    expect(set.ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')[0]!.binds).toEqual({ kind: 'widgetTap', node: 'n1', tap: 'other' })

    const unbind = store.dispatch({
      command: 'boundary.unbind',
      params: { graphId: 'sub', side: 'outputs', itemId: 'out', node: 'n1', tap: 'other' },
    })
    expect(unbind.ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs').map((item) => item.id)).toEqual(['widget'])
    expect(store.undo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')[0]!.binds).toEqual({ kind: 'widgetTap', node: 'n1', tap: 'other' })
    expect(store.redo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs').map((item) => item.id)).toEqual(['widget'])
  })

  it('retains an inert widget-tap boundary item in manual mode when its node is removed', () => {
    const tapItem = {
      id: 'widget',
      binds: { kind: 'widgetTap', node: asNodeId('n1'), tap: asPortId('value') },
    } as BoundaryItem
    const store = makeStore(subDoc([], [tapItem]))
    expect(store.dispatch({ command: 'boundary.setKeepUnusedPins', params: { graphId: 'sub', keep: true } }).ok).toBe(true)

    const outcome = store.dispatch({
      command: 'graph.deleteItems',
      params: { graphId: 'sub', nodeIds: ['n1'] },
    })
    expect(outcome.ok).toBe(true)
    expect(store.doc.graphs.sub!.nodes.n1).toBeUndefined()
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')).toEqual([{ kind: 'output', ...tapItem }])
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.sub!.nodes.n1).toBeDefined()
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')).toEqual([{ kind: 'output', ...tapItem }])
    expect(store.redo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')).toEqual([{ kind: 'output', ...tapItem }])
  })

  it('rejects widget taps on inputs and mixed tap/port parameter shapes without mutation', () => {
    const store = makeStore(subDoc([]))
    const before = store.doc
    for (const params of [
      { graphId: 'sub', side: 'inputs', node: 'n1', tap: 'value' },
      { graphId: 'sub', side: 'outputs', node: 'n1', tap: 'value', port: 'value' },
    ]) {
      const outcome = store.dispatch({ command: 'boundary.addItem', params })
      expect(outcome.ok).toBe(false)
      expect(!outcome.ok && outcome.diagnostics[0]!.code).toBe('params.invalid')
    }
    expect(store.doc).toBe(before)
    expect(store.canUndo).toBe(false)
  })

  it('rejects an explicit item ID used on the other side without changing the document', () => {
    const store = makeStore(subDoc([], [portItem('shared')]))
    const before = structuredClone(store.doc)
    const out = store.dispatch({ command: 'boundary.addItem', params: { graphId: 'sub', side: 'inputs', node: 'n1', port: 'new', itemId: 'shared' } })
    expect(out.ok).toBe(false)
    expect(!out.ok && out.diagnostics[0]!.code).toBe('boundary.duplicateId')
    expect(store.doc).toEqual(before)
    expect(store.canUndo).toBe(false)
  })

  it('generated item ids avoid ids on BOTH sides (one global namespace)', () => {
    // An existing OUTPUT id 'new' must push the generated INPUT id for
    // port 'new' to 'new_2': derivation treats boundary item ids as one
    // global namespace, so cross-side collisions corrupt derived boundaries.
    const store = makeStore(subDoc([], [portItem('new')]))
    const out = store.dispatch({ command: 'boundary.addItem', params: { graphId: 'sub', side: 'inputs', node: 'n1', port: 'new' } })
    expect(out.ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([
      expect.objectContaining({ id: 'new_2' }),
    ])
  })

  it('rejects an added binding already owned by another input without changing the document', () => {
    const binding = (port: string) => ({ kind: 'port' as const, node: asNodeId('n1'), port: asPortId(port) })
    const store = makeStore(subDoc([
      { id: 'first', binds: binding('used') },
      { id: 'second', binds: binding('other') },
    ]))
    const before = structuredClone(store.doc)
    const out = store.dispatch({ command: 'boundary.addBinding', params: { graphId: 'sub', itemId: 'second', node: 'n1', port: 'used' } })
    expect(out.ok).toBe(false)
    expect(!out.ok && out.diagnostics[0]!.code).toBe('boundary.duplicateBind')
    expect(store.doc).toEqual(before)
    expect(store.canUndo).toBe(false)
  })

  it('exposing a choice descendant twice is refused without changing the document', () => {
    const FLOAT = { kind: 'concrete', name: 'FLOAT' } as const
    const batch = {
      type: 'Batch', displayName: 'Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'choice', id: 'mode', required: true, shared: [],
        options: [{ key: 'soft', rows: [{ kind: 'input', id: 'strength', type: FLOAT, optional: false, widget: { widgetType: 'FLOAT', options: {}, default: 0.3 } }] }],
      }, { kind: 'input', id: 'modeless', type: FLOAT, optional: true }],
    } as unknown as NodeSchema
    const makeStore = (d: WorkflowDocument) => new DocumentStore(d, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => (type: string) => type === 'Batch' ? batch : undefined }))
    // Only a construct is shown whole; a row without a field is not shown at all.
    const plain = makeStore(subDoc([]))
    const notConstruct = plain.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'n1', port: 'modeless' } })
    expect(!notConstruct.ok && notConstruct.diagnostics[0]!.code).toBe('boundary.notField')
    // The choice is shown whole: it owns every row inside it.
    const store = makeStore(subDoc([]))
    expect(store.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'n1', port: 'mode' } }).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([{ kind: 'input', id: 'mode', displayName: 'Soft', binds: { kind: 'construct', node: 'n1', port: 'mode' } }])
    const shown = structuredClone(store.doc)
    const child = store.dispatch({ command: 'boundary.addItem', params: { graphId: 'sub', side: 'inputs', node: 'n1', port: 'mode.strength' } })
    expect(!child.ok && child.diagnostics[0]!.code).toBe('boundary.constructOwned')
    expect(!child.ok && child.diagnostics[0]!.message).toContain("already shown through 'mode'")
    expect(store.doc).toEqual(shown)
    // And the other way round: a row already shown keeps the construct from being shown whole.
    const other = makeStore(subDoc([{ id: 'strength', binds: { kind: 'port', node: asNodeId('n1'), port: asPortId('mode.strength') } }]))
    const before = structuredClone(other.doc)
    const whole = other.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'n1', port: 'mode' } })
    expect(!whole.ok && whole.diagnostics[0]!.code).toBe('boundary.constructOwned')
    expect(other.doc).toEqual(before)
    expect(other.canUndo).toBe(false)
    // A sibling whose id only starts the same way is not inside the choice.
    expect(store.dispatch({ command: 'boundary.addItem', params: { graphId: 'sub', side: 'inputs', node: 'n1', port: 'modeless' } }).ok).toBe(true)
    // An existing id under the construct's would read as a row inside it, so the new id moves aside.
    const beside = makeStore(subDoc([portItem('mode.strength')]))
    expect(beside.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'n1', port: 'mode' } }).ok).toBe(true)
    expect(boundaryItems(beside.doc.graphs.sub!.boundary, 'inputs').map((item) => item.id)).toEqual(['mode.strength', 'mode_2'])

    // Removing the primary fan-out target leaves the whole choice on the peer.
    // Showing the first node's child must allocate outside that choice's namespace.
    const linkedDoc = subDoc([])
    const linked = makeStore({ ...linkedDoc, graphs: { ...linkedDoc.graphs,
      sub: { ...linkedDoc.graphs.sub!, nodes: { n1: node('n1'), n2: node('n2') } },
    } })
    expect(linked.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'n1', port: 'mode' } }).ok).toBe(true)
    expect(linked.dispatch({ command: 'boundary.addBinding', params: { graphId: 'sub', itemId: 'mode', node: 'n2', port: 'mode', kind: 'construct' } }).ok).toBe(true)
    expect(linked.dispatch({ command: 'boundary.unbind', params: { graphId: 'sub', side: 'inputs', itemId: 'mode', node: 'n1', port: 'mode' } }).ok).toBe(true)
    const beforeChild = linked.doc
    expect(linked.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'n1', port: 'mode.strength' } }).ok).toBe(true)
    const afterChild = linked.doc
    expect(boundaryItems(afterChild.graphs.sub!.boundary, 'inputs')).toEqual([
      expect.objectContaining({ id: 'mode', binds: { kind: 'construct', node: 'n2', port: 'mode' } }),
      expect.objectContaining({ id: 'mode_2.strength', binds: { kind: 'port', node: 'n1', port: 'mode.strength' }, promoted: true, wireHidden: true }),
    ])
    expect(deriveBoundarySchema(afterChild.graphs.sub!, () => batch).diagnostics).toEqual([])
    linked.undo()
    expect(linked.doc).toEqual(beforeChild)
    linked.redo()
    expect(linked.doc).toEqual(afterChild)
  })

  it('adds items with deterministic IDs and creates an absent boundary', () => {
    const d = subDoc([])
    const sub = d.graphs.sub!
    const { boundary: _boundary, ...subWithoutBoundary } = sub
    const withoutBoundary = doc({ g0: d.graphs.g0!, sub: graph({ ...subWithoutBoundary, id: 'sub' }) })
    const store = makeStore(withoutBoundary)
    const add = (itemId?: string) => store.dispatch({ command: 'boundary.addItem', params: { graphId: 'sub', side: 'outputs', node: 'n1', port: 'value', ...(itemId ? { itemId } : {}) } })
    expect(add().ok).toBe(true)
    expect(store.doc.graphs.sub!.boundary).toEqual({ body: [expect.objectContaining({ kind: 'output', id: 'value' })] })
    expect(add().ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')[1]!.id).toBe('value_2')
    const duplicate = add('value')
    expect(duplicate.ok).toBe(false)
    expect(!duplicate.ok && duplicate.diagnostics[0]!.code).toBe('boundary.duplicateId')
  })

  it('renames, clears canonically, and does not churn identical values', () => {
    const store = makeStore(subDoc([portItem('p')]))
    const rename = (displayName: string) => store.dispatch({ command: 'boundary.renameItem', params: { graphId: 'sub', side: 'inputs', itemId: 'p', displayName } })
    expect(rename('Label').ok).toBe(true)
    const revision = store.revision
    expect(rename('Label').ok).toBe(true)
    expect(store.revision).toBe(revision)
    expect(rename('').ok).toBe(true)
    expect('displayName' in boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!).toBe(false)
  })

  it('re-points a primary, preserves fan-out, rejects duplicates, and no-ops', () => {
    const item = { ...portItem('p'), alsoBinds: [{ kind: 'port' as const, node: asNodeId('n1'), port: asPortId('other') }] }
    const store = makeStore(subDoc([item]))
    const set = (port: string) => store.dispatch({ command: 'boundary.setBinding', params: { graphId: 'sub', side: 'inputs', itemId: 'p', node: 'n1', port } })
    expect(set('new').ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.alsoBinds).toEqual(item.alsoBinds)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'new' })
    const revision = store.revision
    expect(set('new').ok).toBe(true)
    expect(store.revision).toBe(revision)
    const duplicate = set('other')
    expect(duplicate.ok).toBe(false)
    expect(!duplicate.ok && duplicate.diagnostics[0]!.code).toBe('boundary.duplicateBind')
  })

  it('removes a pin and its outside deliveries across uses in one undoable step', () => {
    for (const keepUnusedPins of [false, true]) for (const [side, kind] of [['inputs', 'port'], ['outputs', 'port'], ['inputs', 'construct'], ['outputs', 'construct']] as const) {
      const item = { ...portItem('result'), binds: { ...portItem('result').binds, kind } } as BoundaryItem
      const d = subDoc(side === 'inputs' ? [item] : [], side === 'outputs' ? [item] : [])
      const endpoint = (id: string, port = 'result') => ({ node: asNodeId(id), port: asPortId(port) })
      const link = (id: string, use: string, port = 'result') => ({ id, from: side === 'outputs' ? endpoint(use, port) : endpoint('source'),
        to: side === 'inputs' ? endpoint(use, port) : endpoint('sink', id) })
      const before = { ...d, graphs: { ...d.graphs, sub: { ...d.graphs.sub!, keepUnusedPins }, g0: graph({ id: 'g0', keepUnusedPins,
        nodes: { first: node('first', { type: '#sub' }), second: node('second', { type: '#sub' }), source: node('source'), sink: node('sink') },
        boundary: { body: [{ kind: side === 'inputs' ? 'input' : 'output', id: 'forwarded', binds: { kind: 'port', ...endpoint('first') } }] },
        links: { outside: link('outside', 'first'), member: link('member', 'second', 'result.child'), control: link('control', 'first', 'resultOther') } as unknown as GraphDef['links'],
        nets: { affected: { id: 'affected', name: 'affected', source: side === 'outputs' ? endpoint('second') : endpoint('source'),
          sinks: side === 'inputs' ? [endpoint('second'), endpoint('sink', 'net')] : [endpoint('sink', 'net')] } } as unknown as GraphDef['nets'],
      }) }, view: { graphs: { sub: { nodes: {}, boundaryPinHeights: { [side]: { result: 83, control: 147 } } } } } }
      const store = makeStore(before)
      expect(checkDocument(before).filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
      const result = store.dispatch({ command: 'boundary.unbind', params: { graphId: 'sub', side, itemId: 'result', removeItem: true } })
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      expect(boundaryItems(store.doc.graphs.sub!.boundary, side)).toEqual([])
      expect(boundaryItems(store.doc.graphs.g0!.boundary, side).map((item) => item.binds)).toEqual(keepUnusedPins ? [{ kind: 'unbound', type: { kind: 'wildcard' } }] : [])
      expect(store.doc.view.graphs.sub!.boundaryPinHeights?.[side]).toEqual({ control: 147 })
      expect(Object.keys(store.doc.graphs.g0!.links)).toEqual(kind === 'construct' ? ['control'] : ['member', 'control'])
      expect(side === 'outputs' ? store.doc.graphs.g0!.nets.affected : store.doc.graphs.g0!.nets.affected!.sinks)
        .toEqual(side === 'outputs' ? undefined : [endpoint('sink', 'net')])
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(before)
      expect(store.redo()).toBe(true)
      expect(Object.keys(store.doc.graphs.g0!.links)).toEqual(kind === 'construct' ? ['control'] : ['member', 'control'])
    }
  })

  it('unbinds fan-out, promotes the primary, removes whole items, and reports misses', () => {
    const binding = (port: string) => ({ kind: 'port' as const, node: asNodeId('n1'), port: asPortId(port) })
    const store = makeStore(subDoc([
      { id: 'fan', binds: binding('a'), alsoBinds: [binding('b')] },
      { id: 'remove', binds: binding('c') },
    ], [{ id: 'out', binds: binding('d') }]))
    const unbind = (side: string, itemId: string, port: string) => store.dispatch({ command: 'boundary.unbind', params: { graphId: 'sub', side, itemId, node: 'n1', port } })
    expect(unbind('inputs', 'fan', 'b').ok).toBe(true)
    expect('alsoBinds' in boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!).toBe(false)
    expect(store.undo()).toBe(true)
    expect(unbind('inputs', 'fan', 'a').ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!.binds.port).toBe('b')
    expect('alsoBinds' in boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!).toBe(false)
    expect(unbind('inputs', 'remove', 'c').ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs').some((item) => item.id === 'remove')).toBe(false)
    expect(unbind('outputs', 'out', 'd').ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'outputs')).toEqual([])
    const missing = unbind('inputs', 'fan', 'missing')
    expect(missing.ok).toBe(false)
    expect(!missing.ok && missing.diagnostics[0]!.code).toBe('boundary.bindMissing')

    const items: BoundaryItem[] = [
      { id: 'text', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'STRING' } } },
      { id: 'fan', binds: binding('a'), alsoBinds: [binding('b')] },
      { id: 'group', binds: { ...binding('items'), kind: 'construct' } },
    ]
    const whole = makeStore(subDoc(items, [{ id: 'tap', binds: { kind: 'widgetTap', node: asNodeId('n1'), tap: asPortId('value') } }]))
    for (const [side, id] of [['inputs', 'text'], ['inputs', 'fan'], ['inputs', 'group'], ['outputs', 'tap']] as const) {
      const before = whole.doc
      expect(whole.dispatch({ command: 'boundary.unbind', params: { graphId: 'sub', side, itemId: id, removeItem: true } }).ok).toBe(true)
      expect(boundaryItems(whole.doc.graphs.sub!.boundary, side).some((item) => item.id === id)).toBe(false)
      expect(whole.doc.graphs.sub!.nodes).toEqual(before.graphs.sub!.nodes)
      expect(whole.undo()).toBe(true)
      expect(whole.doc).toEqual(before)
    }

    const scalar = { kind: 'concrete', name: 'FLOAT' } as const
    const list = { kind: 'list', element: scalar } as const
    const schema: NodeSchema = { type: 'PassList', displayName: 'Pass list', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: list, optional: false },
        { kind: 'output', id: 'result', displayName: 'Updated values', type: scalar, isList: true }] }
    const resolve = (type: string) => type === schema.type ? schema : undefined
    const carried = doc({
      g0: graph({ id: 'g0', nodes: {
        repeat: node('repeat', { type: '#body', values: { start: [2, 3] }, region: { kind: 'repeat', countPort: '$times',
          statePorts: ['start'], outputRoles: { next: { kind: 'state', statePort: 'start' } } } }),
        plain: node('plain', { type: '#body', values: { start: [7, 9] } }),
      } }),
      body: graph({ id: 'body', keepUnusedPins: true, nodes: { work: node('work', { type: schema.type }) }, boundary: boundaryOf([
        { id: 'start', binds: { kind: 'port', node: asNodeId('work'), port: asPortId('value') } },
      ], [{ id: 'next', binds: { kind: 'port', node: asNodeId('work'), port: asPortId('result') } }]) }),
    })
    const params = { graphId: 'body', side: 'outputs', itemId: 'next', node: 'work', port: 'result' }
    const context = { kind: 'initial' as const, schemaResolverFor: () => resolve }
    const prepared = coreCommandRegistry().get('boundary.unbind')!.prepareForSharedReplay!(carried, params, context, undefined)!
    expect(prepared.ok).toBe(true)
    const initial = new DocumentStore(carried, coreCommandRegistry(), 200, undefined, () => context)
    const replay = new DocumentStore(carried, coreCommandRegistry(), 200, undefined, () => ({ kind: 'shared-replay' }))
    expect(initial.dispatch({ command: 'boundary.unbind', params }).ok).toBe(true)
    expect(replay.dispatch({ command: 'boundary.unbind', params: prepared.ok ? prepared.params : null }).ok).toBe(true)
    expect(replay.doc.graphs).toEqual(initial.doc.graphs)
    expect(boundaryItems(initial.doc.graphs.body!.boundary, 'outputs')).toEqual([
      { kind: 'output', id: 'next', displayName: 'Updated values', binds: { kind: 'unbound', type: list } },
    ])
    expect(initial.doc.graphs.g0).toEqual(carried.graphs.g0)
    const output = deriveBoundarySchema(initial.doc.graphs.body!, resolve).schema!.body.find((item) => item.kind === 'output')!
    expect(output.kind === 'output' && (output.isList === true ? { kind: 'list', element: output.type } : output.type)).toEqual(list)
    expect(initial.undo()).toBe(true)
    expect(initial.doc).toEqual(carried)
    expect(initial.dispatch({ command: 'boundary.setKeepUnusedPins', params: { graphId: 'body', keep: false } }).ok).toBe(true)
    const automatic = initial.doc
    expect(initial.dispatch({ command: 'boundary.unbind', params }).ok).toBe(true)
    expect(initial.doc.graphs.g0!.nodes.repeat!.region).toEqual({ kind: 'repeat', countPort: '$times' })
    expect(boundaryItems(initial.doc.graphs.body!.boundary, 'outputs')).toEqual([])
    expect(boundaryItems(initial.doc.graphs.body!.boundary, 'inputs')).toEqual(boundaryItems(carried.graphs.body!.boundary, 'inputs'))
    expect(initial.undo()).toBe(true)
    expect(initial.doc).toEqual(automatic)

    for (const retain of [true, false]) {
      const source = subDoc([{ id: 'field', binds: binding('a'), promoted: true, wireHidden: true }], [])
      const promoted = { ...source, graphs: { ...source.graphs, sub: { ...source.graphs.sub!, keepUnusedPins: retain } } }
      const params = { graphId: 'sub', side: 'inputs', itemId: 'field', node: 'n1', port: 'a',
        ...(retain ? { keepItem: true, retainType: scalar } : {}) }
      const store = makeStore(promoted)
      const result = store.dispatch({ command: 'boundary.unbind', params })
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual(retain
        ? [{ kind: 'input', id: 'field', binds: { kind: 'unbound', type: scalar } }] : [])
      expect(checkDocument(store.doc).filter((diagnostic) => diagnostic.severity === 'error')).toEqual([])
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(promoted)
      expect(store.redo()).toBe(true)
    }
  })
})

describe('showing a field on the subgraph node', () => {
  const int = { kind: 'concrete', name: 'INT' } as const
  const image = { kind: 'concrete', name: 'IMAGE' } as const
  const schemas: Record<string, NodeSchema> = {
    Blur: {
      type: 'Blur', displayName: 'Blur', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'image', type: image, optional: false },
        { kind: 'input', id: 'radius', type: int, optional: false, widget: { widgetType: 'INT', options: {}, default: 4 } },
        { kind: 'output', id: 'IMAGE', type: image },
      ],
    },
    Weigh: {
      type: 'Weigh', displayName: 'Weigh', category: 'test', source: 'v3', isOutputNode: true,
      body: [{
        kind: 'group', id: 'weights',
        value: { kind: 'input', id: 'w', type: int, optional: true, widget: { widgetType: 'INT', options: {}, default: 1 } },
        keys: { kind: 'numbered', prefix: 'w', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 4,
      }],
    },
    Modal: {
      type: 'Modal', displayName: 'Modal', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'choice', id: 'mode', options: [{ key: 'a', rows: [] }, { key: 'b', rows: [] }], shared: [], required: true }],
    },
    IntSource: {
      type: 'IntSource', displayName: 'IntSource', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'out', type: int }],
    },
  }
  const resolve = (type: string): NodeSchema | undefined => schemas[type]
  const fieldDoc = (boundary: Boundary = boundaryOf([], []), links: GraphDef['links'] = {}): WorkflowDocument => doc({
    g0: graph({ id: 'g0', name: 'root', nodes: {
      s: { id: asNodeId('s'), type: '#sub', values: { radius: 9 } },
      top: { id: asNodeId('top'), type: 'Blur', values: { radius: 1 } },
    } }),
    sub: graph({
      id: 'sub', name: 'sub', links, boundary,
      nodes: {
        blur: { id: asNodeId('blur'), type: 'Blur', values: { radius: 6 } },
        weigh: { id: asNodeId('weigh'), type: 'Weigh', values: { 'weights.w0': 2 }, dynamic: { weights: { members: ['w0'], seq: 1 } } },
        modal: { id: asNodeId('modal'), type: 'Modal', values: {}, dynamic: { mode: { selected: 'a' } } },
        source: { id: asNodeId('source'), type: 'IntSource', values: {} },
      },
    }),
  })
  const schemaStore = (document: WorkflowDocument) =>
    new DocumentStore(document, coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const show = (store: DocumentStore, params: Record<string, Json>) =>
    store.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', ...params } })
  const derivedInput = (store: DocumentStore, id: string) =>
    deriveBoundarySchema(store.doc.graphs.sub!, documentResolver(store.doc, resolve)).schema?.body.find((row) => row.kind === 'input' && row.id === id)

  it('promotes along only the chosen ancestor path, reuses hops and undoes all additions together', () => {
    const original = fieldDoc()
    const nested = doc({ ...original.graphs,
      middle: graph({ id: 'middle', nodes: {
        first: node('first', { type: '#sub' }), second: node('second', { type: '#sub' }),
        collision: node('collision', { type: 'Blur' }),
      }, boundary: boundaryOf([{ id: 'radius', binds: { kind: 'port', node: asNodeId('collision'), port: asPortId('radius') }, promoted: true }], []) }),
      outer: graph({ id: 'outer', nodes: { detail: node('detail', { type: '#middle' }) }, boundary: boundaryOf([], []) }),
    })
    const store = schemaStore(nested)
    const invocation = { command: 'boundary.showOnAncestor', params: {
      graphId: 'sub', node: 'blur', port: 'radius', ancestors: [{ graphId: 'middle', node: 'first' }, { graphId: 'outer', node: 'detail' }],
    } }
    expect(store.dispatch(invocation).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.middle!.boundary, 'inputs')).toMatchObject([
      { id: 'radius', binds: { node: 'collision', port: 'radius' } },
      { id: 'radius_2', binds: { node: 'first', port: 'radius' }, promoted: true },
    ])
    expect(boundaryItems(store.doc.graphs.outer!.boundary, 'inputs')).toMatchObject([
      { id: 'radius_2', binds: { node: 'detail', port: 'radius_2' } },
    ])
    const promoted = store.doc
    expect(store.dispatch(invocation).ok).toBe(true)
    store.undo()
    expect(store.doc.graphs).toEqual(nested.graphs)
    store.redo()
    expect(store.doc.graphs).toEqual(promoted.graphs)

    // An intermediate whole-construct owner must reject the entire operation.
    const groupInvocation = { ...invocation, params: { ...invocation.params, node: 'weigh', port: 'weights' } }
    const conflict = schemaStore(doc({ ...nested.graphs, middle: {
      ...nested.graphs.middle!, boundary: boundaryOf([{ id: 'one', binds: { kind: 'port', node: asNodeId('first'), port: asPortId('weights.w0') } }], []),
    } }))
    const before = conflict.doc
    expect(conflict.dispatch(groupInvocation).ok).toBe(false)
    expect(conflict.doc).toBe(before)
    expect(store.dispatch(groupInvocation).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.outer!.boundary, 'inputs').at(-1)).toMatchObject({ binds: { kind: 'construct', node: 'detail', port: 'weights' } })

    const command = coreCommandRegistry().get('boundary.showOnAncestor')!
    const prepared = command.prepareForSharedReplay!(nested, groupInvocation.params, { kind: 'initial', schemaResolverFor: () => resolve }, undefined)!
    expect(prepared.ok).toBe(true)
    const replay = new DocumentStore(nested, coreCommandRegistry(), 200, undefined, () => ({ kind: 'shared-replay' }))
    expect(replay.dispatch({ ...groupInvocation, params: prepared.ok ? prepared.params : null }).ok).toBe(true)
    expect(boundaryItems(replay.doc.graphs.outer!.boundary, 'inputs')).toMatchObject([{ binds: { kind: 'construct', node: 'detail', port: 'weights' } }])
    expect(replay.dispatch({ ...invocation, params: { ...invocation.params, ancestors: [{ graphId: 'middle', node: 'collision' }] } }).ok).toBe(false)

    for (const construct of [false, true]) for (const matchedPrimary of [false, true]) {
      const selected = { kind: construct ? 'construct' as const : 'port' as const, node: asNodeId('first'), port: asPortId(construct ? 'weights' : 'radius') }
      const sibling = { ...selected, node: asNodeId('second') }
      const shared = schemaStore(doc({ ...nested.graphs, middle: { ...nested.graphs.middle!, boundary: boundaryOf([{
        id: 'combined', binds: matchedPrimary ? selected : sibling, alsoBinds: [matchedPrimary ? sibling : selected],
        ...(construct ? {} : { promoted: true }),
      }], []) } }))
      const beforeShared = shared.doc
      const result = shared.dispatch(construct ? groupInvocation : invocation)
      expect(result.ok, `fan-out construct=${construct} primary=${matchedPrimary}`).toBe(false)
      expect(shared.doc).toBe(beforeShared)
    }
  })

  it('adds the field as a promoted input drawn without a wire, in one undo step', () => {
    const store = schemaStore(fieldDoc())
    const before = store.doc
    expect(show(store, { node: 'blur', port: 'radius' }).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([
      { kind: 'input', id: 'radius', binds: { kind: 'port', node: 'blur', port: 'radius' }, promoted: true, wireHidden: true },
    ])
    expect(derivedInput(store, 'radius')).toMatchObject({ widget: { default: 6 } })
    expect(store.doc.graphs.g0!.nodes.s!.values).toEqual({ radius: 9 })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
  })

  it.each([
    ['the top-level workflow', 'boundary.topLevel', fieldDoc(), { graphId: 'g0', node: 'top', port: 'radius' }],
    ['a field with a wire coming in', 'boundary.inputDriven',
      fieldDoc(undefined, { l: { id: 'l', from: { node: asNodeId('source'), port: asPortId('out') }, to: { node: asNodeId('blur'), port: asPortId('radius') } } } as unknown as GraphDef['links']),
      { node: 'blur', port: 'radius' }],
    ['a field already on the subgraph node', 'boundary.duplicateBind',
      fieldDoc(boundaryOf([{ id: 'r', binds: { kind: 'port', node: asNodeId('blur'), port: asPortId('radius') }, promoted: true }], [])),
      { node: 'blur', port: 'radius' }],
    ['a row with no stored value', 'boundary.notField', fieldDoc(), { node: 'weigh', port: 'weights.w3' }],
    ['a socket without a field', 'boundary.notField', fieldDoc(), { node: 'blur', port: 'image' }],
  ] as const)('refuses %s without changing the document', (_case, code, document, params) => {
    const store = schemaStore(document)
    const before = store.doc
    const outcome = show(store, params as unknown as Record<string, Json>)
    expect(outcome.ok).toBe(false)
    expect(!outcome.ok && outcome.diagnostics[0]!.code).toBe(code)
    expect(store.doc).toBe(before)
  })

  it('shows a group or a choice whole and hides its wire without releasing its children', () => {
    const store = schemaStore(fieldDoc())
    expect(show(store, { node: 'weigh', port: 'weights' }).ok).toBe(true)
    expect(show(store, { node: 'modal', port: 'mode' }).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([
      { kind: 'input', id: 'weights', displayName: 'Weights', binds: { kind: 'construct', node: 'weigh', port: 'weights' } },
      { kind: 'input', id: 'mode', binds: { kind: 'construct', node: 'modal', port: 'mode' } },
    ])
    const hide = store.dispatch({ command: 'boundary.setWireHidden', params: { graphId: 'sub', itemId: 'mode', hidden: true } })
    expect(hide.ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[1]?.wireHidden).toBe(true)
    expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).diagnostics).toEqual([])
    const shown = store.doc
    // A field inside a construct shown whole is the construct's.
    const member = show(store, { node: 'weigh', port: 'weights.w0' })
    expect(!member.ok && member.diagnostics[0]!.code).toBe('boundary.constructOwned')
    expect(store.doc).toBe(shown)
    expect(store.undo()).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[1]?.wireHidden).toBeUndefined()
  })

  it('makes a field, not a pin, from an Inputs panel wire, and draws the wire of a field shown without one', () => {
    const store = schemaStore(fieldDoc())
    const addItem = (port: string) => store.dispatch({ command: 'boundary.addItem', params: { graphId: 'sub', side: 'inputs', node: 'blur', port } })
    expect(addItem('image').ok).toBe(true)
    expect(addItem('radius').ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs').map((item) => [item.id, item.promoted])).toEqual([['image', undefined], ['radius', true]])
    expect(derivedInput(store, 'radius')).toMatchObject({ widget: { default: 6 } })

    const hidden = schemaStore(fieldDoc())
    expect(show(hidden, { node: 'blur', port: 'radius' }).ok).toBe(true)
    expect(hidden.dispatch({ command: 'boundary.addItem', params: { graphId: 'sub', side: 'inputs', node: 'blur', port: 'radius' } }).ok).toBe(true)
    expect(boundaryItems(hidden.doc.graphs.sub!.boundary, 'inputs')).toEqual([{ kind: 'input', id: 'radius', binds: { kind: 'port', node: 'blur', port: 'radius' }, promoted: true }])
    expect(hidden.doc.graphs.g0!.nodes.s!.values).toEqual({ radius: 9 })
  })

  it('hides and draws the wire of a field row, keeping its id', () => {
    const store = makeStore(fieldDoc(boundaryOf([
      { id: 'r', binds: { kind: 'port', node: asNodeId('blur'), port: asPortId('radius') }, promoted: true },
      { id: 'img', binds: { kind: 'port', node: asNodeId('blur'), port: asPortId('image') } },
    ], [])))
    const setHidden = (itemId: string, hidden: boolean) => store.dispatch({ command: 'boundary.setWireHidden', params: { graphId: 'sub', itemId, hidden } })
    expect(setHidden('r', true).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]).toMatchObject({ id: 'r', wireHidden: true })
    expect(setHidden('r', false).ok).toBe(true)
    expect('wireHidden' in boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')[0]!).toBe(false)
    const pin = setHidden('img', true)
    expect(!pin.ok && pin.diagnostics[0]!.code).toBe('boundary.notField')
  })

  it('offers the entries on a field inside a subgraph and runs them', () => {
    const registry = createMenuRegistry()
    for (const contribution of coreMenuContributions()) registry.register(contribution)
    const entries = (store: DocumentStore, graphId: string, nodeId: string, port: string, construct?: true) => registry.resolve({
      doc: store.doc, graphId,
      target: { kind: 'widget', nodeId, inputId: port, address: { port }, ...(construct ? { construct } : {}) },
      selection: { nodes: [], links: [], reroutes: [] }, worldX: 0, worldY: 0,
    }).flatMap((group) => group.items).filter((item) => item.id.startsWith('core.widget.subgraphNode')) as MenuActionItem[]
    const run = (store: DocumentStore, item: MenuActionItem) => {
      if (item.action.kind !== 'command') throw new Error('expected a command')
      return store.dispatch(item.action.invocation)
    }
    const store = schemaStore(fieldDoc())
    expect(entries(store, 'g0', 'top', 'radius')).toEqual([])
    expect(entries(store, 'sub', 'blur', 'radius', true)).toEqual([])
    const [showEntry] = entries(store, 'sub', 'blur', 'radius')
    expect(showEntry!.label).toBe('Show on subgraph node')
    expect(run(store, showEntry!).ok).toBe(true)
    const shown = entries(store, 'sub', 'blur', 'radius')
    expect(shown.map((item) => item.label)).toEqual(['Remove from subgraph node'])
    expect(run(store, shown[0]!).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([])

    const wired = schemaStore(fieldDoc(boundaryOf([{ id: 'r', binds: { kind: 'port', node: asNodeId('blur'), port: asPortId('radius') }, promoted: true }], [])))
    const wiredEntries = entries(wired, 'sub', 'blur', 'radius')
    expect(wiredEntries.map((item) => item.label)).toEqual(['Remove from subgraph node', 'Hide wire'])
    expect(run(wired, wiredEntries[1]!).ok).toBe(true)
    expect(boundaryItems(wired.doc.graphs.sub!.boundary, 'inputs')[0]).toMatchObject({ id: 'r', wireHidden: true })

    const linked = schemaStore(fieldDoc(undefined, { l: { id: 'l', from: { node: asNodeId('source'), port: asPortId('out') }, to: { node: asNodeId('blur'), port: asPortId('radius') } } } as unknown as GraphDef['links']))
    expect(entries(linked, 'sub', 'blur', 'radius')).toEqual([])
  })

  it('offers a whole group from its add row, and takes it off again from there', () => {
    const registry = createMenuRegistry()
    for (const contribution of coreMenuContributions()) registry.register(contribution)
    const store = schemaStore(fieldDoc())
    const entries = () => registry.resolve({
      doc: store.doc, graphId: 'sub', resolve,
      target: { kind: 'growth', nodeId: 'weigh', construct: 'weights' },
      selection: { nodes: [], links: [], reroutes: [] }, worldX: 0, worldY: 0,
    }).flatMap((group) => group.items) as MenuActionItem[]
    const run = (item: MenuActionItem) => {
      if (item.action.kind !== 'command') throw new Error('expected a command')
      return store.dispatch(item.action.invocation)
    }
    const [show] = entries()
    expect(show!.label).toBe('Show weights on subgraph node')
    expect(run(show!).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs').map((item) => item.binds)).toEqual([{ kind: 'construct', node: 'weigh', port: 'weights' }])
    const [remove] = entries()
    expect(remove!.label).toBe('Remove weights from subgraph node')
    expect(run(remove!).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([])
  })

  it('replays in a shared session without a schema', () => {
    const original = fieldDoc()
    const command = coreCommandRegistry().get('boundary.showOnSubgraphNode')!
    const prepared = command.prepareForSharedReplay!(original, { graphId: 'sub', node: 'blur', port: 'radius' }, { kind: 'initial', schemaResolverFor: () => resolve }, undefined)!
    expect(prepared.ok).toBe(true)
    const replay = new DocumentStore(original, coreCommandRegistry(), 200, undefined, () => ({ kind: 'shared-replay' }))
    expect(replay.dispatch({ command: 'boundary.showOnSubgraphNode', params: prepared.ok ? prepared.params : null }).ok).toBe(true)
    expect(boundaryItems(replay.doc.graphs.sub!.boundary, 'inputs')).toEqual([
      { kind: 'input', id: 'radius', binds: { kind: 'port', node: 'blur', port: 'radius' }, promoted: true, wireHidden: true },
    ])
  })
})
