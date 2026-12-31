
/**
 * Durable run history orchestration: the runs collection source maps the
 * search box onto the server's EXACT filter vocabulary (never filtering a
 * loaded page), activation reopens the exact producing workflow via
 * sourceDocument, and the delete/clear affordances remove RECORDS only.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asConnectionId, asNodeId, asPromptId, diag, messagePlainText, registerCatalog, setLocale, DINKSTER_SCHEMA_WIRE_VERSION, type DinksterNodesPayload, type ExecutionRef } from '@dinkster/core'
import { buildDinksterRegistry, type HistoryRunRecord } from '@dinkster/client'
import { AppState, LIBRARY_SCOPE, type Backend, type Tab } from '../src/app-state.js'
import { groupNoOpHistoryRuns, historySource, runIdOfEntry, runsFilterOf, runsSource } from '../src/collections.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { compilerProblemMessage } from '../src/problem-display.js'
import chinese from '../src/locales/zh.json'

// AppState builds its WS url from the page origin; give the node test env one.
;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const INT = { kind: 'concrete', types: ['INT'] }
const nodesPayload: DinksterNodesPayload = {
  dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
  nodes: {
    'std.math.add_ints': {
      nodeType: 'std.math.add_ints', schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, version: 1,
      displayName: 'Add Ints', category: 'math', description: '', idempotent: true,
      body: [
        { kind: 'input', id: 'a', required: true, type: INT },
        { kind: 'input', id: 'b', required: true, default: 1, type: INT },
        { kind: 'output', id: 'sum', type: INT },
      ],
    },
  },
}

const DIGEST = 'blake3:' + 'a'.repeat(64)

const run = (over: Partial<HistoryRunRecord> = {}): HistoryRunRecord => ({
  runId: 'run-1',
  jobRef: 'run-1',
  scope: LIBRARY_SCOPE,
  clientId: 'cid',
  jobId: 'job-1',
  state: 'completed',
  priority: 0,
  submittedAt: 1,
  finishedAt: 3,
  executed: 2,
  cached: 1,
  skipped: 0,
  sourceDocument: DIGEST,
  ...over,
})

/** A run recorded from an unstamped submission (sourceDocument OMITTED). */
const unstamped = (over: Partial<HistoryRunRecord> = {}): HistoryRunRecord => {
  const { sourceDocument: _omitted, ...rest } = run(over)
  return rest
}

const CHAIN_DOC = {
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'lineage-history-test',
  root: 'g0',
  graphs: {
    g0: {
      id: 'g0',
      name: 'root',
      nodes: { n0: { id: 'n0', type: 'std.math.add_ints', values: { a: 3, b: 4 } } },
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 1,
    },
  },
  view: { graphs: { g0: { nodes: { n0: { position: { x: 0, y: 0 } } } } } },
}

let app: AppState

beforeEach(() => {
  app = createWorkflowApp(null)
})

afterEach(() => {
  app.dispose()
  setLocale('en')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** A native backend with live schemas and an open tab targeted at it. */
async function nativeSetup(added = app.addBackend('http://native:8000', 'Native', false, 'dinkster')): Promise<{ backend: Extract<Backend, { protocol: 'dinkster' }>; tab: Tab }> {
  if (!added || added.protocol !== 'dinkster') throw new Error('addBackend rejected')
  vi.spyOn(added.connection.api.identity, 'authority').mockResolvedValue({
    principalId: 'history-user', local: false, grants: { local: ['history:read', 'jobs:cancel'] }, sessionId: null,
  })
  vi.spyOn(added.connection, 'getProject').mockImplementation(async id => ({
    id, name: 'Project', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false, accountProject: null,
  }))
  added.registry.set(buildDinksterRegistry(added.id, nodesPayload))
  app.registry.set(buildDinksterRegistry(app.connection.id, nodesPayload))
  expect((await app.openDocument(CHAIN_DOC, 'Chain'))).toEqual([])
  const tab = app.activeTab()!
  app.setTabTarget(tab.id, added.id)
  return { backend: added, tab }
}

describe('runsFilterOf', () => {
  it('maps the query onto exact server filters, never free text', () => {
    expect(runsFilterOf('')).toEqual({})
    expect(runsFilterOf('  ')).toEqual({})
    expect(runsFilterOf('completed')).toEqual({ state: 'completed' })
    expect(runsFilterOf('FAIL')).toEqual({ state: 'failed' })
    expect(runsFilterOf('can')).toEqual({ state: 'cancelled' })
    expect(runsFilterOf('int')).toEqual({ state: 'interrupted' })
    expect(runsFilterOf(DIGEST)).toEqual({ sourceDocument: DIGEST })
  })

  it('ambiguous or unmatchable text maps to nothing (empty result, not a fake search)', () => {
    expect(runsFilterOf('c')).toBeUndefined() // completed/cancelled both match
    expect(runsFilterOf('xyz')).toBeUndefined()
    expect(runsFilterOf('blake3:tooshort')).toBeUndefined()
  })
})

describe('groupNoOpHistoryRuns', () => {
  const noop = (id: string, over: Partial<HistoryRunRecord> = {}): HistoryRunRecord =>
    run({ runId: id, jobId: id, executed: 0, cached: 3, ...over })

  it('groups consecutive successful no-op runs by exact source document and keeps newest-first chronology', () => {
    const rows = groupNoOpHistoryRuns([
      noop('newest', { finishedAt: 30 }),
      noop('middle', { finishedAt: 20 }),
      noop('oldest', { finishedAt: 10 }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.latest.runId).toBe('newest')
    expect(rows[0]!.members.map((member) => member.runId)).toEqual(['newest', 'middle', 'oldest'])
    expect(rows[0]!.id).toBe(`noop:${DIGEST}:oldest`)
  })

  it('breaks groups at an intervening executed run, even for the same document', () => {
    const rows = groupNoOpHistoryRuns([
      noop('new'),
      run({ runId: 'executed', jobId: 'executed', sourceDocument: DIGEST }),
      noop('old'),
    ])
    expect(rows.map((row) => row.members.map((member) => member.runId))).toEqual([
      ['new'], ['executed'], ['old'],
    ])
  })

  it('does not classify a zero-executed, zero-cached completion as a no-op group member', () => {
    const rows = groupNoOpHistoryRuns([
      noop('new'),
      run({ runId: 'empty', jobId: 'empty', executed: 0, cached: 0 }),
      noop('old'),
    ])
    expect(rows.map((row) => row.members.map((member) => member.runId))).toEqual([
      ['new'], ['empty'], ['old'],
    ])
  })

  it('does not group different document identities or unstamped no-op runs', () => {
    const other = 'blake3:' + 'b'.repeat(64)
    const rows = groupNoOpHistoryRuns([
      noop('a'),
      noop('b', { sourceDocument: other }),
      unstamped({ runId: 'c', jobId: 'c', executed: 0, cached: 2 }),
      unstamped({ runId: 'd', jobId: 'd', executed: 0, cached: 2 }),
    ])
    expect(rows).toHaveLength(4)
    expect(rows.every((row) => row.members.length === 1)).toBe(true)
  })

  it.each(['failed', 'cancelled', 'interrupted'] as const)('keeps %s runs individual and makes them a group boundary', (state) => {
    const rows = groupNoOpHistoryRuns([
      noop('new'),
      run({ runId: state, jobId: state, state, executed: 0, cached: 3 }),
      noop('old'),
    ])
    expect(rows.map((row) => [row.latest.state, row.members.length])).toEqual([
      ['completed', 1], [state, 1], ['completed', 1],
    ])
  })

  it('shows a running state in the live execution line', async () => {
    const ref: ExecutionRef = {
      connection: asConnectionId('http://live'),
      prompt: asPromptId('still-running'),
    }
    app.store.apply({ kind: 'started', execution: ref, timestamp: 1 })
    const live = await historySource(app).page({ query: '', limit: 10 })
    expect(live.items).toHaveLength(1)
    expect(live.items[0]!.subtitle).toMatch(/^Running, /)
  })
})

describe('runsSource', () => {
  it('lists and reopens the exact producing workflow in its linked history scope', async () => {
    const { backend } = await nativeSetup()
    const accountProject = { issuer: 'https://identity.example', id: '11111111-2222-4333-8444-555555555555' }
    const scope = `project:${accountProject.id}`
    vi.mocked(backend.connection.api.identity.authority).mockResolvedValue({
      principalId: 'history-user', local: false, grants: { [scope]: ['history:read'] }, sessionId: null,
    })
    vi.mocked(backend.connection.getProject).mockImplementation(async id => ({
      id, name: 'Linked', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false, accountProject,
    }))
    vi.spyOn(backend.connection, 'listHistory').mockImplementation(async request => ({
      records: request.scope === scope ? [run({ scope })] : [],
    }))
    vi.spyOn(backend.connection, 'getHistoryRun').mockImplementation(async (id, requestedScope) =>
      requestedScope === scope && id === 'run-1' ? run({ scope }) : undefined)
    vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(CHAIN_DOC))
    const page = await runsSource(app).page({ query: '', limit: 24 })
    expect(page.items.map(item => item.id)).toEqual(['run-1'])
    expect(await app.openRunWorkflow(page.items[0]!.id, backend.id)).toBe(true)
    expect(app.activeTab()?.store.doc.lineage).toBe(CHAIN_DOC.lineage)
  })

  it('discards an old page and its continuation when the project link changes', async () => {
    const { backend } = await nativeSetup()
    let release!: (page: { records: HistoryRunRecord[]; cursor: string }) => void
    vi.spyOn(backend.connection, 'listHistory').mockImplementation(() => new Promise(resolve => { release = resolve }))
    const source = runsSource(app)
    const previous = source.readIdentity!()
    const reading = source.page({ query: '', limit: 24 })
    const refused = expect(reading).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(release).toBeDefined())
    backend.connection.ingest({ type: 'library_changed', kinds: ['project'] })
    release({ records: [run()], cursor: 'old-project-page' })
    await refused
    expect(source.readIdentity!().key).not.toBe(previous.key)
  })

  it('shows state and compact time without ids or seconds in durable and live runs', async () => {
    const { backend } = await nativeSetup()
    const today = new Date(2026, 10, 27, 16, 47, 17)
    const yesterday = new Date(2026, 10, 26, 23, 59, 43)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 27, 18))
    try {
      vi.spyOn(backend.connection, 'listHistory').mockResolvedValue({ records: [
        run({ runId: 'today', jobId: 'job-today', startedAt: today.getTime() / 1000, finishedAt: today.getTime() / 1000 }),
        run({ runId: 'yesterday', jobId: 'job-yesterday', finishedAt: yesterday.getTime() / 1000 }),
      ] })
      const time = today.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })
      const date = yesterday.toLocaleDateString('en', { year: 'numeric', month: 'numeric', day: 'numeric' })
      const rows = await runsSource(app).page({ query: '', limit: 24 })
      expect(rows.items.map((entry) => entry.subtitle)).toEqual([
        `Completed, today, ${time}`, `Completed, ${date}`,
      ])
      expect(rows.items[0]!.details!.find((detail) => detail.label === 'started')!.text).not.toContain(':17')
      const ref = { connection: backend.id, prompt: asPromptId('live-time') }
      app.store.apply({ kind: 'started', execution: ref, timestamp: today.getTime() })
      const live = await historySource(app).page({ query: '', limit: 24 })
      expect(live.items[0]!.subtitle).toBe(`Running, today, ${time}`)
      expect(live.items[0]!.details!.find((detail) => detail.label === 'started')!.text).not.toContain(':17')
    } finally {
      vi.useRealTimers()
    }
  })

  it('pages /api/history with the mapped filter and maps records to entries', async () => {
    const { backend } = (await nativeSetup())
    const list = vi.spyOn(backend.connection, 'listHistory').mockResolvedValue({
      records: [
        run({ principalId: 'queue-agent', principalKind: 'agent', nodeReceipts: [
          { nodeId: 'loader', disposition: 'executed', executionArm: 'native', worker: 'local' },
          { nodeId: 'sampler', disposition: 'cached', executionArm: 'comfyui', provider: 'vision.depth.v3', pack: 'dinkster-vision-depth-anything-v3', worker: 'render-box' },
        ] }),
        unstamped({ runId: 'run-2', state: 'failed', error: { kind: 'execution', message: 'node blew up' } }),
      ],
      cursor: 'c1',
    })
    // Cursors are backend-owned (AP6): the source hands out an encoded
    // continuation and decodes it back to the raw server cursor.
    const page = await runsSource(app).page({
      query: 'completed',
      limit: 24,
      cursor: JSON.stringify([backend.id, 'c0']),
    })
    expect(list).toHaveBeenCalledWith({
      scope: LIBRARY_SCOPE,
      state: 'completed',
      limit: 24,
      cursor: 'c0',
    })
    expect(page.cursor).toBe(JSON.stringify([backend.id, 'c1']))
    expect(page.items.map((i) => i.id)).toEqual(['run-1', 'run-2'])
    const stamped = page.items[0]!
    expect(stamped.subtitle).toMatch(/^Completed, /)
    expect(stamped.badges ?? []).toEqual([])
    expect(JSON.parse(stamped.diagnostics!)).toMatchObject({ jobId: 'job-1', clientId: 'cid', sourceDocument: DIGEST })
    expect(stamped.details?.map((detail) => detail.label)).not.toEqual(expect.arrayContaining(['run id', 'job id', 'client', 'source document']))
    // Stamped runs carry the explicit open action (click is select-only:
    // click-as-activation would make delete unreachable); unstamped runs
    // have nothing to open, so delete stands alone.
    expect(stamped.actions).toEqual([
      { id: 'open', label: 'Open workflow' },
      { id: 'delete', label: 'Delete record' },
    ])
    const failed = page.items[1]!
    expect(failed.actions).toEqual([{ id: 'delete', label: 'Delete record' }])
    expect(failed.subtitle).toMatch(/^Failed, /)
    expect(JSON.parse(failed.diagnostics!)).toMatchObject({ error: { message: 'node blew up' } })
  })

  it('projects a collapsed no-op row with a count and expandable individual entries', async () => {
    const { backend } = (await nativeSetup())
    vi.spyOn(backend.connection, 'listHistory').mockResolvedValue({
      records: [
        run({ runId: 'run-new', jobId: 'job-new', finishedAt: 30, executed: 0, cached: 2 }),
        run({ runId: 'run-old', jobId: 'job-old', finishedAt: 20, executed: 0, cached: 2 }),
      ],
    })
    const page = await runsSource(app).page({ query: '', limit: 24 })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]!.subtitle).not.toContain('job-new')
    expect(page.items[0]!.subtitle).toContain('2 runs')
    expect(page.items[0]!.children?.map((entry) => entry.id)).toEqual(['run-new', 'run-old'])
    expect(runIdOfEntry(page.items[0]!)).toBe('run-new')
  })

  it('keeps interruption diagnostics and a stamped-only Resubmit action', async () => {
    const { backend } = (await nativeSetup())
    vi.spyOn(backend.connection, 'listHistory').mockResolvedValue({
      records: [
        run({
          runId: 'int-running', jobId: 'int-running', state: 'interrupted', executed: 0, cached: 0,
          error: { kind: 'interrupted', phase: 'running', message: 'the server exited while this job was running; it was not re-run - resubmit it to run it' },
        }),
        unstamped({
          runId: 'int-queued', jobId: 'int-queued', state: 'interrupted', executed: 0, cached: 0,
          error: { kind: 'interrupted', phase: 'queued', message: 'the server exited before this job started; it was not re-run - resubmit it to run it' },
        }),
      ],
    })
    const page = await runsSource(app).page({ query: '', limit: 24 })
    const wasRunning = page.items[0]!
    expect(wasRunning.title).toBe('Interrupted run')
    expect(wasRunning.subtitle).toMatch(/^Interrupted, /)
    expect(JSON.parse(wasRunning.diagnostics!)).toMatchObject({ error: { phase: 'running' } })
    // Resubmit only on stamped records: unstamped ones have no document to resubmit.
    expect(wasRunning.actions).toEqual([
      { id: 'resubmit', label: 'Resubmit' },
      { id: 'open', label: 'Open workflow' },
      { id: 'delete', label: 'Delete record' },
    ])
    const neverStarted = page.items[1]!
    expect(neverStarted.subtitle).toMatch(/^Interrupted, /)
    expect(JSON.parse(neverStarted.diagnostics!)).toMatchObject({ error: { phase: 'queued' } })
    expect(neverStarted.actions).toEqual([{ id: 'delete', label: 'Delete record' }])
  })

})

describe('openRunWorkflow', () => {
  it.each([
    { sourceTitle: 'Source title', workflowName: 'Recorded name', year: 2026, expected: 'Source title' },
    { sourceTitle: undefined, workflowName: 'Recorded name', year: 2026, expected: 'Recorded name' },
    { sourceTitle: undefined, workflowName: undefined, year: 2026, expected: 'Run, Dec 22, 10:45 PM' },
    { sourceTitle: '  ', workflowName: '', year: 2026, expected: 'Run, Dec 22, 10:45 PM' },
    { sourceTitle: undefined, workflowName: undefined, year: 2025, expected: 'Run, Dec 22, 2025, 10:45 PM' },
  ])('opens the exact source on its backend without ids in its title: $sourceTitle / $workflowName / $year', async ({ sourceTitle, workflowName, year, expected }) => {
    const { backend } = (await nativeSetup())
    vi.setSystemTime(new Date(2026, 11, 25, 12))
    const submittedAt = new Date(year, 11, 22, 22, 45).getTime() / 1000
    vi.spyOn(backend.connection, 'getHistoryRun').mockResolvedValue(run({
      ...(workflowName === undefined ? {} : { workflowName }), submittedAt,
    }))
    const fetchAsset = vi
      .spyOn(backend.connection, 'fetchAssetText')
      .mockResolvedValue(JSON.stringify({ ...CHAIN_DOC, meta: { title: sourceTitle } }))

    expect(await app.openRunWorkflow('run-1', backend.id)).toBe(true)
    expect(fetchAsset).toHaveBeenCalledWith(DIGEST)
    const tab = app.activeTab()!
    expect(tab.title).toBe(expected)
    expect(app.backendForTab(tab).id).toBe(backend.id)
  })

  it('an unstamped run surfaces a visible problem instead of silently doing nothing', async () => {
    const { backend } = (await nativeSetup())
    vi.spyOn(backend.connection, 'getHistoryRun').mockResolvedValue(unstamped())
    const fetchAsset = vi.spyOn(backend.connection, 'fetchAssetText')
    expect(await app.openRunWorkflow('run-1', backend.id)).toBe(false)
    expect(fetchAsset).not.toHaveBeenCalled()
    expect(app.problems.get().some((d) => d.code === 'history.unstamped')).toBe(true)
  })

  it('transport failures land in Problems', async () => {
    const { backend } = (await nativeSetup())
    vi.spyOn(backend.connection, 'getHistoryRun').mockRejectedValue(new Error('boom'))
    expect(await app.openRunWorkflow('run-1', backend.id)).toBe(false)
    expect(app.problems.get().some((d) => d.code === 'history.openFailed')).toBe(true)
  })
})

describe('resubmitRunWorkflow', () => {
  const interrupted = (over: Partial<HistoryRunRecord> = {}): HistoryRunRecord =>
    run({
      state: 'interrupted', executed: 0, cached: 0,
      error: { kind: 'interrupted', phase: 'queued', message: 'the server exited before this job started; it was not re-run - resubmit it to run it' },
      ...over,
    })

  it('reopens the producing document and queues a FRESH submission through the normal pipeline', async () => {
    const { backend } = await nativeSetup(app.backends.get()[0]!)
    vi.spyOn(backend.connection, 'getHistoryRun').mockResolvedValue(interrupted({ workflowName: 'Interrupted workflow' }))
    vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(CHAIN_DOC))
    vi.spyOn(backend.connection, 'uploadAsset').mockResolvedValue('blake3:' + 'c'.repeat(64))
    const submit = vi.spyOn(backend.connection, 'submit').mockResolvedValue({
      ok: false,
      diagnostics: [diag('error', 'validation', 'submit.expected', 'stop after POST')],
    })
    expect(await app.resubmitRunWorkflow('run-1', backend.id)).toBe(true)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(app.activeTab()?.title).toBe('Interrupted workflow')
  })

  it('a compile refusal keeps the reopened tab and its problems without submitting', async () => {
    const { backend } = await nativeSetup(app.backends.get()[0]!)
    // The producing document opens cleanly but its executed output depends
    // on a node type this backend does not resolve, so the queue refuses.
    const IMAGE = { kind: 'concrete', types: ['comfy.IMAGE'] }
    const comfyPayload: DinksterNodesPayload = {
      dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
      nodes: {
        'comfy.EmptyImage': {
          nodeType: 'comfy.EmptyImage', schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, version: 1, displayName: 'Empty Image',
          category: 'comfy/image', description: '', idempotent: true, aliases: ['EmptyImage'], pack: 'comfy',
          body: [
            ...['width', 'height', 'batch_size', 'color'].map((id) => ({ kind: 'input', id, type: INT, required: false, default: id === 'batch_size' ? 1 : id === 'color' ? 0 : 512 })),
            { kind: 'output', id: 'image', type: IMAGE },
          ],
        },
        'comfy.PreviewImage': {
          nodeType: 'comfy.PreviewImage', schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, version: 1, displayName: 'Preview Image',
          category: 'comfy/image', description: '', idempotent: false, aliases: ['PreviewImage'], outputNode: true, pack: 'comfy',
          body: [{ kind: 'input', id: 'images', type: IMAGE, required: true }],
        },
      },
    }
    backend.registry.set(buildDinksterRegistry(backend.id, comfyPayload))
    const unresolvedDoc = readFileSync(join(
      dirname(fileURLToPath(import.meta.url)), 'fixtures/unresolved-output-dependency.json',
    ), 'utf8')
    vi.spyOn(backend.connection, 'getHistoryRun').mockResolvedValue(interrupted())
    vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(unresolvedDoc)
    vi.spyOn(backend.connection, 'uploadAsset').mockResolvedValue('blake3:' + 'c'.repeat(64))
    const submit = vi.spyOn(backend.connection, 'submit')

    expect(await app.resubmitRunWorkflow('run-1', backend.id)).toBe(true)
    expect(submit).not.toHaveBeenCalled()
    // The reopened tab stays active so the user can inspect the refusal.
    expect(app.activeTab()?.title).toBe('Unresolved node feeding the executed output')
    expect(app.problems.get().some((d) => d.code === 'compile.schema.unknown')).toBe(true)
    expect(backend.registry.get()?.schemas.size).toBe(2)
  })

})

describe('delete and clear', () => {
  it('deleteHistoryRun removes the record and re-pages open collections', async () => {
    const { backend } = (await nativeSetup())
    let retained = true
    vi.spyOn(backend.connection, 'deleteHistoryRun').mockImplementation(async () => { retained = false; return true })
    const before = app.backendsTick.get()
    expect(await app.deleteHistoryRun('run-1', backend.id)).toBe(true)
    expect(retained).toBe(false)
    expect(app.backendsTick.get()).toBe(before + 1)
    retained = true
    vi.mocked(backend.connection.api.identity.authority).mockResolvedValue({
      principalId: 'history-user', local: false, grants: { local: ['history:read'], other: ['jobs:cancel'] }, sessionId: null,
    })
    await expect(app.deleteHistoryRun('run-2', backend.id)).rejects.toMatchObject({ status: 403 })
    expect(retained).toBe(true)
    const refusal = app.problems.get().find((problem) => problem.code === 'history.deleteFailed')!
    expect(messagePlainText(compilerProblemMessage(refusal, undefined, undefined)!)).toBe('You do not have permission to delete run history.')
    registerCatalog('zh', chinese)
    setLocale('zh')
    expect(messagePlainText(compilerProblemMessage(refusal, undefined, undefined)!)).toBe(chinese['history.permissionDenied'])
  })

  it('delete failures land in Problems', async () => {
    const { backend } = (await nativeSetup())
    vi.spyOn(backend.connection, 'deleteHistoryRun').mockRejectedValue(new Error('boom'))
    await expect(app.deleteHistoryRun('run-1', backend.id)).rejects.toThrow('boom')
    expect(app.problems.get().some((d) => d.code === 'history.deleteFailed')).toBe(true)
  })

  it('clear hides only confirmed-absent finished runs while preserving canvas results and pending runs', async () => {
    const { backend, tab } = (await nativeSetup())
    const compiled = app.compileTab(tab, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('n0') }] })!
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) throw new Error('fixture did not compile')
    const refs = ['gone', 'retained', 'unreadable', 'running', 'queued'].map((id) => ({ connection: backend.id, prompt: asPromptId(id) }))
    for (const ref of refs) {
      app.store.register(ref, compiled.artifact, 1, { jobRef: ref.prompt })
      if (ref.prompt !== 'queued') app.store.apply({ kind: 'started', execution: ref, timestamp: 2 })
      if (ref.prompt !== 'running' && ref.prompt !== 'queued') app.store.apply({ kind: 'completed', execution: ref, timestamp: 3 })
    }
    const other = { connection: app.connection.id, prompt: asPromptId('other-backend') }
    app.store.register(other, compiled.artifact, 1, { jobRef: 'other-backend' })
    app.store.apply({ kind: 'completed', execution: other, timestamp: 3 })
    const executions = app.store.executions.get()
    const clear = vi.spyOn(backend.connection, 'clearHistory').mockResolvedValue(7)
    vi.spyOn(backend.connection, 'getHistoryRun').mockImplementation(async (id) => {
      if (id === 'unreadable') throw new Error('read unavailable')
      return id === 'gone' ? undefined : run({ runId: id, jobId: id })
    })
    const before = app.backendsTick.get()
    expect(await app.clearRunHistory(backend.id)).toBe(7)
    expect(clear).toHaveBeenCalledWith({ scope: LIBRARY_SCOPE })
    expect(app.backendsTick.get()).toBe(before + 1)
    expect([...app.hiddenHistoryExecutions.get()]).toEqual([app.store.get(refs[0]!)!.key])
    expect(app.store.executions.get()).toBe(executions)
  })

  it('clear failures land in Problems and reject', async () => {
    const { backend } = (await nativeSetup())
    vi.spyOn(backend.connection, 'clearHistory').mockRejectedValue(new Error('boom'))
    await expect(app.clearRunHistory(backend.id)).rejects.toThrow('boom')
    expect(app.problems.get().some((d) => d.code === 'history.clearFailed')).toBe(true)
  })
})
