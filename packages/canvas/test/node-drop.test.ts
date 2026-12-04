import { expect, it } from 'vitest'
import {
  coreCommandRegistry, createTransactionBuilder, documentResolver, DocumentStore, executeCommand, loadDocument,
  type NodeSchema, type WorkflowDocument,
} from '@dinkster/core'
import { buildScene } from '../src/scene.js'
import { planNodeDrop } from '../src/node-drop.js'
import { defaultTokens } from '../src/tokens.js'

it.each([false, true])('moves wired nodes into and out of shared frames in one undoable drop (Repeat: %s)', (repeat) => {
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
    }, links: { before: { id: 'before', from: { node: 'source', port: 'out' }, to: { node: 'moving', port: 'in' } },
      after: { id: 'after', from: { node: 'moving', port: 'out' }, to: { node: 'sink', port: 'in' } } }, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', nextOrdinal: 0,
      nodes: repeat ? { retained: { id: 'retained', type: 'Pass', values: {} } } : {},
      links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
  }, view: { graphs: { root: { nodes: {
    source: { position: { x: 0, y: 100 } }, moving: { position: { x: 250, y: 100 } }, sink: { position: { x: 1100, y: 100 } },
    box: { position: { x: 500, y: 100 }, frame: { open: true, width: 500, height: 400 } },
    copy: { position: { x: 500, y: 700 }, frame: { open: true, width: 500, height: 400 } },
  } }, body: { nodes: repeat ? { retained: { position: { x: 220, y: 220 } } } : {} } } } })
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
  }
  drop('moving', 650, 230)
  expect(store.doc.graphs.root!.nodes.moving).toBeUndefined()
  expect(Object.keys(store.doc.graphs.body!.nodes)).toHaveLength(repeat ? 2 : 1)
  const inside = store.doc
  const shared = sceneOf(inside).nodes.filter((node) => node.source?.graphId === 'body')
  expect(shared).toHaveLength(repeat ? 4 : 2)
  expect(Object.values(inside.graphs.root!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual([
    { from: { node: 'source', port: 'out' }, to: { node: 'box', port: 'in' } },
    { from: { node: 'box', port: 'out' }, to: { node: 'sink', port: 'in' } },
  ])
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual({ ...initial, graphs: {
    root: { ...initial.graphs.root!, nextOrdinal: 12 }, body: { ...initial.graphs.body!, nextOrdinal: 1 },
  } })
  expect(store.redo()).toBe(true)
  const inner = sceneOf(store.doc).nodes.find((node) => node.source?.frameId === 'box' && node.source.nodeId !== 'retained')!
  drop(inner.id, 220, 300)
  expect(Object.keys(store.doc.graphs.body!.nodes)).toEqual(repeat ? ['retained'] : [])
  expect(Object.values(store.doc.graphs.root!.links)).toHaveLength(2)
  expect(Object.values(store.doc.graphs.root!.links).some((link) => 'node' in link.from && link.from.node === 'source' &&
    'node' in link.to && store.doc.graphs.root!.nodes[link.to.node]?.type === 'Pass')).toBe(true)
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual({ ...inside, graphs: { ...inside.graphs, root: { ...inside.graphs.root!, nextOrdinal: 15 } } })
})
