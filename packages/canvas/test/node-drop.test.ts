import { expect, it } from 'vitest'
import {
  coreCommandRegistry, createTransactionBuilder, documentResolver, DocumentStore, executeCommand, loadDocument,
  type NodeSchema, type WorkflowDocument,
} from '@dinkster/core'
import { buildScene } from '../src/scene.js'
import { planNodeDrop } from '../src/node-drop.js'
import { defaultTokens } from '../src/tokens.js'

it.each([[false, false, false], [true, false, false], [false, true, false], [true, true, false],
  [false, false, true], [true, false, true], [false, true, true], [true, true, true]])(
  'moves wired nodes into and out of shared frames in one undoable drop (Repeat: %s, nested: %s, boundary view: %s)', (repeat, nested, entered) => {
  const owner = nested ? 'nested' : 'body'
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'node-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 10, nodes: {
      source: { id: 'source', type: 'Pass', values: {} }, moving: { id: 'moving', type: 'Pass', values: {} },
      sink: { id: 'sink', type: 'Pass', values: {} },
      box: { id: 'box', type: '#body', values: repeat ? { $times: 3 } : {},
        ...(repeat ? { region: { kind: 'repeat', countPort: '$times' } } : {}) },
      copy: { id: 'copy', type: '#body', values: {} },
    }, links: entered ? {} : { before: { id: 'before', from: { node: 'source', port: 'out' }, to: { node: 'moving', port: 'in' } },
      after: { id: 'after', from: { node: 'moving', port: 'out' }, to: { node: 'sink', port: 'in' } } }, nets: {}, reroutes: {},
      ...(entered ? { boundary: { body: [
        { id: 'outer_in', kind: 'input', binds: { kind: 'port', node: 'moving', port: 'in' } },
        { id: 'outer_out', kind: 'output', binds: { kind: 'port', node: 'moving', port: 'out' } },
      ] } } : {}),
    },
    body: { id: 'body', name: 'Body', nextOrdinal: nested ? 10 : 0,
      nodes: nested ? { nest: { id: 'nest', type: '#nested', values: {} } }
        : repeat ? { retained: { id: 'retained', type: 'Pass', values: {} } } : {},
      links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
    ...(nested ? { nested: { id: 'nested', name: 'Nested', nextOrdinal: 0,
      nodes: repeat ? { retained: { id: 'retained', type: 'Pass', values: {} } } : {},
      links: {}, nets: {}, reroutes: {}, boundary: { body: [] } } } : {}),
  }, view: { graphs: { root: { nodes: {
    source: { position: { x: 0, y: 100 } }, moving: { position: { x: 250, y: 100 } }, sink: { position: { x: 1100, y: 100 } },
    box: { position: { x: 500, y: 100 }, frame: { open: true, width: 500, height: 400 } },
    copy: { position: { x: 500, y: 700 }, frame: { open: true, width: 500, height: 400 } },
  } }, body: { nodes: nested ? { nest: { position: { x: 20, y: 20 }, frame: { open: true, width: 350, height: 280 } } }
    : repeat ? { retained: { position: { x: 220, y: 220 } } } : {} },
    ...(nested ? { nested: { nodes: repeat ? { retained: { position: { x: 220, y: 160 } } } : {} } } : {}),
  } } })
  expect(loaded.diagnostics).toEqual([])
  const initial = loaded.document!
  const registry = coreCommandRegistry()
  const store = new DocumentStore(initial, registry)
  const sceneOf = (document: WorkflowDocument) => buildScene({ document, graphId: 'root',
    resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure: (text) => text.length * 7,
    widgetMeasure: () => ({ viewId: 'core.number', rows: 1 }) })
  const drop = (id: string, x: number, y: number) => {
    const before = store.doc
    const scene = sceneOf(before)
    const command = planNodeDrop(scene, before, { [id]: { x, y } }, { x: x + 20, y: y + 10 }, (invocation) => {
      const tx = createTransactionBuilder(before)
      const diagnostics = executeCommand(registry.get(invocation.command)!, before, invocation.params, tx, { kind: 'initial' })
      expect(diagnostics.filter((item) => item.severity === 'error')).toEqual([])
      return { document: tx.current, scene: sceneOf(tx.current) }
    })
    expect(command).toBeDefined()
    const result = store.dispatch(command!.invocation)
    expect(result).toMatchObject({ ok: true })
    return command!.nodeIds[0]!
  }
  const destination = sceneOf(initial).nodes.find((node) => node.frame?.graphId === owner)!.frame!
  drop('moving', destination.offsetX + 60, destination.offsetY + 55)
  expect(store.doc.graphs.root!.nodes.moving).toBeUndefined()
  expect(Object.keys(store.doc.graphs[owner]!.nodes)).toHaveLength(repeat ? 2 : 1)
  const inside = store.doc
  const shared = sceneOf(inside).nodes.filter((node) => node.source?.graphId === owner)
  expect(shared).toHaveLength(repeat ? 4 : 2)
  expect(Object.values(inside.graphs.root!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual(entered ? [] : [
    { from: { node: 'source', port: 'out' }, to: { node: 'box', port: 'in' } },
    { from: { node: 'box', port: 'out' }, to: { node: 'sink', port: 'in' } },
  ])
  if (entered) expect(inside.graphs.root!.boundary).toMatchObject({ body: [
    { id: 'outer_in', binds: { kind: 'port', node: 'box', port: 'in' } },
    { id: 'outer_out', binds: { kind: 'port', node: 'box', port: 'out' } },
  ] })
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual({ ...initial, graphs: {
    ...initial.graphs, root: { ...initial.graphs.root!, nextOrdinal: entered ? 10 : 12 }, [owner]: { ...initial.graphs[owner]!, nextOrdinal: 1 },
  } })
  expect(store.redo()).toBe(true)
  const inner = sceneOf(store.doc).nodes.find((node) => node.source?.graphId === owner && node.source.nodeId !== 'retained')!
  const outsideId = drop(inner.id, 220, 300)
  expect(Object.keys(store.doc.graphs[owner]!.nodes)).toEqual(repeat ? ['retained'] : [])
  expect(Object.values(store.doc.graphs.root!.links)).toHaveLength(entered ? 0 : 2)
  if (entered) expect(store.doc.graphs.root!.boundary).toMatchObject({ body: [
    { id: 'outer_in', binds: { kind: 'port', node: outsideId, port: 'in' } },
    { id: 'outer_out', binds: { kind: 'port', node: outsideId, port: 'out' } },
  ] })
  else expect(Object.values(store.doc.graphs.root!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual([
    { from: { node: 'source', port: 'out' }, to: { node: outsideId, port: 'in' } },
    { from: { node: outsideId, port: 'out' }, to: { node: 'sink', port: 'in' } },
  ])
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual({ ...inside, graphs: { ...inside.graphs, root: { ...inside.graphs.root!, nextOrdinal: entered ? 11 : 15 } } })
})
