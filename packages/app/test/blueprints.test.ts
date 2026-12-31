/**
 * BlueprintBodyCache unit tests: fetch-once-per-digest with shared
 * in-flight promises, validate-once via loadDocument, and retry after failure.
 *
 * insertBlueprintIntoTab unit tests: invocation-time
 * ownership held across the body fetch - stale owners refuse without
 * touching payload, dispatch, or resolver; a live owner commits one batch
 * against the captured graph.
 */
import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { DinksterConnection } from '@dinkster/client'
import { asConnectionId, asNodeId, asPortId, boundaryOf } from '@dinkster/core'
import { blueprintSignature, packSource, placeBlueprint, savedSource, workflowEntries, workflowPlacement } from '../src/blueprint-search.js'
import {
  asLineageId,
  blueprintFromSubgraph,
  coreCommandRegistry,
  createLocalSession,
  DocumentStore,
  loadDocument,
  type CommandInvocation,
  type WorkflowDocument,
} from '@dinkster/core'
import {
  BlueprintBodyCache,
  blueprintFailureDiagnostic,
  insertBlueprintIntoTab,
  listSavedBlueprints,
  type BlueprintInsertOutcome,
} from '../src/blueprints.js'

const validBody = {
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'lin-bp',
  root: 'g0',
  graphs: {
    g0: {
      id: 'g0',
      name: 'Blueprint',
      nodes: { n0: { id: 'n0', type: 'EmptyImage', values: {} } },
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 1,
      boundary: boundaryOf([], []),
    },
  },
  view: { graphs: { g0: { nodes: { n0: { position: { x: 0, y: 0 } } } } } },
}

const DIGEST = 'sha256:' + createHash('sha256').update(JSON.stringify(validBody)).digest('hex')
const jsonResponse = (body: unknown): Response =>
  ({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) }) as unknown as Response
const textResponse = (text: string): Response =>
  ({ ok: true, status: 200, text: () => Promise.resolve(text) }) as unknown as Response
const notFound = (): Response => ({ ok: false, status: 404 }) as unknown as Response

describe('saved blueprint search', () => {
  it('finds older saved blueprints beyond the first project-bound library page', async () => {
    const records = ['recent', 'older'].map((id, index) => ({
      id, scope: 'local', name: `${id} tools`, digest: DIGEST,
      mediaType: 'application/x-dinkster-workflow+json', labels: ['blueprint'],
      created: 1, modified: 10 - index, revision: 1,
    }))
    const connection = new DinksterConnection({
      id: asConnectionId('saved-blueprints'), baseUrl: 'http://library', clientId: 'test',
      fetchFn: async (input) => {
        const url = new URL(String(input))
        if (url.pathname === '/api/library' && url.searchParams.get('project') === 'studio' &&
          url.searchParams.get('scope') === 'local' && url.searchParams.get('label') === 'blueprint') {
          return Response.json(url.searchParams.get('cursor') === 'older-page'
            ? { records: [records[1]] }
            : { records: [records[0]], cursor: 'older-page' })
        }
        if (url.pathname.startsWith('/api/assets/')) return jsonResponse(validBody)
        return notFound()
      },
    })
    const saved = await listSavedBlueprints(connection, new BlueprintBodyCache(), 'local', 'blueprint', 'studio')
    expect(saved.map(({ record }) => record.name)).toEqual(['recent tools', 'older tools'])
    expect(saved[1]?.document?.graphs['g0']?.nodes['n0']?.type).toBe('EmptyImage')
  })
})

describe('BlueprintBodyCache', () => {

  it('loads the exact blueprint bytes named by a persisted card and refuses changed bytes at the same URL', async () => {
    const text = JSON.stringify(validBody, null, 2)
    const digest = `sha256:${createHash('sha256').update(text).digest('hex')}`
    const fetchFn = vi.fn(async () => textResponse(text))
    const connection = new DinksterConnection({ id: asConnectionId('card-blueprints'), baseUrl: 'http://b', clientId: 'test', fetchFn })
    expect((await connection.fetchBlueprintBody('pack', 'bp', digest))?.graphs.g0?.nodes.n0?.type).toBe('EmptyImage')
    fetchFn.mockImplementation(async () => textResponse(text.replace('EmptyImage', 'OtherImage')))
    expect(await connection.fetchBlueprintBody('pack', 'bp', digest)).toBeUndefined()
    fetchFn.mockImplementation(async () => textResponse(text))
    expect(await connection.fetchBlueprintBody('pack', 'bp', `blake3:${digest.slice(7)}`)).toBeUndefined()
  })

  it('shares a failed request, reports its cause and retries until verified bytes arrive', async () => {
    const fetchFn = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(notFound())
      .mockResolvedValueOnce(textResponse(JSON.stringify(validBody) + '\n'))
      .mockResolvedValueOnce(jsonResponse(validBody))
    const cache = new BlueprintBodyCache()
    const connection = new DinksterConnection({ id: asConnectionId('blueprints'), baseUrl: 'http://b', clientId: 'test', fetchFn })
    const report = vi.fn()
    const load = () => cache.load(connection, 'p', 'bp', DIGEST, report)
    for (const cause of ['transport', 404, 'digest']) {
      expect(await Promise.all([load(), load()])).toEqual([undefined, undefined])
      expect(report.mock.calls).toEqual([[cause], [cause]])
      report.mockClear()
    }
    expect(await load()).toBeDefined()
    expect(await load()).toBeDefined()
    expect(fetchFn).toHaveBeenCalledTimes(4)
  })

})

// ---------------------------------------------------------------------------
// insertBlueprintIntoTab ownership
// ---------------------------------------------------------------------------

/** A decoded blueprint body (root graph carries a boundary). */
const blueprint = loadDocument(validBody).document!

/** A plain target document: root 'g0', no boundary, ordinal cursor at 5. */
const targetJson = {
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'lin-doc',
  root: 'g0',
  graphs: {
    g0: {
      id: 'g0',
      name: 'Main',
      nodes: {},
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 5,
    },
  },
  view: { graphs: { g0: { nodes: {} } } },
}
const target = loadDocument(targetJson).document!

it('groups only verified revisions across reload, preserving nested sharing and independent edits', () => {
  const child = validBody.graphs.g0
  const body = loadDocument({ ...validBody, graphs: {
    g0: { ...child, nodes: { a: { id: 'a', type: '#inner', values: {} }, b: { id: 'b', type: '#inner', values: {} } } },
    inner: { ...child, id: 'inner', name: 'Inner' },
  }, view: { graphs: {} } }).document!
  const descriptor = { id: 'example', name: 'Blueprint', digest: DIGEST }
  const placed = placeBlueprint(target, body, packSource('tools', descriptor))
  if (!placed.ok) throw Error('placement failed')
  const doc = loadDocument(JSON.parse(JSON.stringify({ ...target, graphs: { ...placed.graphs,
    g0: { ...target.graphs.g0, nodes: { outer: { id: 'outer', type: '#g1', values: { amount: 42 } } } },
  }, view: { graphs: { g1: { nodes: { a: { position: { x: 111, y: 222 } } } } } } }))).document!
  const entries = (current: WorkflowDocument, digest = DIGEST, available = true) => workflowEntries(current, {
    connection: asConnectionId('engine'), hash: 'catalog', schemas: new Map(), diagnostics: [], resolve: () => undefined,
    packs: new Map([['tools', { displayName: 'Tools', blueprints: [{ ...descriptor, digest }] }]]),
  }, [], 'project', 'g0', undefined, () => available ? blueprintSignature(body, body.root) : undefined)
  expect(entries(doc)).toEqual([])
  for (const unknown of [entries(doc, 'upgrade'), entries(doc, DIGEST, false)]) {
    expect(unknown.map(row => row.category)).toEqual(['Workflow', 'Workflow'])
  }
  const inner = doc.graphs.g2!
  const withCounts = { ...doc, occurrenceListCounts: { 'outer.a.n0': {
    owner: { instancePath: [asNodeId('outer'), asNodeId('a')], node: asNodeId('n0') },
    graphId: inner.id, counts: { count: 3 },
  } } }
  expect(entries(withCounts).find(row => row.type === '#g1')).toMatchObject({
    category: 'Workflow', placementLabel: 'Base definition',
  })
  for (const change of [{ values: { gain: 2 } }, { type: 'Other' }]) {
    const edited = { ...doc, graphs: { ...doc.graphs, g2: { ...inner, nodes: { n0: { ...inner.nodes.n0!, ...change } } } } }
    const row = entries(edited).find(item => item.type === '#g1')!
    expect(row.category).toBe('Modified copy')
    expect(row.placementLabel).toBeUndefined()
    const copy = workflowPlacement(edited, row)!
    expect(copy.type).toBe('#g3')
    expect(copy.imports[0]!.params).toMatchObject({ graphs: {
      g3: { nodes: { a: { type: '#g4' }, b: { type: '#g4' } } }, g4: { nodes: { n0: change } },
    } })
  }
  const boundary = boundaryOf([], [{ id: 'out', binds: { kind: 'port', node: asNodeId('a'), port: asPortId('image') } }])
  const altered = { ...withCounts, graphs: { ...doc.graphs, g1: { ...doc.graphs.g1!, boundary } } }
  expect(entries(altered).find(row => row.type === '#g1')).toMatchObject({
    category: 'Modified copy', placementLabel: 'Base definition',
  })
})

it('never groups a saved copy with a different project or record of the same name and digest', () => {
  const record = { id: 'one', project: 'local', name: 'Blueprint', digest: 'blake3:abc', scope: 'local',
    labels: ['blueprint'], mediaType: 'application/json', created: 0, modified: 0, revision: 1 }
  const placed = placeBlueprint(target, blueprint, savedSource(record.project, record.id, record.digest))
  if (!placed.ok) throw Error('placement failed')
  const doc = { ...target, graphs: { ...target.graphs, ...placed.graphs } }
  const search = (id: string, project: string) => workflowEntries(doc, undefined,
    [{ record: { ...record, id, project }, document: blueprint }], project, 'g0', undefined, () => undefined)
  expect(search('one', 'local')).toHaveLength(0)
  expect(search('two', 'local')).toHaveLength(1)
  expect(search('one', 'another')).toHaveLength(1)
})

type InsertDeps = Parameters<typeof insertBlueprintIntoTab>[0]

const makeDeps = (over: Partial<InsertDeps> = {}) => {
  const dispatched: CommandInvocation[] = []
  const inserted: string[] = []
  const deps: InsertDeps = {
    loadBody: () => Promise.resolve<WorkflowDocument | undefined>(blueprint),
    graphId: 'g0',
    position: { x: 10, y: 20 },
    tabStillOpen: () => true,
    currentGraphId: () => 'g0',
    graphStillOwned: () => true,
    ownerStillCurrent: () => true,
    doc: () => target,
    predictedNodeId: () => 'n5',
    resolveType: () => undefined,
    connect: () => [],
    dispatch: (inv) => {
      dispatched.push(inv)
      return true
    },
    onInserted: (id) => inserted.push(id),
    ...over,
  }
  return { deps, dispatched, inserted }
}

const invocationsOf = (inv: CommandInvocation): readonly CommandInvocation[] =>
  (inv.params as unknown as { invocations: readonly CommandInvocation[] }).invocations

describe('insertBlueprintIntoTab', () => {
  it.each(['count', 'cross', 'broadcast', 'zip'])('round trips independent Repeat placements: %s', async mode => {
    const region = { kind: 'repeat', statePorts: ['seed'], cachePolicy: 'rerun', executionTarget: 'local',
      outputRoles: { next: { kind: 'state', statePort: 'seed' }, results: { kind: 'flatten' }, end: { kind: 'last' } },
      ...(mode === 'count' ? { countPort: '$times' } : { elementPorts: ['a', 'b'], binding: mode }) }
    const pin = (node: string, port: string) => ({ kind: 'body', endpoint: { node, port } })
    const links = {
      l0: { id: 'l0', from: pin('$region', 'index'), to: pin('n0', 'index') },
      l1: { id: 'l1', from: pin('n0', 'stop'), to: pin('$region', 'until') },
    }
    const source = loadDocument({ ...targetJson, graphs: {
      g0: { ...targetJson.graphs.g0, nodes: {
        loop: { id: 'loop', type: '#body', region, values: { ...(mode === 'count' && { $times: 7 }), unrelated: 42 } },
        outside: { id: 'outside', type: 'Source', values: {} },
      }, links: { l0: { id: 'l0', from: { node: 'outside', port: 'out' }, to: { node: 'loop', port: 'seed' } } } },
      body: { ...validBody.graphs.g0, id: 'body', boundary: { body: ['seed', 'a', 'b', 'next', 'results', 'end'].map((id, i) =>
        ({ kind: i < 3 ? 'input' : 'output', id, binds: { kind: 'port', node: 'n0', port: id } })) } },
    }, occurrenceTopologies: { loop: { owner: { instancePath: [], node: 'loop' }, bodyGraph: 'body', nextOrdinal: 2, links } } })
    if (!source.document) throw Error(JSON.stringify(source.diagnostics))
    const saved = blueprintFromSubgraph(source.document, 'g0', 'loop', asLineageId('bp'))
    if (!saved.ok) throw Error(JSON.stringify(saved.diagnostics))
    const bytes = JSON.stringify(saved.document)
    expect(bytes).not.toContain('outside')
    const body = loadDocument(JSON.parse(bytes)).document!
    const store = createLocalSession(target, coreCommandRegistry())
    const { deps, inserted } = makeDeps({ loadBody: async () => body, doc: () => store.doc,
      predictedNodeId: () => store.predictedNodeId('g0'), dispatch: inv => store.dispatch(inv).ok })
    for (let i = 0; i < 2; i++) expect(await insertBlueprintIntoTab(deps)).toBe('inserted')
    const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
    const nodes = inserted.map(id => reopened.graphs.g0!.nodes[id]!)
    expect(nodes[0]!.type).not.toBe(nodes[1]!.type)
    for (const node of nodes) {
      expect(node.region).toEqual(region)
      expect(node.values).toEqual(mode === 'count' ? { $times: 7 } : {})
      expect(reopened.occurrenceTopologies?.[node.id]).toMatchObject({ owner: { node: node.id }, bodyGraph: node.type.slice(1), links })
    }
  })

  it('fills only promoted settings on a new pack instance in the link-drop batch', async () => {
    const body = loadDocument({ ...validBody, graphs: { g0: { ...validBody.graphs.g0, boundary: { body: [
      { kind: 'input', id: 'model', binds: { kind: 'port', node: 'n0', port: 'model' } },
      { kind: 'input', id: 'steps', promoted: true, binds: { kind: 'port', node: 'n0', port: 'steps' } },
    ] } } } }).document!
    const resolve = (type: string) => type === 'Sampler' ? {
      type, displayName: type, category: 'test', source: 'v3' as const, pack: 'sample', isOutputNode: false, body: [],
      modelProfiles: [{ family: 'A', input: 'model', defaults: { steps: 28, cfg: 4 }, sourceTypes: ['Loader'], filenames: [] }],
    } : undefined
    const store = createLocalSession(target, coreCommandRegistry(), { schemaResolverFor: () => resolve })
    const graphId = 'g0'
    const source = store.predictedNodeId(graphId)!
    store.dispatch({ command: 'node.add', params: { graphId, type: 'Loader', position: { x: 0, y: 0 } } })
    const id = store.predictedNodeId(graphId)!
    const { deps } = makeDeps({
      packBlueprint: { packId: 'sample', descriptor: { id: 'sample', name: 'Sample', digest: DIGEST, replaces: 'Sampler' } },
      loadBody: async () => body, doc: () => store.doc, predictedNodeId: () => id, resolveType: () => resolve,
      connect: node => [{ command: 'link.connect', params: { graphId, from: { node: source, port: 'out' }, to: { node, port: 'model' } } }],
      dispatch: invocation => store.dispatch(invocation).ok,
    })
    expect(await insertBlueprintIntoTab(deps)).toBe('inserted')
    expect(store.doc.graphs.g0!.nodes[id]!.type).toMatch(/^#/)
    expect(store.doc.graphs.g0!.nodes[id]!.values).toEqual({ steps: 28 })
  })

  it('commits ONE batch against the captured graph and reports the allocated node id', async () => {
    const { deps, dispatched, inserted } = makeDeps()
    expect(await insertBlueprintIntoTab(deps)).toBe<BlueprintInsertOutcome>('inserted')

    expect(dispatched).toHaveLength(1)
    expect(dispatched[0]!.command).toBe('batch')
    const invocations = invocationsOf(dispatched[0]!)
    expect(invocations.map((i) => i.command)).toEqual(['subgraph.import', 'node.add'])
    // Fresh definition id: target already uses g0, so the root re-keys to g1.
    const add = invocations[1]!.params as { graphId: string; type: string; position: unknown; values: unknown }
    expect(add.graphId).toBe('g0')
    expect(add.type).toBe('#g1')
    expect(add.position).toEqual({ x: 10, y: 20 })
    // Ordinal cursor at 5 => the new instance is n5, selected after commit.
    expect(inserted).toEqual(['n5'])
  })

  it('a tab closed during the fetch is stale-tab BEFORE payload - even when the body also failed', async () => {
    const doc = vi.fn(() => target)
    const resolveType = vi.fn(() => undefined)
    const { deps, dispatched, inserted } = makeDeps({
      loadBody: () => Promise.resolve(undefined), // liveness must win over no-body
      tabStillOpen: () => false,
      doc,
      resolveType,
    })
    expect(await insertBlueprintIntoTab(deps)).toBe<BlueprintInsertOutcome>('stale-tab')
    expect(dispatched).toHaveLength(0)
    expect(inserted).toHaveLength(0)
    // No probe ran against what could be a same-id replacement tab.
    expect(doc).not.toHaveBeenCalled()
    expect(resolveType).not.toHaveBeenCalled()
  })

  it('graph navigation during the fetch is stale-graph: nothing dispatched anywhere', async () => {
    const { deps, dispatched, inserted } = makeDeps({ currentGraphId: () => 'g7' })
    expect(await insertBlueprintIntoTab(deps)).toBe<BlueprintInsertOutcome>('stale-graph')
    expect(dispatched).toHaveLength(0)
    expect(inserted).toHaveLength(0)
  })

  it('backend, registry, or frozen ownership changing during the fetch is stale-owner', async () => {
    let release: ((body: WorkflowDocument) => void) | undefined
    let current = true
    const { deps, dispatched, inserted } = makeDeps({
      loadBody: () => new Promise<WorkflowDocument>((resolve) => { release = resolve }),
      ownerStillCurrent: () => current,
    })
    const insertion = insertBlueprintIntoTab(deps)
    current = false
    release!(blueprint)

    expect(await insertion).toBe<BlueprintInsertOutcome>('stale-owner')
    expect(dispatched).toHaveLength(0)
    expect(inserted).toHaveLength(0)
  })

  it('a live gesture whose body fetch definitively failed is no-body', async () => {
    const { deps, dispatched } = makeDeps({ loadBody: () => Promise.resolve(undefined) })
    expect(await insertBlueprintIntoTab(deps)).toBe<BlueprintInsertOutcome>('no-body')
    expect(dispatched).toHaveLength(0)
  })

  it('a captured graph deleted during the fetch is graph-missing', async () => {
    const gone = { ...target, graphs: {} } as unknown as WorkflowDocument
    const { deps, dispatched } = makeDeps({ doc: () => gone })
    expect(await insertBlueprintIntoTab(deps)).toBe<BlueprintInsertOutcome>('graph-missing')
    expect(dispatched).toHaveLength(0)
  })

  it('a body that is not a blueprint (root without boundary) is materialize-failed', async () => {
    const { deps, dispatched } = makeDeps({ loadBody: () => Promise.resolve(target) })
    expect(await insertBlueprintIntoTab(deps)).toBe<BlueprintInsertOutcome>('materialize-failed')
    expect(dispatched).toHaveLength(0)
  })

  it.each([false, true])('waits for final dispatch result %s before reporting insertion', async (accepted) => {
    let settle!: (accepted: boolean) => void
    const result = new Promise<boolean>((resolve) => { settle = resolve })
    let started!: () => void
    const dispatched = new Promise<void>((resolve) => { started = resolve })
    const { deps, inserted } = makeDeps({ dispatch: () => { started(); return result } })
    let finished = false
    const pending = insertBlueprintIntoTab(deps).then((outcome) => { finished = true; return outcome })
    await dispatched
    expect(finished).toBe(false)
    expect(inserted).toEqual([])
    settle(accepted)
    expect(await pending).toBe(accepted ? 'inserted' : 'rejected')
    expect(inserted).toEqual(accepted ? ['n5'] : [])
  })

  it('link-drop connect uses the session prediction after subgraph.import without consuming a target node id', async () => {
    const sharedTarget = loadDocument({
      ...targetJson,
      graphs: {
        g0: {
          ...targetJson.graphs.g0,
          nodes: { source: { id: 'source', type: 'EmptyImage', values: {} } },
        },
      },
    }).document!
    const store = new DocumentStore(sharedTarget, coreCommandRegistry())
    const { deps, inserted } = makeDeps({
      doc: () => store.doc,
      predictedNodeId: () => 'n0-sharedActor',
      connect: (nodeId) => [{
        command: 'link.connect',
        params: {
          graphId: 'g0',
          from: { node: 'source', port: 'out0' },
          to: { node: nodeId, port: 'input' },
        },
      }],
      dispatch: (invocation) => store.dispatch({ ...invocation, actor: 'sharedActor' }).ok,
    })
    expect(await insertBlueprintIntoTab(deps)).toBe<BlueprintInsertOutcome>('inserted')
    // subgraph.import mints graph ids during materialization, not target
    // graph node ids; node.add therefore still mints this predicted id.
    expect(store.doc.graphs.g0!.nodes['n0-sharedActor']).toBeDefined()
    const to = Object.values(store.doc.graphs.g0!.links)[0]!.to
    expect('node' in to ? to.node : undefined).toBe('n0-sharedActor')
    expect(inserted).toEqual(['n0-sharedActor'])
  })
})

describe('blueprintFailureDiagnostic', () => {
  it('surfaces live-gesture payload failures with stable codes', () => {
    const load = blueprintFailureDiagnostic('no-body', 'Txt2Img', 'my.pack')!
    expect(load.severity).toBe('error')
    expect(load.origin).toBe('import')
    expect(load.code).toBe('blueprint.loadFailed')
    expect(load.message).toContain('Txt2Img')
    expect(load.message).toContain('my.pack')

    const insert = blueprintFailureDiagnostic('materialize-failed', 'Txt2Img', 'my.pack')!
    expect(insert.code).toBe('blueprint.insertFailed')
    expect(insert.severity).toBe('error')
  })

})
