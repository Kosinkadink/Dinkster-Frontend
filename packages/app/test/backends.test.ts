import { prepareWorkflowApp } from './fixtures/workflow-app.js'
/**
 * Multi-backend tests: several ComfyUI servers behind ONE shared
 * ExecutionStore. Each backend owns its connection, schema registry, and
 * scoped client; a live tab targets one backend (view state), a frozen tab
 * follows its execution's connection. Nothing here is serialized.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asConnectionId, asPromptId, diag, DINKSTER_SCHEMA_WIRE_VERSION, resolveImportedNodePacks, setLocale, t, type ComfyTranslation, type DinksterNodesPayload, type ExecutionRef, type NodeSchema, boundaryOf, builtInWidgetLooks } from '@dinkster/core'
import { buildDinksterRegistry, EngineNotReadyError, type DinksterJobRecord, type ModelDownloadJob, type SchemaRegistry, type WorkerInfo } from '@dinkster/client'
import { buildScene, defaultTokens } from '@dinkster/canvas'
import { AppState, type Backend, type Tab } from '../src/app-state.js'
import { installAssetConsent } from '../src/dialog-requests.js'
import { historicalSchemas } from './historical-schemas.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { problemDisplay } from '../src/problem-display.js'
import { machineOccurrence } from '../src/run-machines.js'
import { executionRows } from '../src/execution-settings.js'
import { DinksterConnection } from '@dinkster/client'
import { savedWorkflow } from '../src/saved-workflow.js'

;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const root = join(dirname(fileURLToPath(import.meta.url)), '../../core')
const INT = { kind: 'concrete', types: ['INT'] }
const IMAGE = { kind: 'concrete', types: ['comfy.IMAGE'] }
const nodesPayload: DinksterNodesPayload = {
  schemaVersion: 1,
  epoch: 2,
  dinkster: { version: '0.0.1', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
  packs: { core: { displayName: 'Dinkster Core' }, comfy: { displayName: 'ComfyUI Compat', abbr: 'C1', color: '#4a7ab5' } },
  nodes: {
    'comfy.EmptyImage': {
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, nodeType: 'comfy.EmptyImage', version: 1, displayName: 'Empty Image',
      category: 'comfy/image', description: '', idempotent: true, aliases: ['EmptyImage'], pack: 'comfy',
      body: [
        ...['width', 'height', 'batch_size', 'color'].map((id) => ({ kind: 'input', id, type: INT, required: false, default: id === 'batch_size' ? 1 : id === 'color' ? 0 : 512 })),
        { kind: 'output', id: 'image', type: IMAGE },
      ],
    },
    'comfy.PreviewImage': {
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, nodeType: 'comfy.PreviewImage', version: 1, displayName: 'Preview Image',
      category: 'comfy/image', description: '', idempotent: false, aliases: ['PreviewImage'], outputNode: true, pack: 'comfy',
      body: [{ kind: 'input', id: 'images', type: IMAGE, required: true }],
    },
  },
}

let app: AppState
let basic: Tab

/** Add a backend without connecting; drive its registry directly. */
const addOffline = (url: string, label?: string): Backend => {
  const backend = app.addBackend(url, label, false)
  if (!backend) throw new Error('addBackend rejected')
  return backend
}

const registryFor = (backend: Backend): void => {
  backend.registry.set({
    connection: backend.id,
    hash: 'historical-routing-schemas',
    schemas: historicalSchemas,
    diagnostics: [],
    resolve: (type) => historicalSchemas.get(type),
  })
}

const choiceSchema = (options: readonly string[]): NodeSchema => ({
  type: 'Choice',
  displayName: 'Choice',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: [{
    kind: 'input',
    id: 'choice',
    type: { kind: 'concrete', name: 'STRING' },
    optional: false,
    widget: { widgetType: 'COMBO', options: { options } },
  }],
})

const choiceRegistry = (backend: Backend, options: readonly string[]): SchemaRegistry => {
  const schema = choiceSchema(options)
  return {
    connection: backend.id,
    hash: options.join(','),
    schemas: new Map([[schema.type, schema]]),
    diagnostics: [],
    resolve: (type) => type === schema.type ? schema : undefined,
  }
}

/** Register a completed-shape execution on a connection (no artifact). */
const foreignRun = (connection: string, prompt: string): ExecutionRef => {
  const ref: ExecutionRef = { connection: asConnectionId(connection), prompt: asPromptId(prompt) }
  app.store.apply({ kind: 'started', execution: ref, timestamp: 0 })
  return ref
}

function registerNativeRun(backend: Backend, ref: ExecutionRef): void {
  registryFor(backend)
  app.setTabTarget(basic.id, backend.id)
  const compiled = app.compileTab(basic)
  if (!compiled?.ok) throw new Error('Native run fixture did not compile')
  app.store.register(ref, compiled.artifact, 0, { jobRef: `job-${ref.prompt}` })
}

function sealedCompletion(
  backend: Backend, ref: ExecutionRef, job: DinksterJobRecord & { readonly state: 'completed' }, digests: readonly string[] = [],
): DinksterJobRecord {
  const jobRef = `job-${ref.prompt}`
  const outputs = job.outputs as Record<string, Record<string, unknown>> | undefined
  const sources = [
    ...Object.entries(outputs ?? {}).flatMap(([nodeId, values]) =>
      Object.keys(values).map((outputId) => ({ nodeId, outputId }))),
    ...(job.artifacts ?? []).map((artifact, index) => ({ nodeId: artifact.nodeId, artifact: { ...artifact, index } })),
  ]
  const offers = sources.map((source, index) => ({ ...source, scope: 'local' as const, jobRef, attemptId: 1,
    token: (index + 1).toString(16).padStart(32, '0'), publication: 1, complete: true, digests }))
  vi.spyOn(backend.connection, 'fetchTerminalResultAssets').mockResolvedValue({
    scope: 'local', jobRef, attemptId: 1, state: job.state, complete: true, offers,
  })
  return { ...job, jobRef, attemptId: 1 }
}

beforeEach(async () => {
  app = createWorkflowApp(null)
  for (const name of ['basic', 'subgraph']) {
    await app.openDocument(JSON.parse(readFileSync(join(root, `fixtures/workflows/seed-${name}.json`), 'utf8')), name)
  }
  basic = app.tabs.get().find((tab) => tab.id === 'lineage-seed-basic')!
})

// The FR8 tests spy on global fetch and superviseBackend; restore even when
// an assertion fails mid-test so a leaked spy cannot poison later tests.
afterEach(() => {
  app.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('default backend', () => {

  it('waits only for explicit catalog startup before checking or submitting a saved workflow once', async () => {
    const raw = { 3: { class_type: 'comfy.EmptyImage', inputs: { width: 17, height: 11, batch_size: 1, color: 0 } },
      5: { class_type: 'comfy.PreviewImage', inputs: { images: ['3', 0] } } }
    const starting = () => Response.json({ error: 'engine-not-ready', state: 'starting' }, { status: 503 })
    const composing = () => Response.json({ ...nodesPayload, nodes: {}, composing: true })
    const ready = () => Response.json(nodesPayload)
    const cases = [
      { name: 'listener and revalidation startup', catalogs: [starting, composing, ready, starting, composing, ready], reads: 6 },
      { name: 'slow managed startup', catalogs: [...Array.from({ length: 180 }, () => starting), composing, ready], reads: 183, advance: 46_000 },
      { name: 'ready check', catalogs: [ready], reads: 2, action: 'check' as const },
      ...['failed', 'stopped', 'unknown'].map(state => ({ name: state,
        catalogs: [() => Response.json({ error: 'engine-not-ready', state }, { status: 503 })], reads: 1, error: `state: ${state}` })),
      { name: 'plain 503', catalogs: [() => Response.json({ error: 'unavailable' }, { status: 503 })], reads: 1, error: '503' },
      { name: 'authorization', catalogs: [() => Response.json({ error: 'forbidden' }, { status: 403 })], reads: 1, error: '403' },
      { name: 'network', catalogs: [() => { throw new TypeError('offline') }], reads: 1, error: 'no answer' },
      { name: 'malformed', catalogs: [() => new Response('{')], reads: 1, error: 'JSON' },
      { name: 'incompatible', catalogs: [() => Response.json({ ...nodesPayload, dinkster: { schemaWire: 4 } })], reads: 1, error: 'wire version' },
      { name: 'startup bound', catalogs: [starting], error: 'did not finish starting within 10 minutes', waitUntil: 599_999, advance: 2 },
      { name: 'pending read after startup', catalogs: [starting, () => new Promise<Response>(() => {})], reads: 2, error: 'request timed out after 30 seconds' },
      { name: 'cancel startup', catalogs: [starting], reads: 1, cancel: true, error: 'AbortError' },
      { name: 'cancel pending read', catalogs: [() => new Promise<Response>(() => {})], reads: 1, cancel: true, error: 'AbortError' },
      { name: 'submitted refusal', catalogs: [ready], reads: 2, refused: true },
    ]
    vi.useFakeTimers()
    try {
      for (const scenario of cases) {
        let reads = 0, posts = 0, checks = 0
        const connection = new DinksterConnection({ id: app.connection.id, baseUrl: 'https://engine', clientId: 'cli',
          project: 'film', jobIdFactory: () => 'once', fetchFn: async (url, init) => {
            const path = new URL(url).pathname
            if (path === '/api/nodes') return scenario.catalogs[Math.min(reads++, scenario.catalogs.length - 1)]!()
            if (path === '/api/workflows/check') { checks++; return Response.json({ checked: true }) }
            if (path === '/api/jobs') {
              posts++
              return 'refused' in scenario ? starting() : Response.json({ jobRef: 'run' }, { status: 202 })
            }
            if (path === '/api/jobs/cli/once') return Response.json({ clientId: 'cli', jobId: 'once', jobRef: 'run', state: 'completed' })
            throw new Error(`${init?.method} ${url}`)
          } })
        let settled = false
        const outcome = savedWorkflow(connection, raw, { kind: 'full' }, scenario.name, 'action' in scenario ? scenario.action : 'run', 'once')
          .then(result => ({ result, error: '' }), error => ({ result: undefined, error: String(error) }))
          .finally(() => { settled = true })
        if ('cancel' in scenario) setTimeout(() => connection.disconnect(), 125)
        if ('waitUntil' in scenario) {
          await vi.advanceTimersByTimeAsync(scenario.waitUntil)
          expect(settled, scenario.name).toBe(false)
          expect(posts + checks, scenario.name).toBe(0)
        }
        await vi.advanceTimersByTimeAsync('advance' in scenario ? scenario.advance : 31_000)
        const result = await outcome
        if ('error' in scenario) {
          expect(result.error, scenario.name).toContain(scenario.error)
          expect(posts + checks, scenario.name).toBe(0)
        } else {
          expect(result.error, scenario.name).toBe('')
          expect(result.result, scenario.name).toMatchObject({ ok: !('refused' in scenario) })
          expect(posts, scenario.name).toBe('action' in scenario ? 0 : 1)
          expect(checks, scenario.name).toBe('action' in scenario ? 1 : 0)
        }
        if ('reads' in scenario) expect(reads, scenario.name).toBe(scenario.reads)
        connection.disconnect()
      }
    } finally { vi.useRealTimers() }
  })

  it('sends the GUI subgraph request for a saved file and recovers a lost acceptance without reposting', async () => {
    const raw = JSON.parse(readFileSync(join(root, 'fixtures/workflows/exec-subgraph.json'), 'utf8'))
    raw.graphs.g1.nodes.n0.type = 'comfy.EmptyImage'
    raw.graphs.g1.boundary.body[1].binds.port = 'image'
    raw.graphs.g0.nodes.n1.type = 'comfy.PreviewImage'
    const original = structuredClone(raw)
    const requests: Record<string, unknown>[] = []
    let stale = false
    const connection = new DinksterConnection({ id: app.connection.id, clientId: 'cli', jobIdFactory: () => 'once',
      baseUrl: 'https://engine', project: 'film', fetchFn: async (url, init) => {
        const path = new URL(url).pathname
        if (path === '/api/nodes') return Response.json(stale ? { ...nodesPayload, epoch: 3 } : nodesPayload, { headers: { ETag: 'nodes-v2' } })
        if (path === '/api/jobs' || path === '/api/workflows/check') {
          requests.push(JSON.parse(String(init?.body)))
          if (path.endsWith('/check')) return Response.json({ checked: true })
          throw new TypeError('lost acknowledgement')
        }
        if (path === '/api/jobs/cli/once') return Response.json({ clientId: 'cli', jobId: 'once', jobRef: 'run', state: 'completed' })
        throw new Error(url)
      } })
    app.registry.set(await connection.fetchSchemas())
    await app.openDocument(raw, 'Example')
    const tab = app.activeTab()!
    const scope = { kind: 'full' } as const
    const gui = app.compileTab(tab, scope)
    if (!gui?.ok) throw new Error(JSON.stringify(gui))
    await connection.checkWorkflow(gui.artifact, { workflowName: 'Example', previews: { mode: 'off' } })
    expect(await savedWorkflow(connection, raw, scope, 'Example', 'check', 'once')).toMatchObject({ ok: true })
    expect(await savedWorkflow(connection, raw, scope, 'Example', 'run', 'once')).toMatchObject({ ok: true, jobRef: 'run', state: 'completed' })
    expect(requests[0]).toMatchObject({ project: 'film', targets: ['n1'] })
    expect(requests).toEqual([requests[0], requests[0], requests[0]])
    expect(raw).toEqual(original)
    const fetchSchemas = connection.fetchSchemas.bind(connection)
    vi.spyOn(connection, 'fetchSchemas').mockImplementation(options => {
      stale = options?.ifNoneMatch !== undefined
      return fetchSchemas(options)
    })
    expect(await savedWorkflow(connection, raw, scope, 'Example', 'run', 'once')).toMatchObject({
      ok: false, diagnostics: [{ code: 'submit.staleSchemas' }],
    })
    expect(requests).toHaveLength(3)
  })

  it('keeps catalog failure causes and version details for the editor, in plain words and out of Problems', async () => {
    let answer = () => Response.json({ schemaVersion: 1, dinkster: { version: '0.0.18', schemaWire: 1 }, nodes: {} })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input), 'http://test').pathname
      return path === '/api/nodes' ? answer() : path === '/api/extensions/snapshot' ? new Response('{') : Response.json({})
    })
    const backend = app.backends.get()[0]!
    await app.refreshBackendSchemas(backend)
    const detail = 'schema wire version mismatch: this build decodes 2 through 3; the server encodes 1; engine version 0.0.18'
    expect(backend.registry.get()).toBeUndefined()
    expect(backend.schemaState.get()).toMatchObject({ status: 'error', reason: 'older', failure: { key: 'catalog.nodesUnavailable', retryable: false, detail } })
    expect(app.problems.get().filter((problem) => problem.origin === 'schema')).toEqual([])
    const cases = [
      { reason: 'newer', answer: () => Response.json({ schemaVersion: 1, dinkster: { version: '0.0.19', schemaWire: 4 }, nodes: {} }) },
      { reason: 'incompatible', answer: () => Response.json({ schemaVersion: 1, nodes: {} }) },
      { reason: 'incompatible', answer: () => Response.json({ schemaVersion: 1, dinkster: { version: '0.0.20', schemaWire: '3' }, nodes: {} }) },
      { reason: 'access', answer: () => new Response(null, { status: 401 }), key: 'request.reason.access' },
      { reason: 'access', answer: () => new Response(null, { status: 403 }), key: 'request.reason.access' },
      { reason: 'server', answer: () => new Response(null, { status: 502 }), key: 'catalog.nodesUnavailable' },
      { reason: 'server', answer: () => Response.json({ message: 'Disk is full' }, { status: 500 }), key: 'catalog.nodesUnavailable' },
      { reason: 'unanswered', answer: () => { throw new TypeError('fetch failed') }, key: 'catalog.nodesUnavailable' },
      { reason: 'unreadable', answer: () => new Response('{') },
      { reason: 'packs', answer: () => Response.json({ schemaVersion: 1, dinkster: { version: '0.0.18', schemaWire: 2 }, nodes: {}, extensionSnapshotDigest: `sha256:${'a'.repeat(64)}` }) },
    ]
    for (const failure of cases) {
      answer = failure.answer
      await app.refreshBackendSchemas(backend)
      const state = backend.schemaState.get()
      expect(state).toMatchObject({ status: 'error', reason: failure.reason })
      if (state.status !== 'error') throw new Error('Expected failed catalog read')
      if ('key' in failure) expect(state.failure.key).toBe(failure.key)
      expect(state.failure.cause).toBeInstanceOf(Error)
      expect(state.failure.detail ?? '').not.toContain('Disk is full')
      expect(app.problems.get().filter((problem) => problem.origin === 'schema')).toEqual([])
      expect(backend.registry.get()).toBeUndefined()
    }
  })

  it('retires a catalog read when account discovery changes its principal and still reports current failures', async () => {
    let finishCatalog!: (response: Response) => void
    let failCatalog = false
    let principalRevision = 'local-account'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input), 'http://test').pathname
      if (path === '/api/account') return Response.json({ available: true, canStartSignIn: true,
        signInUnavailableReason: null, signedIn: false, profile: null, signIn: { state: 'idle' }, principalRevision })
      if (path === '/api/nodes') {
        if (failCatalog) return new Response(null, { status: 500 })
        return new Promise<Response>((resolve) => { finishCatalog = resolve })
      }
      return Response.json({})
    })
    const backend = app.backends.get()[0]!
    if (backend.protocol !== 'dinkster') throw new Error('native backend expected')
    await backend.connection.api.identity.account()
    const initial = app.refreshBackendSchemas(backend)
    await vi.waitFor(() => expect(finishCatalog).toBeTypeOf('function'))
    principalRevision = 'another-account'
    await backend.connection.api.identity.account()
    finishCatalog(Response.json(nodesPayload))
    await initial
    expect(backend.registry.get()).toBeUndefined()

    const current = app.refreshBackendSchemas(backend)
    await Promise.resolve()
    finishCatalog(Response.json(nodesPayload))
    await current
    expect(backend.registry.get()?.schemas.has('comfy.EmptyImage')).toBe(true)
    expect(backend.schemaState.get()).toEqual({ status: 'ready' })

    failCatalog = true
    await app.refreshBackendSchemas(backend)
    expect(backend.schemaState.get().status).toBe('error')
  })

  it('drops lookup, choice and scoped answers when the engine reports another account', async () => {
    let principal = 'account-a'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      const payload = url.endsWith('/api/account')
        ? { available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: true,
          profile: null, signIn: { state: 'idle' }, principalRevision: principal }
        : url.includes('/api/choices/') ? [principal]
        : url.endsWith('/api/lookups') ? { answer: principal } : { owner: principal }
      return new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } })
    })
    const backend = app.backends.get()[0]!
    if (backend.protocol !== 'dinkster') throw new Error('native backend expected')
    await backend.connection.api.identity.account()
    const call = { nodeType: 'test.node', node: 'test', function: 'pack.list', args: [] }
    expect(await backend.lookups.request(call)).toEqual({ state: 'ready', answer: 'account-a' })
    expect(await backend.scopedClient.remoteChoices('/api/choices/test')).toEqual(['account-a'])
    expect(await backend.scopedClient.query('/api/test', {})).toEqual({ owner: 'account-a' })
    principal = 'account-b'
    await backend.connection.api.identity.account()
    expect(backend.lookups.entry(call)).toBeUndefined()
    expect(await backend.lookups.request(call)).toEqual({ state: 'ready', answer: 'account-b' })
    expect(await backend.scopedClient.remoteChoices('/api/choices/test')).toEqual(['account-b'])
    expect(await backend.scopedClient.query('/api/test', {})).toEqual({ owner: 'account-b' })
  })

  it('is not removable', () => {
    const def = app.backends.get()[0]!
    app.removeBackend(def.id)
    expect(app.backends.get()[0]).toBe(def)
  })

})

// Scope preview and execution share one CompileInput builder so their
// capability-dependent closure decisions cannot diverge.
describe('compileInputForTab capabilities', () => {
  /** The fixture payload with the typedLiteral capability stamped on. */
  const withTypedLiteral = (payload: DinksterNodesPayload): DinksterNodesPayload => ({
    ...payload,
    dinkster: { ...(payload.dinkster as Record<string, unknown>), graphFeatures: ['typedLiteral'] },
  })

  it('uses the tab TARGET backend\'s capabilities, not the default backend\'s', () => {
    const def = app.backends.get()[0]!
    def.registry.set(buildDinksterRegistry(def.id, nodesPayload)) // default: no features
    const other = addOffline('http://other:8188', 'Other')
    other.registry.set(buildDinksterRegistry(other.id, withTypedLiteral(nodesPayload)))
    app.setTabTarget(basic.id, other.id)
    const input = app.compilePreviews.compileInputForTab(basic, { kind: 'full' })
    expect(input?.connection).toBe(other.id)
    expect(input?.graphFeatures).toEqual(['typedLiteral'])
  })
})

describe('addBackend / removeBackend', () => {

  it('stops download polling after unsubscribe inside an account reset while preserving other observers', async () => {
    vi.useFakeTimers()
    let principal = 'first'
    let reads = 0
    const requirement = { name: 'shared.safetensors', kind: 'model/checkpoint' }
    vi.stubGlobal('fetch', async (input: unknown) => {
      const path = new URL(String(input), 'http://example.test').pathname
      if (path === '/api/account') return Response.json({ available: true, canStartSignIn: true,
        signInUnavailableReason: null, signedIn: false, profile: null, signIn: { state: 'idle' }, principalRevision: principal })
      if (path === '/api/models/downloads') {
        reads++
        return Response.json({ instance: 'engine', jobs: [{ ...requirement, project: 'default',
          provider: 'huggingface', source: 'https://huggingface.co/example/model/resolve/main/shared.safetensors',
          repo: 'example/model', revision: 'c'.repeat(40), file: requirement.name, sha256: 'd'.repeat(64),
          size: 8192, license: 'apache-2.0', destination: '/models/shared.safetensors', mount: 'models',
          jobId: principal, status: 'downloading', received: 317 }] })
      }
      return Response.json({})
    })
    const backend = addOffline('http://download-observer.test')
    if (backend.protocol !== 'dinkster') throw new Error('Expected native backend')
    const inventory = app.modelDownloads.modelDownloadJobsFor(backend)
    const state = app.modelDownloads.modelDownloadStateFor(backend, requirement)
    let stopInventory = () => {}
    let stopState = () => {}
    try {
      await backend.connection.api.identity.account()
      stopInventory = inventory.subscribe((jobs) => { if (jobs.length === 0) stopInventory() })
      stopState = state.subscribe(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(inventory.get().map((job) => job.jobId)).toEqual(['first'])
      principal = 'live-observer'
      await backend.connection.api.identity.account()
      await vi.advanceTimersByTimeAsync(0)
      expect(state.get()?.job?.jobId).toBe(principal)
      const liveReads = reads
      await vi.advanceTimersByTimeAsync(1000)
      expect(reads).toBeGreaterThan(liveReads)
      stopState()
      await vi.advanceTimersByTimeAsync(0)
      const stoppedReads = reads
      await vi.advanceTimersByTimeAsync(5000)
      expect(reads).toBe(stoppedReads)

      stopInventory = inventory.subscribe((jobs) => { if (jobs.length === 0) stopInventory() })
      await vi.advanceTimersByTimeAsync(0)
      expect(inventory.get().map((job) => job.jobId)).toEqual(['live-observer'])
      principal = 'last-unsubscribe'
      await backend.connection.api.identity.account()
      await vi.advanceTimersByTimeAsync(0)
      const resetReads = reads
      await vi.advanceTimersByTimeAsync(5000)
      expect(reads).toBe(resetReads)
      expect(inventory.get()).toEqual([])

      stopInventory = inventory.subscribe(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(inventory.get().map((job) => job.jobId)).toEqual(['last-unsubscribe'])
      stopInventory()
      const ordinaryReads = reads
      await vi.advanceTimersByTimeAsync(5000)
      expect(reads).toBe(ordinaryReads)
      stopInventory = inventory.subscribe(() => {})
      await vi.advanceTimersByTimeAsync(0)
      app.removeBackend(backend.id)
      expect(inventory.get()).toEqual([])
      const removedReads = reads
      principal = 'removed'
      await backend.connection.api.identity.account()
      await vi.advanceTimersByTimeAsync(5000)
      expect(reads).toBe(removedReads)
    } finally {
      stopInventory(); stopState(); vi.useRealTimers()
    }
  })

  it('reviews standalone exact models and observes only the captured variant and backend', async () => {
    const name = 'weights.safetensors'
    const asset = { digest: `blake3:${'a'.repeat(64)}`, name, size: 8192,
      mediaType: 'application/octet-stream', virtualPath: `models/${name}` }
    const requirement = { name, kind: 'model/vae', asset }
    const source = 'https://huggingface.co/example/model/resolve/main/weights.safetensors'
    const selection = { name, kind: requirement.kind, digest: asset.digest, project: 'default',
      provider: 'huggingface' as const, source, repo: 'example/model', revision: 'c'.repeat(40), file: name,
      sha256: 'd'.repeat(64), size: asset.size, license: 'apache-2.0', destination: `/models/${name}`, mount: 'models' }
    let jobs: ModelDownloadJob[] = [{ ...selection, jobId: 'external', status: 'downloading', received: 317 },
      { ...selection, jobId: 'wrong-hash', digest: `blake3:${'b'.repeat(64)}`, status: 'downloading', received: 701 },
      { ...selection, jobId: 'wrong-kind', kind: 'model/checkpoints', status: 'downloading', received: 1031 },
      { ...selection, jobId: 'wrong-project', project: 'elsewhere', status: 'downloading', received: 2017 }]
    const requests: { url: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return new Response(JSON.stringify(String(url).includes('/plan?')
        ? { ...selection, status: 'consent-required', planId: 'exact-plan' }
        : { instance: 'engine', jobs }))
    })
    const backend = addOffline('http://model-owner:8188')
    const state = app.modelDownloads.modelDownloadStateFor(backend, requirement)
    const values: (number | undefined)[] = []
    let unsubscribe = () => {}
    const inventory = app.modelDownloads.modelDownloadJobsFor(backend)
    const observations: (readonly ModelDownloadJob[])[] = []
    const stopInventory = inventory.subscribe((rows) => observations.push(rows))
    try {
      await vi.waitFor(() => expect(state.get()?.job?.received).toBe(317))
      unsubscribe = state.subscribe((row) => values.push(row?.job?.received))
      expect(state.get()?.job?.jobId).toBe('external')
      expect(inventory.get().map((job) => job.jobId)).toEqual(['external', 'wrong-hash', 'wrong-kind'])
      expect(app.modelDownloads.modelDownloadJobsFor(backend, 'elsewhere').get().map((job) => job.jobId)).toEqual(['wrong-project'])
      expect(app.modelDownloads.modelDownloadJobsFor(app.backends.get()[0]!).get()).toEqual([])
      expect(app.modelDownloads.modelDownloadStateFor(backend, { name, kind: requirement.kind }).get()).toBeUndefined()
      expect(app.modelDownloads.modelDownloadStateFor(app.backends.get()[0]!, requirement).get()).toBeUndefined()
      jobs = []
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(inventory.get()).toEqual([])
      expect(observations.at(-1)).toEqual([])
      const page = new AbortController()
      let pageCurrent = true
      const open = () => app.modelDownloads.openModelDownloads(backend, [{ ...requirement, source }], {
        workflowTitle: 'Example', signal: page.signal, stillCurrent: () => pageCurrent,
      })
      open()
      await app.assetConsent.get()!.reviewModel!(0)
      expect(requests.find((request) => request.url.includes('/plan?'))?.body).toEqual({
        name, kind: requirement.kind, asset, source, project: 'default', scope: 'local',
      })
      expect(app.assetConsent.get()?.retry).toBeUndefined()
      expect(state.get()?.plan?.status).toBe('consent-required')
      pageCurrent = false
      await app.assetConsent.get()!.downloadModels!([0])
      expect(app.assetConsent.get()).toBeUndefined()
      pageCurrent = true
      open()
      page.abort()
      expect(app.assetConsent.get()).toBeUndefined()
      open()
      expect(app.assetConsent.get()).toBeUndefined()
      app.assetConsent.set(undefined)
      jobs = [{ ...selection, jobId: 'external-new', status: 'downloading', received: 4093 }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      app.modelDownloads.openModelDownloads(backend, [requirement])
      await app.assetConsent.get()!.reviewModel!(0)
      expect(app.assetConsent.get()?.models?.[0]?.job?.received).toBe(4093)
      jobs = [{ ...jobs[0]!, status: 'completed', received: 8192, asset,
        path: selection.destination, reused: false, renamed: false }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(state.get()?.job?.status).toBe('completed')
      expect(inventory.get()[0]?.status).toBe('completed')
      jobs = [{ ...selection, jobId: 'another-window', status: 'downloading', received: 6053 }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(state.get()?.job?.received).toBe(6053)
      jobs = [{ ...jobs[0]!, status: 'completed', received: 8192, asset,
        path: selection.destination, reused: false, renamed: false }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(state.get()?.job?.jobId).toBe('another-window')
      expect(state.get()?.job?.status).toBe('completed')
      app.modelDownloads.modelDownloadsFor(backend).invalidate(requirement)
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(state.get()?.job).toBeUndefined()
      jobs = [{ ...selection, jobId: 'after-invalidation', status: 'downloading', received: 7147 }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(state.get()?.job?.received).toBe(7147)
      jobs = [{ ...jobs[0]!, status: 'completed', received: 8192, asset,
        path: selection.destination, reused: false, renamed: false }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(state.get()?.job?.status).toBe('completed')
      app.modelDownloads.openModelDownloads(backend, [requirement], { missing: [requirement] })
      expect(app.assetConsent.get()?.models?.[0]?.job).toBeUndefined()
      await app.assetConsent.get()!.reviewModel!(0)
      expect(app.assetConsent.get()?.models?.[0]?.plan?.status).toBe('consent-required')
      jobs = [{ ...selection, jobId: 'completion-after-missing', status: 'downloading', received: 7181 }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      app.modelDownloads.openModelDownloads(backend, [requirement], { missing: [requirement] })
      expect(app.assetConsent.get()?.models?.[0]?.job?.received).toBe(7181)
      jobs = [{ ...jobs[0]!, status: 'completed', received: 8192, asset,
        path: selection.destination, reused: false, renamed: false }]
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(app.assetConsent.get()?.models?.[0]?.job).toBeUndefined()
      await vi.waitFor(() => expect(app.assetConsent.get()?.models?.[0]?.plan?.status).toBe('consent-required'))
      app.removeBackend(backend.id)
      expect(app.assetConsent.get()).toBeUndefined()
      expect(state.get()).toBeUndefined()
      expect(inventory.get()).toEqual([])
      expect(observations.at(-1)).toEqual([])
      expect(values.at(-1)).toBeUndefined()
      const replacement = addOffline('http://model-owner:8188')
      app.modelDownloads.openModelDownloads(backend, [requirement])
      expect(app.assetConsent.get()).toBeUndefined()
      expect(app.modelDownloads.modelDownloadStateFor(replacement, requirement).get()).toBeUndefined()
      expect(requests.some((request) => request.url.includes('/start') || request.url.includes('/api/jobs'))).toBe(false)
    } finally { unsubscribe(); stopInventory() }
  })

  it('disconnect retires only its own download dialog and permits a fresh review', async () => {
    const first = addOffline('http://first:8188')
    const second = addOffline('http://second:8188')
    const controller = app.modelDownloads.modelDownloadsFor(first, 'studio')
    const open = () => installAssetConsent({ models: [{ name: 'weights.safetensors', kind: 'model/vae' }],
      slot: app.assetConsent, modelDownloads: { connection: first.connection, project: 'studio', controller } })
    open()
    const request = app.assetConsent.get()
    app.disconnectBackend(second)
    expect(app.assetConsent.get()).toBe(request)
    app.disconnectBackend(first)
    expect(app.assetConsent.get()).toBeUndefined()
    const replacement = app.modelDownloads.modelDownloadsFor(first, 'studio')
    expect(replacement).not.toBe(controller)
    installAssetConsent({ models: [{ name: 'weights.safetensors', kind: 'model/vae' }], slot: app.assetConsent,
      modelDownloads: { connection: first.connection, project: 'studio', controller: replacement } })
    vi.spyOn(first.connection.api.models, "downloads").mockResolvedValue({ instance: 'engine', jobs: [] })
    vi.spyOn(first.connection.api.models, "planDownload").mockResolvedValue({ status: 'destination-required' })
    await app.assetConsent.get()!.reviewModel!(0)
    expect(app.assetConsent.get()?.models?.[0]?.plan).toEqual({ status: 'destination-required' })
  })

  it('rejects a duplicate url with a diagnostic instead of a second entry', () => {
    addOffline('http://other:8188')
    expect(app.addBackend('http://other:8188/', undefined, false)).toBeUndefined()
    expect(app.backends.get()).toHaveLength(2)
    expect(app.problems.get().some((d) => d.code === 'backend.duplicate')).toBe(true)
  })

  it('remove drops the entry and any tab targets pointing at it', () => {
    const b = addOffline('http://other:8188')
    app.setTabTarget(basic.id, b.id)
    app.removeBackend(b.id)
    expect(app.backends.get()).toHaveLength(1)
    expect(app.tabTargets.get().size).toBe(0)
    expect(app.backendForTab(basic)).toBe(app.backends.get()[0]) // back on default
  })

  it('re-adding the same url after removal yields a fresh live entry', () => {
    const b = addOffline('http://other:8188')
    app.removeBackend(b.id)
    const revived = addOffline('http://other:8188')
    expect(revived.id).toBe(b.id)
    expect(revived).not.toBe(b)
    expect(app.backendFor(revived.id)).toBe(revived)
  })

  it('FR8 a failed restart on a removed backend reports nothing against the replacement', async () => {
    let resolveRestart!: (response: Response) => void
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolveRestart = resolve }),
    )
    const retired = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
    if (!retired) throw new Error('addBackend rejected')
    const supervise = vi.spyOn(app as unknown as { superviseBackend(backend: Backend): void }, 'superviseBackend')
    const restart = app.restartEngine(retired)
    app.removeBackend(retired.id)
    const replacement = app.addBackend('http://native:8000', 'Replacement', false, 'dinkster')
    if (!replacement) throw new Error('re-add rejected')
    const problemsBefore = app.problems.get().length
    const logsBefore = app.logs.get().length
    resolveRestart(new Response(null, { status: 500 }))
    await restart
    expect(supervise).not.toHaveBeenCalled()
    expect(app.problems.get()).toHaveLength(problemsBefore)
    // "Reports nothing" includes the activity log: no failure line may be
    // emitted under the replacement's label (or at all) for the stale restart.
    expect(app.logs.get().slice(logsBefore).some((entry) => entry.message.includes('engine restart failed'))).toBe(false)
    fetchSpy.mockRestore()
  })

  it('keeps the newest schema request when an older request finishes last', async () => {
    const backend = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
    if (backend?.protocol !== 'dinkster') throw new Error('native backend rejected')
    let resolveFirst!: (value: ReturnType<typeof buildDinksterRegistry>) => void
    let resolveSecond!: (value: ReturnType<typeof buildDinksterRegistry>) => void
    vi.spyOn(backend.connection, 'fetchSchemas')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve }))
    const translations = (version: string): readonly ComfyTranslation[] => [{
      pack: 'dinkster-image', version, schema: choiceSchema([]),
      rule: { from: 'LegacyChoice', cases: [{ to: 'Choice', inputs: {}, outputs: {} }] },
    }]
    const olderTranslations = translations('0.0.1')
    const newestTranslations = translations('0.0.2')
    vi.spyOn(backend.connection, 'fetchComfyTranslations')
      .mockResolvedValueOnce(olderTranslations)
      .mockResolvedValueOnce(newestTranslations)
    const importedVersions: (string | undefined)[] = []
    const imports: Promise<void>[] = []
    backend.registry.subscribe(() => {
      imports.push(app.openDocument({ nodes: [{ id: 1, type: 'LegacyChoice' }], links: [] }, 'First open', backend).then((diagnostics) => {
        expect(diagnostics).toEqual([])
        const tab = app.activeTab()!
        expect(tab.store.doc.graphs.g0!.nodes.n1!.type).toBe('Choice')
        importedVersions.push(resolveImportedNodePacks(tab.store.doc, backend.registry.get()!.resolve)[0]?.version)
      }))
    })

    const first = app.refreshBackendSchemas(backend)
    await vi.waitFor(() => expect(resolveFirst).toBeTypeOf('function'))
    const second = app.refreshBackendSchemas(backend)
    await vi.waitFor(() => expect(resolveSecond).toBeTypeOf('function'))
    const newest = buildDinksterRegistry(backend.id, nodesPayload)
    resolveSecond(newest)
    await second
    resolveFirst(buildDinksterRegistry(backend.id, nodesPayload))
    await first
    await Promise.all(imports)

    expect(backend.registry.get()).toBe(newest)
    expect(backend.schemaState.get()).toEqual({ status: 'ready' })
    expect(backend.comfyTranslations.get()).toBe(newestTranslations)
    expect(importedVersions).toEqual(['0.0.2'])
  })

  it.each(['available', 'empty', 'unavailable'] as const)('publishes installed schemas before advisory metadata becomes %s', async (outcome) => {
    const backend = app.addBackend('/advisory', 'Native', false, 'dinkster', false)!
    let resolve!: (records: readonly ComfyTranslation[]) => void
    let reject!: (error: Error) => void
    vi.spyOn(backend.connection, 'fetchComfyTranslations').mockReturnValue(new Promise((done, fail) => {
      resolve = done
      reject = fail
    }))
    const registry = buildDinksterRegistry(backend.id, nodesPayload)
    vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue(registry)
    vi.spyOn(backend, 'refreshDiagnostics').mockImplementation(() => {})
    await app.refreshBackendSchemas(backend)
    expect(backend.registry.get()).toBe(registry)
    expect(backend.schemaState.get()).toEqual({ status: 'ready' })
    expect(backend.comfyTranslationsUnavailable.get()).toBe(true)
    const records: readonly ComfyTranslation[] = outcome === 'available' ? [{
      pack: 'dinkster-image', version: '0.0.2', schema: choiceSchema([]),
      rule: { from: 'LegacyChoice', cases: [{ to: 'Choice', inputs: {}, outputs: {} }] },
    }] : []
    if (outcome === 'unavailable') reject(new Error('metadata offline'))
    else resolve(records)
    await vi.waitFor(() => {
      if (outcome === 'unavailable') expect(app.logs.get()).toContainEqual(expect.objectContaining({ message: expect.stringContaining('metadata offline') }))
      else expect(backend.comfyTranslationsUnavailable.get()).toBe(false)
    })
    expect(backend.registry.get()).toBe(registry)
    expect(backend.comfyTranslations.get()).toEqual(records)
    if (outcome === 'available') {
      expect(await app.openDocument({ nodes: [{ id: 1, type: 'LegacyChoice' }], links: [] }, 'Late metadata', backend)).toEqual([])
      expect(app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.type).toBe('Choice')
    }
  })

  // ComfyUI_frontend 2dde8ae00c36b43e0ec84bc6f3a60caad5119303:
  // app.ts reloadNodeDefs replaces widget.options.values, not widget.value.
  it.each([
    ['replacement', ['new-option-a', 'new-option-b']],
    ['empty', []],
  ] as const)('refreshes %s choice options in root and subgraph scenes without rewriting stored choices', async (_label, refreshedOptions) => {
    const backend = app.backends.get()[0]!
    const oldOptions = ['old-option']
    backend.registry.set(choiceRegistry(backend, oldOptions))
    expect((await app.openDocument({
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: 'choice-refresh',
      root: 'root',
      graphs: {
        root: {
          id: 'root',
          name: 'Root',
          nodes: {
            rootChoice: { id: 'rootChoice', type: 'Choice', values: { choice: 'retained-root' } },
            subgraph: { id: 'subgraph', type: '#body', values: {} },
          },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
        },
        body: {
          id: 'body',
          name: 'Body',
          nodes: {
            nestedChoice: { id: 'nestedChoice', type: 'Choice', values: { choice: 'retained-nested' } },
          },
          links: {}, nets: {}, reroutes: {},
          boundary: boundaryOf([], []),
          nextOrdinal: 1,
        },
      },
      view: { graphs: { root: { nodes: {} }, body: { nodes: {} } } },
    }, 'Choice refresh'))).toEqual([])
    const tab = app.activeTab()!
    const storedBefore = JSON.stringify(tab.store.doc)
    vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue(choiceRegistry(backend, refreshedOptions))

    await app.refreshBackendSchemas(backend)

    const root = buildScene({
      document: tab.store.doc,
      graphId: 'root',
      resolve: app.registryForTab(tab)!.resolve,
      tokens: defaultTokens,
      measure: (text) => text.length * 7,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.select', rows: 1 }), { representations: builtInWidgetLooks }),
    })
    const nested = buildScene({
      document: tab.store.doc,
      graphId: 'body',
      resolve: app.registryForTab(tab)!.resolve,
      tokens: defaultTokens,
      measure: (text) => text.length * 7,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.select', rows: 1 }), { representations: builtInWidgetLooks }),
    })

    expect(root.nodes.find((node) => node.id === 'rootChoice')?.layout.rows
      .find((row) => row.kind === 'widget')?.spec.options['options']).toEqual(refreshedOptions)
    expect(nested.nodes.find((node) => node.id === 'nestedChoice')?.layout.rows
      .find((row) => row.kind === 'widget')?.spec.options['options']).toEqual(refreshedOptions)
    expect(tab.store.doc.graphs.root!.nodes.rootChoice!.values.choice).toBe('retained-root')
    expect(tab.store.doc.graphs.body!.nodes.nestedChoice!.values.choice).toBe('retained-nested')
    expect(JSON.stringify(tab.store.doc)).toBe(storedBefore)
  })

  it('publishes pack locale overlays live without refetching the schema catalog', async () => {
    const digest = (character: string): string => `sha256:${character.repeat(64)}`
    const requests: string[] = []
    let releaseGerman!: () => void
    let germanReturned = false
    const germanResponse = new Promise<void>((resolve) => { releaseGerman = resolve })
    const localeCatalogs: Record<string, unknown> = {
      [digest('a')]: { nodes: { 'demo.localized': { displayName: 'English pack node' } } },
      [digest('b')]: { nodes: { 'demo.localized': { displayName: 'Deutscher Packknoten' } } },
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)
      if (url.includes('/api/nodes')) return new Response(JSON.stringify({
        schemaVersion: 1,
        dinkster: { version: 'locale-test', schemaWire: 2 },
        packs: { demo: { displayName: 'Demo', locales: { en: digest('a'), de: digest('b') } } },
        nodes: {
          'demo.localized': {
            schemaVersion: 2,
            displayName: 'RAW pack node',
            pack: 'demo',
            body: [],
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      const localeDigest = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1))
      if (localeDigest === digest('b')) {
        await germanResponse
        germanReturned = true
      }
      return new Response(JSON.stringify(localeCatalogs[localeDigest]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    setLocale('en')
    const backend = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
    if (backend?.protocol !== 'dinkster') throw new Error('native backend rejected')

    app.setTabTarget(app.activeTab()!.id, backend.id)
    await app.refreshBackendSchemas(backend)
    await vi.waitFor(() => expect(backend.registry.get()?.resolve('demo.localized')?.displayName)
      .toBe('English pack node'))
    setLocale('de-DE')
    await vi.waitFor(() => expect(requests.some((url) => url.endsWith(encodeURIComponent(digest('b'))))).toBe(true))
    setLocale('fr-FR')
    await vi.waitFor(() => expect(backend.registry.get()?.resolve('demo.localized')?.displayName)
      .toBe('English pack node'))
    releaseGerman()
    await vi.waitFor(() => expect(germanReturned).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(backend.registry.get()?.resolve('demo.localized')?.displayName).toBe('English pack node')
    setLocale('de-DE')
    await vi.waitFor(() => expect(backend.registry.get()?.resolve('demo.localized')?.displayName)
      .toBe('Deutscher Packknoten'))

    expect(requests.filter((url) => url.includes('/api/nodes'))).toHaveLength(1)
    expect(requests.filter((url) => url.includes('/locales/'))).toHaveLength(2)
    expect(backend.registry.get()?.hash).toBe(backend.connection.currentRegistry?.hash)
    setLocale('en')
  })

  it('says what a pack that removed a node type says, in the catalog translation when there is one', async () => {
    const digest = `sha256:${'c'.repeat(64)}`
    const hash = 'd'.repeat(64)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.includes('/api/nodes/replacements/')) return json({
        'pack:alpha': [{ from: 'Gone', note: 'Gone was removed. Use Kept.', cases: [] }],
        'pack:beta': [{ from: 'Lost', note: 'Lost was removed. Use Found.', cases: [] }],
      })
      if (url.includes('/api/nodes')) return json({
        schemaVersion: 1,
        dinkster: { version: 'removed-test', schemaWire: 2, replacements: { hash, sources: ['Gone', 'Lost'] } },
        packs: { alpha: { displayName: 'Alpha', locales: { de: digest } }, beta: { displayName: 'Beta' } },
        nodes: {},
      })
      return json({ removed: { Gone: 'Gone wurde entfernt. Nimm Kept.', Lost: 'not this pack' } })
    })
    setLocale('de-DE')
    try {
      const backend = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
      if (backend?.protocol !== 'dinkster') throw new Error('native backend rejected')
      expect(await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'removed-notes', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 4, nets: {}, reroutes: {}, links: {},
          nodes: Object.fromEntries(['Gone', 'Lost', 'PerpNeg'].map((type) => [type, { id: type, type, values: {} }])) } },
        view: { graphs: { g0: { nodes: {} } } } } as never,
      'Removed')).toEqual([])
      const tab = app.activeTab()!
      app.setTabTarget(tab.id, backend.id)
      await app.refreshBackendSchemas(backend)
      const said = (nodeType: string) => problemDisplay(
        diag('warning', 'schema', 'schema.unresolvedType', `unknown node type '${nodeType}'`, { data: { nodeType } }),
        tab.store.doc, app.registryForTab(tab), (type) => app.removedNodeNote(tab, type))
      await vi.waitFor(() => {
        app.scanTabReplacements(tab)
        expect(said('Gone')).toBe('Gone wurde entfernt. Nimm Kept.')
      })
      // A pack without a translation gives its own note; another pack's catalog does not translate it.
      expect(said('Lost')).toBe('Lost was removed. Use Found.')
      // A name no enabled pack declares is only unavailable; the app names no node types itself.
      expect(said('PerpNeg')).toBe(t('problemBox.nodeUnavailable'))
    } finally {
      setLocale('en')
    }
  })

  it('keeps the localized schema registry in place when a schema refresh returns an unchanged registry', async () => {
    const digest = (character: string): string => `sha256:${character.repeat(64)}`
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/nodes')) return new Response(JSON.stringify({
        schemaVersion: 1,
        dinkster: { version: 'locale-test', schemaWire: 2 },
        packs: { demo: { displayName: 'Demo', locales: { en: digest('a') } } },
        nodes: {
          'demo.localized': {
            schemaVersion: 2,
            displayName: 'RAW pack node',
            pack: 'demo',
            body: [],
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"locale-etag-1"' } })
      return new Response(JSON.stringify({
        nodes: { 'demo.localized': { displayName: 'English pack node' } },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    setLocale('en')
    const backend = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
    if (backend?.protocol !== 'dinkster') throw new Error('native backend rejected')

    app.setTabTarget(app.activeTab()!.id, backend.id)
    await app.refreshBackendSchemas(backend)
    await vi.waitFor(() => expect(backend.registry.get()?.resolve('demo.localized')?.displayName)
      .toBe('English pack node'))

    const initialLocalized = backend.registry.get()
    const seenDisplayNames: (string | undefined)[] = []
    const unsubscribe = backend.registry.subscribe((next) => {
      seenDisplayNames.push(next?.resolve('demo.localized')?.displayName)
    })
    const scanSpy = vi.spyOn(app, 'scanTabProblemFixes')
    vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue(backend.connection.currentRegistry!)

    await app.refreshBackendSchemas(backend)
    await new Promise((resolve) => setTimeout(resolve, 0))
    unsubscribe()

    expect(seenDisplayNames).toEqual([])
    expect(backend.registry.get()).toBe(initialLocalized)
    expect(scanSpy).not.toHaveBeenCalled()
  })



  it('reviews each instance independently and restores authored settings without changing the document', async () => {
    const backend = app.backends.get()[0]!
    const schemas = new Map(historicalSchemas)
    for (const [type, editorRole] of [['Place', 'execution.placement'], ['Attention', 'execution.approximation']] as const)
      schemas.set(type, { ...schemas.get('ImageInvert')!, type, editorRole })
    registryFor(backend)
    backend.registry.set({ ...backend.registry.get()!, schemas, resolve: type => schemas.get(type) })
    const doc = JSON.parse(readFileSync(join(root, 'fixtures/workflows/exec-subgraph.json'), 'utf8'))
    const { g0, g1 } = doc.graphs
    g0.nodes.n2 = { ...g0.nodes.n0, id: 'n2' }
    g0.nodes.n3 = { ...g0.nodes.n1, id: 'n3' }
    g0.links.l4 = { id: 'l4', from: { node: 'n2', port: 'image' }, to: { node: 'n3', port: 'images' } }
    g0.nextOrdinal = 5
    let previous = 'n0'
    for (const [id, type] of [['n1', 'Place'], ['n2', 'Attention'], ['n3', 'ImageInvert']] as const) {
      g1.nodes[id] = { id, type, values: {} }
      const link = `l${id}`
      g1.links[link] = { id: link, from: { node: previous, port: 'out0' }, to: { node: id, port: 'image' } }
      previous = id
    }
    g1.nextOrdinal = 4
    g1.boundary.body[1].binds.node = previous
    expect(await app.openDocument(doc, 'Nested', backend)).toEqual([])
    const tab = app.activeTab()!
    const original = structuredClone(tab.store.doc)
    const submit = vi.spyOn(backend.connection, 'submit').mockResolvedValue({ ok: false, diagnostics: [] })
    const run = async () => {
      submit.mockClear()
      await app.queue(tab)
      expect(submit).toHaveBeenCalledTimes(1)
      return submit.mock.calls[0]![0].prompt
    }
    const workflow = await run()
    expect(workflow['n0.n2']!.inputs['image']).toEqual(['n0.n1', 0])
    const rows = executionRows({ document: tab.store.doc, schemas })
    app.executionSettings.set(tab, backend, [rows.find(row => row.path === 'n0.n1')!.key])
    const reviewed = await run()
    expect(reviewed['n0.n2']!.inputs['image']).toEqual(['n0.n0', 0])
    expect(reviewed['n2.n2']!.inputs['image']).toEqual(['n2.n1', 0])
    app.executionSettings.set(tab, backend, 'local')
    expect(app.executionSettings.get(basic, backend)).toBeUndefined()
    const local = await run()
    expect(local['n0.n3']!.inputs['image']).toEqual(['n0.n0', 0])
    expect(local['n2.n3']!.inputs['image']).toEqual(['n2.n0', 0])
    app.executionSettings.set(tab, backend, undefined)
    expect(await run()).toEqual(workflow)
    expect(tab.store.doc).toEqual(original)
  })

  it('queues only authorized machine choices and keeps one-shot runs and exports independent', async () => {
    const backend = app.backends.get()[0]!
    registryFor(backend)
    const doc = JSON.parse(readFileSync(join(root, 'fixtures/workflows/exec-subgraph.json'), 'utf8'))
    doc.graphs.g1.executionTarget = '@untrusted'
    doc.graphs.g0.nodes.n1.executionTarget = '@untrusted'
    expect(await app.openDocument(doc, 'Imported', backend)).toEqual([])
    const tab = app.activeTab()!
    const submit = vi.spyOn(backend.connection, 'submit').mockResolvedValue({ ok: false, diagnostics: [] })
    const run = async (allHere = false) => {
      submit.mockClear()
      await app.queue(tab, { kind: 'full' }, [], allHere)
      expect(submit).toHaveBeenCalledTimes(1)
      return submit.mock.calls[0]![0].placement
    }
    expect(await run()).toBeUndefined()
    backend.workerCatalog.set({ status: 'ready', workers: ['local', 'box1'].map(name => ({
      name, status: 'connected', routedNodeTypes: [], deviceQualifiers: [],
    })) })
    app.machines.choose(tab, backend, 'box1')
    const instance = machineOccurrence({ instancePath: [], nodeId: 'n0' })
    app.machines.choose(tab, backend, 'local', instance)
    const mixed = { 'n0.n0': 'local', n1: 'box1' }
    const together = { 'n0.n0': 'box1', n1: 'box1' }
    expect(await run()).toEqual(mixed)
    expect(await run(true)).toEqual(together)
    expect(await run()).toEqual(mixed)
    expect(JSON.stringify(app.exportDocument(tab.id))).not.toMatch(/executionTarget|box1|untrusted/)
    app.machines.choose(tab, backend, undefined, instance)
    expect(await run()).toEqual(together)
  })

  it('does not poll workers on schema refresh and loads workers on demand while rejecting stale responses', async () => {
    const backend = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
    if (backend?.protocol !== 'dinkster') throw new Error('native backend rejected')
    const placementRegistry = buildDinksterRegistry(backend.id, {
      ...nodesPayload,
      dinkster: { ...(nodesPayload.dinkster as Record<string, unknown>), graphFeatures: ['placement'] },
    })
    vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue(placementRegistry)
    let resolveFirst!: (workers: readonly WorkerInfo[]) => void
    vi.spyOn(backend.connection, 'fetchWorkers')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce([{
        name: 'new-worker',
        status: 'connected',
        routedNodeTypes: ['EmptyImage'],
        deviceQualifiers: [],
      }])

    await app.refreshBackendSchemas(backend)
    expect(backend.workerCatalog.get()).toEqual({ status: 'ready', workers: [] })
    expect(backend.connection.fetchWorkers).not.toHaveBeenCalled()

    const first = app.refreshBackendWorkers(backend)
    const second = app.refreshBackendWorkers(backend)
    await second
    expect(backend.workerCatalog.get()).toEqual({
      status: 'ready',
      workers: [{
        name: 'new-worker',
        status: 'connected',
        routedNodeTypes: ['EmptyImage'],
        deviceQualifiers: [],
      }],
    })

    resolveFirst([{
      name: 'stale-worker',
      status: 'connected',
      routedNodeTypes: ['PreviewImage'],
      deviceQualifiers: [],
    }])
    await first
    expect(backend.workerCatalog.get()).toMatchObject({
      status: 'ready',
      workers: [{ name: 'new-worker' }],
    })

    vi.mocked(backend.connection.fetchSchemas).mockResolvedValue(buildDinksterRegistry(backend.id, nodesPayload))
    await app.refreshBackendSchemas(backend)
    expect(backend.workerCatalog.get()).toEqual({ status: 'unsupported' })
    expect(backend.connection.fetchWorkers).toHaveBeenCalledTimes(2)
  })

  it('reports schemas as waiting when the engine gate refuses the request', async () => {
    const backend = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
    if (backend?.protocol !== 'dinkster') throw new Error('native backend rejected')
    vi.spyOn(backend.connection, 'fetchSchemas').mockRejectedValue(new EngineNotReadyError('starting'))

    await app.refreshBackendSchemas(backend)

    expect(backend.schemaState.get()).toEqual({ status: 'waiting' })
  })

  it('refuses a removed backend schema result after the address is re-added', async () => {
    const retired = app.addBackend('http://native:8000', 'Native', false, 'dinkster')
    if (retired?.protocol !== 'dinkster') throw new Error('native backend rejected')
    let rejectRequest!: (reason: Error) => void
    vi.spyOn(retired.connection, 'fetchSchemas').mockImplementation(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
    const request = app.refreshBackendSchemas(retired)
    await vi.waitFor(() => expect(rejectRequest).toBeTypeOf('function'))
    app.removeBackend(retired.id)
    const replacement = app.addBackend('http://native:8000', 'Replacement', false, 'dinkster')!
    const problemsBefore = app.problems.get().length
    rejectRequest(new Error('retired request failed'))
    await request

    expect(app.backendFor(replacement.id)).toBe(replacement)
    expect(replacement.schemaState.get()).toEqual({ status: 'idle' })
    expect(app.problems.get()).toHaveLength(problemsBefore)
  })
})

describe('backend protocols', () => {





  it('reconciles again when schema refresh supersedes a pending job read', async () => {
    const backend = addOffline('http://native:8000', 'Native')
    registryFor(backend)
    const ref = { connection: backend.id, prompt: asPromptId('refreshing-job') }
    registerNativeRun(backend, ref)
    app.store.apply({ kind: 'started', execution: ref, timestamp: 0 })
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    type Job = NonNullable<Awaited<ReturnType<typeof backend.connection.fetchJob>>>
    const reads: Array<(job: Job) => void> = []
    vi.spyOn(backend.connection, 'fetchJob').mockImplementation(() =>
      new Promise((resolve) => reads.push(resolve)))

    registryFor(backend)
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    registryFor(backend)
    reads[0]!(sealedCompletion(backend, ref, { state: 'completed', outputs: { producer: { value: 7 } }, artifacts: [] }))
    await vi.waitFor(() => expect(reads).toHaveLength(2))
    expect(app.store.get(ref)).toMatchObject({ status: 'running', outputs: {} })

    reads[1]!(sealedCompletion(backend, ref, { state: 'completed', outputs: { producer: { value: 42 } }, artifacts: [] }))
    await vi.waitFor(() => expect(app.store.get(ref)).toMatchObject({
      status: 'completed', outputs: { producer: { value: 42 } }, artifactsHydrated: true,
    }))
  })


})

describe('per-tab backend targeting (view state)', () => {
  it('discards late discovery and admission after a signed-in installation changes', async () => {
    const row = { handle: 'old', homeLabel: 'Studio', installationLabel: 'CPU', name: 'Film', id: 'film', uid: 'one' }
    let changed!: () => void
    let finish!: (value: { items: typeof row[] }) => void
    const first = new Promise<{ items: typeof row[] }>(resolve => { finish = resolve })
    const listDestinations = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ items: [{ ...row, handle: 'current' }] })
    const lookup = vi.fn()
    const disconnect = app.machines.connect({
      listDestinations, lookup, onChanged(listener) { changed = listener; return () => {} },
      async submit() { changed(); throw Error('Installation changed') },
    })
    changed()
    await Promise.resolve()
    finish({ items: [row] })
    await first
    const [current] = app.machines.destinations.get()
    expect(current?.handle).toBe('current')
    app.machines.selectSigned(basic, current!)
    await app.machines.submitSigned(basic, current!, { jobId: 'job', graph: {}, targets: ['output'] })
    expect(lookup).not.toHaveBeenCalled()
    await app.queue(basic)
    expect(app.problems.get().map(problem => problem.code)).toContain('submit.destinationRequired')
    disconnect()
  })

  it('setTabTarget switches the tab; other tabs stay on default', () => {
    const other = app.tabs.get().find((tab) => tab.id !== basic.id)!
    const b = addOffline('http://other:8188')
    app.setTabTarget(basic.id, b.id)
    expect(app.backendForTab(basic)).toBe(b)
    expect(app.backendForTab(other)).toBe(app.backends.get()[0])
  })

  it('rejects unknown backends and frozen tabs', async () => {
    const b = addOffline('http://other:8188')
    registryFor(b)
    app.setTabTarget(basic.id, asConnectionId('nope'))
    expect(app.tabTargets.get().size).toBe(0)

    const ref = foreignRun(String(b.id), 'p-frozen')
    app.setTabTarget(basic.id, b.id) // only b has a registry in this test
    const result = app.compileTab(basic)
    if (!result?.ok) throw new Error('compile failed')
    app.store.register(ref, result.artifact, 1)
    expect(await app.openExecutionView(ref)).toBe(true)
    const frozen = app.tabs.get().find((t) => t.execution)!
    app.setTabTarget(frozen.id, app.backends.get()[0]!.id)
    expect(app.tabTargets.get().has(frozen.id)).toBe(false)
  })

  it('a frozen tab resolves its execution connection, not any target', async () => {
    const b = addOffline('http://other:8188')
    registryFor(b)
    app.setTabTarget(basic.id, b.id)
    const result = app.compileTab(basic) // compiles against b's registry/id
    if (!result?.ok) throw new Error('compile failed')
    const ref: ExecutionRef = { connection: b.id, prompt: asPromptId('p1') }
    app.store.register(ref, result.artifact, 1)
    expect(await app.openExecutionView(ref)).toBe(true)
    const frozen = app.tabs.get().find((t) => t.execution)!
    expect(app.backendForTab(frozen)).toBe(b)
  })

  it('replacing a tab document clears its target', async () => {
    const b = addOffline('http://other:8188')
    app.setTabTarget(basic.id, b.id)
    const json = JSON.parse(
      readFileSync(join(root, 'fixtures/workflows/seed-basic.json'), 'utf8'),
    ) as unknown
    expect((await app.openDocument(json, 'Basic'))).toEqual([])
    const replaced = app.tabs.get().find((t) => t.id === basic.id)!
    expect(app.backendForTab(replaced)).toBe(app.backends.get()[0])
    expect(app.tabTargets.get().has(basic.id)).toBe(false)
  })
})

describe('compile and registry routing', () => {
  it('compileTab records the TARGET backend identity in the artifact', () => {
    const b = addOffline('http://other:8188')
    registryFor(b)
    app.setTabTarget(basic.id, b.id)
    const result = app.compileTab(basic)
    if (!result?.ok) throw new Error('compile failed')
    expect(result.artifact.connection).toBe(b.id)
  })

  it('frontend-only schemas layer over EVERY backend registry', () => {
    const b = addOffline('http://other:8188')
    registryFor(b)
    const extra: NodeSchema = {
      type: 'DinksterTestOnly',
      displayName: 'Test Only',
      category: 'test',
      source: 'v3',
      body: [],
      isOutputNode: false,
    }
    app.registerSchemas([extra])
    expect(b.registry.get()!.resolve('DinksterTestOnly')).toBe(extra)
    // Backend schemas still resolve underneath the layer.
    expect(b.registry.get()!.resolve('EmptyImage')).toBe(historicalSchemas.get('EmptyImage'))
  })
})

describe('execution output routing', () => {


  it.each((['live', 'removed'] as const).flatMap((owner) =>
    [false, true].map((local) => ({ owner, local }))))(
    'cancels pending original-model response bodies through the $owner owner, local=$local', async ({ owner, local }) => {
      const backend = addOffline('http://model-owner:8188')
      const ref = foreignRun(String(backend.id), 'model-read')
      if (owner === 'removed') app.removeBackend(backend.id)
      const requests: string[] = []
      let transportSignal: AbortSignal | null | undefined
      let finish!: () => void
      let bodyStarted!: () => void
      const started = new Promise<void>((resolve) => { bodyStarted = resolve })
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        requests.push(String(url))
        transportSignal = init?.signal
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            bodyStarted()
            finish = () => {
              if (!transportSignal?.aborted) {
                controller.enqueue(new Uint8Array([1, 7, 3]))
                controller.close()
              }
            }
            transportSignal?.addEventListener('abort', () => controller.error(transportSignal!.reason), { once: true })
          },
        }))
      })
      const abort = new AbortController()
      const pending = app.readFile3dAssetForExecution(ref, local
        ? { verification: 'unverified', localBinding: 'model-grant' }
        : { digest: `blake3:${'a'.repeat(64)}` }, abort.signal)
      const result = pending.then(() => 'published', (error: unknown) => error instanceof Error ? error.name : 'refused')
      try {
        await started
        abort.abort()
        expect(transportSignal?.aborted).toBe(true)
        expect(await result).toBe('AbortError')
        expect(requests).toEqual([local ? 'http://model-owner:8188/api/assets/local/model-grant'
          : `http://model-owner:8188/api/assets/blake3%3A${'a'.repeat(64)}`])
      } finally { finish(); await result }
    },
  )


  it('keeps cached and pending value reads available after their execution ages out', async () => {
    const backend = addOffline('http://ended-value-owner:8188')
    const ref = foreignRun(String(backend.id), 'ended-value-read')
    const query = { jobId: ref.prompt, nodeId: 'audio', outputId: 'result' }
    let body!: ReadableStreamDefaultController<Uint8Array>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      const selector = url.searchParams.get('rendition')
      if (selector === null) return Response.json({ available: true,
        descriptor: { typeId: 'AUDIO', fingerprint: 'ended-audio', meta: {} },
        renditions: [{ kind: 'window', mime: 'audio/wav', cacheKey: 'ended-window' }] })
      if (!url.searchParams.has('frame')) return new Response(new Uint8Array([23, 41]))
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller } }))
    })
    const values = app.valuesForExecution(ref)!
    const peek = await values.peek(query)
    if (!peek.available) throw new Error('Expected admitted descriptor')
    const cached = await values.rendition(query, 'window', { descriptor: peek.descriptor })
    if (!cached.available) throw new Error('Expected live bytes')
    expect([...new Uint8Array(cached.bytes)]).toEqual([23, 41])
    expect(await values.rendition(query, 'window', { descriptor: peek.descriptor })).toEqual(cached)
    const pending = values.rendition(query, 'window', { descriptor: peek.descriptor, frame: 3 })
    await vi.waitFor(() => expect(body).toBeDefined())
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 1 })
    for (let index = 0; index < 201; index++) {
      const next = foreignRun(String(backend.id), `pressure-${index}`)
      app.store.apply({ kind: 'completed', execution: next, timestamp: index + 2 })
    }
    expect(app.store.get(ref)).toBeUndefined()
    body.enqueue(new Uint8Array([17, 31]))
    body.close()
    expect(await pending).toMatchObject({ available: true })
    expect(await values.rendition(query, 'window', { descriptor: peek.descriptor })).toMatchObject({ available: true })
  })

  it('historical asset URLs use the execution grant, not the default', () => {
    const b = addOffline('http://other:8188')
    const digest = 'blake3:' + 'ab'.repeat(32)
    const onB: ExecutionRef = { connection: b.id, prompt: asPromptId('p1') }
    expect(app.assetUrlForExecution(onB, digest)).toBe(
      `http://other:8188/api/assets/${encodeURIComponent(digest)}#${b.connection.assetAuthority.observe(digest).get()!.key}`,
    )
    const onDefault: ExecutionRef = { connection: app.connection.id, prompt: asPromptId('p2') }
    expect(app.assetUrlForExecution(onDefault, digest)).not.toContain('http://other:8188')
    app.removeBackend(b.id)
    expect(app.assetUrlForExecution(onB, digest)).toBe(
      `http://other:8188/api/assets/${encodeURIComponent(digest)}#${b.connection.assetAuthority.observe(digest).get()!.key}`,
    )
    expect(app.assetUrlForExecution({ ...onB, connection: asConnectionId('unknown') }, digest)).toBe('')
  })

  it('historical asset routes and native value ownership survive backend removal', async () => {
    const requests: URL[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      requests.push(new URL(String(input)))
      return Response.json({ available: true, descriptor: { typeId: 'IMAGE', fingerprint: 'recorded-image' }, renditions: [] })
    })
    const b = addOffline('http://other:8188')
    const ref = foreignRun(String(b.id), 'p1')
    await app.valuesForExecution(ref)!.peek({ jobId: ref.prompt, nodeId: 'n0', outputId: 'IMAGE' })
    app.removeBackend(b.id)
    expect(app.assetUrlForExecution(ref, 'blake3:00')).toBe(
      `http://other:8188/api/assets/blake3%3A00#${b.connection.assetAuthority.observe('blake3:00').get()!.key}`,
    )
    expect(await app.valuesForExecution(ref)!.peek({ jobId: ref.prompt, nodeId: 'n1', outputId: 'images' })).toMatchObject({
      available: true, descriptor: { typeId: 'IMAGE', fingerprint: 'recorded-image' },
    })
    expect(requests.map((url) => url.origin)).toEqual(['http://other:8188', 'http://other:8188'])
    expect(requests.map((url) => url.searchParams.get('jobId'))).toEqual(['p1', 'p1'])
    expect(requests[1]!.searchParams.get('clientId')).toBe(requests[0]!.searchParams.get('clientId'))
    expect(requests[1]!.searchParams.get('nodeId')).toBe('n1')
    expect(app.valuesForExecution({ ...ref, connection: asConnectionId('unknown') })).toBeUndefined()
  })
})
