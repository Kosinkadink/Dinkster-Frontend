import { mkdir, readFile } from 'node:fs/promises'
import type { ExecutionState } from '@dinkster/client'
import { expect, test, type WebSocketRoute } from '../visual.js'
import { chooseRunScope, openRailPanel } from './fixtures.js'

const SOURCE_DIGEST = `blake3:${'d'.repeat(64)}`
const CLIENT_ID = 'issue-347-client:local'
const PRINCIPAL = { principalId: 'issue-347-user', kind: 'human' }

const catalog = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { version: 'issue-347-runtime', schemaWire: 2 },
  nodes: {
    RuntimeScalar: {
      schemaVersion: 2, nodeType: 'RuntimeScalar', displayName: 'Runtime Scalar',
      category: 'test', signature: 'runtime-scalar-v1',
      body: [
        { kind: 'output', id: 'value', type: { kind: 'concrete', types: ['FLOAT'] } },
        { kind: 'output', id: 'unused', type: { kind: 'concrete', types: ['FLOAT'] } },
      ],
    },
    MathExpression: {
      schemaVersion: 2, nodeType: 'MathExpression', displayName: 'Math Expression',
      category: 'test', outputNode: true, signature: 'math-expression-v1',
      body: [
        { kind: 'input', id: 'x', required: true, type: { kind: 'concrete', types: ['FLOAT'] },
          default: 0, widget: { type: 'NUMBER', min: -1_000_000, max: 1_000_000 } },
        { kind: 'input', id: 'expression', required: true, type: { kind: 'concrete', types: ['STRING'] },
          default: 'x * 2', widget: { type: 'STRING', multiline: false } },
        { kind: 'output', id: 'value', type: { kind: 'concrete', types: ['FLOAT'] } },
      ],
    },
    OtherBranch: {
      schemaVersion: 2, nodeType: 'OtherBranch', displayName: 'Other Branch',
      category: 'test', outputNode: true, signature: 'other-branch-v1',
      body: [
        { kind: 'input', id: 'value', required: true, type: { kind: 'concrete', types: ['INT'] },
          default: 3, widget: { type: 'NUMBER', min: -1_000_000, max: 1_000_000 } },
        { kind: 'output', id: 'value', type: { kind: 'concrete', types: ['INT'] } },
      ],
    },
  },
}

const workflow = {
  format: 'dinkster-workflow', formatVersion: 1, lineage: 'issue-347-persistence', root: 'g0',
  environment: { packs: {}, nodes: Object.fromEntries(
    Object.entries(catalog.nodes).map(([type, node]) => [type, { signature: node.signature }]),
  ) },
  graphs: { g0: {
    id: 'g0', name: 'root',
    nodes: {
      producer: { id: 'producer', type: 'RuntimeScalar', values: {} },
      math: { id: 'math', type: 'MathExpression', values: { expression: 'x * 2' } },
      other: { id: 'other', type: 'OtherBranch', values: { value: 3 } },
    },
    links: {
      l0: { id: 'l0', from: { node: 'producer', port: 'value' }, to: { node: 'math', port: 'x' } },
    },
    nets: {}, reroutes: {}, nextOrdinal: 4,
  } },
  view: { graphs: { g0: { nodes: {
    producer: { position: { x: 90, y: 160 } },
    math: { position: { x: 450, y: 120 }, size: { width: 360, height: 190 } },
    other: { position: { x: 900, y: 160 } },
  } } } },
}

for (const scope of ['local', 'project:11111111-2222-4333-8444-555555555555']) {
test(`runtime scalar and coded warnings survive browser reload in ${scope}`, async ({ page }, info) => {
  test.setTimeout(120_000)
  const PROOF_DIR = info.outputPath('proof')
  await mkdir(PROOF_DIR, { recursive: true })
  let servedCatalog: unknown = catalog
  let servedWorkflow: unknown = workflow
  let servedPrincipalId = PRINCIPAL.principalId
  let authorityAvailable = true
  let activeScope = scope
  let wrongScopeSourceReads = 0
  let assetAvailable = true
  let valuesMode: 'available' | 'unavailable' | 'evicted' = 'available'
  let jobMissing = false
  let terminalMode: 'available' | 'unavailable' | 'other-client' | 'other-job' | 'denied' | 'stale-registry' | 'failed-publication' = 'available'
  const savedArtifact = {
    nodeId: 'producer', digest: `blake3:${'e'.repeat(64)}`, name: 'saved.mp4', size: 512,
    mediaType: 'video/mp4', virtualPath: 'mounts/output/saved.mp4',
    preview: { digest: `blake3:${'f'.repeat(64)}`, name: 'preview.png', size: 64,
      mediaType: 'image/png', virtualPath: `previews/${'f'.repeat(64)}/preview.png` },
  }
  const offers = [
    ['job-a', 'run-a', 'producer'], ['job-a', 'run-a', 'math'],
    ['job-a', 'run-a', 'other'], ['job-b', 'run-b', 'other'],
  ].map(([jobId, jobRef, nodeId], index) => ({
    jobId, token: (index + 1).toString(16).padStart(32, '0'), scope,
    jobRef, nodeId, outputId: 'value', attemptId: 1, publication: 1, complete: true,
    digests: nodeId === 'producer' ? [SOURCE_DIGEST] : [],
  }))
  await page.addInitScript(() => localStorage.setItem('dinkster.workspaceClientId', 'issue-347-client'))
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: { error: 'not used by persistence proof' } }))
  await page.route('/api/auth/authority', route => authorityAvailable ? route.fulfill({ json: {
    principalId: PRINCIPAL.principalId, local: activeScope === 'local', sessionId: null,
    grants: { [activeScope]: ['history:read', 'jobs:read', 'assets:read'] },
  } }) : route.fulfill({ status: 401, json: { error: 'sign-in-required' } }))
  await page.route('/api/projects/default', route => route.fulfill({ json: { project: {
    id: 'default', uid: '11111111-2222-4333-8444-666666666666', name: 'Default',
    created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    accountProject: scope === 'local' ? null : { issuer: 'https://identity.example', id: scope.slice('project:'.length) },
  } } }))
  await page.route('/api/composition', (route) => route.fulfill({ json: { packs: {} } }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('/memory/status', (route) => route.fulfill({ status: 404, json: { error: 'not used by persistence proof' } }))
  let events: WebSocketRoute
  await page.routeWebSocket('**/api/events?*', (socket) => { events = socket })
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: {}, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: servedCatalog }))
  await page.route('/api/runs/*/journal*', (route) => {
    const url = new URL(route.request().url())
    const runId = url.pathname.split('/').at(-2)
    const records = runId === 'run-a' && Number(url.searchParams.get('after')) < 1
      ? [{ seq: 1, name: 'log', durable: true, timestamp: 105, payload: {
          type: 'node_event', event: 'log', jobId: 'job-a', runId: 'run-a', clientId: CLIENT_ID,
          nodeId: 'producer', seq: 1, data: { level: 'warning', code: 'count_mismatch', message: 'Expected 3 items; received 1' },
        } }]
      : []
    return route.fulfill({ json: { records, latestSeq: runId === 'run-a' ? 1 : 0, coalescedBelow: 0 } })
  })
  await page.route('/api/history/*', (route) => {
    if (new URL(route.request().url()).searchParams.get('scope') !== scope)
      return route.fulfill({ status: 404, json: { error: 'unknown-run' } })
    const runId = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!)
    const jobId = runId === 'run-a' ? 'job-a' : runId === 'run-b' ? 'job-b' : ''
    if (jobId === '') return route.fulfill({ status: 404, json: { error: 'not found' } })
    return route.fulfill({ json: {
      runId, jobRef: runId, scope, clientId: CLIENT_ID, jobId,
      state: 'completed', priority: 0, submittedAt: 100, finishedAt: runId === 'run-a' ? 110 : 210,
      executed: runId === 'run-a' ? 3 : 1, cached: 0, skipped: 0,
      sourceDocument: SOURCE_DIGEST, principalId: servedPrincipalId, principalKind: PRINCIPAL.kind,
    } })
  })
  await page.route('/api/library/terminal-results/*?scope=*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('scope') !== scope)
      return route.fulfill({ status: 404 })
    if (terminalMode === 'unavailable') return route.fulfill({ status: 503 })
    if (terminalMode === 'denied') return route.fulfill({ status: 403 })
    if (terminalMode === 'stale-registry') await page.evaluate(() =>
      window.__dinksterTest!.app.backends.get()[0]!.registry.set(undefined))
    const jobRef = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!)
    return route.fulfill({ json: { scope, jobRef, attemptId: 1,
      state: terminalMode === 'failed-publication' ? 'failed' : 'completed', complete: !jobMissing,
      identity: { clientId: terminalMode === 'other-client' ? 'another-engine-client' : CLIENT_ID,
        jobId: terminalMode === 'other-job' ? 'another-job' : jobRef === 'run-a' ? 'job-a' : 'job-b' },
      resultOffers: Object.fromEntries(offers.filter((offer) => offer.jobRef === jobRef)
        .map(({ jobId: _jobId, ...offer }) => [offer.nodeId, { [offer.outputId]:
          jobMissing && offer.nodeId === 'other' ? { ...offer, complete: false } : offer }])),
      artifacts: jobRef === 'run-a' ? [{
        token: 'a'.repeat(32), scope, jobRef, attemptId: 1, nodeId: 'producer',
        publication: 1, complete: true, digests: [savedArtifact.digest, savedArtifact.preview.digest],
        artifact: { ...savedArtifact, index: 0 },
      }, ...(jobMissing ? [{
        token: 'b'.repeat(32), scope, jobRef, attemptId: 1, nodeId: 'math',
        publication: 1, complete: false, digests: [savedArtifact.digest, savedArtifact.preview.digest],
        artifact: { ...savedArtifact, nodeId: 'math', index: 1 },
      }] : [])] : [],
    } })
  })
  await page.route('/api/jobs/*/*', (route) => {
    if (jobMissing) return route.fulfill({ status: 404 })
    const parts = new URL(route.request().url()).pathname.split('/')
    const jobId = decodeURIComponent(parts.at(-1)!)
    const runId = jobId === 'job-a' ? 'run-a' : jobId === 'job-b' ? 'run-b' : ''
    if (runId === '') return route.fulfill({ status: 404, json: { error: 'not found' } })
    const nodeStates = jobId === 'job-a'
      ? { producer: 'completed', math: 'completed', other: 'completed' }
      : { other: 'completed' }
    const outputs = jobId === 'job-a'
      ? { producer: { value: { typeId: 'FLOAT', fingerprint: 'scalar-7-5', value: 7.5 } } }
      : { other: { value: { typeId: 'INT', fingerprint: 'scalar-3', value: 3 } } }
    return route.fulfill({ json: {
      clientId: decodeURIComponent(parts.at(-2)!), jobId, jobRef: runId, runId, scope,
      state: 'completed', attemptId: 1, nodeStates, outputs, artifacts: [],
      unmadeOutputs: jobId === 'job-a' ? { producer: ['unused'] } : {},
      submittedBy: { ...PRINCIPAL, principalId: servedPrincipalId },
      sourceDocument: SOURCE_DIGEST,
    } })
  })
  await page.route('/api/values*', (route) => {
    if (valuesMode === 'unavailable') return route.fulfill({ status: 503, json: {
      available: false, reason: 'temporarily-unavailable', error: 'value service unavailable',
    } })
    if (valuesMode === 'evicted') return route.fulfill({ status: 410, json: {
      available: false, reason: 'evicted', error: 'value evicted',
    } })
    const url = new URL(route.request().url())
    const nodeId = url.searchParams.get('nodeId')
    const descriptor = nodeId === 'producer'
      ? { typeId: 'FLOAT', fingerprint: 'scalar-7-5', value: 7.5 }
      : nodeId === 'math'
        ? { typeId: 'FLOAT', fingerprint: 'scalar-15', value: 15 }
      : { typeId: 'INT', fingerprint: 'scalar-3', value: 3 }
    const offer = offers.find((candidate) => candidate.jobId === url.searchParams.get('jobId') && candidate.nodeId === nodeId)
    if (offer === undefined) return route.fulfill({ status: 404 })
    const { jobId: _jobId, ...resultOffer } = offer
    return route.fulfill({ json: { available: true, descriptor, renditions: [], resultOffer } })
  })
  await page.route(`/api/assets/${encodeURIComponent(SOURCE_DIGEST)}`, (route) => {
    if (activeScope !== scope) {
      wrongScopeSourceReads++
      return route.fulfill({ status: 404 })
    }
    return assetAvailable
      ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(servedWorkflow) })
      : route.fulfill({ status: 410, json: { error: 'evicted' } })
  })
  const previewPng = await readFile(new URL('../fixtures/media-overlay/with_metadata.png', import.meta.url))
  await page.route(`/api/assets/${encodeURIComponent(savedArtifact.preview.digest)}*`, (route) =>
    route.fulfill({ contentType: 'image/png', body: previewPng }))

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(3)
  await page.evaluate(async (document) => {
    await window.__dinksterTest!.app.openDocument(document, 'Execution result persistence')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, workflow)
  await page.waitForFunction(() => window.__dinksterTest!.app.activeTab()?.id === 'issue-347-persistence')

  await page.evaluate(({ sourceDigest, principal }) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const full = app.compileTab(tab)
    if (!full?.ok) throw new Error('full compile failed')
    const store = app.store as unknown as {
      register(ref: unknown, artifact: unknown, now: number, identity: unknown): void
      apply(event: unknown): void
      hydrateSubmittedBy(ref: unknown, submittedBy: unknown): void
    }
    const runA = { connection: full.artifact.connection, prompt: 'job-a' }
    store.register(runA, full.artifact, 100, { jobRef: 'run-a', sourceDocument: sourceDigest })
    store.apply({ kind: 'nodeStates', execution: runA, timestamp: 105, nodes: {
      producer: { state: 'done', outputs: { value: { typeId: 'FLOAT', value: 7.5 } }, unmadeOutputs: ['unused'] },
      math: { state: 'done', outputs: { value: { typeId: 'FLOAT', value: 15 } } },
      other: { state: 'done', outputs: { value: { typeId: 'INT', value: 3 } } },
    } })
    store.apply({ kind: 'log', execution: runA, timestamp: 105, seq: 1,
      runtimeNodeId: 'producer', level: 'warning', code: 'count_mismatch', message: 'Expected 3 items; received 1' })
    store.apply({ kind: 'completed', execution: runA, timestamp: 110 })
    store.hydrateSubmittedBy(runA, principal)

    const partial = (app.compileTab as unknown as (tab: unknown, scope: unknown) => ReturnType<typeof app.compileTab>)(
      tab,
      { kind: 'partial', targets: [{ instancePath: [], node: 'other' }] },
    )
    if (!partial?.ok) throw new Error('partial compile failed')
    const runB = { connection: partial.artifact.connection, prompt: 'job-b' }
    store.register(runB, partial.artifact, 200, { jobRef: 'run-b', sourceDocument: sourceDigest })
    store.apply({ kind: 'nodeStates', execution: runB, timestamp: 205, nodes: {
      other: { state: 'done', outputs: { value: { typeId: 'INT', value: 3 } } },
    } })
    store.apply({ kind: 'completed', execution: runB, timestamp: 210 })
    store.hydrateSubmittedBy(runB, principal)
  }, { sourceDigest: SOURCE_DIGEST, principal: PRINCIPAL })

  await expect(page.getByTestId('canvas-widget-a11y').filter({ hasText: 'Math Expression, x' })).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dinkster.executionResults'))).toContain('run-a')
  await page.getByTestId('canvas-widget-a11y').filter({ hasText: 'Math Expression, x' }).focus()
  await expect(page.getByTestId('app-tooltip')).toContainText('From the last run: 7.5')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.mouse.move(0, 0)
  await expect(page.getByTestId('app-tooltip')).not.toBeVisible()
  await page.screenshot({ path: `${PROOF_DIR}/01-unrelated-branch-retains-runtime-value.png`, animations: 'disabled' })

  await page.reload()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size), { timeout: 15_000 }).toBe(2)
  await expect.poll(() => page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()]
    .find((run) => run.ref.prompt === 'job-a')?.nodes['producer'])).toMatchObject({ unmadeOutputs: ['unused'] })
  await expect.poll(() => page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()]
    .find((run) => run.ref.prompt === 'job-a')?.warnings?.map((warning) => warning.message))).toEqual(['Expected 3 items; received 1'])
  await page.getByTestId('canvas-widget-a11y').filter({ hasText: 'Math Expression, x' }).focus()
  await expect(page.getByTestId('app-tooltip')).toContainText('From the last run: 7.5')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.mouse.move(0, 0)
  await expect(page.getByTestId('app-tooltip')).not.toBeVisible()
  await page.screenshot({ path: `${PROOF_DIR}/02-reload-retains-runtime-value.png`, animations: 'disabled' })
  const persisted = await page.evaluate(() => localStorage.getItem('dinkster.executionResults'))
  expect(persisted).not.toBeNull()
  if (scope !== 'local') {
    activeScope = 'local'
    await page.reload()
    await page.waitForFunction(() => window.__dinksterTest?.app.backends.get()[0]?.schemaState.get().status === 'ready')
    expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('dinkster.executionResults'))).toContain('run-a')
    activeScope = scope
    await page.reload()
    await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(2)
    activeScope = 'local'
    await page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.connection.ingest({ type: 'library_changed', kinds: ['project'] }))
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
    await page.getByTestId('canvas-widget-a11y').filter({ hasText: 'Math Expression, x' }).focus()
    await expect(page.getByTestId('app-tooltip')).not.toContainText('From the last run: 7.5')
    await page.screenshot({ path: `${PROOF_DIR}/04-local-context-without-linked-result.png`, animations: 'disabled' })
    expect(await page.evaluate(() => localStorage.getItem('dinkster.executionResults'))).toContain('run-a')
    expect(wrongScopeSourceReads).toBe(0)
    activeScope = scope
    await page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.connection.ingest({ type: 'library_changed', kinds: ['project'] }))
    await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(2)
    await page.getByTestId('canvas-widget-a11y').filter({ hasText: 'Math Expression, x' }).focus()
    await expect(page.getByTestId('app-tooltip')).toContainText('From the last run: 7.5')
    await page.screenshot({ path: `${PROOF_DIR}/05-linked-context-restores-original-result.png`, animations: 'disabled' })
  }
  const reloadSavedResults = async () => {
    await page.evaluate((raw) => {
      localStorage.setItem('dinkster.executionResults', raw!)
    }, persisted)
    await page.reload()
    // Startup publishes ready after attempting recovery, including rejected runs.
    await page.waitForFunction(() =>
      window.__dinksterTest?.app.backends.get()[0]?.schemaState.get().status === 'ready')
  }

  authorityAvailable = false
  await reloadSavedResults()
  expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
  expect(await page.evaluate(() => localStorage.getItem('dinkster.executionResults'))).toContain('run-a')
  authorityAvailable = true

  jobMissing = true
  valuesMode = 'evicted'
  for (const mode of ['unavailable', 'other-client', 'other-job', 'denied', 'stale-registry', 'failed-publication'] as const) {
    terminalMode = mode
    await reloadSavedResults()
    expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('dinkster.executionResults'))).toContain('run-a')
  }
  terminalMode = 'available'
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(1)
  expect(await page.evaluate(() => {
    const run = [...window.__dinksterTest!.app.store.executions.get().values()][0]! as unknown as ExecutionState
    return { artifacts: run.artifacts, outputs: run.outputs, nodes: run.nodes }
  })).toEqual({ artifacts: [{ ...savedArtifact, index: 0 }], outputs: {}, nodes: { producer: { state: 'done' } } })
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getNodePreviews()['producer']?.image !== undefined)).toBe(true)
  await page.screenshot({ path: `${PROOF_DIR}/03-restart-retains-saved-preview.png`, animations: 'disabled' })

  // A replacement installation can change pack provenance without changing
  // any node interface. Reconnect first, then refresh without reseeding storage.
  servedCatalog = { ...catalog, packs: { core: { displayName: 'Core', source: 'local:new-install' } } }
  const previousSocket = events!
  await previousSocket.close()
  await expect.poll(() => events !== previousSocket).toBe(true)
  await page.reload()
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest?.renderer?.getNodePreviews()['producer']?.image !== undefined)).toBe(true)
  await expect.poll(() => page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()]
    .map((run) => run.ref.prompt))).toEqual(['job-a'])

  servedCatalog = catalog
  servedPrincipalId = 'different-user'
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(0)

  servedPrincipalId = PRINCIPAL.principalId
  servedWorkflow = {
    ...workflow,
    graphs: { g0: { ...workflow.graphs.g0, nodes: {
      ...workflow.graphs.g0.nodes,
      other: { ...workflow.graphs.g0.nodes.other, values: { value: 4 } },
    } } },
  }
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(0)

  servedWorkflow = workflow
  assetAvailable = false
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(0)

  assetAvailable = true
  jobMissing = false
  valuesMode = 'unavailable'
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(0)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dinkster.executionResults'))).toContain('run-a')

  valuesMode = 'evicted'
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(1)
  await expect.poll(() => page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()]
    .find((run) => run.ref.prompt === 'job-a')?.nodes['producer'])).toEqual({ state: 'done', unmadeOutputs: ['unused'] })
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dinkster.executionResults') ?? '')).not.toContain('run-b')

  valuesMode = 'available'
  servedCatalog = {
    ...catalog,
    nodes: { ...catalog.nodes, RuntimeScalar: { ...catalog.nodes.RuntimeScalar, signature: 'runtime-scalar-v2' } },
  }
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(0)

  servedCatalog = { ...catalog, dinkster: { ...catalog.dinkster, version: 'different-runtime' } }
  await reloadSavedResults()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.store.executions.get().size)).toBe(0)
})
}

test('linked history opens the original result and retires it when project authority changes', async ({ page }, info) => {
  const projectId = '11111111-2222-4333-8444-555555555555'
  const scope = `project:${projectId}`
  let linkedProject = projectId
  const reads: string[] = []
  let submissions = 0
  const record = {
    runId: 'saved-run', jobRef: 'saved-run', scope, clientId: CLIENT_ID, jobId: 'original-job',
    workflowName: 'Saved scalar result', state: 'completed', priority: 0, submittedAt: 100, finishedAt: 110,
    executed: 3, cached: 0, skipped: 0, sourceDocument: SOURCE_DIGEST,
    principalId: PRINCIPAL.principalId, principalKind: PRINCIPAL.kind,
  }
  await page.route('**/api/**', route => {
    if (route.request().method() === 'POST' && new URL(route.request().url()).pathname === '/api/jobs') submissions++
    return route.fulfill({ status: 404, json: { error: 'not used by history proof' } })
  })
  await page.route('/api/auth/authority', route => route.fulfill({ json: {
    principalId: PRINCIPAL.principalId, local: false, sessionId: null,
    grants: { [scope]: ['history:read', 'jobs:read', 'assets:read'] },
  } }))
  await page.route('/api/projects/default', route => route.fulfill({ json: { project: {
    id: 'default', uid: '11111111-2222-4333-8444-666666666666', name: 'Default',
    created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    accountProject: { issuer: 'https://identity.example', id: linkedProject },
  } } }))
  await page.route('/api/composition', route => route.fulfill({ json: { packs: {} } }))
  await page.route('/api/diagnostics*', route => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('/memory/status', route => route.fulfill({ status: 404 }))
  await page.route('/supervisor/status', route => route.fulfill({ status: 502 }))
  await page.route('/system_stats', route => route.fulfill({ json: { system: {}, devices: [] } }))
  await page.route('/api/nodes*', route => route.fulfill({ json: catalog }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/history**', route => {
    const url = new URL(route.request().url())
    reads.push(`${url.pathname}?${url.searchParams}`)
    if (url.searchParams.get('scope') !== scope)
      return route.fulfill({ status: url.pathname === '/api/history' ? 200 : 404,
        json: url.pathname === '/api/history' ? { records: [] } : { error: 'unknown-run' } })
    return route.fulfill({ json: url.pathname === '/api/history' ? { records: [record] } : record })
  })
  await page.route('/api/jobs/by-ref/saved-run', route => route.fulfill({ json: {
    clientId: CLIENT_ID, jobId: record.jobId, jobRef: record.jobRef, scope, sourceDocument: SOURCE_DIGEST,
    state: 'completed', attemptId: 1, nodeStates: { producer: 'completed' },
    outputs: { producer: { value: { typeId: 'FLOAT', fingerprint: 'original-scalar', value: 7.5 } } },
    artifacts: [{ nodeId: 'producer', digest: `blake3:${'a'.repeat(64)}`, name: 'Original result.txt',
      size: 3, mediaType: 'text/plain', virtualPath: 'mounts/output/Original result.txt' }],
  } }))
  await page.route(`/api/assets/${encodeURIComponent(SOURCE_DIGEST)}`, route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(workflow) }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(3)
  await page.evaluate(async document => { await window.__dinksterTest!.app.openDocument(document, 'History proof') }, { ...workflow, lineage: 'different-starting-workflow' })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.activeTab()?.store.doc.lineage)).toBe('different-starting-workflow')
  await openRailPanel(page, 'Runs')
  await chooseRunScope(page, 'all')
  const entry = page.getByTestId('collection-entry').filter({ hasText: record.workflowName })
  await expect(entry).toHaveCount(1)
  await entry.click()
  await expect(entry.getByTestId('chosen-run-open')).toBeVisible()
  await expect.poll(() => reads.some(read => read.startsWith('/api/history/saved-run?'))).toBe(true)
  await expect(entry.locator('[data-job="original-job"]')).toBeVisible()
  await expect(entry.getByRole('button', { name: 'Open Original result.txt' })).toBeVisible()
  await entry.getByTestId('chosen-run-open').click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.activeTab()?.store.doc.lineage)).toBe(workflow.lineage)
  await expect(page.getByTestId('canvas-widget-a11y').filter({ hasText: 'Math Expression, x' })).toHaveCount(1)
  await entry.click()
  await expect(entry.locator('[data-job="original-job"]')).toBeVisible()
  await expect(entry.getByRole('button', { name: 'Open Original result.txt' })).toBeVisible()
  expect(submissions).toBe(0)
  await page.screenshot({ path: info.outputPath('linked-history-original-result.png') })

  linkedProject = '99999999-2222-4333-8444-555555555555'
  await page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.connection.ingest({ type: 'library_changed', kinds: ['project'] }))
  await expect(entry).toHaveCount(0)
  await expect(page.getByTestId('chosen-run-open')).toHaveCount(0)
  expect(reads.every(read => new URL(`http://proof${read}`).searchParams.get('scope') === scope)).toBe(true)
  expect(submissions).toBe(0)
})
