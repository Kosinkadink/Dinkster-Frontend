import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import {
  asConnectionId, asGraphDefId, asLineageId, asLinkId, asNodeId, asPortId, asPromptId, boundaryOf, compile, coreCommandRegistry, countWork,
  createLocalSession, documentResolver, loadDocument, occurrenceDynamicView, parseDinksterSchema, semanticHashOf,
  type NodeSchema, type OccurrenceSolveOptions, type WorkflowDocument,
} from '@dinkster/core'
import { listCountOffers, listCountStates, useListCountEstimate } from '../src/list-count-offers.js'
import { FileFacts } from '../src/file-facts.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { buildScene, defaultTokens } from '@dinkster/canvas'
import { measureNumbers } from '../../canvas/test/number-row.js'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each(['dispatchEditTo', 'dispatchEditInBackground'] as const)('applies only enrolled known-list endpoint fixes with the initiating edit and one undo through %s', async (dispatch) => {
  vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
  for (const policy of ['ask', 'apply']) for (const numeric of ['ask', 'apply']) {
    for (const count of [4, 0, undefined]) for (const index of [7, -5, 3, -4, -1]) {
      const source = parseDinksterSchema('source', { body: [
        { kind: 'input', id: 'count', type: { kind: 'concrete', types: ['INT'] }, default: count ?? 0,
          widget: { type: 'NUMBER', min: 0 } },
        { kind: 'output', id: 'items', type: { kind: 'list', element: { kind: 'concrete', types: ['INT'] } },
          ...(count === undefined ? {} : { listCount: { formula: 'count' } }) },
      ] }).schema!
      const decoded = parseDinksterSchema('selector', { body: [
        { kind: 'input', id: 'items', type: { kind: 'list', element: { kind: 'concrete', types: ['INT'] } } },
        { kind: 'input', id: 'index', type: { kind: 'concrete', types: ['INT'] }, default: 1,
          widget: { type: 'NUMBER', min: -1000 } },
      ], validate: [
        { check: { formula: 'list_count(items) == 0 or index < list_count(items)' }, message: 'Past end',
          fix: [{ step: 'set', field: 'index', value: { formula: 'list_count(items) - 1' } }],
          fixLabel: 'Use the last item', automaticFix: 'itemOutsideList' },
        { check: { formula: 'list_count(items) == 0 or index >= -list_count(items)' }, message: 'Before start',
          fix: [{ step: 'set', field: 'index', value: { value: 0 } }],
          fixLabel: 'Use the first item', automaticFix: 'itemOutsideList' },
      ] })
      if (decoded.schema === undefined) throw new Error(JSON.stringify(decoded.diagnostics))
      const selector = decoded.schema
      const manual: NodeSchema = { ...selector, type: 'manual', validate: selector.validate!.map(({ automaticFix: _, ...rule }) => rule) }
      const app = createWorkflowApp([source, selector, manual])
      try {
        app.settings.set('automaticFixes.itemOutsideList', policy)
        app.settings.set('automaticFixes.numberOutsideLimits', numeric)
        const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'item-policy', root: 'g',
          graphs: { g: { id: 'g', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
            source: { id: 'source', type: 'source', values: {} },
            select: { id: 'select', type: 'selector', values: { index: 1 } },
            manual: { id: 'manual', type: 'manual', values: { index: 1 } },
            control: { id: 'control', type: 'manual', values: { index: 203 } },
          }, links: Object.fromEntries(['select', 'manual'].map(node => [`feed-${node}`, { id: `feed-${node}`,
            from: { node: 'source', port: 'items' }, to: { node, port: 'items' } }])) } }, view: { graphs: {} },
        })
        if (loaded.document === undefined) throw new Error(JSON.stringify(loaded.diagnostics))
        expect(await app.openDocument(loaded.document, 'Item correction policy')).toEqual([])
        const tab = app.activeTab()!
        const before = tab.store.doc
        const outcome = await app[dispatch](tab, { command: 'batch', params: { invocations: ['select', 'manual'].map(nodeId => ({
          command: 'node.setValue', params: { graphId: 'g', nodeId, inputId: 'index', value: index },
        })) } })
        expect(outcome.ok, JSON.stringify({ policy, numeric, count, index, outcome })).toBe(true)
        await app.settleWorkflow(tab)
        const expected = policy === 'apply' && count === 4 && index === 7 ? 3
          : policy === 'apply' && count === 4 && index === -5 ? 0 : index
        expect(tab.store.doc.graphs.g!.nodes.select!.values.index).toBe(expected)
        expect(tab.store.doc.graphs.g!.nodes.manual!.values.index).toBe(index)
        expect(tab.store.doc.graphs.g!.nodes.control!.values.index).toBe(203)
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(before)
        expect(tab.store.canUndo).toBe(false)
        expect(tab.store.redo()).toBe(true)
        expect(tab.store.doc.graphs.g!.nodes.select!.values.index).toBe(expected)
        if (policy === 'apply' && count === 4 && index === 7) {
          expect(tab.store.dispatch({ command: 'node.setValue', params: {
            graphId: 'g', nodeId: 'select', inputId: 'index', value: 7,
          } }).ok).toBe(true)
          const invalid = tab.store.doc
          expect((await app[dispatch](tab, { command: 'node.setValue', params: {
            graphId: 'g', nodeId: 'manual', inputId: 'index', value: 8,
          } })).ok).toBe(true)
          await app.settleWorkflow(tab)
          expect(tab.store.doc.graphs.g!.nodes.select!.values.index).toBe(7)
          expect(tab.store.undo()).toBe(true)
          expect(tab.store.doc).toEqual(invalid)
          expect((await app[dispatch](tab, { command: 'node.setValue', params: {
            graphId: 'g', nodeId: 'select', inputId: 'index', value: 8,
          } })).ok).toBe(true)
          await app.settleWorkflow(tab)
          expect(tab.store.doc.graphs.g!.nodes.select!.values.index).toBe(3)
          expect(tab.store.undo()).toBe(true)
          expect(tab.store.doc).toEqual(invalid)
        }
        if (count === 4 && (index === 7 || index === -5)) {
          expect(tab.store.dispatch({ command: 'node.setValue', params: {
            graphId: 'g', nodeId: 'select', inputId: 'index', value: index,
          } }).ok).toBe(true)
          const invalid = tab.store.doc
          expect((await app[dispatch](tab, { command: 'node.setValue', params: {
            graphId: 'g', nodeId: 'source', inputId: 'count', value: 3,
          } })).ok).toBe(true)
          await app.settleWorkflow(tab)
          const shrunk = tab.store.doc
          expect(shrunk.graphs.g!.nodes.select!.values.index).toBe(policy === 'apply' ? index === 7 ? 2 : 0 : index)
          expect(shrunk.graphs.g!.nodes.manual!.values.index).toBe(index)
          expect(shrunk.graphs.g!.nodes.control!.values.index).toBe(203)
          expect(tab.store.undo()).toBe(true)
          expect(tab.store.doc).toEqual(invalid)
          expect(tab.store.redo()).toBe(true)
          expect(tab.store.doc).toEqual(shrunk)
        }
      } finally { app.dispose() }
    }
  }
})

it('keeps a pruned last-run count dimmed without reusing it after execution-relevant changes', async () => {
  vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
  const wire = JSON.parse(readFileSync(new URL('../../core/test/fixtures/flow_schemas.json', import.meta.url), 'utf8'))
  const parsed = parseDinksterSchema('dinkster.utilities.unpack', wire['dinkster.utilities.unpack']).schema!
  const unpack: NodeSchema = { ...parsed, body: parsed.body.map(row => row.kind === 'input' && row.id === 'count'
    ? { ...row, listCountOf: 'list' } : row) }
  const source: NodeSchema = { ...parsed, type: 'source', body: [
    { kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: {}, default: 1 } },
    { kind: 'output', id: 'out', type: { kind: 'list', element: { kind: 'concrete', name: 'INT' } } },
  ] }
  const sink = { ...parseDinksterSchema('dinkster.utilities.has_value', wire['dinkster.utilities.has_value']).schema!, isOutputNode: true }
  const resolve = (type: string) => [source, unpack, sink].find(schema => schema.type === type)
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'pruned-count', root: 'body',
    graphs: { body: { id: 'body', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
      source: { id: 'source', type: source.type, values: { seed: 1 } },
      unpack: { id: 'unpack', type: unpack.type, values: { count: 3 } },
      sink: { id: 'sink', type: sink.type, values: {} },
    }, links: {
      feed: { id: 'feed', from: { node: 'source', port: 'out' }, to: { node: 'unpack', port: 'list' } },
      tail: { id: 'tail', from: { node: 'unpack', port: 'items.2' }, to: { node: 'sink', port: 'value' } },
    } } }, view: { graphs: {} },
  }).document!
  const app = createWorkflowApp([source, unpack, sink])
  try {
    await app.openDocument(document, 'Pruned count')
    const tab = app.activeTab()!
    const input = app.compilePreviews.compileInputForTab(tab, { kind: 'full' })!
    const ran = compile({ ...input, listCountEstimateOf: () => ({ kind: 'estimate', count: 1, sources: ['last-run'] }) })
    if (!ran.ok) throw new Error(JSON.stringify(ran.diagnostics))
    expect(ran.artifact.provenance.fromSource.source).toBeUndefined()
    expect(ran.artifact.listCountChoices).toEqual({ unpack: { count: 1 } })
    const ref = { connection: input.connection, prompt: asPromptId('pruned-count') }
    app.registerRun(tab, ref, ran.artifact, 1)
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    const current = app.compilePreviews.compileInputForTab(tab, { kind: 'full' })!
    // Several readers ask after one edit; the compile behind the last run's counts runs once per document.
    expect(countWork(() => app.compilePreviews.compileInputForTab(tab, { kind: 'full' })).counts.interfaceRequests).toBe(0)
    const scene = buildScene({ document: tab.store.doc, graphId: 'body', resolve, tokens: defaultTokens,
      measure: text => text.length * 7, widgetMeasure: measureNumbers(),
      listCountFallback: current.listCountFallback })
    expect(scene.links.find(link => link.id === 'tail')).toMatchObject({ dimmed: true, maybeAbsent: true })
    expect(tab.store.doc.graphs.body!.nodes.unpack!.values.count).toBe(3)
    const next = compile(current)
    if (!next.ok) throw new Error(JSON.stringify(next.diagnostics))
    expect(next.artifact.listCountChoices).toEqual({ unpack: { count: 1 } })
    const fresh = compile({ ...current, listCountEstimateOf: () => ({ kind: 'estimate', count: 2, sources: ['last-run'] }) })
    if (!fresh.ok) throw new Error(JSON.stringify(fresh.diagnostics))
    expect(fresh.artifact.listCountChoices).toEqual({ unpack: { count: 2 } })
    const original = tab.store.doc
    for (const invocation of [
      { command: 'node.setValue', params: { graphId: 'body', nodeId: 'source', inputId: 'seed', value: 9 } },
      { command: 'link.disconnect', params: { graphId: 'body', linkId: 'feed' } },
    ]) {
      expect(tab.store.dispatch(invocation).ok).toBe(true)
      expect(app.compilePreviews.compileInputForTab(tab, { kind: 'full' })!.listCountFallback).toBeUndefined()
      expect(tab.store.undo()).toBe(true)
      expect(tab.store.doc).toEqual(original)
    }
    const backend = app.backendForTab(tab)
    backend.registry.set({ ...backend.registry.get()!, hash: 'different-schema' })
    expect(app.compilePreviews.compileInputForTab(tab, { kind: 'full' })!.listCountFallback).toBeUndefined()
  } finally { app.dispose() }
})

it.each(['dispatchEditTo', 'dispatchEditInBackground'] as const)('uses or answers estimates independently per occurrence, survives reload and undoes the whole choice through %s', async (dispatch) => {
  vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
  const wire = JSON.parse(readFileSync(new URL('../../core/test/fixtures/flow_schemas.json', import.meta.url), 'utf8'))
  const parsed = parseDinksterSchema('dinkster.utilities.unpack', wire['dinkster.utilities.unpack']).schema!
  const unpack: NodeSchema = { ...parsed, body: parsed.body.map(row => row.kind === 'input' && row.id === 'count'
    ? { ...row, listCountOf: 'list' } : row) }
  const source: NodeSchema = { ...parsed, type: 'source', body: [
    { kind: 'input', id: 'video', type: { kind: 'concrete', name: 'ASSET' }, optional: false },
    { kind: 'input', id: 'steps', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: { min: 0, max: 10 }, default: 1 } },
    { kind: 'output', id: 'out', type: { kind: 'list', element: { kind: 'concrete', name: 'INT' } },
      listCount: { formula: 'frames(video)' } },
  ] }
  const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'clip.mp4', size: 12, mediaType: 'video/mp4', virtualPath: '' }
  const schemas = (type: string) => type === unpack.type ? unpack : type === source.type ? source : undefined
  for (const nested of [false, true]) {
    const body = { id: asGraphDefId('body'), name: 'Body', nextOrdinal: 1, nets: {}, reroutes: {},
      nodes: {
        source: { id: asNodeId('source'), type: source.type, values: { video: asset } },
        unpack: { id: asNodeId('unpack'), type: unpack.type, values: { count: 3 } },
      }, links: { feed: { id: asLinkId('feed'), from: { node: asNodeId('source'), port: asPortId('out') },
        to: { node: asNodeId('unpack'), port: asPortId('list') } } }, boundary: boundaryOf([], []) }
    const document: WorkflowDocument = { format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('offers'),
      root: asGraphDefId(nested ? 'root' : 'body'), graphs: { body, ...(nested ? { root: {
        id: asGraphDefId('root'), name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
          left: { id: asNodeId('left'), type: '#body', values: {} },
          right: { id: asNodeId('right'), type: '#body', values: {} },
        },
      } } : {}) }, view: { graphs: {} } }
    const path = nested ? ['left'] : []
    let complete!: (value: unknown) => void
    let metadata: unknown = new Promise(resolve => { complete = resolve })
    const provider = new FileFacts(async () => metadata)
    provider.reset(true)
    const states = (doc = document) => listCountStates(doc, documentResolver(doc, schemas), 'body', path, {
      fileFacts: provider.read, isReadingFile: digest => provider.isReading(digest),
    })
    const pending = provider.ensure(asset.digest)
    expect(states()).toEqual([{ nodeId: 'unpack', inputId: 'count', state: 'reading', files: [asset.digest] }])
    const changed = { ...document, graphs: { ...document.graphs, body: { ...body, nodes: { ...body.nodes,
      source: { ...body.nodes.source, values: { video: { ...asset, digest: `blake3:${'b'.repeat(64)}` } } },
    } } } }
    expect(states(changed)).toEqual([{ nodeId: 'unpack', inputId: 'count', state: 'unavailable', files: [`blake3:${'b'.repeat(64)}`] }])
    complete({ digest: asset.digest, metadata: { facts: {} } })
    await pending
    expect(provider.reason(asset.digest)).toBeUndefined()
    expect(states()).toEqual([{ nodeId: 'unpack', inputId: 'count', state: 'unavailable', files: [asset.digest] }])
    metadata = { digest: asset.digest, metadata: { facts: { frames: 85 } } }
    const retried = provider.retry(asset.digest)
    expect(states()[0]).toMatchObject({ state: 'reading' })
    await retried
    expect(states()).toEqual([{ nodeId: 'unpack', inputId: 'count', count: 85, sources: ['asset'] }])
    provider.reset(false)
    for (const fromFile of [false, true]) {
      const session = createLocalSession(document, coreCommandRegistry([], schemas), { schemaResolverFor: doc => documentResolver(doc, schemas) })
      const read = (doc: WorkflowDocument, count: number | undefined, at = path) => {
        const options: OccurrenceSolveOptions = fromFile
          ? { fileFacts: digest => digest === asset.digest && count !== undefined ? { frames: count } : undefined }
          : { estimateOf: () => count === undefined ? undefined : { kind: 'estimate', count, sources: ['last-run'] } }
        return listCountOffers(doc, documentResolver(doc, schemas), 'body', at, options)
      }
      const initial = session.doc
      const overLimit = useListCountEstimate('body', path, read(session.doc, 900)[0]!)
      if (overLimit !== undefined) session.dispatch(overLimit)
      expect(overLimit).toBeUndefined()
      expect(session.doc).toEqual(initial)
      expect(read(session.doc, 900)).toHaveLength(1)
      expect(session.dispatch(useListCountEstimate('body', path, read(session.doc, 512)[0]!)!).ok).toBe(true)
      const atLimit = occurrenceDynamicView(session.doc, schemas, path.map(asNodeId), session.doc.root).values
      expect(atLimit.get('unpack')?.['count'] ?? session.doc.graphs.body!.nodes.unpack!.values['count']).toBe(512)
      expect(read(session.doc, 512)).toEqual([])
      expect(session.undo()).toBe(true)
      expect(session.doc).toEqual(initial)
      const beforeOffer = session.doc
      const offer = read(session.doc, 85)[0]!
      expect(offer).toEqual({ nodeId: 'unpack', inputId: 'count', count: 85, sources: [fromFile ? 'asset' : 'last-run'] })
      expect(session.doc).toBe(beforeOffer)
      expect(session.dispatch(useListCountEstimate('body', path, offer)!).ok).toBe(true)
      const values = occurrenceDynamicView(session.doc, schemas, path.map(asNodeId), session.doc.root).values
      expect(values.get('unpack')?.['count'] ?? session.doc.graphs.body!.nodes.unpack!.values['count']).toBe(85)
      expect(read(session.doc, 85)).toEqual([])
      if (nested) expect(read(session.doc, 85, ['right'])).toHaveLength(1)
      expect(session.undo()).toBe(true)
      expect(session.doc).toEqual(document)
      const hash = semanticHashOf(session.doc)
      expect(session.dispatch({ command: 'view.answerListCountEstimate', params: {
        graphId: 'body', nodeId: 'unpack', instancePath: path, inputId: 'count', count: 85,
      } }).ok).toBe(true)
      expect(semanticHashOf(session.doc)).toBe(hash)
      const reloaded = loadDocument(JSON.parse(JSON.stringify(session.doc)))
      expect(reloaded.diagnostics.filter(diagnostic => diagnostic.severity === 'error')).toEqual([])
      const saved = reloaded.document!
      expect(read(saved, 85)).toEqual([])
      expect(read(saved, 86)[0]?.count).toBe(86)
      expect(read(saved, 900)[0]).toMatchObject({ count: 900, limit: 512 })
      for (const count of [3, 1, 0, undefined]) expect(read(saved, count)).toEqual([])
      expect(saved.graphs.body!.nodes.unpack!.values['count']).toBe(3)
      if (nested) expect(read(saved, 85, ['right'])).toHaveLength(1)
      const before = session.doc
      expect(session.dispatch({ command: 'view.answerListCountEstimate', params: {
        graphId: 'body', nodeId: 'unpack', instancePath: ['missing'], inputId: 'count', count: 86,
      } }).ok).toBe(false)
      expect(session.doc).toBe(before)
      expect(session.undo()).toBe(true)
      expect(read(session.doc, 85)).toHaveLength(1)
    }
    if (!nested) {
      const controlled: NodeSchema = { ...unpack, isOutputNode: true, body: unpack.body.map(row =>
        row.kind === 'input' && row.id === 'count' && row.widget
          ? { ...row, widget: { ...row.widget, controller: 'after_generate' } } : row) }
      const app = createWorkflowApp([controlled, source])
      try {
        await app.openDocument({ ...document, graphs: { body: { ...body, nodes: { ...body.nodes,
          unpack: { ...body.nodes.unpack, controllers: { count: 'increment' } },
        } } } }, 'Automatic count advancement')
        const tab = app.activeTab()!
        vi.spyOn(app.backendForTab(tab).fileFacts, 'read').mockReturnValue({ frames: 85 })
        const result = compile({ document: tab.store.doc, revision: 0, resolve: type => type === unpack.type ? controlled : schemas(type),
          scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'count-controller' })
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
        const ref = { connection: asConnectionId('local'), prompt: asPromptId('count-controller') }
        app.registerRun(tab, ref, result.artifact, 1)
        app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
        await expect.poll(() => tab.store.doc.graphs.body!.nodes.unpack!.values.count).toBe(4)
        const reloaded = loadDocument(JSON.parse(JSON.stringify(tab.store.doc))).document!
        expect(listCountOffers(reloaded, documentResolver(reloaded, schemas), 'body', [], {
          fileFacts: () => ({ frames: 85 }),
        })).toHaveLength(1)
      } finally { app.dispose() }
    }
    for (const policy of ['ask', 'apply']) {
      const app = createWorkflowApp([unpack, source])
      try {
        const promoted: WorkflowDocument = nested ? { ...document, graphs: { ...document.graphs,
          body: { ...body, boundary: boundaryOf([{ id: asPortId('chosen'), promoted: true,
            binds: { kind: 'port', node: asNodeId('unpack'), port: asPortId('count') } }], []) },
        } } : document
        await app.openDocument(promoted, 'Count choices')
        app.settings.set('automaticFixes.numberOutsideLimits', policy)
        const tab = app.activeTab()!
        vi.spyOn(app.backendForTab(tab).fileFacts, 'read').mockReturnValue({ frames: 85 })
        const read = (doc: WorkflowDocument, at = path, frames = 85) => listCountOffers(doc,
          documentResolver(doc, schemas), 'body', at, { fileFacts: () => ({ frames }) })
        const initial = tab.store.doc
        if (nested) {
          expect(tab.store.dispatch({ command: 'occurrence.setListCount', params: {
            graphId: 'body', nodeId: 'unpack', instancePath: path, inputId: 'count', value: 0,
          } }).ok).toBe(true)
          expect((await app[dispatch](tab, { command: 'node.setValue', params: {
            graphId: 'root', nodeId: 'left', inputId: 'chosen', value: 7,
          } })).ok).toBe(true)
          await app.settleWorkflow(tab)
          expect(read(tab.store.doc)).toHaveLength(1)
          expect(tab.store.undo()).toBe(true)
          expect(tab.store.undo()).toBe(true)
        }
        expect((await app[dispatch](tab, { command: nested ? 'occurrence.setListCount' : 'node.setValue', params: {
          graphId: 'body', nodeId: 'unpack', inputId: 'count', value: 2, ...(nested ? { instancePath: path } : {}),
        } })).ok).toBe(true)
        await app.settleWorkflow(tab)
        const reloaded = loadDocument(JSON.parse(JSON.stringify(tab.store.doc))).document!
        expect(read(reloaded)).toEqual([])
        expect(read(reloaded, path, 86)[0]?.count).toBe(86)
        if (nested) expect(read(reloaded, ['right'])).toHaveLength(1)
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(initial)
        const graphId = nested ? 'root' : 'body'
        const nodeId = nested ? 'left' : 'unpack'
        const inputId = nested ? 'chosen' : 'count'
        expect((await app[dispatch](tab, policy === 'ask'
          ? { command: 'node.setValues', params: { graphId, nodeId, values: { [inputId]: 2 } } }
          : { command: 'batch', params: { invocations: [
            { command: 'node.setValue', params: { graphId, nodeId, inputId, value: 2 } },
            { command: 'node.setValue', params: { graphId: 'body', nodeId: 'source', inputId: 'steps', value: 900 } },
          ] } })).ok).toBe(true)
        await app.settleWorkflow(tab)
        expect(read(tab.store.doc)).toEqual([])
        if (policy === 'apply') expect(tab.store.doc.graphs.body!.nodes.source!.values['steps']).toBe(10)
        if (nested) expect(read(tab.store.doc, ['right'])).toHaveLength(1)
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(initial)
        expect((await app[dispatch](tab, { command: 'batch', params: { invocations: [
          { command: nested ? 'occurrence.setListCount' : 'node.setValue', params: {
            graphId: 'body', nodeId: 'unpack', inputId: 'count', value: 2, ...(nested ? { instancePath: path } : {}),
          } },
          { command: 'node.remove', params: { graphId: nested ? 'root' : 'body', nodeIds: [nested ? 'left' : 'unpack'] } },
        ] } })).ok).toBe(true)
        await app.settleWorkflow(tab)
        expect(tab.store.doc.graphs[nested ? 'root' : 'body']!.nodes[nested ? 'left' : 'unpack']).toBeUndefined()
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(initial)
      } finally { app.dispose() }
    }
  }
})
