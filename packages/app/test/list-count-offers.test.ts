import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import {
  asConnectionId, asGraphDefId, asLineageId, asLinkId, asNodeId, asPortId, asPromptId, boundaryOf, compile, coreCommandRegistry,
  createLocalSession, documentResolver, loadDocument, occurrenceDynamicView, parseDinksterSchema, semanticHashOf,
  type NodeSchema, type OccurrenceSolveOptions, type WorkflowDocument,
} from '@dinkster/core'
import { listCountOffers, listCountStates, useListCountEstimate } from '../src/list-count-offers.js'
import { FileFacts } from '../src/file-facts.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('uses or answers estimates independently per occurrence, survives reload and undoes the whole choice', async () => {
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
          expect((await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
            graphId: 'root', nodeId: 'left', inputId: 'chosen', value: 7,
          } })).ok).toBe(true)
          expect(read(tab.store.doc)).toHaveLength(1)
          expect(tab.store.undo()).toBe(true)
          expect(tab.store.undo()).toBe(true)
        }
        expect((await app.dispatchEditTo(tab, { command: nested ? 'occurrence.setListCount' : 'node.setValue', params: {
          graphId: 'body', nodeId: 'unpack', inputId: 'count', value: 2, ...(nested ? { instancePath: path } : {}),
        } })).ok).toBe(true)
        const reloaded = loadDocument(JSON.parse(JSON.stringify(tab.store.doc))).document!
        expect(read(reloaded)).toEqual([])
        expect(read(reloaded, path, 86)[0]?.count).toBe(86)
        if (nested) expect(read(reloaded, ['right'])).toHaveLength(1)
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(initial)
        const graphId = nested ? 'root' : 'body'
        const nodeId = nested ? 'left' : 'unpack'
        const inputId = nested ? 'chosen' : 'count'
        expect((await app.dispatchEditTo(tab, policy === 'ask'
          ? { command: 'node.setValues', params: { graphId, nodeId, values: { [inputId]: 2 } } }
          : { command: 'batch', params: { invocations: [
            { command: 'node.setValue', params: { graphId, nodeId, inputId, value: 2 } },
            { command: 'node.setValue', params: { graphId: 'body', nodeId: 'source', inputId: 'steps', value: 900 } },
          ] } })).ok).toBe(true)
        expect(read(tab.store.doc)).toEqual([])
        if (policy === 'apply') expect(tab.store.doc.graphs.body!.nodes.source!.values['steps']).toBe(10)
        if (nested) expect(read(tab.store.doc, ['right'])).toHaveLength(1)
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(initial)
        expect((await app.dispatchEditTo(tab, { command: 'batch', params: { invocations: [
          { command: nested ? 'occurrence.setListCount' : 'node.setValue', params: {
            graphId: 'body', nodeId: 'unpack', inputId: 'count', value: 2, ...(nested ? { instancePath: path } : {}),
          } },
          { command: 'node.remove', params: { graphId: nested ? 'root' : 'body', nodeIds: [nested ? 'left' : 'unpack'] } },
        ] } })).ok).toBe(true)
        expect(tab.store.doc.graphs[nested ? 'root' : 'body']!.nodes[nested ? 'left' : 'unpack']).toBeUndefined()
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(initial)
      } finally { app.dispose() }
    }
  }
})
