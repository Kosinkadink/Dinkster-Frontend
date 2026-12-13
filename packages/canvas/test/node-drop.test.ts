import { expect, it } from 'vitest'
import {
  asNodeId, asPortId, boundaryItems, coreCommandRegistry, createTransactionBuilder, documentResolver, DocumentStore, executeCommand, loadDocument,
  planOccurrenceLinkCommand,
  type NodeSchema, type WorkflowDocument,
} from '@dinkster/core'
import { buildScene } from '../src/scene.js'
import { planNodeDrop } from '../src/node-drop.js'
import { defaultTokens } from '../src/tokens.js'

it.each([false, true])('moves an expanded frame and its contents with its group in one undoable drop (nested: %s)', (nested) => {
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-group-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { outer: { id: 'outer', type: '#body', values: {} } },
      links: {}, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { inner: { id: 'inner', type: '#atom', values: {} } },
      links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
    atom: { id: 'atom', name: 'Atom', nextOrdinal: 1, nodes: { text: { id: 'text', type: 'Text', values: {} } },
      links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
  }, view: { graphs: {
    root: { nodes: { outer: { position: { x: 80, y: 140 }, frame: { open: true } } }, groups: {
      group: { id: 'group', title: 'Frame group', bounds: { x: 60, y: 100, width: 320, height: 180 } },
    } },
    body: { nodes: { inner: { position: { x: 40, y: 140 }, frame: { open: true, width: 600 } } }, groups: {
      group: { id: 'group', title: 'Inner group', bounds: { x: 20, y: 100, width: 320, height: 180 } },
    } },
    atom: { nodes: { text: { position: { x: 600, y: 100 } } } },
  } } })
  expect(loaded.diagnostics).toEqual([])
  const before = loaded.document!
  const schema: NodeSchema = { type: 'Text', displayName: 'Text', category: 'test', source: 'v3', isOutputNode: false, body: [] }
  const sceneOf = (document: WorkflowDocument) => buildScene({ document, graphId: 'root',
    resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure: (text) => text.length * 7,
    widgetMeasure: () => ({ viewId: 'core.number', rows: 1 }) })
  const registry = coreCommandRegistry()
  const store = new DocumentStore(before, registry)
  const scene = sceneOf(before)
  const graphId = nested ? 'body' : 'root', nodeId = nested ? 'inner' : 'outer'
  const frame = scene.nodes.find((node) => (node.source?.nodeId ?? node.id) === nodeId)!
  const group = scene.groups.find((group) => (group.source?.graphId ?? 'root') === graphId)!
  const planned = planNodeDrop(scene, before, { [frame.id]: { x: frame.x + 100, y: frame.y + 60 } },
    { x: group.x + 260, y: group.y + 70 }, (invocation, document) => {
      const tx = createTransactionBuilder(document)
      const diagnostics = executeCommand(registry.get(invocation.command)!, document, invocation.params, tx, { kind: 'initial' })
      expect(diagnostics.filter((item) => item.severity === 'error')).toEqual([])
      return { document: tx.current, scene: sceneOf(tx.current) }
    }, undefined, { groups: { [group.id]: { x: group.x + 100, y: group.y + 60 } } })
  expect(planned).toBeDefined()
  expect(store.dispatch(planned!.invocation)).toMatchObject({ ok: true })
  expect(store.doc.view.graphs[graphId]!.nodes[nodeId]!.position).toEqual({ x: nested ? 140 : 180, y: 200 })
  expect(store.doc.view.graphs[graphId]!.groups!.group!.bounds).toEqual({ x: nested ? 120 : 160, y: 160, width: 320, height: 180 })
  if (!nested) expect(store.doc.view.graphs.body).toEqual(before.view.graphs.body)
  expect(store.doc.view.graphs.atom).toEqual(before.view.graphs.atom)
  const after = sceneOf(store.doc)
  for (const node of scene.nodes.filter((node) => node.id === frame.id || node.source?.instancePath.includes(nodeId))) {
    const moved = after.nodes.find((item) => item.id === node.id)!
    expect({ x: moved.x, y: moved.y }).toEqual({ x: node.x + 100, y: node.y + 60 })
    expect(moved.layout).toEqual(node.layout)
  }
  if (nested) {
    const parent = after.nodes.find((node) => node.id === 'outer')!
    const original = scene.nodes.find((node) => node.id === 'outer')!
    expect({ x: parent.x, y: parent.y }).toEqual({ x: original.x, y: original.y })
    expect(parent.frame!.offsetX).toBe(original.frame!.offsetX)
    expect(parent.frame!.offsetY).toBe(original.frame!.offsetY)
    expect(parent.layout.width).toBeGreaterThan(original.layout.width)
  }
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(before)
  expect(store.redo()).toBe(true)
  expect(store.doc.view.graphs[graphId]!.nodes[nodeId]!.position).toEqual({ x: nested ? 140 : 180, y: 200 })
})

it.each([[false, false, false, false], [true, false, false, false], [false, true, false, false], [true, true, false, false],
  [false, false, true, false], [true, false, true, false], [false, true, true, false], [true, true, true, false],
  [false, false, false, true], [true, false, false, true]])(
  'moves wired nodes into and out of shared frames in one undoable drop (Repeat: %s, nested: %s, boundary view: %s, keep pins: %s)', (repeat, nested, entered, keep) => {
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
    body: { id: 'body', name: 'Body', keepUnusedPins: keep, nextOrdinal: nested ? 10 : 0,
      nodes: nested ? { nest: { id: 'nest', type: '#nested', values: {} } } : {},
      links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
    ...(nested ? { nested: { id: 'nested', name: 'Nested', nextOrdinal: 0,
      nodes: {},
      links: {}, nets: {}, reroutes: {}, boundary: { body: [] } } } : {}),
  }, view: { graphs: { root: { nodes: {
    source: { position: { x: 0, y: 100 } }, moving: { position: { x: 250, y: 100 } }, sink: { position: { x: 1100, y: 100 } },
    box: { position: { x: 500, y: 100 }, frame: { open: true, width: 500, height: 400 } },
    copy: { position: { x: 500, y: 700 }, frame: { open: true, width: 500, height: 400 } },
  } }, body: { nodes: nested ? { nest: { position: { x: 20, y: 20 }, frame: { open: true, width: 350, height: 280 } } }
    : {} },
    ...(nested ? { nested: { nodes: {} } } : {}),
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
    const command = planNodeDrop(scene, before, { [id]: { x, y } }, { x: x + 20, y: y + 10 }, (invocation, document) => {
      const tx = createTransactionBuilder(document)
      const diagnostics = executeCommand(registry.get(invocation.command)!, document, invocation.params, tx, { kind: 'initial' })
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
  expect(Object.keys(store.doc.graphs[owner]!.nodes)).toHaveLength(1)
  const inside = store.doc
  const shared = sceneOf(inside).nodes.filter((node) => node.source?.graphId === owner)
  expect(shared).toHaveLength(2)
  const placed = shared[0]!
  expect({ x: placed.x, y: placed.y }).toEqual({ x: destination.offsetX + 60, y: destination.offsetY + 55 })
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
  const inner = sceneOf(store.doc).nodes.find((node) => node.source?.graphId === owner)!
  const stripBefore = sceneOf(store.doc).nodes.find((node) => node.id === 'box')!.frame!.stripHeight
  if (repeat) expect(stripBefore).toBeGreaterThan(0)
  const pinLabels = (doc: WorkflowDocument) => sceneOf(doc).nodes.find((node) => node.frame?.graphId === owner)!.layout.pins
    .map((pin) => ({ id: pin.portId, direction: pin.direction, label: pin.label }))
  const labelsBefore = pinLabels(store.doc)
  const outsideId = drop(inner.id, 220, 300)
  expect(Object.keys(store.doc.graphs[owner]!.nodes)).toEqual([])
  if (repeat) expect(sceneOf(store.doc).nodes.find((node) => node.id === 'box')!.frame!.stripHeight).toBe(stripBefore)
  if (keep) expect(pinLabels(store.doc)).toEqual(labelsBefore)
  else for (const side of ['inputs', 'outputs'] as const)
    expect(boundaryItems(store.doc.graphs[owner]!.boundary, side)).toEqual([])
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

it.each([false, true])('moves a wired selection with its reroute and group, preserving its internal path and Undo (named crossings: %s)', (named) => {
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'mixed-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 10, nodes: {
      source: { id: 'source', type: 'Pass', values: {} }, a: { id: 'a', type: 'Pass', values: { label: 'a' } },
      b: { id: 'b', type: 'Pass', values: { label: 'b' } }, sink: { id: 'sink', type: 'Pass', values: {} },
      ...(named ? { control: { id: 'control', type: 'Pass', values: {} } } : {}),
      box: { id: 'box', type: '#body', values: {} },
    }, links: {
      input: { id: 'input', from: { node: 'source', port: 'out' }, to: { node: 'a', port: 'in' } },
      first: { id: 'first', from: { node: 'a', port: 'out' }, to: { reroute: 'dot' } },
      second: { id: 'second', from: { reroute: 'dot' }, to: { node: 'b', port: 'in' } },
      output: { id: 'output', from: { node: 'b', port: 'out' }, to: { node: 'sink', port: 'in' } },
    }, nets: {}, reroutes: { dot: { id: 'dot' } } },
    body: { id: 'body', name: 'Body', nextOrdinal: 0, nodes: {}, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
  }, view: { graphs: { root: { nodes: {
    source: { position: { x: 0, y: 0 } }, a: { position: { x: 200, y: 0 } }, b: { position: { x: 420, y: 0 } },
    sink: { position: { x: 1200, y: 0 } }, box: { position: { x: 650, y: 100 }, frame: { open: true, width: 500, height: 400 } },
    ...(named ? { control: { position: { x: 0, y: 400 } } } : {}),
  }, reroutes: { dot: { position: { x: 380, y: 40 } } }, groups: {
    grp0: { id: 'grp0', title: 'Pair', bounds: { x: 180, y: -30, width: 400, height: 130 } },
  } }, body: { nodes: {} } } } })
  expect(loaded.diagnostics).toEqual([])
  const initial = loaded.document!
  const registry = coreCommandRegistry()
  const store = new DocumentStore(initial, registry)
  const sceneOf = (document: WorkflowDocument) => buildScene({ document, graphId: 'root',
    resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure: (text) => text.length * 7,
    widgetMeasure: () => ({ viewId: 'core.number', rows: 1 }) })
  const drop = (inside: boolean) => {
    const before = store.doc, scene = sceneOf(before)
    const graphId = inside ? 'root' : 'body'
    const selected = scene.nodes.filter((node) => (node.source?.graphId ?? 'root') === graphId && node.node.values.label !== undefined)
    const reroute = scene.reroutes.find((item) => (item.source?.graphId ?? 'root') === graphId)!
    const group = scene.groups.find((item) => (item.source?.graphId ?? 'root') === graphId)!
    const frame = scene.nodes.find((node) => node.id === 'box')!.frame!
    const dx = inside ? frame.offsetX : -frame.offsetX, dy = inside ? frame.offsetY + 90 : -frame.offsetY
    const position = (item: { x: number; y: number }) => ({ x: item.x + dx, y: item.y + dy })
    const command = planNodeDrop(scene, before, Object.fromEntries(selected.map((node) => [node.id, position(node)])),
      inside ? { x: frame.offsetX + 50, y: frame.offsetY + 80 } : { x: 300, y: 40 }, (invocation, document) => {
        const tx = createTransactionBuilder(document)
        const diagnostics = executeCommand(registry.get(invocation.command)!, document, invocation.params, tx, { kind: 'initial' })
        expect(diagnostics.filter((item) => item.severity === 'error')).toEqual([])
        return { document: tx.current, scene: sceneOf(tx.current) }
      }, undefined, { reroutes: { [reroute.id]: position(reroute) }, groups: { [group.id]: position(group) } })
    expect(command).toBeDefined()
    expect(store.dispatch(command!.invocation)).toMatchObject({ ok: true })
  }
  const bounds = () => {
    const frame = sceneOf(store.doc).nodes.find((node) => node.id === 'box')!
    return { x: frame.x, y: frame.y, width: frame.layout.width, height: frame.layout.height }
  }
  const originalBounds = bounds()
  drop(true)
  const grownBounds = bounds()
  expect(grownBounds.width).toBeGreaterThan(originalBounds.width)
  expect(grownBounds.x).toBeLessThanOrEqual(originalBounds.x)
  expect(grownBounds.y).toBeLessThanOrEqual(originalBounds.y)
  expect(grownBounds.height).toBeGreaterThanOrEqual(originalBounds.height)
  if (named) {
    for (const link of Object.values(store.doc.graphs.root!.links)) {
      expect(store.dispatch({ command: 'link.disconnect', params: { graphId: 'root', linkId: link.id } }).ok).toBe(true)
      const previous = new Set(Object.keys(store.doc.graphs.root!.nets))
      expect(store.dispatch({ command: 'net.create', params: { graphId: 'root', name: link.id, source: { ...link.from } } }).ok).toBe(true)
      const netId = Object.keys(store.doc.graphs.root!.nets).find((id) => !previous.has(id))!
      expect(store.dispatch({ command: 'net.connectInput', params: { graphId: 'root', netId, to: { ...link.to } } }).ok).toBe(true)
      if ('node' in link.from && link.from.node === 'source')
        expect(store.dispatch({ command: 'net.connectInput', params: { graphId: 'root', netId,
          to: { node: 'control', port: 'in' } } }).ok).toBe(true)
    }
  }
  const inside = store.doc
  expect(Object.keys(inside.graphs.root!.nodes)).toEqual(['source', 'sink', ...(named ? ['control'] : []), 'box'])
  expect(Object.keys(inside.graphs.root!.reroutes)).toEqual([])
  expect(Object.keys(inside.view.graphs.root!.groups!)).toEqual([])
  expect(Object.values(inside.view.graphs.body!.groups!)).toMatchObject([{ title: 'Pair' }])
  expect(Object.values(inside.graphs.body!.links)).toHaveLength(2)
  const dot = Object.keys(inside.graphs.body!.reroutes)[0]!
  const a = Object.values(inside.graphs.body!.nodes).find((node) => node.values.label === 'a')!.id
  const b = Object.values(inside.graphs.body!.nodes).find((node) => node.values.label === 'b')!.id
  expect(Object.values(inside.graphs.body!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual([
    { from: { node: a, port: 'out' }, to: { reroute: dot } },
    { from: { reroute: dot }, to: { node: b, port: 'in' } },
  ])
  drop(false)
  expect(bounds()).toEqual(grownBounds)
  expect(Object.keys(store.doc.graphs.body!.nodes)).toEqual([])
  expect(Object.keys(store.doc.graphs.body!.reroutes)).toEqual([])
  expect(Object.keys(store.doc.view.graphs.body!.groups!)).toEqual([])
  expect(Object.values(store.doc.graphs.root!.links)).toHaveLength(4)
  expect(Object.values(store.doc.graphs.root!.nets).flatMap((net) => [net.source, ...net.sinks])
    .filter((end) => end.node === 'box')).toEqual([])
  if (named) expect(Object.values(store.doc.graphs.root!.nets)).toMatchObject([
    { source: { node: 'source', port: 'out' }, sinks: [{ node: 'control', port: 'in' }] },
  ])
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body!.nodes).toEqual(inside.graphs.body!.nodes)
  expect(store.doc.graphs.body!.links).toEqual(inside.graphs.body!.links)
  expect(store.doc.graphs.root!.links).toEqual(inside.graphs.root!.links)
  expect(store.doc.graphs.root!.nets).toEqual(inside.graphs.root!.nets)
  if (!named) {
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.nodes).toEqual(initial.graphs.root!.nodes)
    expect(store.doc.graphs.root!.links).toEqual(initial.graphs.root!.links)
    expect(store.doc.view.graphs.root!.groups).toEqual(initial.view.graphs.root!.groups)
  }
})

it.each([false, true])('moves an occurrence-wired node out without losing its receiver or other-use wires, restoring them on Undo (keep pins: %s)', (keep) => {
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const resolve = (type: string) => type === 'Pass' ? schema : undefined
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'local-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 10, nodes: {
      source: { id: 'source', type: 'Pass', values: {} }, box: { id: 'box', type: '#body', values: {} },
      other: { id: 'other', type: 'Pass', values: {} }, copy: { id: 'copy', type: '#body', values: {} },
      sink: { id: 'sink', type: 'Pass', values: {} },
    }, links: { before: { id: 'before', from: { node: 'source', port: 'out' }, to: { node: 'box', port: 'used' } },
      otherInput: { id: 'otherInput', from: { node: 'other', port: 'out' }, to: { node: 'copy', port: 'used' } },
      otherOutput: { id: 'otherOutput', from: { node: 'copy', port: 'feed' }, to: { node: 'sink', port: 'in' } },
    }, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', keepUnusedPins: keep, nextOrdinal: 10, nodes: {
      moving: { id: 'moving', type: 'Pass', values: {} }, retained: { id: 'retained', type: 'Pass', values: {} },
      unrelated: { id: 'unrelated', type: 'Pass', values: {} },
    }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
      { id: 'used', kind: 'input', binds: { kind: 'port', node: 'moving', port: 'in' } },
      { id: 'feed', kind: 'output', binds: { kind: 'port', node: 'moving', port: 'out' } },
      { id: 'localFeed', kind: 'output', binds: { kind: 'port', node: 'retained', port: 'out' } },
    ] } },
  }, view: { graphs: {
    root: { nodes: { source: { position: { x: 0, y: 0 } }, box: { position: { x: 600, y: 100 }, frame: { open: true, width: 500, height: 400 } },
      copy: { position: { x: 600, y: 700 }, frame: { open: true, width: 500, height: 400 } },
    } },
    body: { nodes: { moving: { position: { x: 40, y: 70 } }, retained: { position: { x: 250, y: 200 } } } },
  } } })
  expect(loaded.diagnostics).toEqual([])
  const registry = coreCommandRegistry(), store = new DocumentStore(loaded.document!, registry)
  const owner = { instancePath: [], node: asNodeId('box') }
  const local = planOccurrenceLinkCommand(store.doc, resolve, { command: 'occurrence.link.connect', owner, bodyGraph: 'body',
    from: { kind: 'boundary', occurrence: owner, address: { port: asPortId('feed') },
      route: [{ graph: store.doc.graphs.body!.id, boundaryId: 'feed', binding: { kind: 'port', node: asNodeId('moving'), port: asPortId('out') } }] },
    to: { kind: 'body', endpoint: { node: asNodeId('retained'), port: asPortId('in') } },
  })
  expect(local).toBeDefined()
  expect(store.dispatch(local!.invocation).ok).toBe(true)
  const otherLocal = planOccurrenceLinkCommand(store.doc, resolve, { command: 'occurrence.link.connect',
    owner: { instancePath: [], node: asNodeId('copy') }, bodyGraph: 'body',
    from: { kind: 'boundary', occurrence: { instancePath: [], node: asNodeId('copy') }, address: { port: asPortId('localFeed') },
      route: [{ graph: store.doc.graphs.body!.id, boundaryId: 'localFeed', binding: { kind: 'port', node: asNodeId('retained'), port: asPortId('out') } }] },
    to: { kind: 'body', endpoint: { node: asNodeId('unrelated'), port: asPortId('in') } },
  })
  expect(otherLocal).toBeDefined()
  expect(store.dispatch(otherLocal!.invocation).ok).toBe(true)
  const before = store.doc
  const sceneOf = (document: WorkflowDocument) => buildScene({ document, graphId: 'root', resolve: documentResolver(document, resolve),
    tokens: defaultTokens, measure: (text) => text.length * 7, widgetMeasure: () => ({ viewId: 'core.number', rows: 1 }) })
  const scene = sceneOf(before), moving = scene.nodes.find((node) => node.source?.nodeId === 'moving')!
  const planned = planNodeDrop(scene, before, { [moving.id]: { x: 250, y: 300 } }, { x: 270, y: 310 }, (invocation, document) => {
    const tx = createTransactionBuilder(document)
    const diagnostics = executeCommand(registry.get(invocation.command)!, document, invocation.params, tx, { kind: 'initial' })
    expect(diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    return { document: tx.current, scene: sceneOf(tx.current) }
  }, undefined, {}, resolve)
  expect(planned).toBeDefined()
  expect(store.dispatch(planned!.invocation).ok).toBe(true)
  const outside = planned!.nodeIds[0]!
  expect(Object.keys(store.doc.graphs.body!.nodes)).toEqual(['retained', 'unrelated'])
  expect(Object.values(store.doc.graphs.root!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual(expect.arrayContaining([
    { from: { node: 'source', port: 'out' }, to: { node: outside, port: 'in' } },
    { from: { node: outside, port: 'out' }, to: { node: 'box', port: 'used' } },
  ]))
  expect(store.doc.graphs.root!.links.otherInput).toEqual(before.graphs.root!.links.otherInput)
  expect(store.doc.graphs.root!.links.otherOutput).toEqual(keep ? before.graphs.root!.links.otherOutput : undefined)
  expect(Object.keys(store.doc.graphs.root!.links)).toHaveLength(keep ? 4 : 3)
  expect(store.doc.graphs.body!.boundary!.body).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'used', binds: { kind: 'port', node: 'retained', port: 'in' } }),
  ]))
  expect(Object.values(store.doc.occurrenceTopologies!)[0]!.links).toEqual({})
  expect(Object.values(store.doc.occurrenceTopologies!).find((topology) => topology.owner.node === 'copy')).toEqual(
    Object.values(before.occurrenceTopologies!).find((topology) => topology.owner.node === 'copy'))
  expect(store.undo()).toBe(true)
  expect(store.doc.occurrenceTopologies).toEqual(before.occurrenceTopologies)
  expect(store.doc.graphs.body).toEqual(before.graphs.body)
  expect(store.doc.graphs.root!.links).toEqual(before.graphs.root!.links)
})

it.each([false, true])('preserves forwarded group member wires when dropping the inner node outside (keep pins: %s)', (keep) => {
  const type = { kind: 'concrete' as const, name: 'INT' }
  const schemas: Record<string, NodeSchema> = {
    Source: { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'out', type }] },
    Group: { type: 'Group', displayName: 'Group', category: 'test', source: 'v3', isOutputNode: true, body: [
      { kind: 'group', id: 'items', keys: { kind: 'numbered', prefix: 'w', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 4,
        value: { kind: 'input', id: 'w', type, optional: true } },
    ] },
  }
  const resolve = (type: string) => schemas[type]
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'construct-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 10, nodes: {
      first: { id: 'first', type: 'Source', values: {} }, second: { id: 'second', type: 'Source', values: {} },
      box: { id: 'box', type: '#body', values: {}, dynamic: { public: { members: ['w0', 'w1'] } } },
    }, links: {
      firstWire: { id: 'firstWire', from: { node: 'first', port: 'out' }, to: { node: 'box', port: 'public.w0' } },
      secondWire: { id: 'secondWire', from: { node: 'second', port: 'out' }, to: { node: 'box', port: 'public.w1' } },
    }, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', keepUnusedPins: keep, nextOrdinal: 10, nodes: {
      moving: { id: 'moving', type: 'Group', values: {}, dynamic: { items: { members: ['w0', 'w1'] } } },
    }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
      { kind: 'input', id: 'public', binds: { kind: 'construct', node: 'moving', port: 'items' } },
    ] } },
  }, view: { graphs: {
    root: { nodes: { first: { position: { x: 0, y: 0 } }, second: { position: { x: 0, y: 200 } },
      box: { position: { x: 600, y: 100 }, frame: { open: true, width: 500, height: 400 } } } },
    body: { nodes: { moving: { position: { x: 40, y: 70 } } } },
  } } })
  expect(loaded.diagnostics).toEqual([])
  const before = loaded.document!, registry = coreCommandRegistry()
  const sceneOf = (document: WorkflowDocument) => buildScene({ document, graphId: 'root', resolve: documentResolver(document, resolve),
    tokens: defaultTokens, measure: (text) => text.length * 7, widgetMeasure: () => ({ viewId: 'core.number', rows: 1 }) })
  const scene = sceneOf(before), moving = scene.nodes.find((node) => node.source?.nodeId === 'moving')!
  const planned = planNodeDrop(scene, before, { [moving.id]: { x: 250, y: 300 } }, { x: 270, y: 310 }, (invocation, document) => {
    const tx = createTransactionBuilder(document)
    const diagnostics = executeCommand(registry.get(invocation.command)!, document, invocation.params, tx, { kind: 'initial', schemaResolverFor: () => resolve })
    expect(diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    return { document: tx.current, scene: sceneOf(tx.current) }
  }, undefined, {}, resolve)
  expect(planned).toBeDefined()
  const store = new DocumentStore(before, registry, 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const result = store.dispatch(planned!.invocation)
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
  const id = planned!.nodeIds[0]!
  expect(Object.values(store.doc.graphs.root!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual([
    { from: { node: 'first', port: 'out' }, to: { node: id, port: 'items.w2' } },
    { from: { node: 'second', port: 'out' }, to: { node: id, port: 'items.w3' } },
  ])
  expect(store.doc.graphs.root!.nodes[id]!.dynamic).toEqual({ items: { members: ['w0', 'w1', 'w2', 'w3'] } })
  expect(Object.keys(store.doc.graphs.body!.nodes)).toEqual([])
  expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')).toHaveLength(keep ? 1 : 0)
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body).toEqual(before.graphs.body)
  expect(store.doc.graphs.root!.links).toEqual(before.graphs.root!.links)
})
