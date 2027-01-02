import { prepareWorkflowApp } from './fixtures/workflow-app.js'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { asConnectionId, asNodeId, boundaryOf, type NodeData, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import * as core from '@dinkster/core'
import { AppState, type Tab } from '../src/app-state.js'
import { inactiveSceneNodesFor } from '../src/CanvasHost.js'
import { historicalRegistry } from './historical-schemas.js'
import { selectionExecutionScopes } from '../src/selection-execution-scopes.js'

;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const coreRoot = join(dirname(fileURLToPath(import.meta.url)), '../../core')
const scopeSchemas: readonly NodeSchema[] = [{
  type: 'ImageInvert',
  displayName: 'Image Invert',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: [
    { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
    { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
  ],
}, {
  type: 'MultiPreview',
  displayName: 'Multi Preview',
  category: 'test',
  source: 'v3',
  isOutputNode: true,
  body: [
    { kind: 'input', id: 'main', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
    { kind: 'input', id: 'side', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
  ],
}]

let app: AppState
let basic: Tab

beforeEach(async () => {
  app = prepareWorkflowApp(new AppState())
  for (const name of ['basic', 'subgraph']) {
    await app.openDocument(JSON.parse(readFileSync(join(coreRoot, `fixtures/workflows/seed-${name}.json`), 'utf8')), name)
  }
  basic = app.tabs.get().find((tab) => tab.id === 'lineage-seed-basic')!
  const backend = app.backends.get()[0]!
  backend.registry.set(historicalRegistry(backend.id))
  app.registerSchemas(scopeSchemas)
})

describe('directed partial-execution scopes', () => {
  it('names the missing upstream Repeat input without blaming unrelated unavailable nodes', () => {
    const type = { kind: 'concrete', name: 'FLOAT' } as const
    const schemas = new Map<string, NodeSchema>([
      ['Body', { type: 'Body', displayName: 'Body', category: 'test', source: 'v3', isOutputNode: false, body: [
        { kind: 'input', id: 'in_value', displayName: 'Value', type, optional: false },
        { kind: 'output', id: 'out_value', displayName: 'Result', type },
      ] }],
      ['Compare', { type: 'Compare', displayName: 'Compare', category: 'test', source: 'v3', isOutputNode: true, body: [
        { kind: 'input', id: 'in_result', displayName: 'Result', type, optional: false },
      ] }],
    ])
    const document = {
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'partial-repeat', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 3, nets: {}, reroutes: {}, nodes: {
          raw_repeat: { id: 'raw_repeat', title: 'Repeat refinement', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times', outputRoles: { result: { kind: 'last' } } } },
          raw_compare: { id: 'raw_compare', type: 'Compare', values: {} },
          raw_unknown: { id: 'raw_unknown', type: 'UnavailableDistractor', values: {} },
        }, links: { result: { id: 'result', from: { node: 'raw_repeat', port: 'result' }, to: { node: 'raw_compare', port: 'in_result' } } } },
        body: { id: 'body', name: 'Refinement', nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
          nodes: { inner: { id: 'inner', type: 'Body', values: {} } },
          boundary: boundaryOf(
            [{ id: 'raw_negative' as never, displayName: 'Negative', binds: { kind: 'port', node: 'inner' as never, port: 'in_value' as never } }],
            [{ id: 'result' as never, displayName: 'Result', binds: { kind: 'port', node: 'inner' as never, port: 'out_value' as never } }],
          ),
        },
      }, view: { graphs: {} },
    } as unknown as WorkflowDocument
    const input = { document, schemas, virtualSchemas: new Map(), typeDisplayNames: new Map(),
      typeAcceptance: undefined, revision: 1, connection: asConnectionId('test'), schemaHash: 'test',
      graphFeatures: ['regions', 'typedLiteral'], nodeIds: ['raw_compare'], locale: 'en', heldFacts: false,
    }
    const scopes = selectionExecutionScopes(input)!
    expect(scopes.upTo).toBeUndefined()
    expect(scopes.fromOnwards).toBeUndefined()
    expect(scopes.upToReason).toBe('Repeat refinement / Negative: This row of the repeating frame has no input.')
    expect(scopes.fromOnwardsReason).toBe(scopes.upToReason)
    const root = document.graphs[document.root]!
    const repeat = root.nodes['raw_repeat']!
    const repaired = selectionExecutionScopes({ ...input, document: { ...document, graphs: { ...document.graphs,
      [document.root]: { ...root, nodes: { ...root.nodes, raw_repeat: { ...repeat, values: { ...repeat.values, raw_negative: 1 } } } },
    } } })!
    expect(repaired.upTo).toBeDefined()
    expect(repaired.fromOnwards).toBeDefined()
    expect(repaired.upToReason).toBeUndefined()
    expect(repaired.fromOnwardsReason).toBeUndefined()
  })

  it('reuses a lazy-selector closure after a move but recomputes it when the branch changes', async () => {
    app.registerSchemas([{
      type: 'LazySelector', displayName: 'Lazy selector', category: 'test', source: 'v3', isOutputNode: true,
      selector: { input: 'switch', group: 'branch' },
      body: [
        { kind: 'input', id: 'switch', type: { kind: 'union', names: ['INT', 'BOOLEAN'] }, optional: true },
        {
          kind: 'group', id: 'branch', keys: { kind: 'named', names: ['on_false', 'on_true'] }, grows: 'link', minMembers: 1,
          value: { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'IMAGE' }, optional: true, lazy: true },
        },
      ],
    }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'lazy-cache', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nodes: {
        left: { id: 'left', type: 'EmptyImage', values: { width: 64, height: 64, batch_size: 1, color: 0 } },
        right: { id: 'right', type: 'EmptyImage', values: { width: 32, height: 32, batch_size: 1, color: 255 } },
        choose: { id: 'choose', type: 'LazySelector', values: { switch: false }, dynamic: { branch: { members: ['on_false', 'on_true'] } } },
      }, links: {
        a: { id: 'a', from: { node: 'left', port: 'out0' }, to: { node: 'choose', port: 'branch.on_false' } },
        b: { id: 'b', from: { node: 'right', port: 'out0' }, to: { node: 'choose', port: 'branch.on_true' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 3 } }, view: { graphs: {} },
    }, 'Lazy cache')
    const tab = app.activeTab()!
    const compile = vi.spyOn(core, 'scopeClosure')
    try {
      const initial = app.compilePreviews.scopeClosureCached(tab)!
      expect([...inactiveSceneNodesFor(initial.inactiveExclusive, [])]).toEqual(['right'])
      expect(compile).toHaveBeenCalledTimes(1)
      expect((await app.dispatchTo(tab, { command: 'node.move', params: {
        graphId: 'g0', positions: { choose: { x: 419, y: 173 } },
      } })).ok).toBe(true)
      const moved = app.compilePreviews.scopeClosureCached(tab)!
      expect([...inactiveSceneNodesFor(moved.inactiveExclusive, [])]).toEqual(['right'])
      expect(moved.revision).toBe(tab.store.revision)
      expect(compile).toHaveBeenCalledTimes(1)
      expect((await app.dispatchTo(tab, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'choose', inputId: 'switch', value: true,
      } })).ok).toBe(true)
      const changed = app.compilePreviews.scopeClosureCached(tab)!
      expect([...inactiveSceneNodesFor(changed.inactiveExclusive, [])]).toEqual(['left'])
      expect(compile).toHaveBeenCalledTimes(2)
    } finally {
      compile.mockRestore()
      app.dispose()
    }
  })

  it('projects inactive-exclusive occurrences onto root and drilled subgraph scenes', () => {
    const inactive = new Map([
      ['left.selector', new Set(['left.source', 'left.inner.deep'])],
      ['right.selector', new Set(['right.source'])],
    ])
    expect([...inactiveSceneNodesFor(inactive, [])].sort()).toEqual(['left', 'right'])
    expect([...inactiveSceneNodesFor(inactive, ['left'])].sort()).toEqual(['inner', 'source'])
  })

  it('maps up-to to selection minima and from-onwards to reachable outputs', () => {
    const scopes = app.compilePreviews.selectionExecutionScopes(basic, ['n0'])!
    expect(scopes.analysis.first).toEqual(['n0'])
    expect(scopes.analysis.last).toEqual(['n0'])
    expect(scopes.upToHighlight?.nodes).toEqual(new Set(['n0']))
    expect(scopes.fromOnwardsHighlight?.nodes).toEqual(new Set(['n0', 'n1']))
    expect(scopes.betweenHighlight).toBeUndefined()
    expect(scopes.upTo).toEqual({
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n0') }],
    })
    expect(scopes.fromOnwards).toEqual({
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    })
    expect(scopes.between).toBeUndefined()
    expect(scopes.betweenReason).toBe('Select nodes that are wired to each other.')
  })

  it('ignores registered virtual notes when deriving execution scopes', async () => {
    const document = structuredClone(basic.store.doc) as unknown as {
      graphs: Record<string, { nodes: Record<string, NodeData> }>
      root: string
    }
    document.graphs[document.root]!.nodes['note'] = {
      id: asNodeId('note'),
      type: 'dinkster.note',
      virtual: true,
      values: { text: 'not executable' },
    }
    expect((await app.openDocument(document, 'Virtual selection'))).toEqual([])
    const tab = app.activeTab()!
    const mixed = app.compilePreviews.selectionExecutionScopes(tab, ['note', 'n0'])!
    expect([...mixed.analysis.selected]).toEqual(['n0'])
    expect(mixed.upTo).toEqual({
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n0') }],
    })
    const noteOnly = app.compilePreviews.selectionExecutionScopes(tab, ['note'])!
    expect([...noteOnly.analysis.selected]).toEqual([])
    expect(noteOnly.upTo).toBeUndefined()
  })

  it('maps between to direct in-selection sinks for a contiguous range', () => {
    const scopes = app.compilePreviews.selectionExecutionScopes(basic, ['n0', 'n1'])!
    expect(scopes.analysis.sinks).toEqual(['n1'])
    expect(scopes.betweenHighlight?.nodes).toEqual(new Set(['n0', 'n1']))
    expect(scopes.betweenReason).toBeUndefined()
    expect(scopes.between).toEqual({
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    })
  })

  it('expands a selected subgraph instance to executable descendant occurrences', () => {
    const subgraph = app.tabs.get().find((tab) => tab.store.doc.graphs[tab.store.doc.root]?.nodes['n0']?.type === '#g1')!
    const scopes = app.compilePreviews.selectionExecutionScopes(subgraph, ['n0'])!
    expect(scopes.upTo).toEqual({
      kind: 'partial',
      targets: [{ instancePath: [asNodeId('n0')], node: asNodeId('n0') }],
    })
  })

  it('from-onwards expands subgraphs to backend outputs, not boundary-only producers', async () => {
    const source = app.tabs.get().find((tab) => tab.store.doc.graphs[tab.store.doc.root]?.nodes['n0']?.type === '#g1')!
    const doc = structuredClone(source.store.doc) as unknown as {
      graphs: { g1: { nodes: Record<string, unknown>; nextOrdinal: number } }
    }
    doc.graphs.g1.nodes['n1'] = { id: 'n1', type: 'PreviewImage', values: {} }
    doc.graphs.g1.nextOrdinal = 2
    expect((await app.openDocument(doc, 'Mixed subgraph outputs'))).toEqual([])
    const scopes = app.compilePreviews.selectionExecutionScopes(app.activeTab()!, ['n0'])!
    expect(scopes.upTo).toEqual({
      kind: 'partial',
      targets: [
        { instancePath: [asNodeId('n0')], node: asNodeId('n0') },
        { instancePath: [asNodeId('n0')], node: asNodeId('n1') },
      ],
    })
    expect(scopes.fromOnwards).toEqual({
      kind: 'partial',
      targets: [
        { instancePath: [asNodeId('n0')], node: asNodeId('n1') },
        { instancePath: [], node: asNodeId('n1') },
      ],
    })
  })

  it('offers no from-onwards scope when no backend output is reachable', async () => {
    const doc = structuredClone(basic.store.doc) as unknown as {
      graphs: { g0: { nodes: Record<string, unknown>; links: Record<string, unknown> } }
    }
    delete doc.graphs.g0.nodes['n1']
    doc.graphs.g0.links = {}
    expect((await app.openDocument(doc, 'No output'))).toEqual([])
    const scopes = app.compilePreviews.selectionExecutionScopes(app.activeTab()!, ['n0'])!
    expect(scopes.upTo).toBeDefined()
    expect(scopes.fromOnwards).toBeUndefined()
    expect(scopes.fromOnwardsReason).toBe('Nothing after this node saves or shows a result.')
  })

  it('keeps both executable scopes when an unrelated component is cyclic', async () => {
    const doc = structuredClone(basic.store.doc) as unknown as {
      graphs: { g0: { nodes: Record<string, unknown>; links: Record<string, unknown> } }
    }
    doc.graphs.g0.nodes['cycleA'] = { id: 'cycleA', type: 'ImageInvert', values: {} }
    doc.graphs.g0.nodes['cycleB'] = { id: 'cycleB', type: 'ImageInvert', values: {} }
    doc.graphs.g0.links['cycleAB'] = { id: 'cycleAB', from: { node: 'cycleA', port: 'image' }, to: { node: 'cycleB', port: 'image' } }
    doc.graphs.g0.links['cycleBA'] = { id: 'cycleBA', from: { node: 'cycleB', port: 'image' }, to: { node: 'cycleA', port: 'image' } }
    expect((await app.openDocument(doc, 'Unrelated cycle'))).toEqual([])
    const scopes = app.compilePreviews.selectionExecutionScopes(app.activeTab()!, ['n0'])!
    expect([...scopes.analysis.cyclicNodes].sort()).toEqual(['cycleA', 'cycleB'])
    expect(scopes.upTo).toBeDefined()
    expect(scopes.fromOnwards).toBeDefined()
  })

  it('disables up-to when the selection upstream closure contains a cycle', async () => {
    const doc = structuredClone(basic.store.doc) as unknown as {
      graphs: { g0: { nodes: Record<string, unknown>; links: Record<string, unknown> } }
    }
    doc.graphs.g0.nodes['cycleA'] = { id: 'cycleA', type: 'ImageInvert', values: {} }
    doc.graphs.g0.nodes['cycleB'] = { id: 'cycleB', type: 'ImageInvert', values: {} }
    doc.graphs.g0.links['cycleAB'] = { id: 'cycleAB', from: { node: 'cycleA', port: 'image' }, to: { node: 'cycleB', port: 'image' } }
    doc.graphs.g0.links['cycleBA'] = { id: 'cycleBA', from: { node: 'cycleB', port: 'image' }, to: { node: 'cycleA', port: 'image' } }
    delete doc.graphs.g0.links['l2']
    doc.graphs.g0.links['cycleToSelection'] = { id: 'cycleToSelection', from: { node: 'cycleA', port: 'image' }, to: { node: 'n1', port: 'images' } }
    expect((await app.openDocument(doc, 'Upstream cycle'))).toEqual([])
    const scopes = app.compilePreviews.selectionExecutionScopes(app.activeTab()!, ['n1'])!
    expect(scopes.upTo).toBeUndefined()
    expect(scopes.upToReason).toBe('Some of these nodes are wired in a circle.')
  })

  it('disables between with a cycle reason when selected nodes participate in a cycle', async () => {
    const doc = structuredClone(basic.store.doc) as unknown as {
      graphs: { g0: { nodes: Record<string, unknown>; links: Record<string, unknown> } }
    }
    doc.graphs.g0.nodes['cycleA'] = { id: 'cycleA', type: 'ImageInvert', values: {} }
    doc.graphs.g0.nodes['cycleB'] = { id: 'cycleB', type: 'ImageInvert', values: {} }
    doc.graphs.g0.links['cycleAB'] = { id: 'cycleAB', from: { node: 'cycleA', port: 'image' }, to: { node: 'cycleB', port: 'image' } }
    doc.graphs.g0.links['cycleBA'] = { id: 'cycleBA', from: { node: 'cycleB', port: 'image' }, to: { node: 'cycleA', port: 'image' } }
    expect((await app.openDocument(doc, 'Selected cycle'))).toEqual([])
    const scopes = app.compilePreviews.selectionExecutionScopes(app.activeTab()!, ['cycleA', 'cycleB'])!
    expect(scopes.between).toBeUndefined()
    expect(scopes.betweenReason).toBe('Some of these nodes are wired in a circle.')
  })

  it('disables a between target that cannot survive node-mode lowering', async () => {
    const doc = structuredClone(basic.store.doc) as unknown as {
      graphs: { g0: { nodes: Record<string, { mode?: string }> } }
    }
    doc.graphs.g0.nodes['n1']!.mode = 'muted'
    expect((await app.openDocument(doc, 'Muted between sink'))).toEqual([])
    const scopes = app.compilePreviews.selectionExecutionScopes(app.activeTab()!, ['n0', 'n1'])!
    expect(scopes.between).toBeUndefined()
    expect(scopes.betweenReason).toBe('Nothing selected can run.')
  })

  it('disables from-onwards when an output plan closure contains a cycle', async () => {
    const doc = structuredClone(basic.store.doc) as unknown as {
      graphs: { g0: { nodes: Record<string, unknown>; links: Record<string, unknown> } }
    }
    doc.graphs.g0.nodes['cycleA'] = { id: 'cycleA', type: 'ImageInvert', values: {} }
    doc.graphs.g0.nodes['cycleB'] = { id: 'cycleB', type: 'ImageInvert', values: {} }
    doc.graphs.g0.nodes['cycleOutput'] = { id: 'cycleOutput', type: 'MultiPreview', values: {} }
    doc.graphs.g0.links['cycleAB'] = { id: 'cycleAB', from: { node: 'cycleA', port: 'image' }, to: { node: 'cycleB', port: 'image' } }
    doc.graphs.g0.links['cycleBA'] = { id: 'cycleBA', from: { node: 'cycleB', port: 'image' }, to: { node: 'cycleA', port: 'image' } }
    doc.graphs.g0.links['selectedToOutput'] = { id: 'selectedToOutput', from: { node: 'n0', port: 'out0' }, to: { node: 'cycleOutput', port: 'main' } }
    doc.graphs.g0.links['cycleToOutput'] = { id: 'cycleToOutput', from: { node: 'cycleA', port: 'image' }, to: { node: 'cycleOutput', port: 'side' } }
    expect((await app.openDocument(doc, 'Output closure cycle'))).toEqual([])
    const scopes = app.compilePreviews.selectionExecutionScopes(app.activeTab()!, ['n0'])!
    expect(scopes.fromOnwards).toBeUndefined()
    expect(scopes.fromOnwardsReason).toBe('Some of these nodes are wired in a circle.')
  })

  it('wires each public action to its exact derived scope', async () => {
    const queue = vi.spyOn(app, 'queue').mockResolvedValue()
    await app.queueSelection(basic, ['n0', 'n1'])
    await app.queueSelectionBetween(basic, ['n0', 'n1'])
    await app.queueSelectionOnwards(basic, ['n0', 'n1'])
    expect(queue.mock.calls[0]).toEqual([basic, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n0') }],
    }])
    expect(queue.mock.calls[1]).toEqual([basic, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    }])
    expect(queue.mock.calls[2]).toEqual([basic, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    }, ['n1']])
  })

  it('refuses submission when a required selected maximum was lowered away', async () => {
    const backend = app.backends.get()[0]!
    const submit = vi.spyOn(backend.connection, 'submit')
    await app.queue(basic, {
      kind: 'partial',
      targets: [{ instancePath: [], node: asNodeId('n1') }],
    }, ['not-in-artifact'])
    expect(submit).not.toHaveBeenCalled()
    expect(app.problems.get().some((problem) => problem.code === 'compile.scope.inactiveSelection')).toBe(true)
  })
})
