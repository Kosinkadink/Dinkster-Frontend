import { prepareWorkflowApp } from './fixtures/workflow-app.js'
/**
 * Environment stamping orchestration: exportDocument writes a FRESH stamp
 * from the tab's live registry (used packs + used node-type signatures);
 * frozen tabs export their snapshot verbatim; an unstamped/absent registry
 * PRESERVES an existing stamp instead of erasing it; and opening a stamped
 * document surfaces drift diagnostics exactly once, even across repeated
 * backend ticks.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  asPromptId,
  createSignal,
  DINKSTER_SCHEMA_WIRE_VERSION,
  type DinksterNodesPayload,
  type ExecutionRef,
} from '@dinkster/core'
import { buildDinksterRegistry, PackInstallError, type LibraryProject, type ProjectNeeds } from '@dinkster/client'
import { historicalSchemas } from './historical-schemas.js'
import { AppState, visibleProblems, type Tab } from '../src/app-state.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

// AppState builds its WS url from the page origin; give the node test env one.
;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test', origin: 'http://test', href: 'http://test/' }

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const FRONTEND_VERSION = (
  JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as { version: string }
).version

/** A Dinkster /api/nodes payload with the full environment surface (5b58c53). */
const nodesPayload: DinksterNodesPayload = {
  dinkster: { version: '0.9.0', schemaWire: 2 },
  packs: {
    core: { displayName: 'Dinkster Core', version: '1.2.0' },
    'vhs.video': {
      displayName: 'Video Helper Suite',
      version: '3.1.4',
      artifactDigest: 'sha256:' + 'a'.repeat(64),
      source: 'registry',
      publisher: 'kosinkadink',
    },
  },
  nodes: {
    'std.a': { displayName: 'A', pack: 'core', signature: 'sig-a-1', body: [] },
    'std.b': { displayName: 'B', pack: 'vhs.video', signature: 'sig-b-1', body: [] },
  },
}

let app: AppState

beforeEach(() => {
  app = createWorkflowApp(null)
})

afterEach(() => {
  app.dispose()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const loadUnstampedSchemas = (): void => {
  const backend = app.backends.get()[0]!
  backend.registry.set({
    connection: backend.id,
    hash: 'historical-fixture',
    schemas: historicalSchemas,
    diagnostics: [],
    resolve: (type) => historicalSchemas.get(type),
  })
}

/** Put the Dinkster payload on the default backend (fires backendsTick). */
const loadDinksterSchemas = (): void => {
  const backend = app.backends.get()[0]!
  backend.registry.set(buildDinksterRegistry(backend.id, nodesPayload))
}

/** Minimal native document json using the payload's node types. */
const docJson = (lineage: string, types: string[], environment?: unknown): unknown => ({
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage,
  root: 'g0',
  graphs: {
    g0: {
      id: 'g0',
      name: 'root',
      nodes: Object.fromEntries(types.map((t, i) => [`n${i}`, { id: `n${i}`, type: t, values: {} }])),
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 99,
    },
  },
  view: { graphs: { g0: { nodes: {} } } },
  ...(environment !== undefined ? { environment } : {}),
})

const open = async (json: unknown): Promise<Tab> => {
  expect((await app.openDocument(json, 'T'))).toEqual([])
  return app.activeTab()!
}

describe('exportDocument', () => {
  it('stamps a live tab freshly from the Dinkster registry (used-only, both axes)', async () => {
    loadDinksterSchemas()
    const tab = (await open(docJson('lin-stamp', ['std.a'])))
    const out = app.exportDocument(tab.id)!
    expect(out.environment).toEqual({
      dinkster: { version: '0.9.0', schemaWire: 2 },
      frontend: { version: FRONTEND_VERSION },
      packs: { core: { version: '1.2.0' } }, // vhs.video unused -> absent
      nodes: { 'std.a': { pack: 'core', signature: 'sig-a-1' } },
    })
  })

  it('does not mutate the stored document', async () => {
    loadDinksterSchemas()
    const tab = (await open(docJson('lin-nomut', ['std.a'])))
    app.exportDocument(tab.id)
    expect(tab.store.doc.environment).toBeUndefined()
  })

  it('replaces a stale stamp wholesale on export', async () => {
    loadDinksterSchemas()
    const tab = (await open(
      docJson('lin-restamp', ['std.b'], {
        packs: { 'gone.pack': { version: '0.0.1' } },
        nodes: { 'std.b': { pack: 'gone.pack', signature: 'sig-b-OLD' } },
      }),
    ))
    const out = app.exportDocument(tab.id)!
    expect(out.environment?.nodes['std.b']).toEqual({ pack: 'vhs.video', signature: 'sig-b-1' })
    expect(out.environment?.packs['gone.pack']).toBeUndefined()
  })

  it('PRESERVES an existing stamp when the registry has no signatures', async () => {
    loadUnstampedSchemas()
    const stamp = {
      packs: { core: { version: '1.0.0' } },
      nodes: { KSampler: { pack: 'core', signature: 'sig-old' } },
    }
    const tab = (await open(docJson('lin-preserve', ['KSampler'], stamp)))
    const out = app.exportDocument(tab.id)!
    expect(out.environment).toEqual(stamp) // last known record beats no record
  })

  it('frozen execution tabs export their snapshot verbatim - history is never restamped', async () => {
    const backend = app.backends.get()[0]!
    loadUnstampedSchemas()
    const tab = (await open(docJson('lin-frozen', ['KSampler'])))
    const result = app.compileTab(tab)
    if (!result?.ok) throw new Error('fixture compile failed')
    const ref: ExecutionRef = { connection: backend.id, prompt: asPromptId('p1') }
    app.store.register(ref, result.artifact, 1)
    expect(await app.openExecutionView(ref)).toBe(true)
    const frozen = app.tabs.get().find((t) => t.execution)!
    expect(app.exportDocument(frozen.id)).toBe(frozen.store.doc)
  })
})

describe('load-time drift reporting', () => {
  const driftCodes = () => app.problems.get().filter((d) => d.origin === 'environment').map((d) => d.code)

  it('a stamped document opened against a drifted backend lands env.node-drift in Problems', async () => {
    loadDinksterSchemas()
    await open(
      docJson('lin-drift', ['std.a'], {
        packs: { core: { version: '1.0.0' } },
        nodes: { 'std.a': { pack: 'core', signature: 'sig-a-OLD' } },
      }),
    )
    expect(driftCodes()).toEqual(['env.node-drift'])
  })

  it('an identical environment stays silent', async () => {
    loadDinksterSchemas()
    await open(
      docJson('lin-clean', ['std.a'], {
        packs: { core: { version: '1.2.0' } },
        nodes: { 'std.a': { pack: 'core', signature: 'sig-a-1' } },
      }),
    )
    expect(driftCodes()).toEqual([])
  })

  it('the check defers until schemas arrive and never duplicates across backend ticks', async () => {
    await open(
      docJson('lin-defer', ['std.a'], {
        packs: {},
        nodes: { 'std.a': { pack: 'core', signature: 'sig-a-OLD' } },
      }),
    )
    expect(driftCodes()).toEqual([]) // no registry yet
    loadDinksterSchemas()
    expect(driftCodes()).toEqual(['env.node-drift'])
    loadDinksterSchemas() // second tick: the once-per-tab pass must not rerun
    expect(driftCodes()).toEqual(['env.node-drift'])
    expect(app.logs.get().filter(row => row.source === 'environment')).toHaveLength(1)
  })

})

describe('workflow-open requirements', () => {
  it('opens a workflow with unmet requirements without a requirements summary row', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    if (backend.protocol !== 'dinkster') throw new Error('expected native backend')
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
    const needs = vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({ packs: [], extra: [], unknown: [], installed: [] })
    const plan = { packs: [{ pack: 'core', version: '1.2.0' }], assets: [], errors: ['node std.gone: no saved pack attribution'] }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).endsWith('/api/workflows/plan')
      ? new Response(JSON.stringify(plan), { status: 200, headers: { 'Content-Type': 'application/json' } })
      : new Response('{}', { status: 404 })))
    const tab = await open(docJson('missing-plan', ['std.a', 'std.gone']))
    await vi.waitFor(() => expect(needs).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    const rows = visibleProblems(app.problems.get(), new Set([tab.id]))
    expect(rows.some((entry) => entry.message.includes('std.gone'))).toBe(true)
    expect(rows.filter((entry) => entry.code.startsWith('workflow.requirements') || entry.message.startsWith('Requirements:'))).toEqual([])
  })

  it('retries automatic project needs quietly and keeps manual failures local until a successful check clears the warning', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
    const facts = { packs: [], extra: [], unknown: [], installed: [] }
    const needs = vi.spyOn(backend.connection, 'projectNeeds').mockRejectedValue(new Error('private server detail'))
    vi.useFakeTimers()
    const failed = app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    await vi.advanceTimersByTimeAsync(2999)
    expect(app.problems.get().filter((entry) => entry.code === 'project.needsCheck')).toEqual([])
    expect(needs).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(needs).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5999)
    expect(app.problems.get().filter((entry) => entry.code === 'project.needsCheck')).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await failed
    expect(needs).toHaveBeenCalledTimes(3)
    expect(app.problems.get().filter((entry) => entry.code === 'project.needsCheck').map((entry) => entry.message))
      .toEqual(['Could not check which node packs this project needs. Nothing was changed.'])
    expect(app.logs.get().some((entry) => entry.message === 'private server detail')).toBe(true)
    await app.projectNeeds.retryProjectNeeds(backend.id)
    expect(needs).toHaveBeenCalledTimes(4)
    expect(app.problems.get().filter((entry) => entry.code === 'project.needsCheck')).toHaveLength(1)
    let resolve!: (value: typeof facts) => void
    needs.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    const retry = app.projectNeeds.retryProjectNeeds(backend.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(app.problems.get().find((entry) => entry.code === 'project.needsCheck')?.message)
      .toBe('Checking which node packs this project needs')
    resolve(facts)
    await retry
    expect(app.problems.get().filter((entry) => entry.code === 'project.needsCheck')).toEqual([])
    await expect(app.projectNeeds.checkProjectNeeds(backend)).rejects.toThrow('Could not check which node packs this project needs. Nothing was changed.')
    expect(app.problems.get().filter((entry) => entry.code === 'project.needsCheck')).toEqual([])
    const superseded = app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    await vi.advanceTimersByTimeAsync(0)
    needs.mockResolvedValueOnce(facts)
    await app.projectNeeds.checkProjectNeeds(backend)
    await vi.advanceTimersByTimeAsync(9000)
    await superseded
    expect(app.problems.get().filter((entry) => entry.code === 'project.needsCheck')).toEqual([])
    needs.mockResolvedValueOnce({ ...facts, extra: ['missing-pack'] })
    await app.projectNeeds.checkProjectNeeds(backend)
    const review = app.projectNeeds.projectNeedsReview.get()
    expect(review?.changes).toEqual([{ pack: 'missing-pack', version: null }])
    await expect(app.projectNeeds.checkProjectNeeds(backend)).rejects.toThrow('Could not check')
    expect(app.projectNeeds.projectNeedsReview.get()).toBe(review)
    needs.mockResolvedValueOnce(facts)
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
  })

  it('shows unknown workflow needs only alongside real pack needs without interrupting empty workflows', async () => {
    app = prepareWorkflowApp(new AppState())
    const configure = () => {
      loadDinksterSchemas()
      const backend = app.backends.get()[0]!
      vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
      vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
      const needs = vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
        packs: [], extra: [], unknown: [{ scope: 'local', id: 'saved-id' }, { scope: 'local', id: 'unavailable-id' }], installed: [],
      })
      vi.spyOn(backend.connection, 'getLibraryRecord').mockImplementation(async (id) => id === 'saved-id'
        ? { id, scope: 'local', name: 'Mountain study', digest: 'saved-digest', mediaType: 'application/x-dinkster-workflow+json', labels: [], created: 1, modified: 1, revision: 1 }
        : undefined)
      vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(docJson('saved-workflow', ['std.a'])))
      return { backend, needs }
    }
    let { backend, needs } = configure()
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    for (let index = 0; index < 5; index++) {
      await app.createWorkflow()
      expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    }
    const empty = app.activeTab()!
    expect(visibleProblems(app.problems.get(), new Set([empty.id]))).toEqual([])
    expect(await app.openFromLibrary('saved-id', backend.id)).toBe(true)
    const saved = app.activeTab()!
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    expect(visibleProblems(app.problems.get(), new Set([saved.id]))).toEqual([])
    app.activeTabId.set(empty.id)
    expect(visibleProblems(app.problems.get(), new Set([empty.id]))).toEqual([])
    const realNeed = { packs: [], extra: ['new-pack'], installed: [],
      unknown: [{ scope: 'local', id: 'saved-id' }, { scope: 'local', id: 'unavailable-id' }] }
    needs.mockResolvedValue(realNeed)
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()?.errors).toEqual(['Mountain study'])
    const unknown = app.projectNeeds.projectNeedsReview.get()!.unknownWorkflows
    expect(unknown.map(({ name }) => name)).toEqual(['Mountain study'])
    expect(await unknown[0]!.open()).toBe(true)
    expect(app.activeTab()?.title).toBe('Mountain study')
    expect(app.problems.get().some(({ message }) => message.includes('cannot tell'))).toBe(false)
    app.projectNeeds.projectNeedsReview.set(undefined)
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    app.dispose()
    app = prepareWorkflowApp(new AppState())
    ;({ backend, needs } = configure())
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    expect(visibleProblems(app.problems.get(), new Set([app.activeTab()!.id]))).toEqual([])
    needs.mockResolvedValue(realNeed)
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    needs.mockResolvedValue({ ...realNeed, extra: ['another-pack'] })
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()?.changes).toEqual([{ pack: 'another-pack', version: null }])
    app.projectNeeds.projectNeedsReview.set(undefined)
    await app.projectNeeds.checkProjectNeeds(backend, undefined, undefined, true)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.projectNeeds.projectNeedsReview.get()?.changes).toEqual([{ pack: 'another-pack', version: null }])
    app.projectNeeds.projectNeedsReview.set(undefined)
    needs.mockResolvedValue({ packs: [], extra: [], unknown: [], installed: [] })
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.problems.get().filter((entry) => entry.code === 'project.needs')).toEqual([])
  })

  it('keeps working installed nodes usable across author versions while retaining missing pack assistance', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({
      id: 'default', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false,
    })
    const needs = vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [{ pack: 'vhs.video', version: '0.0.20' }], extra: [], unknown: [], installed: [],
    })
    const first = await open(docJson('recipient-pack-version', ['std.b'], {
      packs: { 'vhs.video': { version: '0.0.20' } },
      nodes: { 'std.b': { pack: 'vhs.video', signature: 'sig-b-1' } },
    }))
    await open(docJson('recipient-other-version', ['std.b'], {
      packs: { 'vhs.video': { version: '99.0-unavailable' } },
      nodes: { 'std.b': { pack: 'vhs.video', signature: 'old-signature' } },
    }))
    for (const [version, asks] of [
      ['0.0.19', false], ['0.0.21', false], [null, false], [undefined, true],
    ] as const) {
      needs.mockResolvedValue({ packs: [{ pack: 'vhs.video', version: '0.0.20' }, { pack: 'vhs.video', version: '99.0-unavailable' }], extra: [], unknown: [],
        installed: version === undefined ? [] : [{ pack: 'vhs.video', version }],
      })
      await app.projectNeeds.checkProjectNeeds(backend)
      expect(app.projectNeeds.projectNeedsReview.get()?.changes ?? [], String(version)).toEqual(asks
        ? [{ pack: 'vhs.video', version: null }] : [])
      expect(app.problems.get().some((entry) => entry.code === 'project.needs'), String(version)).toBe(asks)
    }
    expect(first.store.doc.environment?.packs['vhs.video']?.version).toBe('0.0.20')
    expect(app.activeTab()?.store.doc.environment?.packs['vhs.video']?.version).toBe('99.0-unavailable')
    needs.mockResolvedValue({ packs: [], extra: ['vhs.video'], unknown: [], installed: [{ pack: 'vhs.video', version: '0.0.21' }] })
    await open(docJson('recipient-new-provider', ['std.b'], {
      packs: { 'old-provider': { version: '8.0' } },
      nodes: { 'std.b': { pack: 'old-provider', signature: 'author-signature' } },
    }))
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'vhs.video', version: '0.0.20' }])
    expect(app.projectNeeds.projectNeedsReview.get()?.changes).toEqual([{ pack: 'vhs.video', version: '0.0.20' }])
  })

  it('reviews only workflow-used packs and preserves extras when enabling an installed pack', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    const project = { id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false }
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(project)
    const readNeeds = vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [], extra: ['already-enabled'], unknown: [],
      installed: [{ pack: 'vhs.video', version: '3.1.4' }, { pack: 'unused', version: '9.0' }, { pack: 'already-enabled', version: '1.0' }],
    })
    await open(docJson('needs-enabled', ['std.b'], {
      packs: { 'vhs.video': { version: '3.1.4' }, unused: { version: '9.0' } },
      nodes: { 'std.b': { pack: 'vhs.video', signature: 'sig-b-1' } },
    }))
    await app.projectNeeds.checkProjectNeeds(backend)
    const review = app.projectNeeds.projectNeedsReview.get()!
    expect(review.enable).toEqual(['vhs.video'])
    expect(review.changes).toEqual([])
    let savedExtra: readonly string[] = ['already-enabled']
    vi.spyOn(backend.connection, 'setProjectExtraPacks').mockImplementation(async (id, extra, revision) => {
      if (id !== project.id || revision !== project.revision) throw new Error('stale project')
      savedExtra = extra
      return { ...project, revision: 8 }
    })
    vi.spyOn(app, 'refreshBackendSchemas').mockResolvedValue()
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ ...project, uid: '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457' })
    await expect(app.projectNeeds.enableReviewedProjectPacks(review)).rejects.toThrow('changed')
    expect(savedExtra).toEqual(['already-enabled'])
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(project)
    await app.projectNeeds.enableReviewedProjectPacks(review)
    expect(savedExtra).toEqual(['already-enabled', 'vhs.video'])
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()

    savedExtra = ['other-window-choice']
    const { uid: _uid, ...unidentified } = project
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(unidentified)
    await app.projectNeeds.checkProjectNeeds(backend)
    await expect(app.projectNeeds.enableReviewedProjectPacks(app.projectNeeds.projectNeedsReview.get()!)).rejects.toThrow('changed')
    expect(savedExtra).toEqual(['other-window-choice'])

    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(project)
    const readable = { ...review.needs, nodeNeeds: [], unreadable: [], unknown: [{ scope: 'local', id: 'readable-unstamped' }] }
    const blocked = { ...readable, unreadable: [{ scope: 'local', id: 'unreadable' }] }
    readNeeds.mockResolvedValue(blocked)
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'vhs.video', version: '3.1.4' }])
    expect(app.projectNeeds.projectNeedsReview.get()).toMatchObject({ enable: ['vhs.video'], changes: [] })
    await expect(app.projectNeeds.enableReviewedProjectPacks(app.projectNeeds.projectNeedsReview.get()!))
      .rejects.toMatchObject({ failure: { key: 'projectNeeds.identifiedNeedsRequired' } })
    expect(savedExtra).toEqual(['other-window-choice'])
    readNeeds.mockResolvedValue(readable)
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'vhs.video', version: '3.1.4' }])
    await app.projectNeeds.enableReviewedProjectPacks(app.projectNeeds.projectNeedsReview.get()!)
    expect(savedExtra).toEqual(['already-enabled', 'vhs.video'])
  })

  it('clears resolved catalog problems after enabling a pack while preserving missing types and unrelated drift', async () => {
    app = prepareWorkflowApp(new AppState())
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, {
      ...nodesPayload, nodes: { 'std.a': { displayName: 'A', pack: 'core', signature: 'sig-a-1', body: [] } },
    }))
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    const project = { id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false }
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(project)
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [], extra: [], unknown: [], installed: [{ pack: 'vhs.video', version: '3.1.4' }],
    })
    vi.spyOn(backend.connection, 'setProjectExtraPacks').mockResolvedValue({ ...project, revision: 8 })
    vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue(buildDinksterRegistry(backend.id, nodesPayload))
    vi.spyOn(backend.connection, 'fetchComfyTranslations').mockResolvedValue([])
    const tab = await open(docJson('enable-diagnostics', ['std.a', 'std.b', 'std.missing'], {
      packs: { core: { version: '1.2.0' }, 'vhs.video': { version: '3.1.4' } },
      nodes: {
        'std.a': { pack: 'core', signature: 'sig-a-old' },
        'std.b': { pack: 'vhs.video', signature: 'sig-b-1' },
        'std.missing': { pack: 'vhs.video', signature: 'sig-missing' },
      },
    }))
    const unrelated = { severity: 'warning', origin: 'import', code: 'import.kept', message: 'Keep this import warning' } as const
    app.problems.report(tab.id, [unrelated])
    const otherOwner = Symbol('other document')
    app.problems.report(otherOwner, [{ severity: 'warning', origin: 'schema', code: 'schema.unresolvedType', message: 'Other document stays missing' }])
    await vi.waitFor(() => expect(app.problems.get()).toContainEqual(expect.objectContaining({
      owner: tab.id, code: 'schema.unresolvedType', message: expect.stringContaining('std.b'),
    })))
    expect(app.problems.get()).toContainEqual(expect.objectContaining({ owner: tab.id, code: 'env.node-missing', message: expect.stringContaining('std.b') }))
    const document = structuredClone(tab.store.doc)
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'vhs.video', version: null }])
    const review = app.projectNeeds.projectNeedsReview.get()!
    expect(review.enable).toEqual(['vhs.video'])
    await app.projectNeeds.enableReviewedProjectPacks(review)
    expect(app.registryForTab(tab)?.resolve('std.b')).toBeDefined()
    expect(app.problems.get().filter((entry) => entry.owner === tab.id && entry.code === 'schema.unresolvedType').map((entry) => entry.message))
      .toEqual([expect.stringContaining('std.missing')])
    expect(app.problems.get().filter((entry) => entry.owner === tab.id && entry.code === 'env.node-missing').map((entry) => entry.message))
      .toEqual([expect.stringContaining('std.missing')])
    expect(app.problems.get()).toContainEqual(expect.objectContaining({ owner: tab.id, code: 'env.node-drift', message: expect.stringContaining('std.a') }))
    expect(app.problems.get()).toContainEqual({ ...unrelated, owner: tab.id })
    expect(app.problems.get()).toContainEqual(expect.objectContaining({ owner: otherOwner, code: 'schema.unresolvedType' }))
    expect(tab.store.doc).toEqual(document)
    expect(tab.store.canUndo).toBe(false)
  })

  it('retains an explicitly selected catalog pack without registering its preview or changing other project extras', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    const project = { id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false }
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(project)
    const installed = [{ pack: 'selected', version: '2.0' }, { pack: 'kept', version: '1.0' }]
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({ packs: [], extra: ['kept'], unknown: [], installed })
    const tab = await open(docJson('catalog-selection', ['std.a']))
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'selected', version: '2.0' }])
    expect(app.projectNeeds.projectNeedsReview.get()).toMatchObject({ enable: ['selected'], changes: [], errors: [] })
    await app.projectNeeds.checkProjectNeeds(backend)
    const review = app.projectNeeds.projectNeedsReview.get()!
    expect(review.enable).toEqual(['selected'])
    let extras: readonly string[] = ['kept']
    vi.spyOn(backend.connection, 'setProjectExtraPacks').mockImplementation(async (id, values, revision) => {
      expect({ id, revision }).toEqual({ id: 'default', revision: 7 })
      extras = values
      return { ...project, revision: 8 }
    })
    vi.spyOn(app, 'refreshBackendSchemas').mockResolvedValue()
    await app.projectNeeds.enableReviewedProjectPacks(review)
    expect(extras).toEqual(['kept', 'selected'])
    expect(tab.store.doc.graphs['g0']!.nodes['n0']!.type).toBe('std.a')
    expect(backend.registry.get()?.resolve('selected.preview')).toBeUndefined()

    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'absent', version: '3.0' }], () => false)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'absent', version: '3.0' }])
    const selected = app.projectNeeds.projectNeedsReview.get()!
    expect(selected.changes).toEqual([{ pack: 'absent', version: '3.0' }])
    await open(docJson('other-active-document', ['std.a']))
    expect(selected.owned()).toBe(false)
    await expect(app.projectNeeds.enableReviewedProjectPacks(selected)).rejects.toThrow('changed')
    expect(extras).toEqual(['kept', 'selected'])
  })

  it('uses saved node facts after closing workflows and keeps unreadable records blocking exact choices', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
    const needs: ProjectNeeds = {
      packs: [{ pack: 'obsolete-author', version: '99.0' }], extra: [],
      unknown: [{ scope: 'local', id: 'readable-unstamped' }], unreadable: [], installed: [],
      nodeNeeds: [
        { node: 'missing.first', pack: null, status: 'unknown', reasons: ['No installed provider.'] },
        { node: 'missing.second', pack: null, status: 'unknown', reasons: ['No installed provider.'] },
      ],
    }
    const readNeeds = vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue(needs)
    await open(docJson('saved-stamp', ['missing.first', 'missing.second'], {
      packs: { 'obsolete-author': { version: '99.0' } },
      nodes: { 'missing.first': { pack: 'obsolete-author', signature: 'old' } },
    }))
    const saved = app.activeTab()!
    app.closeTab(saved.id)
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.projectNeeds.projectNeedsReview.get()?.changes ?? []).toEqual([])
    expect(app.projectNeeds.projectNeedsReview.get()?.needs.nodeNeeds).toEqual(needs.nodeNeeds)
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'chosen-first-provider', version: '1.2' }])
    expect(app.projectNeeds.projectNeedsReview.get()).toMatchObject({
      changes: [{ pack: 'chosen-first-provider', version: '1.2' }], errors: [],
      needs: { nodeNeeds: needs.nodeNeeds },
    })
    vi.spyOn(backend.connection, 'activeEnvironment').mockResolvedValue({ id: 'a'.repeat(32), snapshot: '1' })
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockRejectedValue(new Error('Exact selection reached preparation'))
    await expect(app.projectNeeds.reviewProjectPackInstallation(app.projectNeeds.projectNeedsReview.get()!, new AbortController().signal, () => undefined))
      .rejects.toThrow('Exact selection reached preparation')
    readNeeds.mockResolvedValue({ ...needs, unreadable: [{ scope: 'local', id: 'unreadable' }] })
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'arbitrary-choice', version: '2.3' }])
    const unreadable = app.projectNeeds.projectNeedsReview.get()!
    await expect(app.projectNeeds.reviewProjectPackInstallation(unreadable, new AbortController().signal, () => undefined))
      .rejects.toMatchObject({ failure: { key: 'projectNeeds.identifiedNeedsRequired' } })
    const { nodeNeeds: _nodes, ...withoutNodes } = needs
    const { unreadable: _unreadable, ...withoutUnreadable } = needs
    for (const legacy of [withoutNodes, withoutUnreadable]) {
      readNeeds.mockResolvedValue(legacy)
      await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'arbitrary-choice', version: '2.3' }])
      await expect(app.projectNeeds.reviewProjectPackInstallation(app.projectNeeds.projectNeedsReview.get()!, new AbortController().signal, () => undefined))
        .rejects.toMatchObject({ failure: { key: 'projectNeeds.identifiedNeedsRequired' } })
    }
  })

  it('requires explicit provider choice instead of trusting importer pack provenance', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({ packs: [], extra: [], unknown: [], installed: [] })
    const document = docJson('translated-pack', ['translated.image']) as { graphs: { g0: { nodes: Record<string, unknown> } } }
    document.graphs.g0.nodes['n0'] = { id: 'n0', type: 'translated.image', values: {},
      ext: { 'importer.comfyTranslation': { pack: 'image-tools', version: '1.2.0', sourceClass: 'LegacyImage' } } }
    await open(document)
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    expect(backend.registry.get()?.resolve('translated.image')).toBeUndefined()
    await open(docJson('genuine-unknown', ['unidentified.image']))
    await app.projectNeeds.checkProjectNeeds(backend)
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'current-provider', version: '1.0' }])
    expect(app.projectNeeds.projectNeedsReview.get()).toMatchObject({ changes: [{ pack: 'current-provider', version: '1.0' }], errors: [] })
  })

  it('separates missing workflow packs from exact catalog requests and project-only enablement', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [{ pack: 'different', version: '2.0' }, { pack: 'absent', version: '3.0' }], extra: [],
      unknown: [{ scope: 'local', id: 'unreadable' }], installed: [{ pack: 'different', version: '1.0' }],
    })
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'absent', version: null }])
    expect(app.projectNeeds.projectNeedsReview.get()).toMatchObject({
      enable: [], changes: [{ pack: 'absent', version: null }], errors: [],
    })
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'absent', version: '3.0' }])
    expect(app.projectNeeds.projectNeedsReview.get()).toMatchObject({
      enable: [], changes: [{ pack: 'absent', version: '3.0' }], errors: [],
    })
    let savedExtra: readonly string[] = ['other-window-choice']
    const review = app.projectNeeds.projectNeedsReview.get()!
    vi.spyOn(backend.connection, 'setProjectExtraPacks').mockImplementation(async (_id, extra) => {
      savedExtra = extra
      return { ...review.project, revision: 9 }
    })
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ ...review.project, revision: 8 })
    await expect(app.projectNeeds.enableReviewedProjectPacks(review)).rejects.toThrow('changed')
    expect(savedExtra).toEqual(['other-window-choice'])
  })

  it.each(['every-project', 'only-project'] as const)('prepares one exact project software review with scope %s without enabling or installing packs', async (scope) => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    const project = { id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false }
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(project)
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [{ pack: 'different', version: '2.0' }, { pack: 'absent', version: '3.0' }], extra: ['kept'], unknown: [],
      installed: [{ pack: 'different', version: '1.0' }, { pack: 'kept', version: '4.0' }],
    })
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'different', version: '2.0' }, { pack: 'absent', version: '3.0' }])
    const review = app.projectNeeds.projectNeedsReview.get()!
    const prepared = { plan: { format: 'dinkster.project-pack-plan/1' }, preparation: 'retained', scope, confirmation: 'opaque', review: 'Reviewed software', expiresInSeconds: 900 }
    const originalEnvironment = { id: 'a'.repeat(32), snapshot: '2' }
    let running = originalEnvironment
    vi.spyOn(backend.connection, 'activeEnvironment').mockImplementation(async () => running)
    let selections: readonly { pack: string; version: string | null }[] = []
    let preparedScope: string | undefined
    let enabled: readonly string[] = ['kept']
    let installed = false
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockImplementation(async (packs, selection, _signal, progress) => {
      selections = packs
      preparedScope = selection.scope
      expect(selection).toEqual({ project: 'default', revision: 7, scope })
      progress?.({ stage: 'retaining-review', completed: 1, total: 1 })
      return prepared
    })
    vi.spyOn(backend.connection, 'setProjectExtraPacks').mockImplementation(async (_id, extra) => {
      enabled = extra
      return { ...project, revision: 8 }
    })
    vi.spyOn(backend.connection.api.packs, 'apply').mockImplementation(async () => { installed = true; throw new Error('unexpected apply') })
    const progress: string[] = []
    expect(await app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, (value) => progress.push(value.stage), scope))
      .toMatchObject({ installation: prepared, affectedProjects: null, ...(scope === undefined ? {} : { scope }) })
    expect(preparedScope).toBe(scope)
    expect(selections).toEqual([{ pack: 'different', version: '2.0' }, { pack: 'absent', version: '3.0' }])
    expect(progress).toEqual(['retaining-review'])
    expect(enabled).toEqual(['kept'])
    expect(installed).toBe(false)
    expect(app.projectNeeds.projectNeedsReview.get()).toBe(review)

    for (const changed of [{ ...originalEnvironment, id: 'b'.repeat(32) }, { ...originalEnvironment, snapshot: '3' }]) {
      running = originalEnvironment
      vi.spyOn(backend.connection.api.packs, 'planInstall').mockImplementation(async () => { running = changed; return prepared })
      await expect(app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined)).rejects.toThrow('changed')
    }
    running = originalEnvironment
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ ...project, uid: '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457' })
    await expect(app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined, scope)).rejects.toThrow('changed')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ ...project,
      environment: { id: 'b'.repeat(32), lastSnapshot: '2', lastRunAt: '2026-11-19T15:00:00Z' } })
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockResolvedValue(prepared)
    await expect(app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined, scope)).resolves.toMatchObject({ installation: prepared })

    let revision = 7
    vi.spyOn(backend.connection, 'getProject').mockImplementation(async () => ({ ...project, revision }))
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockImplementation(async () => { revision = 8; return prepared })
    await expect(app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined)).rejects.toThrow('changed')

    revision = 7
    const cancelled = new AbortController()
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockImplementation(async () => { cancelled.abort(); return prepared })
    await expect(app.projectNeeds.reviewProjectPackInstallation(review, cancelled.signal, () => undefined)).rejects.toThrow()
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockImplementation(async () => { app.projectNeeds.projectNeedsReview.set(undefined); return prepared })
    await expect(app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined)).rejects.toThrow('changed')
  })

  it.each(['reconnect', 'closed-during-apply', 'closed-awaiting-sign-in'] as const)('keeps a separate install scoped to its live draft: %s', async (scenario) => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const source = app.backends.get()[0]!
    vi.spyOn(source.connection.status, 'get').mockReturnValue('connected')
    const project: LibraryProject = { id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film',
      created: '2026-11-18T12:00:00Z', revision: 7, deleted: false,
      environment: { id: 'a'.repeat(32), lastSnapshot: '1', lastRunAt: '2026-11-18T12:00:00Z' } }
    const missing = { packs: [{ pack: 'newpack', version: '2.1' }], extra: ['kept'], unknown: [], installed: [{ pack: 'kept', version: '1.0' }] }
    vi.spyOn(source.connection, 'getProject').mockResolvedValue(project)
    vi.spyOn(source.connection, 'activeEnvironment').mockResolvedValue({ id: 'a'.repeat(32), snapshot: '2' })
    vi.spyOn(source.connection, 'projectNeeds').mockResolvedValue(missing)
    vi.spyOn(source.connection.api.packs, 'planInstall').mockResolvedValue({ preparation: 'retained', confirmation: 'opaque',
      scope: 'only-project', plan: { format: 'dinkster.project-pack-plan/1', sources: { packs: [{ pack: 'newpack', version: '2.1' }] } }, review: 'Review', expiresInSeconds: 900 })
    const other = await open(docJson('other', ['std.a']))
    const tab = await open(docJson('separate', ['std.a']))
    const document = tab.store.doc
    await app.projectNeeds.checkProjectNeeds(source, [{ pack: 'newpack', version: '2.1' }])
    const review = app.projectNeeds.projectNeedsReview.get()!
    const prepared = await app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined, 'only-project')
    const apply = vi.spyOn(source.connection.api.packs, 'apply').mockResolvedValue({ current: 4, project,
      preferredEnvironmentId: 'b'.repeat(32), environment: { id: 'b'.repeat(32), snapshot: '4' }, destination: '/host/reviewed-sibling' })
    vi.spyOn(source.connection.api.packs, 'reconnectTarget').mockResolvedValue({ basePath: '/api/packs/install/targets/retained', project: 'default',
      installationId: 'b'.repeat(32), engine: 'main', instance: 'candidate-engine', authentication: 'target-required' })
    const target = app.addBackend('/api/packs/install/targets/retained', 'Separate', false, 'dinkster', false)!
    let signedIn = false
    vi.spyOn(target.connection.status, 'get').mockImplementation(() => signedIn ? 'connected' : 'disconnected')
    const destination = { homeId: 'retained-target', selection: '3', principalId: 'person', ownerId: 'person',
      environmentId: 'b'.repeat(32), snapshot: '4' }
    target.supervisor.set({ protocol: 1, role: 'home', state: 'ready', instance: 'candidate-engine', homeId: destination.homeId,
      selectionEpoch: 3, open: { root: '/host/reviewed-sibling', engine: 'main', installationId: destination.environmentId } })
    vi.spyOn(app, 'startBackend').mockResolvedValue()
    vi.spyOn(app, 'refreshBackendSchemas').mockImplementation(async (backend) => { backend.registry.set(source.registry.get()) })
    vi.spyOn(target.connection, 'activeEnvironment').mockImplementation(async () => {
      if (!signedIn) throw new Error('target-sign-in-required')
      return { id: 'b'.repeat(32), snapshot: '4', runDestination: destination }
    })
    vi.spyOn(target.connection, 'getProject').mockResolvedValue(project)
    vi.spyOn(target.connection, 'projectNeeds').mockResolvedValue({ ...missing, extra: ['kept', 'other-window'], installed: [...missing.installed, { pack: 'newpack', version: '2.1' }] })
    const sourceWrite = vi.spyOn(source.connection, 'setProjectExtraPacks').mockRejectedValue(new Error('must never write source'))
    let extra: readonly string[] = []
    vi.spyOn(target.connection, 'setProjectExtraPacks').mockImplementation(async (id, packs, revision) => {
      expect(id).toBe('default'); expect(revision).toBe(7); extra = packs; return { ...project, revision: 8 }
    })
    if (scenario === 'closed-during-apply') apply.mockImplementation(async () => {
      app!.closeTab(tab.id)
      return { current: 4, project, preferredEnvironmentId: 'b'.repeat(32), environment: { id: 'b'.repeat(32), snapshot: '4' }, destination: '/host/reviewed-sibling' }
    })
    await app.projectNeeds.applyReviewedProjectPacks(review, prepared)
    if (scenario === 'closed-during-apply') {
      expect(app.projectNeeds.projectPackContinuations.get().size).toBe(0)
      expect(app.projectNeeds.projectPackInstallations.size).toBe(0)
      expect(extra).toEqual([])
      expect(app.backendForTab(other)).toBe(source)
      return
    }
    expect(app.backendForTab(tab)).toBe(target)
    expect(app.backendForTab(other)).toBe(source)
    expect(tab.store.doc).toBe(document)
    expect(app.projectNeeds.projectPackContinuations.get().get(tab.id)).toMatchObject({ tabId: tab.id, busy: false, error: expect.stringContaining('Software is installed') })
    expect(extra).toEqual([])
    if (scenario === 'closed-awaiting-sign-in') {
      const retry = app.projectNeeds.projectPackContinuations.get().get(tab.id)!.retry
      app.closeTab(tab.id)
      expect(app.projectNeeds.projectPackContinuations.get().size).toBe(0)
      expect(app.projectNeeds.projectPackInstallations.size).toBe(0)
      signedIn = true
      await retry()
      expect(extra).toEqual([])
      expect(apply).toHaveBeenCalledTimes(1)
      expect(app.backendForTab(other)).toBe(source)
      return
    }
    signedIn = true
    destination.selection = '2'
    await app.projectNeeds.projectPackContinuations.get().get(tab.id)!.retry()
    expect(extra).toEqual([])
    expect(app.machines.project(tab, target)).toBeUndefined()
    destination.selection = '3'
    await app.projectNeeds.projectPackContinuations.get().get(tab.id)!.retry()
    expect(extra).toEqual(['kept', 'newpack', 'other-window'])
    expect(app.machines.project(tab, target)?.destination).toEqual(destination)
    expect(sourceWrite).not.toHaveBeenCalled()
    expect(apply).toHaveBeenCalledTimes(1)
    expect(app.projectNeeds.projectPackContinuations.get().get(tab.id)).toBeUndefined()
    expect(tab.store.doc).toBe(document)
    expect(app.backendForTab(other)).toBe(source)
    const binding = app.machines.project(tab, target)
    await app.renameTab(tab.id, 'Renamed draft')
    const renamed = app.tabs.get().find(candidate => candidate.id === tab.id)!
    expect(renamed.title).toBe('Renamed draft')
    expect(renamed.store).toBe(tab.store)
    expect(app.machines.project(renamed, target)).toBe(binding)
    const principal = vi.spyOn(target.connection.principalGeneration, 'get')
      .mockReturnValue(target.connection.principalGeneration.get() + 1)
    expect(app.machines.project(renamed, target)).toBeUndefined()
    principal.mockRestore()
    expect(app.machines.project(renamed, target)).toBe(binding)
    app.closeTab(renamed.id)
    expect(app.machines.project(renamed, target)).toBeUndefined()
  })

  it.each(['shared', 'shared-reconnect', 'reconnect-timeout', 'lost-response', 'refused', 'changed-uid', 'closed-document', 'dismissed',
    'wrong-environment', 'wrong-snapshot', 'wrong-version', 'unknown-needs', 'revision-conflict', 'expired', 'stale-before'] as const)(
    'applies a retained project review once and protects post-activation writes: %s', async (scenario) => {
      app = prepareWorkflowApp(new AppState())
      loadDinksterSchemas()
      const backend = app.backends.get()[0]!
      const status = createSignal<'connected' | 'reconnecting'>('connected')
      vi.spyOn(backend.connection.status, 'get').mockImplementation(status.get)
      vi.spyOn(backend.connection.status, 'subscribe').mockImplementation(status.subscribe)
      const sourceId = 'a'.repeat(32)
      let activated = false
      let refreshed = false
      let uid = '48bb018e-5b17-4e68-bd81-c6412c4bcd72'
      const environmentId = () => activated && scenario === 'wrong-environment' ? 'c'.repeat(32)
        : sourceId
      const project = (): LibraryProject => ({ id: 'default', uid, name: 'Film', created: '2026-11-18T12:00:00Z',
        revision: activated ? 11 : 7, deleted: false,
        environment: { id: sourceId, lastSnapshot: '1', lastRunAt: '2026-11-18T12:00:00Z' } })
      vi.spyOn(backend.connection, 'getProject').mockImplementation(async () => project())
      vi.spyOn(backend.connection, 'activeEnvironment').mockImplementation(async () => ({ id: environmentId(),
        snapshot: activated ? scenario === 'wrong-snapshot' ? '5' : '4' : '2' }))
      vi.spyOn(backend.connection, 'projectNeeds').mockImplementation(async () => ({
        packs: scenario === 'shared' ? [] : [{ pack: 'newpack', version: '2.1' }],
        extra: activated ? ['kept', 'other-window'] : ['kept'],
        unknown: refreshed || activated && scenario === 'unknown-needs' ? [{ scope: 'local', id: 'unreadable' }] : [],
        installed: [{ pack: 'kept', version: '1.0' }, ...(activated ? [{ pack: 'newpack', version: scenario === 'wrong-version' ? '2.0' : '2.1' }] : [])],
      }))
      vi.spyOn(backend.connection.api.packs, 'planInstall').mockResolvedValue({ plan: { format: 'dinkster.project-pack-plan/1', sources: { packs: [{ pack: 'newpack', version: '2.1' }] } }, preparation: 'retained', scope: 'every-project',
        confirmation: 'opaque', review: 'Reviewed software', expiresInSeconds: 900 })
      const tab = await open(docJson('apply-project', ['std.a']))
      await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'newpack', version: '2.1' }])
      const review = app.projectNeeds.projectNeedsReview.get()!
      const prepared = await app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined)
      let installations = 0
      vi.spyOn(backend.connection.api.packs, 'apply').mockImplementation(async () => {
        installations++
        if (scenario === 'lost-response') throw new TypeError('connection lost')
        if (scenario === 'refused') throw new PackInstallError(409, { error: 'plan-stale' })
        activated = true
        if (scenario === 'reconnect-timeout') status.set('reconnecting')
        if (scenario.endsWith('-reconnect')) {
          status.set('reconnecting')
          setTimeout(() => status.set('connected'), 20)
        }
        loadDinksterSchemas()
        await app.projectNeeds.checkProjectNeeds(backend)
        if (scenario === 'changed-uid') uid = '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457'
        if (scenario === 'closed-document') app.closeTab(tab.id)
        if (scenario === 'dismissed') app.projectNeeds.projectNeedsReview.set(undefined)
        return { current: 4 }
      })
      let saved: readonly string[] = ['kept']
      vi.spyOn(backend.connection, 'setProjectExtraPacks').mockImplementation(async (id, extra, revision) => {
        if (scenario === 'revision-conflict') throw new Error('revision conflict')
        if (id !== 'default' || revision !== 11) throw new Error('wrong project revision')
        saved = extra
        return { ...project(), revision: 12 }
      })
      vi.spyOn(app, 'refreshBackendSchemas').mockImplementation(async () => {
        refreshed = true
        await app.projectNeeds.checkProjectNeeds(backend)
      })
      if (scenario === 'expired') vi.spyOn(performance, 'now').mockReturnValue(prepared.expiresAt + 1)
      if (scenario === 'stale-before') uid = '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457'
      if (scenario === 'shared' || scenario.endsWith('-reconnect')) {
        await app.projectNeeds.applyReviewedProjectPacks(review, prepared)
        expect(saved).toEqual(['kept', 'newpack', 'other-window'])
        expect(app.projectNeeds.projectPackNotification.get()).toBeDefined()
        expect(app.projectNeeds.projectNeedsReview.get()?.needs.unknown).toEqual([{ scope: 'local', id: 'unreadable' }])
      } else {
        if (scenario === 'reconnect-timeout') {
          vi.useFakeTimers()
          const failed = expect(app.projectNeeds.applyReviewedProjectPacks(review, prepared)).rejects.toThrow('connection did not recover')
          await vi.advanceTimersByTimeAsync(15_000)
          await failed
        } else await expect(app.projectNeeds.applyReviewedProjectPacks(review, prepared)).rejects.toThrow()
        expect(saved).toEqual(['kept'])
        expect(app.projectNeeds.projectPackNotification.get()).toBeUndefined()
      }
      await expect(app.projectNeeds.applyReviewedProjectPacks(review, prepared)).rejects.toThrow()
      expect(installations).toBe(['expired', 'stale-before'].includes(scenario) ? 0 : 1)
      if (scenario === 'lost-response') {
        await app.projectNeeds.checkProjectNeeds(backend)
        const reopened = app.projectNeeds.projectNeedsReview.get()!
        await expect(app.projectNeeds.enableReviewedProjectPacks(reopened)).rejects.toThrow('Do not install again')
        expect(saved).toEqual(['kept'])
        await expect(app.projectNeeds.reviewProjectPackInstallation(reopened, new AbortController().signal, () => undefined, 'every-project'))
          .rejects.toThrow('Do not install again')
        expect(installations).toBe(1)
      }
    })

  it('finds affected projects across pages, excluding unused environments without treating unknown needs as safe', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    const environment = { id: 'a'.repeat(32), snapshot: '2' }
    const base = { created: '2026-11-18T12:00:00Z', revision: 7, deleted: false,
      environment: { id: environment.id, lastSnapshot: '1', lastRunAt: '2026-11-18T12:00:00Z' } }
    const project = { ...base, id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film' }
    const workflow = { ...base, id: 'workflow', name: 'Workflow user' }
    const extra = { ...base, id: 'extra', name: 'Extra pack user' }
    const untouched = { ...base, id: 'untouched', name: 'Unaffected' }
    const other = { ...base, id: 'other', name: 'Other environment', environment: { ...base.environment, id: 'b'.repeat(32) } }
    let projects: LibraryProject[] = [project, workflow, extra, untouched, other]
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue(project)
    const selectedNeeds = { packs: [], extra: ['added'], unknown: [], installed: [] }
    let unknown = false
    let mutateNeeds = false
    let extraReads = 0
    vi.spyOn(backend.connection, 'projectNeeds').mockImplementation(async (id) => {
      if (id === project.id) return selectedNeeds
      if (id === extra.id && mutateNeeds) return { packs: [], extra: extraReads++ === 0 ? ['added'] : ['unchanged'], installed: [], unknown: [] }
      if (id === other.id) throw new Error('must not inspect a different environment')
      return { packs: id === workflow.id ? [{ pack: 'replaced', version: '1.0' }] : [],
        extra: id === extra.id || id === 'unused' ? ['added'] : ['unchanged'], installed: [],
        unknown: unknown ? [{ scope: 'local', id: 'unreadable' }] : [] }
    })
    let mutateList = false
    vi.spyOn(backend.connection, 'listProjects').mockImplementation(async (cursor) => {
      if (mutateList) { projects = projects.map((item) => item.id === extra.id ? { ...item, revision: item.revision + 1 } : item) }
      return cursor === undefined ? { items: projects.slice(0, 2), cursor: 'second' }
        : { items: projects.slice(2), cursor: null }
    })
    vi.spyOn(backend.connection, 'activeEnvironment').mockResolvedValue(environment)
    const changes = [
      { pack: 'added', kind: 'added' as const, sourceChanged: true, dependenciesChanged: false },
      { pack: 'replaced', kind: 'changed' as const, sourceChanged: false, dependenciesChanged: true },
    ]
    let impact: typeof changes | null | undefined = changes
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockImplementation(async () => ({
      plan: { format: 'dinkster.project-pack-plan/1', sources: { packs: [{ pack: 'added', version: '2.0' }] }, ...(impact === undefined ? {} : { packChanges: impact }) },
      preparation: 'retained', scope: 'every-project', confirmation: 'opaque', review: 'Reviewed software', expiresInSeconds: 900,
    }))
    await app.projectNeeds.checkProjectNeeds(backend)
    const review = app.projectNeeds.projectNeedsReview.get()!
    const prepare = () => app.projectNeeds.reviewProjectPackInstallation(review, new AbortController().signal, () => undefined)
    expect((await prepare()).affectedProjects?.map(({ id }) => id)).toEqual(['extra', 'workflow'])
    unknown = true
    expect((await prepare()).affectedProjects).toBeNull()
    unknown = false
    projects = [...projects,
      { ...base, id: 'unbound', name: 'Unbound', environment: null },
      { ...base, id: 'unused', name: 'Never run', environment: { ...base.environment, lastSnapshot: null, lastRunAt: null } },
    ]
    expect((await prepare()).affectedProjects?.map(({ id }) => id)).toEqual(['extra', 'workflow'])
    for (const missing of [undefined, null]) {
      impact = missing
      expect((await prepare()).affectedProjects).toBeNull()
    }
    impact = []
    expect((await prepare()).affectedProjects).toEqual([])
    impact = changes
    mutateNeeds = true
    await expect(prepare()).rejects.toThrow('changed')
    mutateNeeds = false
    mutateList = true
    await expect(prepare()).rejects.toThrow('changed')
    mutateList = false
    let clock = 1000
    let scanTime = 449_999
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    vi.spyOn(backend.connection, 'listProjects').mockImplementation(async () => {
      clock += scanTime
      return { items: projects, cursor: null }
    })
    const almostExpired = await prepare()
    expect(almostExpired.expiresAt - performance.now()).toBe(2)
    clock = 1000
    scanTime = 450_000
    await expect(prepare()).rejects.toThrow(/expired/)
  })

  it('refuses unknown project needs before preparing software', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
    let prepared = false
    vi.spyOn(backend.connection.api.packs, 'planInstall').mockImplementation(async () => { prepared = true; throw new Error('unexpected preparation') })
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [{ pack: 'absent', version: null }], unknown: [{ scope: 'local', id: 'unreadable' }], extra: [], installed: [],
    })
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'absent', version: '3.0' }])
    await expect(app.projectNeeds.reviewProjectPackInstallation(app.projectNeeds.projectNeedsReview.get()!, new AbortController().signal, () => undefined)).rejects.toMatchObject({ failure: { key: 'projectNeeds.identifiedNeedsRequired' } })
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [{ pack: 'absent', version: '3.0' }], extra: [], installed: [], unknown: [],
    })
    await app.projectNeeds.checkProjectNeeds(backend, [{ pack: 'absent', version: '3.0' }])
    expect(app.projectNeeds.projectNeedsReview.get()!.errors).toEqual([])
    vi.spyOn(backend.connection, 'projectNeeds').mockResolvedValue({
      packs: [{ pack: 'absent', version: '3.0' }], extra: [], unknown: [],
    })
    const previousReview = app.projectNeeds.projectNeedsReview.get()
    await expect(app.projectNeeds.checkProjectNeeds(backend)).rejects.toThrow('Could not check which node packs this project needs. Nothing was changed.')
    expect(app.projectNeeds.projectNeedsReview.get()).toBe(previousReview)
    expect(prepared).toBe(false)
  })

  it('discards needs for a workflow replaced during the read', async () => {
    app = prepareWorkflowApp(new AppState())
    loadDinksterSchemas()
    const backend = app.backends.get()[0]!
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'getProject').mockResolvedValue({ id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film', created: '2026-11-18T12:00:00Z', revision: 7, deleted: false })
    let finish!: (needs: { packs: []; extra: string[]; installed: []; unknown: [] }) => void
    vi.spyOn(backend.connection, 'projectNeeds').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    await open(docJson('stale-needs', ['std.a']))
    const checking = app.projectNeeds.checkProjectNeeds(backend)
    await Promise.resolve()
    const resolveOld = finish
    await open(docJson('stale-needs', ['std.b']))
    resolveOld({ packs: [], extra: ['missing'], installed: [], unknown: [] })
    await checking
    expect(app.projectNeeds.projectNeedsReview.get()).toBeUndefined()
  })
})
