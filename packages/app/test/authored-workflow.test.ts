import { prepareWorkflowApp } from './fixtures/workflow-app.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asNodeId, boundaryItems, documentResolver, resolveImportedNodePacks, builtInWidgetLooks, loadDocument } from '@dinkster/core'
import { buildScene, CanvasRenderer, defaultTokens } from '@dinkster/canvas'
import type { CommandOutcome, DinksterNodesPayload, NodeSchema, WorkflowDocument } from '@dinkster/core'
import { buildDinksterRegistry } from '@dinkster/client'
import { historicalRegistry } from './historical-schemas.js'
import { AppState } from '../src/app-state.js'
import { prepareSavedWorkflow, savedWorkflow } from '../src/saved-workflow.js'
import { canvasMeasures } from '../src/canvas-measures.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { problemFixIsImmediate, problemFixLabel, problemFixMessage } from '../src/problem-fixes.js'
import seedBasic from '../../core/fixtures/workflows/seed-basic.json'
import seedSubgraph from '../../core/fixtures/workflows/seed-subgraph.json'

;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

let app: AppState

beforeEach(async () => {
  app = createWorkflowApp(null)
  const blank = app.activeTab()!
  await app.openDocument(seedBasic, 'Basic')
  await app.openDocument(seedSubgraph, 'Subgraph')
  app.closeTab(blank.id)
})

afterEach(() => {
  app.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const nativePayload = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { version: 'authored-workflow-test', schemaWire: 2 },
  packs: {},
  nodes: {
    EmptyImage: {
      schemaVersion: 2, nodeType: 'EmptyImage', displayName: 'Empty Image', category: 'image',
      body: [
        ...['width', 'height', 'batch_size', 'color'].map((id, index) => ({
          kind: 'input' as const, id, type: { kind: 'concrete' as const, types: ['INT'] },
          required: false, default: [512, 512, 1, 0][index]!,
        })),
        { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
      ],
    },
    PreviewImage: {
      schemaVersion: 2, nodeType: 'PreviewImage', displayName: 'Preview Image', category: 'image',
      outputNode: true,
      body: [{ kind: 'input', id: 'images', type: { kind: 'concrete', types: ['IMAGE'] }, required: true }],
    },
  },
} satisfies DinksterNodesPayload

const loadNativeSchemas = (): void => {
  const backend = app.backends.get()[0]!
  backend.registry.set(buildDinksterRegistry(backend.id, nativePayload))
}

it.each(['workflow', 'api'])('prepares the same linked ComfyUI %s in the editor and the CLI', async format => {
  loadNativeSchemas()
  vi.spyOn(app.connection, 'fetchSchemas').mockResolvedValue(app.registry.get()!)
  const raw = format === 'api' ? {
    3: { class_type: 'EmptyImage', inputs: { width: 83, height: 47, batch_size: 1, color: 0 } },
    5: { class_type: 'PreviewImage', inputs: { images: ['3', 0] } },
  } : { nodes: [
    { id: 3, type: 'EmptyImage', widgets_values: [83, 47, 1, 0], outputs: [{ name: 'image', links: [2] }] },
    { id: 5, type: 'PreviewImage', inputs: [{ name: 'images', link: 2 }] },
  ], links: [[2, 3, 0, 5, 0, 'IMAGE']] }
  const original = structuredClone(raw)
  const cli = await prepareSavedWorkflow(app.connection, raw, { kind: 'full' })
  expect(raw).toEqual(original)
  await app.openDocument(raw, 'Linked')
  const gui = app.compileTab(app.activeTab()!)
  if (!cli.ok || !gui?.ok) throw new Error(JSON.stringify([cli, gui]))
  expect(cli.artifact.prompt).toEqual(gui.artifact.prompt)
  expect(cli.artifact.prompt.n3?.inputs).toMatchObject({ width: 83, height: 47 })
})

it.each(['metadata', 'planning edits', 'preparation edits', 'discovery retries'])('settles editable blueprint replacement after %s without losing edits or links', async mode => {
  const backend = app.backends.get()[0]!
  const descriptor = { id: 'create', name: 'Create', digest: 'sha256:' + 'a'.repeat(64), replaces: 'Creator' }
  const registry = buildDinksterRegistry(backend.id, { ...nativePayload,
    packs: { images: { displayName: 'Images', blueprints: [descriptor] } },
    nodes: { ...nativePayload.nodes, Creator: { ...nativePayload.nodes.EmptyImage, nodeType: 'Creator', pack: 'images' },
      Primitive: { ...nativePayload.nodes.EmptyImage, nodeType: 'Primitive' } } })
  const inner = seedSubgraph.graphs.g1
  const body = loadDocument({ ...seedSubgraph, root: 'g1', graphs: { g1: { ...inner,
    nodes: { n0: { ...inner.nodes.n0, type: 'Primitive' } },
    boundary: { body: [ ...Object.keys(inner.nodes.n0.values).map(id => ({ kind: 'input', id, promoted: true,
      binds: { kind: 'port', node: 'n0', port: id } })),
      { kind: 'output', id: 'image', binds: { kind: 'port', node: 'n0', port: 'image' } } ] },
  } }, view: { graphs: {} } }).document!
  const fetchBody = vi.spyOn(app.connection, 'fetchBlueprintBody').mockResolvedValue(body)
  vi.spyOn(app.connection, 'fetchSchemas').mockResolvedValue(registry)
  backend.registry.set(registry)
  const raw = { 3: { class_type: 'Creator', inputs: { width: 83, height: 47, batch_size: 1, color: 0 } },
    5: { class_type: 'PreviewImage', inputs: { images: ['3', 0] } } }
  const cli = await prepareSavedWorkflow(app.connection, raw, { kind: 'full' })
  const prepare = app.prepareEditInBackground.bind(app)
  let startupChanged = false
  let discoveryAttempts = 0
  let edits = 0
  const editDuringReplacement = () => {
    const owner = app.activeTab()!
    if (owner.store.doc.graphs.g0?.nodes.n3?.type !== 'Creator') return
    edits++
    expect(owner.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'n3', inputId: 'width', value: 83 + edits,
    } }).ok).toBe(true)
  }
  fetchBody.mockImplementation(async () => {
    if (mode === 'planning edits') editDuringReplacement()
    return body
  })
  vi.spyOn(app, 'prepareEditInBackground').mockImplementation((owner, command, origin, ...rest) => {
    const pending = prepare(owner, command, origin, ...rest)
    if (origin === 'automatic' && command.command === 'batch') {
      if (mode === 'preparation edits') editDuringReplacement()
      if ((mode === 'metadata' && !startupChanged) || (mode === 'discovery retries' && discoveryAttempts++ < 3)) {
        startupChanged = true
        backend.lookupGeneration.update(value => value + 1)
        backend.fileFacts.reset()
      }
    }
    return pending
  })
  expect(await app.openDocument(raw, 'Editable')).toEqual([])
  const tab = app.activeTab()!
  await app.settleWorkflow(tab)
  if (mode === 'discovery retries') {
    expect(discoveryAttempts).toBe(3)
    expect(tab.store.doc.graphs.g0!.nodes.n3!.type).toBe('Creator')
    const failure = app.problems.get().find(problem => problem.code === 'command.candidate.stale')!
    expect(failure).toBeDefined()
    const other = app.tabs.get().find(candidate => candidate.id !== tab.id)!
    app.problems.report(other.id, [failure])
    app.closeTab(tab.id)
    await app.openDocument(raw, 'Recovered')
    await app.settleWorkflow(app.activeTab()!)
    expect(app.activeTab()!.store.doc.graphs.g0!.nodes.n3!.type).toMatch(/^#/)
    expect(app.problems.get().filter(problem => problem.code === 'command.candidate.stale'))
      .toEqual([expect.objectContaining({ owner: other.id })])
    return
  }
  if (mode !== 'metadata') {
    expect(edits).toBe(3)
    expect(tab.store.doc.graphs.g0!.nodes.n3).toMatchObject({ type: 'Creator', values: { width: 86, height: 47 } })
    expect(app.problems.get()).toContainEqual(expect.objectContaining({ code: 'command.candidate.stale', severity: 'error' }))
    return
  }
  expect(startupChanged).toBe(true)
  expect(tab.store.doc.graphs.g0!.nodes.n3!.type).toMatch(/^#/)
  expect(app.problems.get().filter(problem => problem.code === 'command.candidate.stale')).toEqual([])
  const gui = app.compileTab(tab)
  if (!cli.ok || !gui?.ok) throw new Error(JSON.stringify([cli, gui]))
  expect(cli.artifact.prompt).toEqual(gui.artifact.prompt)
  expect(gui.artifact.prompt['n3.n0']?.inputs).toMatchObject({ width: 83, height: 47 })
  const nested = structuredClone(seedSubgraph)
  nested.graphs.g1.nodes.n0.type = 'Creator'
  nested.graphs.g1.boundary.body[1]!.binds.port = 'image'
  const compiled = await prepareSavedWorkflow(app.connection, nested, { kind: 'full' })
  expect(compiled.ok && compiled.artifact.prompt['n0.n0.n0']?.inputs.color).toBe(123)
  const saved = JSON.parse(JSON.stringify(tab.store.doc))
  expect(tab.store.undo()).toBe(true)
  expect(tab.store.doc.graphs.g0!.nodes.n3!.type).toBe('Creator')
  expect(tab.store.doc.graphs.g0!.links).toEqual(saved.graphs.g0.links)
  fetchBody.mockClear().mockResolvedValue(undefined)
  const reopened = await prepareSavedWorkflow(app.connection, saved, { kind: 'full' })
  expect(fetchBody).not.toHaveBeenCalled()
  expect(reopened.ok && reopened.artifact.prompt).toEqual(gui.artifact.prompt)
  const missing = await prepareSavedWorkflow(app.connection, raw, { kind: 'full' })
  expect(missing).toMatchObject({ ok: false, diagnostics: [{ code: 'blueprint.loadFailed' }] })
})

it('never submits a mixed document or an import that drops a link', async () => {
  loadNativeSchemas()
  vi.spyOn(app.connection, 'fetchSchemas').mockResolvedValue(app.registry.get()!)
  const submit = vi.spyOn(app.connection, 'submit')
  for (const raw of [{ ...seedBasic, nodes: [], links: [] },
    { nodes: [{ id: 1, type: 'EmptyImage', widgets_values: [83, 47, 1, 0] }], links: [[1, 1, 0, 9, 0, 'IMAGE']] }]) {
    const result = await savedWorkflow(app.connection, raw, { kind: 'full' }, 'mixed', 'run', 'once')
    expect(result.ok).toBe(false)
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'format' in raw ? 'workflow.format' : 'import.link.dangling' }))
  }
  expect(submit).not.toHaveBeenCalled()
})

it('refuses an unsafe saved replacement with an actionable review message and keeps the original', async () => {
  const backend = app.backends.get()[0]!
  backend.registry.set(buildDinksterRegistry(backend.id, {
    dinkster: { version: 'test', schemaWire: 2 },
    nodes: { New: {
      body: [{ kind: 'input', id: 'dest', type: { kind: 'variable', templateId: 'T' } }],
      replacements: [{ from: 'Old', cases: [{ to: 'New', inputs: { dest: { kind: 'copy', input: 'source' } } }] }],
    } },
  }))
  vi.spyOn(app.connection, 'fetchSchemas').mockResolvedValue(app.registry.get()!)
  const raw = {
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'unsafe-copy', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Saved', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { old: { id: 'old', type: 'Old', values: { source: 17 } } },
    } }, view: { graphs: {} },
  }
  const original = structuredClone(raw)
  const result = await savedWorkflow(app.connection, raw, { kind: 'full' }, 'Unsafe copy', 'run', 'once')
  expect(result.ok).toBe(false)
  expect(result.diagnostics).toEqual([expect.objectContaining({
    severity: 'error', code: 'replace.review',
    message: 'Review the replacement of Old at g0/old in the editor.',
    refs: [{ graphId: 'g0', nodeId: 'old' }],
  })])
  expect(raw).toEqual(original)
})

it.each([false, true])('keeps the empty Repeat walls fixed after its last node moves out, keep pins=%s', async (keep) => {
  loadNativeSchemas()
  await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
      moving: { id: 'moving', type: 'EmptyImage', values: {} },
      sink: { id: 'sink', type: 'PreviewImage', values: {} },
      box: { id: 'box', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
    } },
    body: { id: 'body', name: 'Body', keepUnusedPins: keep, nextOrdinal: 0, nodes: {}, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
  }, view: { graphs: { root: { nodes: {
    moving: { position: { x: 20, y: 60 } }, sink: { position: { x: 1300, y: 60 } },
    box: { position: { x: 570, y: 100 }, frame: { open: true, width: 530, height: 350 } },
  } }, body: { nodes: {} } } } }, 'Repeat drop')
  const tab = app.activeTab()!
  const resolve = app.registryForTab(tab)!.resolve
  const sceneOf = (document: WorkflowDocument) => buildScene({ document, graphId: 'root',
    resolve: documentResolver(document, resolve), tokens: defaultTokens,
    ...canvasMeasures(() => app.widgetRegistryForTab(tab)) })
  expect((await app.dispatchEditInBackground(tab, { command: 'link.connect', params: {
    graphId: 'root', from: { node: 'moving', port: 'image' }, to: { node: 'sink', port: 'images' },
  } })).ok).toBe(true)
  const drop = async (id: string, x: number, y: number) => {
    const result = await app.dispatchEditInBackground(tab, { command: 'node.drop', params: {
      positions: { [id]: { x, y } }, point: { x: x + 50, y: y + 13 },
    } })
    expect(result.ok).toBe(true)
    const selected = sceneOf(tab.store.doc).nodes.filter((node) => result.selection?.nodeIds.includes(node.id))
    expect(selected.map((node) => ({ x: node.x, y: node.y, type: node.node.type })))
      .toEqual([{ x, y, type: 'EmptyImage' }])
  }
  await drop('moving', 850, 220)
  const inside = tab.store.doc
  const scene = sceneOf(inside)
  const frame = scene.nodes.find((node) => node.id === 'box')!
  const child = scene.nodes.find((node) => node.source?.frameId === 'box')!
  const bounds = (document: WorkflowDocument) => {
    const node = sceneOf(document).nodes.find((node) => node.id === 'box')!
    return { x: node.x, y: node.y, width: node.layout.width, height: node.layout.height, originY: node.frame!.offsetY }
  }
  expect(frame.frame!.stripHeight).toBeGreaterThan(0)
  await drop(child.id, 250, 390)
  expect(Object.keys(tab.store.doc.graphs.body!.nodes)).toEqual([])
  expect(bounds(tab.store.doc)).toEqual(bounds(inside))
  expect(tab.store.undo()).toBe(true)
  expect(bounds(tab.store.doc)).toEqual(bounds(inside))
})

const docJson = (type: string, count = 1): unknown => ({
  format: 'dinkster-workflow', formatVersion: 1, lineage: 'authored-workflow', root: 'g0',
  graphs: { g0: {
    id: 'g0', name: 'root',
    nodes: Object.fromEntries(Array.from({ length: count }, (_, index) => [
      `n${index}`, { id: `n${index}`, type, values: { width: 61, height: 29 } },
    ])),
    links: {}, nets: {}, reroutes: {}, nextOrdinal: count,
  } },
  view: { graphs: { g0: { nodes: {} } } },
})

const imageWorkflow = {
  version: 0.4,
  nodes: [
    { id: 1, type: 'EmptyImage', pos: [0, 0], outputs: [{ name: 'IMAGE', links: [1] }], widgets_values: [61, 29, 2, 7] },
    { id: 2, type: 'PreviewImage', pos: [300, 50], inputs: [{ name: 'images', link: 1 }] },
  ],
  links: [[1, 1, 0, 2, 0, 'IMAGE']],
}

describe('authored workflows on a native backend', () => {
  it('publishes a yielded batch atomically and refuses a superseded document', async () => {
    loadNativeSchemas()
    for (const intervenes of [false, true]) {
      await app.openDocument(docJson('EmptyImage'), 'Prepared values')
      const tab = app.activeTab()!
      tab.store.clearHistory()
      let resume!: () => void
      const gate = new Promise<void>((resolve) => { resume = resolve })
      const pending = app.dispatchTo(tab, { command: 'batch', params: { invocations: [
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'width', value: 77 } },
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'height', value: 43 } },
      ] } }, undefined, 'edit', () => gate)
      expect(tab.store.doc.graphs['g0']!.nodes['n0']!.values).toMatchObject({ width: 61, height: 29 })
      expect(tab.store.canUndo).toBe(false)
      if (intervenes) await app.dispatchTo(tab, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'n0', inputId: 'width', value: 99,
      } })
      resume()
      expect((await pending).ok).toBe(!intervenes)
      expect(tab.store.doc.graphs['g0']!.nodes['n0']!.values).toMatchObject(
        intervenes ? { width: 99, height: 29 } : { width: 77, height: 43 })
      expect(tab.store.undo()).toBe(true)
      expect(tab.store.doc.graphs['g0']!.nodes['n0']!.values).toMatchObject({ width: 61, height: 29 })
      expect(tab.store.canUndo).toBe(false)
    }
  })

  it('collects installed pass-through rules for import without running explicit removals or native migrations', async () => {
    const backend = app.backends.get()[0]!
    for (const apply of ['automatic', 'fix'] as const) {
      const rule = { kind: 'join', from: 'DebugImage', apply,
        joins: [{ input: 'image', output: 'image' }], sourceBody: [
          { kind: 'input', id: 'image', required: true, type: { kind: 'concrete', types: ['IMAGE'] } },
          { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
        ] }
      backend.registry.set(buildDinksterRegistry(backend.id, { ...nativePayload, nodes: {
        ...nativePayload.nodes, PreviewImage: { ...nativePayload.nodes.PreviewImage!, replacements: [rule] },
      } }))
      const diagnostics = await app.openDocument({ nodes: [
        imageWorkflow.nodes[0],
        { id: 2, type: 'DebugImage', inputs: [{ name: 'image', link: 1 }], outputs: [{ name: 'image', links: [2] }] },
        { id: 3, type: 'PreviewImage', inputs: [{ name: 'images', link: 2 }] },
      ], links: [[1, 1, 0, 2, 0, 'IMAGE'], [2, 2, 0, 3, 0, 'IMAGE']] }, `Debug ${apply}`)
      expect(diagnostics).toEqual([])
      const tab = app.activeTab()!
      if (apply === 'automatic') {
        expect(app.problems.get()).toContainEqual(expect.objectContaining({ code: 'import.join.removed' }))
        expect(tab.store.doc.graphs.g0!.nodes.n2).toBeUndefined()
        const compiled = app.compileTab(tab)
        expect(compiled?.ok, JSON.stringify(compiled)).toBe(true)
        if (compiled?.ok) expect(compiled.artifact.prompt.n3!.inputs.images).toEqual(['n1', 0])
      } else {
        expect(tab.store.doc.graphs.g0!.nodes.n2).toMatchObject({ type: 'DebugImage', ext: { 'importer.joinRule': rule } })
        const saved = structuredClone(tab.store.doc)
        await app.openDocument(JSON.parse(JSON.stringify(saved)), 'Native debug')
        const reopened = app.activeTab()!
        expect(reopened.store.doc).toEqual(saved)
        app.problemFixes.diagnostics(reopened)
        const offer = app.problemFixes.scan(reopened).find((fix) => fix.offered.kind === 'import-join')!
        expect(offer).toBeDefined()
        expect(problemFixLabel(offer)).toBe('Remove and join wires')
        expect(problemFixMessage(offer)).toBe('This node is not installed. Joining its wires can change the result.')
        expect(problemFixIsImmediate(offer)).toBe(false)
        expect(app.scanTabProblemFixes(reopened)).toEqual([])
        const blocked = app.compileTab(reopened)!
        expect(blocked.ok).toBe(false)
        if (blocked.ok) throw new Error('Missing result-changing node must block Run')
        const missing = blocked.diagnostics.find((diagnostic) => diagnostic.code === 'compile.schema.unknown')!
        expect(app.problemFixes.forProblem(reopened, missing)).toBe(offer)
        expect(reopened.store.dispatch({ command: 'node.setValue', params: {
          graphId: 'g0', nodeId: 'n1', inputId: 'width', value: 72,
        } }).ok).toBe(true)
        await app.problemFixes.apply(reopened, [offer])
        expect(reopened.store.doc.graphs.g0!.nodes.n2).toBeDefined()
        expect(app.problemFixes.scan(reopened).find((fix) => fix.key === offer.key)?.state).toBe('stale')
        app.problemFixes.recheck(reopened, offer.key)
        const sourceLink = Object.values(reopened.store.doc.graphs.g0!.links).find((link) =>
          'node' in link.to && link.to.node === 'n2')!
        expect(reopened.store.dispatch({ command: 'link.disconnect', params: {
          graphId: 'g0', linkId: sourceLink.id,
        } }).ok).toBe(true)
        app.problemFixes.recheck(reopened, offer.key)
        app.replaceProblems(reopened.id, [missing, { severity: 'error', origin: 'runtime', code: 'unrelated', message: 'Keep me' }])
        await app.problemFixes.apply(reopened, app.problemFixes.scan(reopened))
        expect(problemFixMessage(app.problemFixes.scan(reopened).find((fix) => fix.key === offer.key)!))
          .toContain('input has no source or value')
        expect(reopened.store.dispatch({ command: 'node.setValue', params: {
          graphId: 'g0', nodeId: 'n1', inputId: 'width', value: 81,
        } }).ok).toBe(true)
        expect(app.problemFixes.scan(reopened).find((fix) => fix.key === offer.key)?.state).toBe('stale')
        expect(app.problems.get().some((problem) => problem.code === missing.code)).toBe(true)
        expect(reopened.store.dispatch({ command: 'link.connect', params: {
          graphId: 'g0', from: { ...sourceLink.from }, to: { ...sourceLink.to },
        } }).ok).toBe(true)
        expect(app.problemFixes.scan(reopened).find((fix) => fix.key === offer.key)?.state).toBe('offered')
        expect(app.problems.get().filter((problem) => problem.owner === reopened.id).map((problem) => problem.code))
          .toEqual([missing.code, 'unrelated', 'schema.unresolvedType'])
        expect(problemFixMessage(app.problemFixes.scan(reopened).find((fix) => fix.key === offer.key)!))
          .toBe('This node is not installed. Joining its wires can change the result.')
        expect(reopened.store.doc.graphs.g0!.nodes.n2).toBeDefined()
        expect(app.compileTab(reopened)?.ok).toBe(false)
        const before = reopened.store.doc
        await app.problemFixes.apply(reopened, app.problemFixes.scan(reopened))
        expect(reopened.store.doc.graphs.g0!.nodes.n2).toBeUndefined()
        const compiled = app.compileTab(reopened)!
        expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
        if (compiled.ok) expect(compiled.artifact.prompt.n3!.inputs.images).toEqual(['n1', 0])
        expect(reopened.store.undo()).toBe(true)
        expect(reopened.store.doc).toEqual(before)
        expect(reopened.store.redo()).toBe(true)
        expect(reopened.store.doc.graphs.g0!.nodes.n2).toBeUndefined()
      }
    }
  })

  it.each([[false, false], [true, false], [false, true], [true, true]])('imports helper columns clear of tall bodies without moving source nodes, chained: %s, obstacles: %s', async (chained, obstacles) => {
    loadNativeSchemas()
    const tall: NodeSchema = {
      type: 'TallHelper', displayName: 'Tall helper', category: 'test', source: 'v3', isOutputNode: false,
      emitsPreviews: chained,
      body: Array.from({ length: 18 }, (_, index) => ({ kind: 'output', id: `out${index}`,
        type: { kind: 'concrete', name: index === 0 ? 'MASK' : 'INT' } })),
    }
    app.registerSchemas([tall, {
      ...tall, type: 'ImportedWarning', body: [
        { kind: 'input', id: 'value', optional: true, type: { kind: 'concrete', name: 'INT' },
          widget: { widgetType: 'INT', options: {} } },
      ],
    }, {
      ...tall, type: 'Intermediate', body: [], replacements: [{ from: 'ChainedRecipe', cases: [{
        to: 'Intermediate', nodes: { tall: { type: 'Intermediate' } },
      }] }],
    }, {
      ...tall, type: 'Final', emitsPreviews: false,
      body: [{ kind: 'input', id: 'mask', optional: true, type: { kind: 'concrete', name: 'MASK' } }],
      replacements: [{ from: 'Intermediate', cases: [{
        to: 'Final', nodes: { next: { type: 'TallHelper' } },
      }] }],
    }, {
      ...tall, type: 'RecipeTarget', body: [
        { kind: 'input', id: 'mask', optional: true, type: { kind: 'concrete', name: 'MASK' } },
        { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
      ], replacements: [{ from: 'OldRecipe', cases: [{
        to: 'RecipeTarget', nodes: { tall: { type: 'TallHelper' }, next: { type: 'PreviewImage' } },
        links: [{ from: 'tall:out0', to: 'mask' }, { from: 'image', to: 'next:images' }],
      }] }],
    }])
    expect(await app.openDocument({ nodes: [
      { id: 1, type: chained ? 'ChainedRecipe' : 'OldRecipe', pos: [70, 125] },
      { id: 2, type: 'EmptyImage', pos: [20, 800] },
      { id: 3, type: 'TallHelper', pos: [obstacles ? -300 : 1500, 125] },
      { id: 4, type: 'TallHelper', pos: [obstacles ? 350 : 1500, 800] },
      { id: 5, type: 'ImportedWarning', pos: [obstacles ? -300 : 1500, 700], widgets_values: [] },
    ], links: [] }, 'Tall helpers')).toEqual([])
    const document = app.activeTab()!.store.doc
    const positions = document.view.graphs.g0!.nodes
    expect(positions.n1!.position).toEqual({ x: 70, y: 125 })
    expect(positions.n2!.position).toEqual({ x: 20, y: 800 })
    expect(positions.n3!.position).toEqual({ x: obstacles ? -300 : 1500, y: 125 })
    expect(positions.n4!.position).toEqual({ x: obstacles ? 350 : 1500, y: 800 })
    const imported = buildScene({ document, graphId: 'g0', resolve: app.registryForTab(app.activeTab()!)!.resolve,
      tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    const scene = CanvasRenderer.sceneWithBodyRegions(imported, undefined, defaultTokens,
      Object.fromEntries(imported.nodes.filter((node) => node.node.type === 'TallHelper' || node.previewCapable).map((node) =>
        [node.id, { image: {} as CanvasImageSource, width: 320, height: 240 }])))
    const first = scene.nodes.find((node) => node.id === 'n1:tall')!
    const next = scene.nodes.find((node) => node.id === 'n1:next')!
    if (!chained) expect(first.layout.height).toBeGreaterThan(400)
    const primary = scene.nodes.find((node) => node.id === 'n1')!
    if (chained) {
      expect(first.x).toBeGreaterThanOrEqual(primary.x + primary.layout.width + 30)
      expect(next.x).toBe(first.x)
      expect(next.y - first.y - first.layout.height).toBeGreaterThanOrEqual(30)
    } else {
      expect(first.x + first.layout.width).toBeLessThanOrEqual(primary.x - 30)
      expect(next.x).toBeGreaterThanOrEqual(primary.x + primary.layout.width + 30)
      if (obstacles) {
        const neighbor = scene.nodes.find((node) => node.id === 'n5')!
        expect(first.y - neighbor.y - neighbor.layout.height).toBeGreaterThanOrEqual(50)
      }
    }
    if (!obstacles) {
      expect(first.y).toBe(125)
      if (!chained) expect(next.y).toBe(125)
    }
    for (const helper of [first, next]) for (const other of scene.nodes) {
      if (helper.id === other.id) continue
      expect(helper.x >= other.x + other.layout.width || helper.x + helper.layout.width <= other.x ||
        helper.y >= other.y + other.layout.height || helper.y + helper.layout.height <= other.y).toBe(true)
    }
    const store = app.activeTab()!.store
    expect(app.adjustments.undoAdjustments(app.activeTab()!.id)).toBe(true)
    expect(store.doc.graphs.g0!.nodes.n1!.type).toBe(chained ? 'ChainedRecipe' : 'OldRecipe')
    expect(store.doc.graphs.g0!.nodes['n1:tall']).toBeUndefined()
    expect(store.doc.graphs.g0!.nodes['n1:next']).toBeUndefined()
    expect(app.adjustments.redoAdjustments(app.activeTab()!.id)).toBe(true)
    expect(store.doc).toEqual(document)
  })

  it('imports a taller replacement clear of fixed source nodes even without added helpers', async () => {
    loadNativeSchemas()
    const tall: NodeSchema = {
      type: 'TallReplacement', displayName: 'Tall replacement', category: 'test', source: 'v3', isOutputNode: false,
      body: Array.from({ length: 18 }, (_, index) => ({ kind: 'output', id: `out${index}`,
        type: { kind: 'concrete', name: 'INT' } })),
      replacements: [{ from: 'OldShortNode', cases: [{ to: 'TallReplacement' }] }],
    }
    app.registerSchemas([tall])
    await app.openDocument({ nodes: [
      { id: 1, type: 'OldShortNode', pos: [70, 125], size: [270, 60] },
      { id: 2, type: 'TallReplacement', pos: [70, 250] },
      { id: 3, type: 'OldShortNode', pos: [1400, 125], size: [270, 60] },
    ], links: [] }, 'Taller replacement')
    const tab = app.activeTab()!
    const document = tab.store.doc
    const scene = buildScene({ document, graphId: 'g0', resolve: app.registryForTab(tab)!.resolve,
      tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    const replacement = scene.nodes.find((node) => node.id === 'n1')!
    expect(replacement.node.type).toBe('TallReplacement')
    expect(replacement.layout.height).toBeGreaterThan(125)
    for (const other of scene.nodes.filter((node) => node.id !== replacement.id))
      expect(replacement.x >= other.x + other.layout.width || replacement.x + replacement.layout.width <= other.x ||
        replacement.y >= other.y + other.layout.height || replacement.y + replacement.layout.height <= other.y).toBe(true)
    expect(document.view.graphs.g0!.nodes.n2!.position).toEqual({ x: 70, y: 250 })
    expect(document.view.graphs.g0!.nodes.n3!.position).toEqual({ x: 1400, y: 125 })
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.n1!.type).toBe('OldShortNode')
    expect(tab.store.doc.view.graphs.g0!.nodes.n1!.position).toEqual({ x: 70, y: 125 })
    expect(app.adjustments.redoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc).toEqual(document)
    const moved = { x: 370, y: 2000 }
    expect(tab.store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { n1: moved } } }).ok).toBe(true)
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.n1!.type).toBe('OldShortNode')
    expect(tab.store.doc.view.graphs.g0!.nodes.n1!.position).toEqual(moved)
  })

  it.each([false, true])('imports installed replacement rules without a release pin or registry metadata: %s', async (staleMetadata) => {
    const backend = app.backends.get()[0]!
    const type = 'dinkster.text.string_length'
    backend.registry.set(buildDinksterRegistry(backend.id, {
      dinkster: { version: 'test', schemaWire: 2 },
      nodes: { [type]: {
        schemaVersion: 2, nodeType: type, displayName: 'Text Length',
        body: [
          { kind: 'input', id: 'string', required: true, type: { kind: 'concrete', types: ['STRING'] }, widget: { type: 'STRING', multiline: false } },
          { kind: 'output', id: 'length', type: { kind: 'concrete', types: ['INT'] } },
        ],
        replacements: [{ from: 'StringLength', cases: [{ to: type,
          inputs: { string: { kind: 'copy', input: 'string' } }, outputs: { length: 'length' },
        }] }],
      } },
    }))
    if (staleMetadata) backend.comfyTranslations.set([{
      pack: 'dinkster-text', version: '0.0.1', schema: { ...backend.registry.get()!.resolve(type)!, type: 'older.target' },
      rule: { from: 'StringLength', cases: [{ to: 'older.target', inputs: {}, outputs: {} }] },
    }])
    const diagnostics = await app.openDocument({ nodes: [
      { id: 1, type: 'StringLength', widgets_values: ['Specific preserved text'], outputs: [{ name: 'length' }] },
      { id: 2, type: 'NotInstalled', widgets_values: [17, 'retain raw'], inputs: [{ name: 'value', link: 41 }] },
    ], links: [[41, 1, 0, 2, 0, 'INT']] }, 'Installed rules')
    expect(diagnostics.filter((entry) => entry.severity === 'error')).toEqual([])
    const tab = app.activeTab()!
    const graph = tab.store.doc.graphs.g0!
    expect(graph.nodes.n1).toMatchObject({ type, values: { string: 'Specific preserved text' } })
    expect(graph.nodes.n2!.ext!['importer.rawWidgetValues']).toEqual([17, 'retain raw'])
    expect(Object.values(graph.links).map(({ from, to }) => [from, to])).toEqual([
      [{ node: 'n1', port: 'length' }, { node: 'n2', port: 'value' }],
    ])
    expect(resolveImportedNodePacks(tab.store.doc, backend.registry.get()!.resolve).map(({ status }) => status)).toEqual(['installed', 'unknown'])
    const normalized = tab.store.doc
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((entry) => entry.anchor?.occurrence?.node)).toEqual(['n1'])
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.n1).toMatchObject({ type: 'StringLength', values: { string: 'Specific preserved text' } })
    expect(tab.store.doc.graphs.g0!.links).toEqual(graph.links)
    expect(app.adjustments.redoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc).toEqual(normalized)
    expect(tab.store.dispatch({ command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'n2', title: 'Still editable' } }).ok).toBe(true)
  })

  it('opens with missing packs and resolves a later registry without changing edits', async () => {
    loadNativeSchemas()
    const backend = app.backends.get()[0]!
    const registry = historicalRegistry(backend.id)
    const source = registry.resolve('SaveImage')!
    const type = 'dinkster.image.save_image'
    backend.comfyTranslations.set([{
      pack: 'dinkster-image', version: '0.0.1', schema: { ...source, type },
      rule: { from: 'SaveImage', cases: [{ to: type,
        inputs: { images: { kind: 'copy', input: 'images' }, filename_prefix: { kind: 'copy', input: 'filename_prefix' } },
        outputs: {},
      }] },
    }])
    expect((await app.openDocument({ nodes: [{ id: 1, type: 'SaveImage', widgets_values: ['specific/prefix'] }], links: [] }, 'Offline'))).toEqual([])
    const tab = app.activeTab()!
    expect(tab.store.doc.graphs.g0!.nodes.n1!.type).toBe(type)
    expect(tab.store.doc.graphs.g0!.nodes.n1!.values.filename_prefix).toBe('specific/prefix')
    expect(resolveImportedNodePacks(tab.store.doc, backend.registry.get()!.resolve)[0]!.status).toBe('installable')
    expect(tab.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'n1', inputId: 'filename_prefix', value: 'edited/prefix',
    } }).ok).toBe(true)
    const edited = structuredClone(tab.store.doc)
    backend.registry.set({ ...registry, resolve: (id) => id === type ? { ...source, type } : undefined })
    expect(resolveImportedNodePacks(tab.store.doc, backend.registry.get()!.resolve)[0]!.status).toBe('installed')
    expect(tab.store.doc).toEqual(edited)
    expect(tab.store.canUndo).toBe(true)
  })

  it('resolves promoted instance assets without replacing sibling overrides or definition defaults', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, {
      dinkster: { version: 'test', schemaWire: 2 },
      nodes: { ModelFile: { outputNode: true, body: [
        { kind: 'input', id: 'file', type: { kind: 'concrete', types: ['ASSET'] }, required: true,
          widget: { type: 'ASSET', accept: [] } },
        { kind: 'output', id: 'MODEL', type: { kind: 'concrete', types: ['MODEL'] } },
      ] } },
    }))
    const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'turbo.safetensors', held: true,
      confidence: 'path' as const, virtualPath: 'models/turbo.safetensors', size: 17,
      mediaType: 'application/octet-stream' }
    vi.spyOn(backend.connection, 'guessAssets').mockImplementation(async (names) => names.map((query) => ({
      query, candidates: query === 'turbo.safetensors' ? [asset] : [],
    })))
    const instance = (id: number, name: string) => ({ id, type: 'model-body',
      inputs: [{ name: 'file', type: 'ASSET', widget: { name: 'file' } }],
      outputs: [{ name: 'MODEL', type: 'MODEL' }], widgets_values: [name] })
    expect((await app.openDocument({ version: 0.4,
      nodes: [instance(1, 'turbo.safetensors'), instance(2, 'sibling.safetensors')], links: [],
      definitions: { subgraphs: [{ id: 'model-body', name: 'Model', version: 1,
        nodes: [{ id: 3, type: 'ModelFile', inputs: [{ name: 'file', widget: { name: 'file' }, link: 1 }],
          outputs: [{ name: 'MODEL', type: 'MODEL' }], widgets_values: ['base.safetensors'] }],
        inputs: [{ id: 'file-boundary', name: 'file', type: 'ASSET', linkIds: [1] }],
        outputs: [{ id: 'model-boundary', name: 'MODEL', type: 'MODEL', linkIds: [2] }],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 3, target_slot: 0, type: 'ASSET' },
          { id: 2, origin_id: 3, origin_slot: 0, target_id: -20, target_slot: 0, type: 'MODEL' },
        ],
      }] },
    }, 'Promoted models'))).toEqual([])
    const tab = app.activeTab()!
    const before = structuredClone(tab.store.doc)
    const accepted = { digest: asset.digest, name: asset.name, virtualPath: asset.virtualPath,
      size: asset.size, mediaType: asset.mediaType }
    await vi.waitFor(() => expect(tab.store.doc.graphs.g0!.nodes.n1!.values['file-boundary']).toEqual(accepted))
    expect(tab.store.doc.graphs.g0!.nodes.n2!.values['file-boundary']).toBe('sibling.safetensors')
    expect(tab.store.doc.graphs['model-body']!.nodes.n3!.values.file).toBe('base.safetensors')
    const compiled = app.compileTab(tab, { kind: 'partial', targets: [{ instancePath: [asNodeId('n1')], node: asNodeId('n3') }] })
    expect(compiled?.ok, JSON.stringify(compiled)).toBe(true)
    if (compiled?.ok) expect(Object.values(compiled.artifact.prompt).map((node) => node.inputs.file)).toEqual([accepted])
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(before)
    expect(tab.store.canUndo).toBe(false)
  })

  it.each(['accepted', 'refused', 'closed', 'replaced'])('awaits asset autoresolution before provenance and one leftover-file toast: %s', async (completion) => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, {
      dinkster: { version: 'test', schemaWire: 2 },
      nodes: { AssetLoader: { body: [
        { kind: 'input', id: 'file', type: { kind: 'concrete', types: ['ASSET'] }, widget: { type: 'ASSET', accept: [] } },
      ] } },
    }))
    const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'known.png', held: true,
      confidence: 'path' as const, virtualPath: 'imports/known.png', size: 17, mediaType: 'image/png' }
    const requestedName = completion === 'accepted' ? '/granted/known.png' : asset.name
    vi.spyOn(backend.connection, 'resolveAssetPath').mockImplementation(async (path) => path === requestedName ? asset : undefined)
    vi.spyOn(backend.connection, 'guessAssets').mockImplementation(async (names) => names.map((query) => ({
      query, candidates: query === asset.name ? [asset] : [],
    })))
    const dispatch = app.dispatchTo.bind(app)
    let finish: (() => void) | undefined
    let delivered!: Promise<CommandOutcome>
    vi.spyOn(app, 'dispatchTo').mockImplementation((owner, invocation) => {
      delivered = new Promise<CommandOutcome>((resolve) => {
        finish = () => resolve(completion === 'refused' ? { ok: false, diagnostics: [] } : dispatch(owner, invocation))
      })
      return delivered as unknown as CommandOutcome
    })
    await app.openDocument({ version: 0.4, nodes: [
      { id: 1, type: 'AssetLoader', pos: [100, 100], widgets_values: [requestedName] },
      { id: 2, type: 'AssetLoader', pos: [400, 100], widgets_values: ['missing.png'] },
    ], links: [] }, 'Imported assets')
    const tab = app.activeTab()!
    const original = structuredClone(tab.store.doc)
    await vi.waitFor(() => expect(finish).toBeDefined())
    expect(tab.store.doc).toEqual(original)
    expect(app.toastNotifications.get()).toEqual([])
    expect(app.problems.get().some((entry) => entry.code === 'import.assets.autoResolved')).toBe(false)
    if (completion === 'closed') app.closeTab(tab.id)
    if (completion === 'replaced') await app.openDocument(original, 'Replacement')
    finish!()
    await delivered
    await Promise.resolve()
    if (completion === 'accepted' || completion === 'refused') {
      expect(app.toastNotifications.get().map((toast) => toast.message)).toEqual([completion === 'accepted'
        ? '1 file this workflow uses could not be found.'
        : '2 files this workflow uses could not be found.'])
      expect(app.problems.get().some((entry) => entry.code === 'import.assets.autoResolved')).toBe(completion === 'accepted')
      expect(tab.store.doc.graphs.g0!.nodes.n1!.values.file).toEqual(completion === 'accepted'
        ? { digest: asset.digest, name: asset.name, virtualPath: asset.virtualPath, size: asset.size, mediaType: asset.mediaType }
        : 'known.png')
      if (completion === 'accepted') {
        const notice = app.problems.get().find((entry) => entry.code === 'import.assets.autoResolved')!
        expect(notice.message).toContain('known.png')
        expect(notice.message).not.toContain('blake3:')
        expect(notice.data?.digest).toBe(asset.digest)
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(original)
      }
    } else {
      expect(app.toastNotifications.get()).toEqual([])
      expect(app.problems.get().some((entry) => entry.code === 'import.assets.autoResolved')).toBe(false)
      if (completion === 'replaced') expect(app.activeTab()!.store.doc).toEqual(original)
    }
  })

  it('imports exact native classes and links without inserting or rewriting nodes', async () => {
    loadNativeSchemas()
    expect((await app.openDocument(imageWorkflow, 'Image workflow'))).toEqual([])
    const tab = app.activeTab()!
    const graph = tab.store.doc.graphs.g0!
    expect(Object.values(graph.nodes).map((node) => [node.id, node.type])).toEqual([
      ['n1', 'EmptyImage'], ['n2', 'PreviewImage'],
    ])
    expect(graph.nodes.n1!.values).toEqual({ width: 61, height: 29, batch_size: 2, color: 7 })
    expect(graph.links.l1).toEqual({ id: 'l1', from: { node: 'n1', port: 'image' }, to: { node: 'n2', port: 'images' } })
    expect(tab.store.doc.view.graphs.g0!.nodes.n2!.position).toEqual({ x: 300, y: 50 })
    expect(tab.store.revision).toBe(0)
    expect(tab.store.canUndo).toBe(false)
    const compiled = app.compileTab(tab)
    expect(compiled?.ok, JSON.stringify(compiled)).toBe(true)
    if (compiled?.ok) {
      expect(compiled.artifact.prompt.n1!.class_type).toBe('EmptyImage')
      expect(compiled.artifact.prompt.n1!.inputs).toEqual({ width: 61, height: 29, batch_size: 2, color: 7 })
      expect(compiled.artifact.prompt.n2!.inputs.images).toEqual(['n1', 0])
    }
  })

  it.each([false, true])('waits for complete schemas before importing a dropped workflow, translations available=%s', async (available) => {
    const backend = app.backends.get()[0]!
    if (available) {
      const schema = historicalRegistry(backend.id).resolve('EmptyImage')!
      backend.comfyTranslations.set([{
        pack: 'dinkster-image', version: '0.0.1', schema,
        rule: { from: 'EmptyImage', cases: [{ to: 'EmptyImage', inputs: {}, outputs: {} }] },
      }])
    }
    const tab = app.activeTab()!
    const authored = structuredClone(tab.store.doc)
    let settled = false
    const opening = app.importWorkflowFile({ name: 'Image chain.json', text: async () => JSON.stringify(imageWorkflow) })
      .then((result) => { settled = true; return result })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)
    expect(app.activeTab()).toBe(tab)
    expect(tab.store.doc).toEqual(authored)
    expect(tab.store.canUndo).toBe(false)
    backend.schemaState.set({ status: 'loading' })
    loadNativeSchemas()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)
    backend.schemaState.set({ status: 'ready' })
    expect(await opening).toBe(true)
    expect(app.activeTab()!.title).toBe('Image chain')
    expect(Object.values(app.activeTab()!.store.doc.graphs.g0!.nodes).map((node) => node.type)).toEqual(['EmptyImage', 'PreviewImage'])
    expect(app.problems.get().some((entry) => entry.code === 'import.registryMissing' || entry.code === 'workflow.importFailed')).toBe(false)

    backend.schemaState.set({ status: 'loading' })
    const cancelled = app.importWorkflowFile({ name: 'Cancelled.json', text: async () => JSON.stringify(imageWorkflow) })
    await new Promise<void>((resolve) => setImmediate(resolve))
    await app.openDocument(seedBasic, 'Chosen instead')
    expect(await cancelled).toBe(false)
    backend.schemaState.set({ status: 'ready' })
    expect(app.activeTab()!.title).toBe('Chosen instead')
  })

  it.each([false, true])('keeps a native document intact when schemas are initially available=%s', async (available) => {
    if (available) loadNativeSchemas()
    expect((await app.openDocument(seedBasic, 'Image chain'))).toEqual([])
    const tab = app.activeTab()!
    const authored = structuredClone(tab.store.doc)
    loadNativeSchemas()
    expect(tab.store.doc).toEqual(authored)
    expect(tab.store.revision).toBe(0)
    expect(tab.store.canUndo).toBe(false)
    expect(tab.store.doc.graphs.g0!.links.l2!.from).toEqual({ node: 'n0', port: 'out0' })
    expect(app.compileTab(tab)?.ok).toBe(false)
  })

  it('retains every authored node and edge of an unregistered processing chain', async () => {
    loadNativeSchemas()
    const types = ['EmptyImage', 'ImageTileSplit', 'ImageScaleBy', 'ImageTileMerge', 'PreviewImage']
    const workflow = {
      nodes: types.map((type, index) => ({
        id: index + 1, type, pos: [index * 150, index * 20],
        inputs: index === 0 ? [] : [{ name: 'images', link: index }],
        outputs: index === types.length - 1 ? [] : [{ name: 'IMAGE', links: [index + 1] }],
        widgets_values: index === 0 ? [61, 29, 2, 7] : [],
      })),
      links: types.slice(1).map((_, index) => [index + 1, index + 1, 0, index + 2, 0, 'IMAGE']),
    }
    expect((await app.openDocument(workflow, 'Processing chain'))).toEqual([])
    const tab = app.activeTab()!
    const graph = tab.store.doc.graphs.g0!
    expect(Object.values(graph.nodes).map((node) => node.type)).toEqual(types)
    expect(Object.values(graph.links).map((link) => [link.from, link.to])).toEqual([
      [{ node: 'n1', port: 'image' }, { node: 'n2', port: 'images' }],
      [{ node: 'n2', port: 'IMAGE' }, { node: 'n3', port: 'images' }],
      [{ node: 'n3', port: 'IMAGE' }, { node: 'n4', port: 'images' }],
      [{ node: 'n4', port: 'IMAGE' }, { node: 'n5', port: 'images' }],
    ])
    expect(tab.store.doc.view.graphs.g0!.nodes.n4!.position).toEqual({ x: 450, y: 60 })
    expect(tab.store.canUndo).toBe(false)
    for (const type of types.slice(1, 4)) expect(app.problems.get()).toContainEqual(expect.objectContaining({
      code: 'schema.unresolvedType', data: expect.objectContaining({ nodeType: type, nodeName: type }),
    }))
  })

  it('logs imported-node problems only when they appear while retaining execution blocks', async () => {
    loadNativeSchemas()
    await app.openDocument({ nodes: [
      { id: 41, type: 'UnknownImported', pos: [20, 40] },
      { id: 72, type: 'UnknownImported', pos: [340, 40] },
    ], links: [] }, 'Unconverted imports')
    const tab = app.activeTab()!
    const problems = () => app.problems.get().filter((entry) => entry.owner === tab.id && entry.code === 'schema.unresolvedType')
    const logs = () => app.logs.get().filter((entry) => entry.message.includes('(schema.unresolvedType)'))
    const original = problems()
    expect(original).toHaveLength(2)
    expect(original.map((entry) => entry.refs)).toEqual([
      [{ graphId: 'g0', nodeId: 'n41' }], [{ graphId: 'g0', nodeId: 'n72' }],
    ])
    expect(original.every((entry) => entry.blocksExecution)).toBe(true)
    const blocked = () => app.compileTab(tab, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('n41') }] })
    const refusal = blocked()
    expect(refusal).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'compile.schema.unknown', anchor: { occurrence: { instancePath: [], node: 'n41' } } }),
    ]) })
    expect(logs()).toHaveLength(2)
    const addAndDelete = () => {
      const nodeId = tab.store.predictedNodeId('g0')!
      expect(tab.store.dispatch({ command: 'node.add', params: {
        graphId: 'g0', type: 'EmptyImage', position: { x: 40, y: 200 },
      } }).ok).toBe(true)
      expect(tab.store.dispatch({ command: 'node.remove', params: { graphId: 'g0', nodeIds: [nodeId] } }).ok).toBe(true)
    }
    addAndDelete()
    expect(logs()).toHaveLength(2)
    expect(problems()).toEqual(original)
    expect(blocked()).toEqual(refusal)
    expect(tab.store.undo()).toBe(true)
    expect(logs()).toHaveLength(2)
    expect(problems()).toEqual(original)
    expect(blocked()).toEqual(refusal)
    expect(tab.store.redo()).toBe(true)
    expect(logs()).toHaveLength(2)
    expect(problems()).toEqual(original)
    expect(logs()[0]!.message).toContain('n41')
    expect(logs()[1]!.message).toContain('n72')
    expect(logs().every((entry) => entry.message.includes('UnknownImported'))).toBe(true)
    expect(tab.store.dispatch({ command: 'node.remove', params: { graphId: 'g0', nodeIds: ['n41'] } }).ok).toBe(true)
    expect(problems()).toEqual([original[1]])
    expect(logs()).toHaveLength(2)
    expect(tab.store.undo()).toBe(true)
    expect(problems()).toHaveLength(2)
    expect(problems()).toEqual(expect.arrayContaining(original))
    expect(logs()).toHaveLength(3)
    expect(logs()[2]!.message).toContain('n41')
    expect(logs()[2]!.message).toContain('UnknownImported')
    expect(tab.store.dispatch({ command: 'node.remove', params: { graphId: 'g0', nodeIds: ['n41', 'n72'] } }).ok).toBe(true)
    expect(problems()).toEqual([])
    addAndDelete()
    expect(problems()).toEqual([])
    expect(logs()).toHaveLength(3)
  })

  it('preserves native document output identities instead of repairing them from a schema', async () => {
    loadNativeSchemas()
    const document = structuredClone(app.tabs.get()[0]!.store.doc)
    const authored = document.graphs[document.root]!.links
    expect((await app.openDocument(document, 'Native document'))).toEqual([])
    const tab = app.activeTab()!
    expect(tab.store.doc.graphs[document.root]!.links).toEqual(authored)
    expect(tab.store.doc).toEqual(document)
    expect(tab.store.revision).toBe(0)
  })

  it('retargets an authored document without modifying it', () => {
    const tab = app.tabs.get()[0]!
    const backend = app.backends.get()[0]!
    backend.registry.set(historicalRegistry(backend.id))
    const document = structuredClone(tab.store.doc)
    const native = app.addBackend('http://native.test', 'native', false, 'dinkster')!
    native.registry.set(buildDinksterRegistry(native.id, nativePayload))
    app.setTabTarget(tab.id, native.id)
    expect(tab.store.doc).toEqual(document)
    expect(tab.store.canUndo).toBe(false)
  })

  it('preserves edits made before schemas arrive and keeps their undo history', () => {
    const tab = app.tabs.get()[0]!
    expect(tab.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'n0', inputId: 'width', value: 128,
    } }).ok).toBe(true)
    const document = structuredClone(tab.store.doc)
    const revision = tab.store.revision
    loadNativeSchemas()
    expect(tab.store.doc).toEqual(document)
    expect(tab.store.revision).toBe(revision)
    expect(tab.store.canUndo).toBe(true)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.n0!.values.width).toBe(64)
  })

  it('retains authored identities when persisted documents reopen with a different registry', async () => {
    const global = globalThis as { localStorage?: Storage }
    const entries = new Map<string, string>()
    global.localStorage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value),
      removeItem: (key: string) => void entries.delete(key), clear: () => entries.clear(),
      key: (index: number) => [...entries.keys()][index] ?? null,
      get length() { return entries.size },
    } as Storage
    try {
      const first = prepareWorkflowApp(new AppState())
      const blank = first.activeTab()!
      await first.openDocument(seedBasic, 'Basic')
      first.closeTab(blank.id)
      const backend = first.backends.get()[0]!
      backend.registry.set(historicalRegistry(backend.id))
      const authored = structuredClone(first.activeTab()!.store.doc)
      first.flushPersistTabs()
      const second = prepareWorkflowApp(new AppState())
      const restoredBackend = second.backends.get()[0]!
      restoredBackend.registry.set(buildDinksterRegistry(restoredBackend.id, nativePayload))
      expect(second.activeTab()!.store.doc).toEqual(authored)
      expect(second.activeTab()!.store.canUndo).toBe(false)
    } finally { delete global.localStorage }
  })
})

describe('unresolved-type reporting', () => {
  it('reports an unreadable declaration only when the workflow uses it, without exposing the parser error', async () => {
    const backend = app.backends.get()[0]!
    const nodes = nativePayload.nodes as Record<string, object>
    const payload = { ...nativePayload, packs: { toolkit: { displayName: 'Drawing tools' } }, nodes: { ...nodes, Broken: {
      schemaVersion: 2, displayName: 'Draw', pack: 'toolkit',
      body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, unknownDeclarationField: true }],
    } } }
    const registry = buildDinksterRegistry(backend.id, payload)
    expect(registry.resolve('Broken')).toBeUndefined()
    expect(registry.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'error', data: expect.objectContaining({ nodeType: 'Broken' }),
    }))
    backend.registry.set(registry)
    await app.openDocument(docJson('EmptyImage'), 'Available')
    expect(app.problems.get().filter((entry) => entry.origin === 'schema')).toEqual([])
    const document = { ...docJson('Broken', 3) as WorkflowDocument, environment: {
      packs: { toolkit: {} }, nodes: { Broken: { pack: 'toolkit', signature: 'saved' } },
    } }
    await app.openDocument(document, 'Unreadable')
    const tab = app.activeTab()!
    const message = 'Dinkster cannot read this node. Update Dinkster to use it. It comes from Drawing tools.'
    const problems = app.problems.get().filter((entry) => entry.owner === tab.id)
    expect(problems).toHaveLength(3)
    expect(problems.map((entry) => entry.refs?.[0]?.nodeId).sort()).toEqual(['n0', 'n1', 'n2'])
    expect(problems.every((entry) => entry.severity === 'error' && entry.code === 'schema.unreadableNode' && entry.message === message)).toBe(true)
    await app.queue(tab, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('n1') }] })
    expect(app.queueRefusal.get()).toBe(tab)
    expect(app.problems.get().filter((entry) => entry.owner === tab.id && entry.severity === 'error' && entry.code === 'schema.unreadableNode')).toHaveLength(3)
    expect(app.problems.get().filter((entry) => entry.owner === tab.id)).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'schema.unreadableNode', message,
      refs: [{ graphId: 'g0', nodeId: 'n1' }],
    }))
    expect(tab.store.doc).toEqual(document)
    expect(app.problems.get().some((entry) => entry.message.includes('unknownDeclarationField') || entry.code === 'schema.parse.threw')).toBe(false)
    backend.registry.set(buildDinksterRegistry(backend.id, { ...nativePayload, nodes: { ...nodes,
      Broken: { schemaVersion: 2, body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] } }] },
    } }))
    expect(app.problems.get().filter((entry) => entry.owner === tab.id && entry.origin === 'schema')).toEqual([])
  })

  it('reports schema arrival without rewriting unresolved documents', async () => {
    expect((await app.openDocument(docJson('NoSuchNode'), 'Missing'))).toEqual([])
    const tab = app.activeTab()!
    const authored = structuredClone(tab.store.doc)
    expect(app.problems.get().some((entry) => entry.code === 'schema.unresolvedType')).toBe(false)
    loadNativeSchemas()
    expect(tab.store.doc).toEqual(authored)
    expect(tab.store.revision).toBe(0)
    expect(tab.store.canUndo).toBe(false)
    expect(app.problems.get()).toContainEqual(expect.objectContaining({ code: 'schema.unresolvedType', message: expect.stringContaining('NoSuchNode') }))
  })

  it('names the missing type and count without claiming the whole workflow cannot run', async () => {
    loadNativeSchemas()
    expect((await app.openDocument(docJson('NoSuchNode', 2), 'Missing'))).toEqual([])
    const found = app.problems.get().find((entry) => entry.code === 'schema.unresolvedType' && entry.message.includes('NoSuchNode'))
    expect(found).toBeDefined()
    expect(found!.severity).toBe('warning')
    expect(found!.message).toContain('NoSuchNode (2)')
    expect(found!.message).toContain(`is not installed on ${app.backends.get()[0]!.label}`)
    expect(found!.message).not.toContain('cannot run')
  })

  it('reports once per open rather than again on later backend ticks', async () => {
    loadNativeSchemas()
    expect((await app.openDocument(docJson('NoSuchNode'), 'Missing'))).toEqual([])
    const count = () => app.problems.get().filter((entry) => entry.code === 'schema.unresolvedType' && entry.message.includes('NoSuchNode')).length
    expect(count()).toBe(1)
    app.backendsTick.update((value) => value + 1)
    expect(count()).toBe(1)
  })

  it('recognizes only the exact registered identity, including prefixes', async () => {
    loadNativeSchemas()
    const before = app.problems.get().filter((entry) => entry.code === 'schema.unresolvedType')
    expect((await app.openDocument(docJson('EmptyImage'), 'Registered'))).toEqual([])
    expect(app.problems.get().filter((entry) => entry.code === 'schema.unresolvedType')).toEqual(before)
    expect((await app.openDocument(docJson('comfy.EmptyImage'), 'Different identity'))).toEqual([])
    expect(app.problems.get()).toContainEqual(expect.objectContaining({ code: 'schema.unresolvedType', message: expect.stringContaining('comfy.EmptyImage') }))
  })
})

describe('opening a wire from a member that is gone', () => {
  it('removes what reads a member the node does not have, in one undoable step, and lists it', async () => {
    const weights: NodeSchema = { type: 'Weights', displayName: 'Weights', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'group', id: 'weights', keys: { kind: 'numbered', prefix: 'weight', start: 0, pad: 0 }, grows: 'link',
        minMembers: 0, maxMembers: 4, value: { kind: 'input', id: 'weight', type: { kind: 'concrete', name: 'FLOAT' }, optional: true,
          widget: { widgetType: 'FLOAT', options: {}, default: 0.5 } } }] }
    // A count of 1: the second member is past it.
    const counted: NodeSchema = { ...weights, type: 'Counted', displayName: 'Counted', body: [
      { kind: 'input', id: 'count', type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {}, default: 1 } },
      { ...weights.body[0]!, grows: { count: 'count' } } as NodeSchema['body'][number]] }
    const sink: NodeSchema = { type: 'Sink', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'factor', type: { kind: 'concrete', name: 'FLOAT' }, optional: true }] }
    const own = createWorkflowApp([weights, counted, sink])
    const before = own.activeTab()!.store.doc
    const graph = before.graphs[before.root]!
    const tap = (id: string, member: string, to: string, from = '1') => ({ id, from: { node: asNodeId(from), tap: `weights.${member}` },
      to: { node: asNodeId(to), port: 'factor' } })
    const incoming = { ...before, graphs: { [before.root]: { ...graph, nextOrdinal: 20,
      nodes: {
        1: { id: asNodeId('1'), type: 'Weights', values: {}, dynamic: { weights: { members: ['weight0'], seq: 2 } } },
        2: { id: asNodeId('2'), type: 'Sink', values: {} },
        3: { id: asNodeId('3'), type: 'Sink', values: {} },
        6: { id: asNodeId('6'), type: 'Counted', values: { count: 1 } },
        7: { id: asNodeId('7'), type: 'Sink', values: {} },
        // A node whose type is not installed loses nothing.
        8: { id: asNodeId('8'), type: 'NotInstalled', values: {}, dynamic: { weights: { members: ['weight0'], seq: 2 } } },
        9: { id: asNodeId('9'), type: 'Sink', values: {} },
      },
      links: { 4: tap('4', 'weight0', '2'), 5: tap('5', 'weight1', '3'), 10: tap('10', 'weight1', '7', '6'), 11: tap('11', 'weight1', '9', '8') },
      boundary: { body: [{ kind: 'output', id: 'second', binds: { kind: 'widgetTap', node: asNodeId('1'), tap: 'weights.weight1' } }] },
    } } } as unknown as WorkflowDocument
    expect(await own.openDocument(incoming, 'Gone member')).toEqual([])
    const tab = own.activeTab()!
    await vi.waitFor(() => expect(own.problems.get()).toContainEqual(expect.objectContaining({
      code: 'upgrade.removedDynamicParts', message: expect.stringContaining("the wire from 'weights.weight1' is removed") })))
    expect(Object.keys(tab.store.doc.graphs[before.root]!.links).sort()).toEqual(['11', '4'])
    expect(boundaryItems(tab.store.doc.graphs[before.root]!.boundary, 'outputs')).toEqual([])
    expect(own.problems.get().filter((entry) => entry.code === 'upgrade.removedDynamicParts').map((entry) => entry.message.split(':')[0]).sort())
      .toEqual(['Counted', 'Weights'])
    expect(tab.store.undo()).toBe(true)
    expect(Object.keys(tab.store.doc.graphs[before.root]!.links).sort()).toEqual(['10', '11', '4', '5'])
    expect(boundaryItems(tab.store.doc.graphs[before.root]!.boundary, 'outputs').map((item) => item.id)).toEqual(['second'])
    own.dispose()
  })
})

it('waits for pending background wire commits before compiling a run', async () => {
  loadNativeSchemas()
  const backend = app.backends.get()[0]!
  const submitted: Array<Record<string, { inputs: Record<string, unknown> }>> = []
  ;(backend.connection as unknown as { submit: unknown }).submit = vi.fn(async (artifact: { prompt: Record<string, { inputs: Record<string, unknown> }> }) => {
    submitted.push(artifact.prompt)
    return { ok: true, promptId: 'run-1', number: 1 }
  })
  await app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'queue-pending-wire', root: 'root',
    graphs: {
      root: {
        id: 'root', name: 'Root', nextOrdinal: 5, links: {}, nets: {}, reroutes: {},
        nodes: {
          source: { id: 'source', type: 'EmptyImage', values: { width: 512, height: 512, batch_size: 1, color: 0 } },
          wrap: { id: 'wrap', type: '#body', values: {} },
          preview: { id: 'preview', type: 'PreviewImage', values: {} },
        },
      },
      body: {
        id: 'body', name: 'Body', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
        nodes: { inner: { id: 'inner', type: 'EmptyImage', values: { width: 256, height: 256, batch_size: 1, color: 0 } } },
        boundary: { body: [{ kind: 'output', id: 'out', binds: { kind: 'port', node: 'inner', port: 'image' } }] },
      },
    },
    view: { graphs: { root: { nodes: {
      source: { position: { x: 0, y: 0 } }, wrap: { position: { x: 250, y: 0 } }, preview: { position: { x: 550, y: 0 } },
    } }, body: { nodes: { inner: { position: { x: 0, y: 0 } } } } } },
  }, 'Pending wire before run')
  const tab = app.activeTab()!
  const prepare = tab.store.prepareDispatchAsync!.bind(tab.store)
  let release!: () => void
  let began!: () => void
  const blocked = new Promise<void>((resolve) => { release = resolve })
  const started = new Promise<void>((resolve) => { began = resolve })
  vi.spyOn(tab.store as { prepareDispatchAsync: typeof prepare }, 'prepareDispatchAsync').mockImplementation((invocation, evaluate) =>
    prepare(invocation, async (...args) => {
      if (invocation.historyGroup?.continuation === true) {
        began()
        await blocked
      }
      return evaluate(...args)
    }))

  const connect = app.dispatchEditInBackground(tab, {
    command: 'link.connect',
    params: { graphId: 'root', from: { node: 'wrap', port: 'out' }, to: { node: 'preview', port: 'images' } },
  })
  await started
  expect((await connect).ok).toBe(true)
  const queued = app.queue(tab)
  expect(submitted).toHaveLength(0)
  release()
  await queued

  expect(app.problems.get().filter((entry) => entry.code === 'compile.input.missing')).toEqual([])
  expect(submitted).toHaveLength(1)
  expect(submitted[0]!['preview']?.inputs['images']).toEqual(['wrap.inner', 0])
})
