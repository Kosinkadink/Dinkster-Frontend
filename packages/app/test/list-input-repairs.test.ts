import { afterEach, describe, expect, it, vi } from 'vitest'
import { asConnectionId, asNodeId, compile, documentNodeResolver, documentResolver, loadDocument, messagePlainText, parseDinksterSchema, solveGraphTypes, solveOccurrenceTypes, t, tNames, type Diagnostic, type WorkflowDocument } from '@dinkster/core'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { listInputActions, type ListInputRepair } from '../src/list-input-repairs.js'
import { problemBoxLines } from '../src/problem-box.js'
import { problemBoxViewLines } from '../src/NodeProblemBox.js'
import { problemFields } from '../src/problem-fields.js'

const integer = { kind: 'concrete', types: ['INT'] }
const list = { kind: 'list', element: integer }
const schemas = [
  ['Source', [{ kind: 'output', id: 'out', type: list }]],
  ['Single', [{ kind: 'input', id: 'value', type: integer, required: true }, { kind: 'output', id: 'out', type: integer }]],
  ['List', [{ kind: 'input', id: 'value', type: list, required: true }]],
  // A pack's own list nodes, with rows the host has never heard of, serve the repairs by host role.
  ['acme.pick_one', [
    { kind: 'input', id: 'values', type: list, required: true },
    { kind: 'input', id: 'position', type: integer, required: true, default: 3 },
    { kind: 'output', id: 'chosen', type: integer },
  ], { name: 'get-item', parts: { list: 'values', item: 'chosen', index: 'position' } }],
  ['acme.collect', [
    { kind: 'group', id: 'entries', value: { kind: 'input', id: 'entry', type: integer, required: true },
      keys: { numbered: { prefix: 'entry', start: 0 } }, minMembers: 1 },
    { kind: 'output', id: 'gathered', type: list },
  ], { name: 'make-list', parts: { items: 'entries', list: 'gathered' } }],
].map(([type, body, hostRole]) => {
  const parsed = parseDinksterSchema(type as string, { body, ...(hostRole === undefined ? {} : { hostRole }) } as never)
  if (parsed.schema === undefined) throw new Error(JSON.stringify(parsed.diagnostics))
  return parsed.schema
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('list input repair actions', () => {
  it('repairs definition-owned wires only in the selected shared-body occurrence', async () => {
    vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
    for (const action of ['repeat-items', 'use-one-item', 'put-in-list'] as const) for (const net of [false, true]) for (const ancestor of [false, true]) {
      const scalar = action === 'put-in-list'
      const empty = { links: {}, nets: {}, reroutes: {}, nextOrdinal: 7 }
      const wire = { id: 'wire', from: { node: 'source', port: 'out' }, to: { node: 'target', port: 'value' } }
      let initial = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shared-definition-repair', root: 'outer', graphs: {
        outer: { ...empty, id: 'outer', name: 'Outer', nodes: {
          left: { id: 'left', type: '#body', values: {} }, right: { id: 'right', type: '#body', values: {} },
        } },
        body: { ...empty, id: 'body', name: 'Body', boundary: { body: [] }, nodes: {
          source: { id: 'source', type: scalar ? 'Single' : 'Source', values: { value: 17 } },
          target: { id: 'target', type: scalar ? 'List' : 'Single', values: {} },
        }, links: net ? {} : { wire }, nets: net ? { wire: { id: 'wire', name: 'Values', source: wire.from, sinks: [wire.to] } } : {} },
      }, view: { graphs: {} } }).document!
      if (ancestor) initial = loadDocument({ ...initial, graphs: { ...initial.graphs,
        outer: { ...initial.graphs.outer!, nodes: {
          left: { id: 'left', type: '#middle', values: {} }, right: { id: 'right', type: '#middle', values: {} },
        } },
        middle: { ...empty, id: 'middle', name: 'Middle', boundary: { body: [] },
          nodes: { inner: { id: 'inner', type: '#body', values: {} } } },
      } }).document!
      const app = createWorkflowApp(schemas)
      await app.openDocument(initial, 'Shared body')
      const tab = app.activeTab()!
      const resolve = app.registryForTab(tab)!.resolve
      const path = (ancestor ? ['left', 'inner'] : ['left']).map(asNodeId)
      const refusal = (node: string) => {
        const hops = (ancestor ? [node, 'inner'] : [node]).map(asNodeId)
        const graph = hops.reduce((graph, hop) => tab.store.doc.graphs[graph.nodes[hop]!.type.slice(1)]!, tab.store.doc.graphs.outer!)
        return solveOccurrenceTypes(tab.store.doc, resolve, graph.id, hops)!.diagnostics
          .find((entry) => entry.code === (scalar ? 'solve.scalarIntoList' : 'solve.listIntoScalar'))
      }
      const diagnostic: Diagnostic = { ...refusal('left')!, anchor: { ...refusal('left')!.anchor,
        occurrence: { instancePath: path, node: asNodeId('target') } } }
      expect(refusal('right')).toBeDefined()
      tab.instancePath.set(path)
      tab.graphStack.set(ancestor ? ['outer', 'middle', 'body'] : ['outer', 'body'])
      const before = tab.store.doc
      app.repairListInput(tab, diagnostic, action)
      await Promise.resolve()
      expect(refusal('left')).toBeUndefined()
      expect(refusal('right')).toBeDefined()
      expect(tab.store.doc.graphs.body).toEqual(before.graphs.body)
      expect(tab.store.doc.graphs.middle).toEqual(before.graphs.middle)
      expect(tab.store.doc.graphs.outer!.nodes.right).toEqual(before.graphs.outer!.nodes.right)
      const stack = ['outer']
      for (const hop of path) stack.push(tab.store.doc.graphs[stack.at(-1)!]!.nodes[hop]!.type.slice(1))
      expect(tab.graphStack.get()).toEqual(stack)
      const repairedGraph = tab.store.doc.graphs[stack.at(-1)!]!
      const target = Object.values(repairedGraph.nodes).find((node) => node.region)?.id ?? asNodeId('target')
      const compiled = compile({ document: tab.store.doc, revision: 1, resolve: documentResolver(tab.store.doc, resolve),
        scope: { kind: 'partial', targets: [{ instancePath: path, node: target }] },
        connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
      expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
      tab.store.undo()
      expect(tab.store.doc.graphs).toEqual(before.graphs)
      expect(tab.store.doc.view).toEqual(before.view)
      expect(tab.store.doc.occurrenceTopologies).toEqual(before.occurrenceTopologies)
      expect(refusal('left')).toBeDefined()
    }
  })

  it.each([1, 2])('repeats an outer shared subgraph with hidden terminal results at depth %s and undoes once', async (depth) => {
    vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
    const graph = { links: {}, nets: {}, reroutes: {}, nextOrdinal: 4 }
    const initial = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'outer-repeat', root: 'root',
      graphs: {
        root: { ...graph, id: 'root', name: 'Root', nodes: {
          source: { id: 'source', type: 'Source', values: {} },
          frame: { id: 'frame', type: depth === 1 ? '#body' : '#middle', values: {} },
          sibling: { id: 'sibling', type: depth === 1 ? '#body' : '#middle', values: { incoming: 7 } },
        }, links: { wire: { id: 'wire', from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'incoming' } } } },
        ...(depth === 1 ? {} : { middle: { ...graph, id: 'middle', name: 'Middle',
          nodes: { inner: { id: 'inner', type: '#body', values: {} } },
          boundary: { body: [{ kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'inner', port: 'incoming' } }] } } }),
        body: { ...graph, id: 'body', name: 'Body', nodes: {
          target: { id: 'target', type: 'Single', values: {} },
          other: { id: 'other', type: 'Single', values: { value: 9 } },
        }, boundary: { body: [{ kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'target', port: 'value' } }] } },
      }, view: { graphs: {} },
    }).document!
    const app = createWorkflowApp(schemas)
    await app.openDocument(initial, 'Outer repeat')
    const tab = app.activeTab()!
    const resolve = app.registryForTab(tab)!.resolve
    const refusal = () => solveOccurrenceTypes(tab.store.doc, resolve, 'root', [])!.diagnostics
      .find((diagnostic) => diagnostic.code === 'solve.listIntoScalar')
    expect(refusal()).toBeDefined()
    const before = tab.store.doc
    app.repairListInput(tab, refusal()!, 'repeat-items')
    await Promise.resolve()
    expect(refusal()).toBeUndefined()
    expect(tab.store.doc.graphs.body).toEqual(before.graphs.body)
    expect(tab.store.doc.graphs.middle).toEqual(before.graphs.middle)
    expect(tab.store.doc.graphs.root!.nodes.sibling).toEqual(before.graphs.root!.nodes.sibling)
    const compiled = compile({ document: tab.store.doc, revision: 1, resolve: documentResolver(tab.store.doc, resolve),
      scope: { kind: 'full' }, connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
    tab.store.undo()
    expect(tab.store.doc.graphs).toEqual({ ...before.graphs,
      root: { ...before.graphs.root!, nextOrdinal: tab.store.doc.graphs.root!.nextOrdinal },
    })
    expect(tab.store.doc.view).toEqual(before.view)
    expect(refusal()).toBeDefined()
  })

  it.each((['repeat-items', 'use-one-item', 'put-in-list'] as const).flatMap((action) =>
    ['link', 'net', 'nested-link', 'nested-net', 'occurrence', 'shared-occurrence', 'ancestor-occurrence', 'suppressed-occurrence', 'exposed-occurrence', 'boundary', 'boundary-net', 'boundary-shared', 'boundary-primary', 'boundary-secondary', 'boundary-ancestor'].map((delivery) => ({ action, delivery }))))('$action repairs only the refused $delivery delivery and undoes in one step', async ({ action, delivery }: { action: ListInputRepair; delivery: string }) => {
    vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
    const scalar = action === 'put-in-list'
    let initial = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: `repair-${action}`, root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 9, reroutes: {}, nets: {},
        nodes: { source: { id: 'source', type: scalar ? 'Single' : 'Source', values: { value: 17 } },
          target: { id: 'target', type: scalar ? 'List' : 'Single', values: {} },
          other: { id: 'other', type: scalar ? 'Single' : 'List', values: {} } },
        links: {
          bad: { id: 'bad', from: { node: 'source', port: 'out' }, to: { node: 'target', port: 'value' } },
          good: { id: 'good', from: { node: 'source', port: 'out' }, to: { node: 'other', port: 'value' } },
        } } },
      view: { graphs: { root: { nodes: { source: { position: { x: 0, y: 0 } },
        target: { position: { x: 500, y: 80 } }, other: { position: { x: 500, y: 500 } } } } } },
    }).document!
    if (delivery.endsWith('net')) {
      const graph = initial.graphs.root!
      const { bad, good } = graph.links
      initial = loadDocument({ ...initial, graphs: { root: { ...graph, links: {}, nets: {
        shared: { id: 'shared', name: 'Shared values', source: bad!.from, sinks: [bad!.to, good!.to] },
      } } } }).document!
    }
    const occurrence = delivery.endsWith('occurrence')
    const boundary = delivery.startsWith('boundary')
    const nested = delivery.startsWith('nested') || occurrence || boundary
    const path = delivery === 'ancestor-occurrence' || delivery === 'boundary-ancestor' ? ['first', 'frame'] : nested ? ['frame'] : []
    if (nested) initial = loadDocument({ ...initial, root: 'outer', graphs: { ...initial.graphs,
      root: { ...initial.graphs.root!, boundary: { body: [] } },
      outer: { id: 'outer', name: 'Outer', nodes: { frame: { id: 'frame', type: '#root', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
    } }).document!
    if (boundary) {
      const graph = initial.graphs.root!
      const fanout = delivery === 'boundary-primary' || delivery === 'boundary-secondary'
      const target = { kind: 'port', node: 'target', port: 'value' }
      const other = { kind: 'port', node: 'other', port: 'value' }
      initial = loadDocument({ ...initial, graphs: { ...initial.graphs,
        root: { ...graph, nodes: { target: graph.nodes.target, ...(fanout ? { other: graph.nodes.other } : {}) }, links: {}, nets: {}, boundary: { body: [
          { kind: 'input', id: 'incoming', binds: delivery === 'boundary-secondary' ? other : target,
            ...(fanout ? { alsoBinds: [delivery === 'boundary-secondary' ? target : other] } : {}) },
        ] } },
        outer: { ...initial.graphs.outer!, nodes: { ...initial.graphs.outer!.nodes, source: graph.nodes.source, other: graph.nodes.other,
          ...(delivery === 'boundary-shared' ? { sibling: { id: 'sibling', type: '#root', values: { incoming: scalar ? [7] : 7 } } } : {}) },
          links: delivery.endsWith('net') ? {} : {
            bad: { id: 'bad', from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'incoming' } },
            good: graph.links.good,
          }, nets: delivery.endsWith('net') ? { shared: { ...graph.nets.shared,
            sinks: [{ node: 'frame', port: 'incoming' }, { node: 'other', port: 'value' }] } } : {} },
      }, view: { graphs: { ...initial.view.graphs,
        root: { nodes: { target: initial.view.graphs.root!.nodes.target,
          ...(fanout ? { other: initial.view.graphs.root!.nodes.other } : {}) } },
        outer: { nodes: { source: initial.view.graphs.root!.nodes.source, other: initial.view.graphs.root!.nodes.other } },
      } } }).document!
    }
    if (delivery === 'boundary-ancestor') {
      const parent = initial.graphs.outer!
      initial = loadDocument({ ...initial, root: 'top', graphs: { ...initial.graphs,
        outer: { ...parent, nodes: { frame: parent.nodes.frame }, links: {}, boundary: { body: [
          { kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'frame', port: 'incoming' } },
        ] } },
        top: { id: 'top', name: 'Top', nextOrdinal: 9, reroutes: {}, nets: {}, nodes: {
          first: { id: 'first', type: '#outer', values: {} },
          second: { id: 'second', type: '#outer', values: { incoming: scalar ? [7] : 7 } },
          source: parent.nodes.source, other: parent.nodes.other,
        }, links: { ...parent.links,
          bad: { id: 'bad', from: { node: 'source', port: 'out' }, to: { node: 'first', port: 'incoming' } },
        } },
      }, view: { graphs: { ...initial.view.graphs, outer: { nodes: {} }, top: initial.view.graphs.outer } } }).document!
    }
    if (delivery === 'ancestor-occurrence') initial = loadDocument({ ...initial, root: 'top', graphs: { ...initial.graphs,
      outer: { ...initial.graphs.outer!, boundary: { body: [] } },
      top: { id: 'top', name: 'Top', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        first: { id: 'first', type: '#outer', values: {} }, second: { id: 'second', type: '#outer', values: {} },
      } },
    } }).document!
    if (occurrence) {
      const { bad, ...links } = initial.graphs.root!.links
      initial = loadDocument({ ...initial, graphs: { ...initial.graphs,
        root: { ...initial.graphs.root!, links: delivery === 'suppressed-occurrence' ? initial.graphs.root!.links : links,
          ...(delivery === 'exposed-occurrence' ? { boundary: { body: [{ kind: 'output', id: 'out',
            binds: { kind: 'port', node: 'source', port: 'out' } }] } } : {}) },
        ...(delivery === 'shared-occurrence' ? { outer: { ...initial.graphs.outer!, nodes: {
          ...initial.graphs.outer!.nodes, sibling: { id: 'sibling', type: '#root', values: {} },
        } } } : {}),
      }, occurrenceTopologies: { [path.join('.')]: { owner: { instancePath: path.slice(0, -1), node: 'frame' }, bodyGraph: 'root', nextOrdinal: 1,
        ...(delivery === 'suppressed-occurrence' ? { suppressedDeliveries: [{ kind: 'link', linkId: 'bad' }] } : {}),
        links: { l0: { id: 'l0', from: delivery === 'exposed-occurrence'
          ? { kind: 'boundary', occurrence: { instancePath: [], node: 'frame' }, address: { port: 'out' },
            route: [{ graph: 'root', boundaryId: 'out', binding: { kind: 'port', node: 'source', port: 'out' } }] }
          : { kind: 'body', endpoint: bad!.from }, to: { kind: 'body', endpoint: bad!.to } } } },
      } }).document!
    }
    const app = createWorkflowApp(schemas)
    await app.openDocument(initial, 'Repair list input')
    const tab = app.activeTab()!
    const resolve = app.registryForTab(tab)!.resolve
    const graphAtPath = (document: WorkflowDocument) => path.reduce((graph, hop) =>
      document.graphs[graph.nodes[hop]!.type.slice(1)]!, document.graphs[document.root]!)
    const refusal = (): Diagnostic | undefined => (occurrence || boundary
      ? solveOccurrenceTypes(tab.store.doc, resolve, graphAtPath(tab.store.doc).id, path as never)!
      : solveGraphTypes(tab.store.doc.graphs.root!, documentResolver(tab.store.doc, resolve), {
      resolveNode: (node) => documentNodeResolver(tab.store.doc, resolve)('root', node),
    }))
      .diagnostics.find((diagnostic) => diagnostic.code === (scalar ? 'solve.scalarIntoList' : 'solve.listIntoScalar'))
    const diagnostic = { ...refusal()!, ...(nested ? { anchor: { ...refusal()!.anchor,
      occurrence: { instancePath: path, node: 'target' } } } : {}) } as Diagnostic
    expect(diagnostic).toBeDefined()
    const problems = [{ kind: 'error' as const, row: 'value', diagnostic }]
    const fields = problemFields({ document: tab.store.doc, schemas: new Map(schemas.map((schema) => [schema.type, schema])),
      groups: [{ key: 'target', graphId: graphAtPath(tab.store.doc).id, nodeId: 'target', instancePath: path, lines: problems }] }).get('target')!
    const shownActions = (listRepairs: typeof fields.listRepairs) => problemBoxLines(problems, fields.rows, (row) => row, undefined,
      { document: tab.store.doc, resolve, listRepairs })[0]!.actions
    expect(shownActions(new Map())).toEqual([])
    expect(shownActions(fields.listRepairs)).toEqual(scalar ? ['put-in-list'] : ['repeat-items', 'use-one-item'])
    if (boundary) {
      const lines = problemBoxLines([{ kind: 'error', row: 'value', diagnostic }],
        [{ key: 'value', name: 'Value', field: false }], (row) => row, undefined,
        { document: tab.store.doc, resolve })
      const shown = problemBoxViewLines(lines, t, tNames)[0]!.message
      expect(messagePlainText(typeof shown === 'string' ? [shown] : shown)).toBe(scalar
        ? 'Value needs a list, but Inputs sends one value.'
        : 'Value needs one value, but Inputs sends a list.')
    }
    expect(listInputActions(tab.store.doc, (type) => type.startsWith('dinkster.utilities.') ? undefined : resolve(type), diagnostic))
      .toEqual(scalar ? [] : ['repeat-items'])
    if (occurrence || boundary) {
      tab.instancePath.set(path)
      tab.graphStack.set(path.length === 2 ? ['top', 'outer', 'root'] : ['outer', 'root'])
    }
    const before = tab.store.doc
    app.repairListInput(tab, diagnostic, action)
    await Promise.resolve()
    expect(refusal()).toBeUndefined()
    if (boundary) {
      expect(tab.store.doc.graphs.outer!.links).toEqual(before.graphs.outer!.links)
      expect(tab.store.doc.graphs.outer!.nets).toEqual(before.graphs.outer!.nets)
      if (delivery === 'boundary-shared') {
        expect(tab.store.doc.graphs.root).toEqual(before.graphs.root)
        expect(tab.store.doc.graphs.outer!.nodes.sibling).toEqual(before.graphs.outer!.nodes.sibling)
      }
      if (delivery === 'boundary-ancestor') {
        expect(tab.store.doc.graphs.root).toEqual(before.graphs.root)
        expect(tab.store.doc.graphs.outer).toEqual(before.graphs.outer)
        expect(tab.store.doc.graphs.top!.links).toEqual(before.graphs.top!.links)
        expect(tab.store.doc.graphs.top!.nodes.second).toEqual(before.graphs.top!.nodes.second)
      }
    }
    if (delivery === 'shared-occurrence') {
      expect(tab.store.doc.graphs.root).toEqual(before.graphs.root)
      expect(tab.store.doc.graphs.outer!.nodes.sibling).toEqual(before.graphs.outer!.nodes.sibling)
    }
    if (delivery === 'ancestor-occurrence') {
      expect(tab.store.doc.graphs.root).toEqual(before.graphs.root)
      expect(tab.store.doc.graphs.outer).toEqual(before.graphs.outer)
      expect(tab.store.doc.graphs.top!.nodes.second).toEqual(before.graphs.top!.nodes.second)
    }
    const compiled = compile({ document: tab.store.doc, revision: 1, resolve: documentResolver(tab.store.doc, resolve), scope: { kind: 'full' },
      connection: asConnectionId('test'), schemaHash: 'test', graphFeatures: ['regions'] })
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
    expect(tab.store.doc.graphs.root!.links.good).toEqual(before.graphs.root!.links.good)
    if (delivery.endsWith('net')) expect(tab.store.doc.graphs[boundary ? 'outer' : 'root']!.nets.shared?.sinks).toContainEqual({ node: 'other', port: 'value' })
    const repairedGraph = graphAtPath(tab.store.doc)
    if (occurrence || boundary) expect(tab.graphStack.get().at(-1)).toBe(repairedGraph.id)
    if (action === 'use-one-item') expect(Object.values(repairedGraph.nodes).find((node) =>
      node.type === 'acme.pick_one')?.values.position).toBe(0)
    if (action === 'repeat-items') expect(Object.values(repairedGraph.nodes).find((node) => node.region)?.region)
      .toMatchObject({ kind: 'repeat', elementPorts: ['value'] })
    const repaired = tab.store.doc
    app.repairListInput(tab, diagnostic, action)
    expect(tab.store.doc).toBe(repaired)
    tab.store.undo()
    expect(tab.store.doc.graphs).toEqual({ ...before.graphs,
      root: { ...before.graphs.root!, nextOrdinal: tab.store.doc.graphs.root!.nextOrdinal },
    })
    expect(tab.store.doc.view).toEqual(before.view)
    expect(tab.store.doc.occurrenceTopologies).toEqual(before.occurrenceTopologies)
    expect(refusal()).toBeDefined()
  })
})
