import { expect, it } from 'vitest'
import { applyOps, compile, coreCommandRegistry, countWorkUntilDone, documentResolver, DocumentStore, ElaborationMemory, loadDocument, parseDinksterSchema, type CommandInvocation, type Json, type NodeSchema, type WorkflowDocument, builtInWidgetLooks } from '@dinkster/core'
import { buildScene, commandForScene, defaultTokens, groupItemGeometry } from '@dinkster/canvas'
import { workflowCommand, type WorkflowCommandInput } from '../src/workflow-command.js'
import { WorkflowWorkerReceiver, WorkflowWorkerSender, type WorkflowWorkerSnapshot } from '../src/workflow-worker-snapshot.js'

it('preserves saved ratio anchors and shared-side edits through replay and undo', async () => {
  for (const behavior of ['keep_ratio', 'share_number'] as const) {
    const members = behavior === 'keep_ratio' ? ['wide', 'tall'] : ['left', 'top', 'right', 'bottom']
    const schema: NodeSchema = { type: 'linked', displayName: 'Linked', category: 'test', source: 'v3', isOutputNode: false,
      body: members.map(id => ({ kind: 'input', id, optional: false, type: { kind: 'concrete', name: 'INT' },
        widget: { widgetType: 'INT', default: 0, options: { min: 0, max: id === 'bottom' ? 20 : 4096, step: id === 'right' ? 8 : 1 },
          chain: { members, behavior } } })),
    }
    let document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'typed-chains', root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { node: { id: 'node', type: schema.type,
        values: behavior === 'keep_ratio' ? { wide: 1024, tall: 576 } : { left: 1, top: 2, right: 3, bottom: 4 },
      } }, links: {}, nets: {}, reroutes: {} } }, view: { graphs: {} },
    }).document!
    const run = async (invocation: CommandInvocation) => {
      const before = document
      const result = await workflowCommand({ document, schemas: new Map([[schema.type, schema]]),
        typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
        locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [], invocation })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('The linked edit failed')
      document = applyOps(before as unknown as Json, result.forward) as unknown as WorkflowDocument
      expect(applyOps(document as unknown as Json, result.inverse)).toEqual(before)
      document = loadDocument(JSON.parse(JSON.stringify(document))).document!
      return document.graphs['root']!.nodes['node']!
    }
    const target = { graphId: 'root', nodeId: 'node' }
    await run({ command: 'node.setNumberChain', params: { ...target, inputId: members[0]!,
      state: behavior === 'keep_ratio' ? { ratio: [1024, 576] } : {} } })
    if (behavior === 'keep_ratio') {
      let node = await run({ command: 'node.setValue', params: { ...target, inputId: 'wide', value: 1000 } })
      expect(node.values).toEqual({ wide: 1000, tall: 563 })
      node = await run({ command: 'node.setValue', params: { ...target, inputId: 'wide', value: 1024 } })
      expect(node.values).toEqual({ wide: 1024, tall: 576 })
      node = await run({ command: 'node.setValue', params: { ...target, inputId: 'tall', value: 720 } })
      expect(node.values).toEqual({ wide: 1280, tall: 720 })
      expect(node.numberChains?.['wide']?.ratio).toEqual([1024, 576])
      await run({ command: 'node.setNumberChain', params: { ...target, inputId: 'wide', state: {} } })
      await run({ command: 'node.setValues', params: { ...target, values: { wide: 0, tall: 0 } } })
      node = await run({ command: 'node.setValue', params: { ...target, inputId: 'wide', value: 300 } })
      expect(node.values).toEqual({ wide: 300, tall: 0 })
      expect(node.numberChains?.['wide']).toEqual({})
      node = await run({ command: 'node.setValue', params: { ...target, inputId: 'tall', value: 200 } })
      expect(node.numberChains?.['wide']?.ratio).toEqual([300, 200])
    } else {
      for (const inputId of members) {
        const node = await run({ command: 'node.setValue', params: { ...target, inputId, value: inputId === 'bottom' ? 12 : 32 } })
        expect(node.values).toEqual(inputId === 'bottom' ? { left: 12, top: 12, right: 16, bottom: 12 }
          : { left: 32, top: 32, right: 32, bottom: 20 })
      }
    }
    await run({ command: 'node.setNumberChain', params: { ...target, inputId: members[0]!, state: null } })
    expect(document.graphs['root']!.nodes['node']!.numberChains).toBeUndefined()
  }
})

it('lets node steps rewrite a closed pair and recaptures its ratio in the same undo step', async () => {
  const decoded = parseDinksterSchema('converted', { body: [
    { kind: 'input', id: 'unit', type: { kind: 'concrete', types: ['STRING'] }, default: 'pixels', onEdit: [
      { step: 'set', field: 'wide', value: { formula: "50 if unit == 'percent' else 640" } },
      { step: 'set', field: 'tall', value: { formula: "33.3 if unit == 'percent' else 360" } },
    ] },
    ...['wide', 'tall'].map(id => ({ kind: 'input', id, type: { kind: 'concrete', types: ['FLOAT'] },
      widget: { type: 'NUMBER', step: 0.1, chain: { members: ['wide', 'tall'], behavior: 'keep_ratio' } } })),
  ] } as never)
  expect(decoded.diagnostics).toEqual([])
  const schema = decoded.schema!
  let document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'converted-chain', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { node: { id: 'node', type: 'converted',
      values: { unit: 'pixels', wide: 640, tall: 360 }, numberChains: { wide: { ratio: [640, 360] } },
    } }, links: {}, nets: {}, reroutes: {} } }, view: { graphs: {} },
  }).document!
  const input = { schemas: new Map([[schema.type, schema]]), typeDisplayNames: undefined,
    typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] }, locale: 'en', seedControllerEnabled: false,
    graphId: 'root', path: [] }
  for (const [unit, pair] of [['percent', [50, 33.3]], ['pixels', [640, 360]]] as const) {
    const before = document
    const invocation: CommandInvocation = { command: 'node.setValue', params: { graphId: 'root', nodeId: 'node', inputId: 'unit', value: unit } }
    const leading = await workflowCommand({ ...input, document, invocation })
    if (!leading.ok) throw new Error('Unit edit refused')
    document = applyOps(document as unknown as Json, leading.forward) as unknown as WorkflowDocument
    const completion = await workflowCommand({ ...input, document, beforeEdit: before, invocation })
    expect(completion.ok).toBe(true)
    if (!completion.ok) throw new Error('Conversion refused')
    const after = applyOps(document as unknown as Json, completion.forward) as unknown as WorkflowDocument
    expect(after.graphs.root!.nodes.node!.values).toEqual({ unit, wide: pair[0], tall: pair[1] })
    expect(after.graphs.root!.nodes.node!.numberChains).toEqual({ wide: { ratio: pair } })
    expect(applyOps(applyOps(after as unknown as Json, completion.inverse), leading.inverse)).toEqual(before)
    document = after
  }
})

it.each([
  ['FLOAT', 0.1, 80.1, 45.1],
  ['INT', 8, 20.7, 8],
] as const)('rounds chained peers directly to their %s step', async (widgetType, step, value, expected) => {
  const schema: NodeSchema = { type: 'ratio', displayName: 'Ratio', category: 'test', source: 'v3', isOutputNode: false,
    body: ['wide', 'tall'].map(id => ({ kind: 'input', id, optional: false, type: { kind: 'concrete', name: widgetType },
      widget: { widgetType, default: 0, options: { step }, chain: { members: ['wide', 'tall'], behavior: 'keep_ratio' } } })),
  }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'ratio-step', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { node: { id: 'node', type: 'ratio',
      values: { wide: 640, tall: 360 }, numberChains: { wide: { ratio: [640, 360] } },
    } }, links: {}, nets: {}, reroutes: {} } }, view: { graphs: {} },
  }).document!
  const result = await workflowCommand({ document, schemas: new Map([[schema.type, schema]]),
    typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
    locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [],
    invocation: { command: 'node.setValue', params: { graphId: 'root', nodeId: 'node', inputId: 'wide', value } },
  })
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('The ratio edit failed')
  const changed = applyOps(document as unknown as Json, result.forward) as unknown as WorkflowDocument
  expect(changed.graphs.root!.nodes.node!.values).toEqual({ wide: value, tall: expected })
})

it('keeps a declared shape pair closed when its auto side is edited, in one reversible edit', async () => {
  const schema: NodeSchema = { type: 'paired', displayName: 'Paired', category: 'test', source: 'v3', isOutputNode: false, body: [
    ...['wide', 'tall'].map(id => ({ kind: 'input' as const, id, optional: false, type: { kind: 'concrete' as const, name: 'INT' },
      widget: { widgetType: 'INT', default: 512, options: { special: [{ value: 0, label: 'auto' }] }, chain: { members: ['wide', 'tall'], behavior: 'follow_picture' as const } } })),
  ] }
  for (const [values, edit, expected] of [
    [{ wide: 512, tall: 0 }, { inputId: 'tall', value: 333 }, { wide: 0, tall: 333 }],
    [{ wide: 0, tall: 333 }, { inputId: 'wide', value: 257 }, { wide: 257, tall: 0 }],
    [{ wide: 512, tall: 0 }, { inputId: 'wide', value: 257 }, { wide: 257, tall: 0 }],
    [{ wide: 512, tall: 288 }, { inputId: 'tall', value: 333 }, { wide: 512, tall: 333 }],
    [{ wide: 0, tall: 0 }, { inputId: 'tall', value: 333 }, { wide: 0, tall: 333 }],
  ] as const) {
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shape-pair', root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { node: { id: 'node', type: schema.type, values } }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { root: { nodes: { node: { position: { x: 40, y: 80 } } } } } },
    }).document!
    const input: WorkflowCommandInput = { document, schemas: new Map([[schema.type, schema]]),
      typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
      locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [],
      invocation: { command: 'node.setValue', params: { graphId: 'root', nodeId: 'node', ...edit } },
    }
    const result = await workflowCommand(input)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('The number edit failed')
    const changed = applyOps(document as unknown as Json, result.forward) as unknown as WorkflowDocument
    expect(changed.graphs['root']!.nodes['node']!.values).toEqual(expected)
    expect(applyOps(changed as unknown as Json, result.inverse)).toEqual(document)
  }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shape-pair-batch', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
      node: { id: 'node', type: schema.type, values: { wide: 512, tall: 0 } },
    }, links: {}, nets: {}, reroutes: {} } }, view: { graphs: {} },
  }).document!
  const result = await workflowCommand({ document, schemas: new Map([[schema.type, schema]]),
    typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
    locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [],
    invocation: { command: 'batch', params: { invocations: [
      { command: 'node.setValue', params: { graphId: 'root', nodeId: 'node', inputId: 'tall', value: 333 } },
      { command: 'node.setValue', params: { graphId: 'root', nodeId: 'node', inputId: 'wide', value: 257 } },
    ] } },
  })
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('The paired edits failed')
  const changed = applyOps(document as unknown as Json, result.forward) as unknown as WorkflowDocument
  expect(changed.graphs['root']!.nodes['node']!.values).toEqual({ wide: 257, tall: 0 })
  expect(applyOps(changed as unknown as Json, result.inverse)).toEqual(document)
})

it('leaves execution corrections alone for view changes but checks value changes', async () => {
  const schema: NodeSchema = { type: 'bounded', displayName: 'Bounded', category: 'test', source: 'v3', isOutputNode: false, body: [
    { kind: 'input', id: 'amount', optional: false, type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', options: { min: 0, max: 20, step: 4 }, default: 0 } },
  ] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'view-corrections', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
      node: { id: 'node', type: 'bounded', values: { amount: 14 } },
    }, links: {}, nets: {}, reroutes: {} } },
    view: { graphs: { root: { nodes: { node: { position: { x: 40, y: 80 } } } } } },
  }).document!
  const input: WorkflowCommandInput = { document, schemas: new Map([[schema.type, schema]]),
    typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
    locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [], analyzeEdit: true, checkNumbers: true,
    invocation: { command: 'view.setNodeCollapsed', params: { graphId: 'root', nodeIds: ['node'], collapsed: true } },
  }
  const view = await workflowCommand(input)
  expect(view.ok).toBe(true)
  expect(view.analysis).toEqual({ parts: [], beforeNumberFixes: [], afterNumberFixes: [] })
  const value = await workflowCommand({ ...input, invocation: {
    command: 'node.setValue', params: { graphId: 'root', nodeId: 'node', inputId: 'amount', value: 19 },
  } })
  expect(value.ok).toBe(true)
  expect(value.analysis?.beforeNumberFixes).toHaveLength(1)
  expect(value.analysis?.afterNumberFixes).toHaveLength(1)
})

it('reports a refused drop when moving a frame into another use would make it recursive', async () => {
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'refused-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 2, nodes: {
      first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
    }, links: {}, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', nextOrdinal: 0, nodes: {}, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
  }, view: { graphs: { root: { nodes: {
    first: { position: { x: 0, y: 0 }, frame: { open: true, width: 300, height: 300 } },
    second: { position: { x: 600, y: 0 }, frame: { open: true, width: 500, height: 500 } },
  } }, body: { nodes: {} } } } }).document!
  const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => undefined), tokens: defaultTokens,
    measure: (text) => text.length * 7, widgetMeasure: Object.assign(() => undefined, { representations: builtInWidgetLooks }) })
  const result = await workflowCommand({ document, schemas: new Map(), typeDisplayNames: undefined,
    typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] }, locale: 'en', seedControllerEnabled: false,
    graphId: 'root', path: [], invocation: commandForScene(scene, { command: 'node.drop', params: {
      graphId: 'root', positions: { first: { x: 700, y: 100 } }, point: { x: 750, y: 150 },
    } }, document),
  }, ({ method, args }) => method === 'measure' ? String(args[0]).length * 7 : undefined)
  expect(result.ok).toBe(false)
  expect(result.diagnostics).toContainEqual(expect.objectContaining({
    severity: 'error', code: 'node.drop.refused', message: expect.stringContaining('frame boundary'),
  }))
})

it.each([false, true])('uses measured drop bounds only while the edit preserves the node size (open frame: %s)', async (openFrame) => {
  const schema: NodeSchema = { type: 'plain', displayName: 'Plain', category: 'test', source: 'v3', isOutputNode: false, body: [] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'geometry-control', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
      node: { id: 'node', type: 'plain', values: {} },
      ...(openFrame ? { box: { id: 'box', type: '#body', values: {} } } : {}),
    }, links: {}, nets: {}, reroutes: {} },
    ...(openFrame ? { body: { id: 'body', name: 'Body', nextOrdinal: 1,
      nodes: { inner: { id: 'inner', type: 'plain', values: {} } }, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } } } : {}),
    },
    view: { graphs: { root: { nodes: { node: { position: { x: 600, y: 10 }, size: { width: 150, height: 100 } },
      ...(openFrame ? { box: { position: { x: 1100, y: 0 }, frame: { open: true, width: 400, height: 400 } } } : {}),
    },
      groups: { grp0: { id: 'grp0', title: 'Region', bounds: { x: 0, y: 0, width: 400, height: 400 } } },
      groupMembership: { nodes: {}, reroutes: {}, groups: {}, boundary: {} },
    }, ...(openFrame ? { body: { nodes: { inner: { position: { x: 30, y: 40 } } } } } : {}) } },
  }).document!
  const source = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens,
    measure: (text) => text.length * 7, widgetMeasure: Object.assign(() => undefined, { representations: builtInWidgetLooks }) })
  const move: CommandInvocation = { command: 'node.move', params: { graphId: 'root', positions: { node: { x: 30, y: 50 } } } }
  const input: WorkflowCommandInput = { document, schemas: new Map([[schema.type, schema]]),
    typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
    locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [], invocation: move }
  for (const extra of [undefined,
    { command: 'view.setNodeSize', params: { graphId: 'root', nodeId: 'node', size: { width: 600, height: 100 } } },
    { command: 'node.setTitle', params: { graphId: 'root', nodeId: 'node', title: 'Changed' } },
  ] as const) {
    const invocation = extra === undefined ? move : { command: 'batch', params: { invocations: [move, extra] as unknown as Json[] } }
    const read = (query: { method: string; args: readonly unknown[] }) => query.method === 'measure' ? String(query.args[0]).length * 7 : undefined
    const fresh = await workflowCommand({ ...input, invocation }, read)
    const measured = await workflowCommand({ ...input, invocation, groupGeometry: groupItemGeometry(source) }, read)
    expect(measured).toEqual(fresh)
    expect(measured.ok).toBe(true)
    if (!measured.ok) continue
    const after = applyOps(document as unknown as Json, measured.forward) as unknown as WorkflowDocument
    expect(after.view.graphs.root!.groupMembership!.nodes).toEqual(extra?.command === 'view.setNodeSize' ? {} : { node: 'grp0' })
  }
})

it('gives the command worker the documents before and after an edit with their unchanged nodes shared, and a store takes them uncopied', () => {
  const node = (id: string) => ({ id, type: 'plain', values: { amount: 1 } })
  const store = new DocumentStore(loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shared-nodes', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 3, nodes: { a: node('a'), b: node('b') }, links: {}, nets: {}, reroutes: {} } },
    view: { graphs: {} },
  }).document!, coreCommandRegistry())
  const sender = new WorkflowWorkerSender()
  const receiver = new WorkflowWorkerReceiver(true)
  type Input = { document: WorkflowDocument; schemas: ReadonlyMap<string, NodeSchema>; beforeEdit?: WorkflowDocument }
  const cross = (input: Input): Input => {
    let sent: WorkflowWorkerSnapshot<Input> | undefined
    sender.send({ postMessage: (message: WorkflowWorkerSnapshot<Input>) => { sent = structuredClone(message) } }, 1, input)
    return receiver.receive(sent!)
  }
  const first = cross({ document: store.doc, schemas: new Map() })
  const before = store.doc
  expect(store.dispatch({ command: 'node.setTitle', params: { graphId: 'root', nodeId: 'a', title: 'Renamed' } }).ok).toBe(true)
  const second = cross({ document: store.doc, schemas: new Map(), beforeEdit: before })

  expect(second.document).toEqual(store.doc)
  expect(second.beforeEdit).toEqual(before)
  expect(second.document.graphs.root!.nodes.b).toBe(first.document.graphs.root!.nodes.b)
  expect(second.beforeEdit!.graphs.root!.nodes.b).toBe(second.document.graphs.root!.nodes.b)
  expect(second.beforeEdit!.graphs.root!.nodes.a).not.toBe(second.document.graphs.root!.nodes.a)
  expect(Object.isFrozen(second.document.graphs.root!.nodes.a)).toBe(true)
  expect(new DocumentStore(second.beforeEdit!, coreCommandRegistry()).doc).toBe(second.beforeEdit)
  // A document from anywhere else is still copied before a store holds it.
  const foreign = JSON.parse(JSON.stringify(before)) as WorkflowDocument
  expect(new DocumentStore(foreign, coreCommandRegistry()).doc).not.toBe(foreign)
})

it('folds a resized node without laying out its peers and restores its extra height', async () => {
  const schema: NodeSchema = { type: 'panel', displayName: 'Panel', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'section', id: 'options', rows: [
      { kind: 'input', id: 'port', optional: false, type: { kind: 'concrete', name: 'INT' } },
    ] }] }
  let document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'fold', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 40, links: {}, nets: {}, reroutes: {},
      nodes: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`n${i}`, { id: `n${i}`, type: schema.type, values: {} }])) } },
    view: { graphs: { root: { nodes: { n0: { position: { x: 0, y: 0 }, size: { width: 400, height: 800 } } } } } },
  }).document!
  for (const collapsed of [true, false]) {
    const before = document
    const { result, counts } = await countWorkUntilDone(() => workflowCommand({ document, schemas: new Map([[schema.type, schema]]),
      typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
      locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [], invocation: {
        command: 'view.setSectionCollapsed', params: { graphId: 'root', nodeId: 'n0', sectionId: 'options', collapsed },
      } }, () => 0))
    if (!result.ok) throw new Error('Fold failed')
    document = applyOps(before as unknown as Json, result.forward) as unknown as WorkflowDocument
    expect(applyOps(document as unknown as Json, result.inverse)).toEqual(before)
    const height = document.view.graphs.root!.nodes.n0!.size!.height
    if (collapsed) expect(height).toBeLessThan(800)
    else expect(height).toBe(800)
    expect(counts.scenes).toBe(0)
    // Before and after, plus the open-width pass for the closed section.
    expect(counts.nodeLayouts).toBeLessThanOrEqual(3)
  }
})

it('measures only changed items that can fit inside a group when updating group membership', async () => {
  const schema: NodeSchema = { type: 'plain', displayName: 'Plain', category: 'test', source: 'v3', isOutputNode: false, body: [] }
  const nodes: Record<string, { id: string; type: string; values: Record<string, never> }> = {}
  const viewNodes: Record<string, { position: { x: number; y: number } }> = {}
  for (let i = 0; i < 40; i++) {
    const id = `item_${i}`
    nodes[id] = { id, type: schema.type, values: {} }
    viewNodes[id] = { position: { x: 2000 + i * 220, y: 500 } }
  }
  const loaded = loadDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'incremental-group-membership', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes, links: {}, nets: {}, reroutes: {} } },
    view: { graphs: { root: {
      nodes: viewNodes,
      groups: { grp0: { id: 'grp0', title: 'Region', bounds: { x: 0, y: 0, width: 500, height: 500 } } },
      groupMembership: { nodes: {}, reroutes: {}, groups: {}, boundary: {} },
    } } },
  })
  expect(loaded.diagnostics).toEqual([])
  const document = loaded.document!
  const read = (query: { method: string; args: readonly unknown[] }) => query.method === 'measure' ? String(query.args[0]).length * 7 : undefined
  const baseInput: Omit<WorkflowCommandInput, 'invocation'> = {
    document, schemas: new Map([[schema.type, schema]]),
    typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
    locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [],
  }

  const { result: movedIn, counts: inCounts } = await countWorkUntilDone(() => workflowCommand({
    ...baseInput,
    invocation: { command: 'node.move', params: { graphId: 'root', positions: { item_0: { x: 40, y: 60 } } } },
  }, read))
  expect(movedIn.ok).toBe(true)
  expect(inCounts.nodeLayouts).toBe(1)
  expect(inCounts.scenes).toBe(0)
  if (!movedIn.ok) return
  const docAfterIn = applyOps(document as unknown as Json, movedIn.forward) as unknown as WorkflowDocument
  expect(docAfterIn.view.graphs.root!.groupMembership!.nodes).toEqual({ item_0: 'grp0' })

  const { result: movedOut, counts: outCounts } = await countWorkUntilDone(() => workflowCommand({
    ...baseInput,
    document: docAfterIn,
    invocation: { command: 'node.move', params: { graphId: 'root', positions: { item_0: { x: 1800, y: 500 } } } },
  }, read))
  expect(movedOut.ok).toBe(true)
  expect(outCounts.nodeLayouts).toBe(0)
  expect(outCounts.scenes).toBe(0)
  if (!movedOut.ok) return
  const docAfterOut = applyOps(docAfterIn as unknown as Json, movedOut.forward) as unknown as WorkflowDocument
  expect(docAfterOut.view.graphs.root!.groupMembership!.nodes).toEqual({})
})

it('sends only incremental history changes across worker snapshots once initialized', () => {
  const node = (id: string) => ({ id, type: 'plain', values: { amount: 1 } })
  const store = new DocumentStore(loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'incremental-history', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 3, nodes: { a: node('a'), b: node('b') }, links: {}, nets: {}, reroutes: {} } },
    view: { graphs: {} },
  }).document!, coreCommandRegistry())
  expect(store.dispatch({ command: 'node.setTitle', params: { graphId: 'root', nodeId: 'a', title: 'Initial' } }).ok).toBe(true)

  const sender = new WorkflowWorkerSender()
  const receiver = new WorkflowWorkerReceiver()
  type Input = { document: WorkflowDocument; schemas: ReadonlyMap<string, NodeSchema>; history: ReturnType<DocumentStore['historySnapshot']> }
  let lastWire: WorkflowWorkerSnapshot<Input> | undefined
  const cross = (): Input => {
    const input: Input = { document: store.doc, schemas: new Map(), history: store.historySnapshot() }
    sender.send({ postMessage: (message: WorkflowWorkerSnapshot<Input>) => { lastWire = structuredClone(message) } }, 1, input)
    return receiver.receive(lastWire!)
  }

  const first = cross()
  expect(lastWire?.history && 'value' in lastWire.history).toBe(true)
  expect(first.history).toEqual(store.historySnapshot())

  expect(store.dispatch({ command: 'node.setTitle', params: { graphId: 'root', nodeId: 'b', title: 'Second' } }).ok).toBe(true)
  const second = cross()
  expect(lastWire?.history && 'patch' in lastWire.history).toBe(true)
  if (lastWire?.history && 'patch' in lastWire.history) {
    expect(lastWire.history.patch.undoKeep).toBe(1)
    expect(lastWire.history.patch.undoAdd).toHaveLength(1)
  }
  expect(second.history).toEqual(store.historySnapshot())
  // Unchanged earlier history record keeps object identity on the worker.
  expect(second.history.undo[0]).toBe(first.history.undo[0])

  expect(store.undo()).toBe(true)
  const afterUndo = cross()
  expect(afterUndo.history).toEqual(store.historySnapshot())
  expect(afterUndo.history.undo[0]).toBe(first.history.undo[0])
})

it('promotes primitive fields feeding an outside widget without changing saved execution', async () => {
  for (const [name, value, defaultValue] of [['STRING', 'Hello there', 'Fallback'], ['FLOAT', 3.25, 1.5], ['INT', 7, 2], ['BOOLEAN', true, false], ['COMBO', 'second', 'first']] as const)
  for (const repeat of [false, true]) for (const port of ['value', 'default'] as const) {
    const type = { kind: 'concrete', name } as const
    const widget = { widgetType: name, options: name === 'COMBO' ? { options: ['first', 'second'] } : {}, default: defaultValue }
    const primitive: NodeSchema = { type: 'Primitive', displayName: 'Primitive', category: 'test', source: 'v3', isOutputNode: false, body: [
      { kind: 'input', id: 'value', type, optional: false, ...(name === 'COMBO' ? {} : { widget }) },
      { kind: 'section', id: 'limits', rows: [{ kind: 'input', id: 'default', type, optional: true, ...(name === 'COMBO' ? {} : { widget }) }] },
      { kind: 'output', id: 'out', type, knownValue: { input: 'value', limits: { default: 'default' } } },
    ] }
    const sink: NodeSchema = { type: 'Sink', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'text', type, optional: false, widget }] }
    const schemas = new Map([[primitive.type, primitive], [sink.type, sink]])
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'promoted-primitive', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nodes: { frame: { id: 'frame', type: '#body', values: { $times: 2 },
        ...(repeat ? { region: { kind: 'repeat', countPort: '$times', outputRoles: { result: { kind: 'last' } } } } : {}) },
        sink: { id: 'sink', type: 'Sink', values: {} } }, links: {
        output: { id: 'output', from: { node: 'frame', port: 'result' }, to: { node: 'sink', port: 'text' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 10 },
      body: { id: 'body', name: 'Body', nodes: { text: { id: 'text', type: primitive.type, values: { value, default: defaultValue } } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'text', port: 'out' } },
        ] }, nextOrdinal: 10 },
    }, view: { graphs: { root: { nodes: { frame: { position: { x: 100, y: 100 }, frame: { open: true } },
      sink: { position: { x: 800, y: 100 } } } }, body: { nodes: { text: { position: { x: 100, y: 100 } } } } } } }).document!
    const prompt = (document: WorkflowDocument) => {
      const result = compile({ document, resolve: type => schemas.get(type), revision: 1, scope: { kind: 'full' },
        connection: 'primitive-promotion' as never, schemaHash: 'primitive-promotion', graphFeatures: ['regions', 'typedLiteral'] })
      expect(result.ok, result.ok ? undefined : JSON.stringify(result.diagnostics)).toBe(true)
      if (!result.ok) throw new Error('Promoted workflow did not compile')
      return result.artifact.prompt
    }
    const before = prompt(document)
    const memory = new ElaborationMemory(true)
    try {
      memory.activate(document, schemas)
      const result = await workflowCommand({ document, schemas,
        invocation: { command: 'boundary.addItem', params: { graphId: 'body', side: 'inputs', node: 'text', port } },
        typeDisplayNames: undefined, typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
        locale: 'en', seedControllerEnabled: false, graphId: 'root', path: [] },
      query => query.method === 'measure' ? String(query.args[0]).length * 6 : query.method === 'widgetMeasure' ? { rows: 1 } : undefined)
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      if (!result.ok) throw new Error('Primitive promotion was refused')
      const after = applyOps(document as unknown as Json, result.forward) as unknown as WorkflowDocument
      expect(after.graphs.body!.boundary?.body).toContainEqual(expect.objectContaining({ kind: 'input', promoted: true,
        binds: { kind: 'port', node: 'text', port } }))
      const reopened = loadDocument(JSON.parse(JSON.stringify(after))).document!
      memory.activate(reopened, schemas)
      const savedPrompt = prompt(reopened)
      if (repeat) {
        expect(savedPrompt.frame!.inputs).toMatchObject({ $times: 2, [port]: port === 'value' ? value : defaultValue })
        expect(savedPrompt['frame.text']!.inputs[port]).toEqual({ $link: { node: '$region', output: port } })
        expect(savedPrompt.sink).toEqual(before.sink)
      } else {
        expect(savedPrompt).toEqual(before)
        expect(savedPrompt.sink!.inputs.text).toBe(value)
      }
      expect(applyOps(after as unknown as Json, result.inverse)).toEqual(document)
    } finally { memory.dispose() }
  }
})
