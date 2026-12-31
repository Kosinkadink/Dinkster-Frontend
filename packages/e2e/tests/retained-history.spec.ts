import { readFile, writeFile } from 'node:fs/promises'
import type { ExecutionState } from '@dinkster/client'
import { expect, test } from '../visual.js'
import { chooseRunScope, openRailPanel } from './fixtures.js'

const sourceDigest = `blake3:${'d'.repeat(64)}`
const artifactDigest = `blake3:${'a'.repeat(64)}`
const previewDigest = `blake3:${'b'.repeat(64)}`
const clientId = 'retained-history-proof:local'
const principal = { principalId: 'local', kind: 'human' }
const node = {
  schemaVersion: 2, nodeType: 'SavedOutput', displayName: 'Saved Output',
  category: 'test', signature: 'stable-interface', outputNode: true,
  body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', types: ['FLOAT'] } }],
}
const workflow = {
  format: 'dinkster-workflow', formatVersion: 1, lineage: 'retained-history-proof', root: 'g0',
  environment: { packs: {}, nodes: { SavedOutput: { signature: node.signature } } },
  graphs: { g0: { id: 'g0', name: 'root', nodes: { save: { id: 'save', type: 'SavedOutput', values: {} } },
    links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
  view: { graphs: { g0: { nodes: { save: { position: { x: 150, y: 130 } } } } } },
}

for (const mode of ['restart', 'pack-only', 'engine-only', 'engine-and-pack', 'fresh-history', 'unavailable', 'wrong-attempt', 'wrong-state'] as const) {
  test(`retained files without a live job: ${mode}`, async ({ page }, info) => {
    let version = '0.0.29.dev2037'
    let packVersion = '0.0.36'
    const reads: string[] = []
    let submissions = 0
    let terminalReads = 0
    let liveJobAvailable = false
    const scope = 'local'
    const browserResult = ['restart', 'pack-only', 'engine-only', 'engine-and-pack'].includes(mode)
    const runClientId = browserResult ? clientId : 'other-browser:local'
    const record = {
      runId: 'retained-run', jobRef: 'retained-run', scope, clientId: runClientId, jobId: 'original-job',
      workflowName: 'Retained result', state: 'completed', attemptId: 1, priority: 0,
      submittedAt: 100, finishedAt: 110, executed: 1, cached: 0, skipped: 0,
      sourceDocument: sourceDigest, ...principal, principalKind: principal.kind,
      thumbnail: { digest: previewDigest, name: 'original.png', size: 64, mediaType: 'image/png' },
    }
    const artifact = { nodeId: 'save', digest: artifactDigest, name: 'original.png', size: 64,
      mediaType: 'image/png', virtualPath: 'mounts/output/original.png' }
    await page.addInitScript(() => localStorage.setItem('dinkster.workspaceClientId', 'retained-history-proof'))
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname
      reads.push(path)
      if (route.request().method() === 'POST' && path === '/api/jobs') submissions++
      return route.fulfill({ status: 404, json: { error: 'unknown-job' } })
    })
    await page.route('/api/auth/authority', route => route.fulfill({ json: {
      principalId: 'local', local: true, sessionId: null,
      grants: { local: ['history:read', 'jobs:read', 'assets:read'] },
    } }))
    await page.route('/api/projects/default', route => route.fulfill({ json: { project: {
      id: 'default', name: 'History proof', uid: '11111111-2222-4333-8444-666666666666',
      created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
      accountProject: null,
    } } }))
    await page.route('/api/nodes*', route => route.fulfill({ json: {
      dinkster: { version, schemaWire: 2 }, nodes: { SavedOutput: node },
      packs: { sampling: { displayName: 'Sampling', version: packVersion, artifactDigest: `digest-${packVersion}` } },
    } }))
    await page.route('/api/composition', route => route.fulfill({ json: { packs: {} } }))
    await page.route('/api/diagnostics*', route => route.fulfill({ json: { diagnostics: [] } }))
    await page.route('/supervisor/status', route => route.fulfill({ status: 404 }))
    await page.route('/memory/status*', route => route.fulfill({ status: 404 }))
    await page.route('/system_stats', route => route.fulfill({ json: { system: {}, devices: [] } }))
    await page.routeWebSocket('**/api/events?*', () => {})
    await page.route('/api/history**', route => {
      const url = new URL(route.request().url())
      reads.push(`${url.pathname}?${url.searchParams}`)
      expect(url.searchParams.get('scope')).toBe(scope)
      return route.fulfill({ json: url.pathname === '/api/history' ? { records: [record] } : record })
    })
    await page.route('/api/jobs/by-ref/retained-run', route => {
      reads.push('/api/jobs/by-ref/retained-run:404')
      return route.fulfill({ status: 404, json: { error: 'unknown-job', message: 'no such job' } })
    })
    await page.route('/api/jobs/*/original-job', route => {
      if (!liveJobAvailable) return route.fulfill({ status: 404 })
      reads.push('live-job-read')
      return route.fulfill({ json: { ...record, submittedBy: principal,
        nodeStates: { save: 'completed' },
        outputs: { save: { value: { typeId: 'FLOAT', fingerprint: 'stale-runtime', value: 99 } } },
        artifacts: [artifact],
      } })
    })
    await page.route('/api/library/terminal-results/retained-run?scope=*', async route => {
      terminalReads++
      expect(new URL(route.request().url()).searchParams.get('scope')).toBe(scope)
      if (mode === 'unavailable') return route.fulfill({ status: 404 })
      const attemptId = mode === 'wrong-attempt' ? 2 : 1
      return route.fulfill({ json: {
        scope, jobRef: 'retained-run', attemptId, state: mode === 'wrong-state' ? 'failed' : 'completed', complete: mode !== 'wrong-state',
        identity: { clientId: runClientId, jobId: 'original-job' }, resultOffers: {},
        artifacts: [{ token: 'a'.repeat(32), scope, jobRef: 'retained-run', attemptId,
          nodeId: 'save', publication: 1, complete: true, digests: [artifactDigest],
          artifact: { ...artifact, index: 0 } }],
      } })
    })
    await page.route(`/api/assets/${encodeURIComponent(sourceDigest)}*`, route => {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(workflow) })
    })
    const png = await readFile(new URL('../fixtures/media-overlay/with_metadata.png', import.meta.url))
    for (const digest of [previewDigest, artifactDigest]) {
      await page.route(`/api/assets/${encodeURIComponent(digest)}*`, route =>
        route.fulfill({ contentType: 'image/png', body: png }))
    }
    await page.goto('/')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(1)
    await page.evaluate(async document => { await window.__dinksterTest!.app.openDocument(document, 'Retained result') }, workflow)
    if (browserResult) {
    await page.evaluate(({ sourceDigest, principal }) => {
      const app = window.__dinksterTest!.app
      const compiled = app.compileTab(app.activeTab()!)
      if (!compiled?.ok) throw new Error('compile failed')
      const store = app.store as unknown as {
        register(ref: unknown, artifact: unknown, now: number, identity: unknown): void
        apply(event: unknown): void
        hydrateSubmittedBy(ref: unknown, submittedBy: unknown): void
      }
      const ref = { connection: compiled.artifact.connection, prompt: 'original-job' }
      store.register(ref, compiled.artifact, 100, { jobRef: 'retained-run', sourceDocument: sourceDigest })
      store.apply({ kind: 'nodeStates', execution: ref, timestamp: 105, nodes: { save: { state: 'done' } } })
      store.apply({ kind: 'completed', execution: ref, timestamp: 110 })
      store.hydrateSubmittedBy(ref, principal)
    }, { sourceDigest, principal })
    await expect.poll(() => page.evaluate(() => localStorage.getItem('dinkster.executionResults'))).toContain('retained-run')
    }
    if (mode.includes('engine')) version = '0.0.29.dev2038'
    liveJobAvailable = mode.includes('engine')
    if (mode.includes('pack')) packVersion = '0.0.37'
    await page.reload()
    await page.waitForFunction(() => window.__dinksterTest?.app.backends.get()[0]?.schemaState.get().status === 'ready')
    if (browserResult) await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(1)
    const restored = await page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()].map(raw => {
      const run = raw as unknown as ExecutionState
      return { jobRef: run.jobRef, artifacts: run.artifacts, outputs: run.outputs }
    }))
    expect(restored).toHaveLength(browserResult ? 1 : 0)
    if (browserResult) {
      expect(restored[0]!.artifacts).toEqual([{ ...artifact, index: 0 }])
      expect(restored[0]!.outputs).toEqual({})
    }
    const storedReference = await page.evaluate(() => localStorage.getItem('dinkster.executionResults') ?? '')
    expect(storedReference.includes('retained-run')).toBe(browserResult)
    await openRailPanel(page, 'Runs')
    if (browserResult) await expect(page.getByTestId('runs-finished')).toBeVisible()
    await chooseRunScope(page, 'all')
    const entry = page.getByTestId('collection-entry').filter({ hasText: 'Retained result' })
    await expect(entry).toHaveCount(1)
    await entry.click()
    if (['unavailable', 'wrong-attempt', 'wrong-state'].includes(mode)) {
      await expect(entry.getByText('Could not load outputs.', { exact: true })).toBeVisible()
      expect(reads).toContain('/api/jobs/by-ref/retained-run:404')
    } else {
      await expect(entry.getByRole('button', { name: /Open .*original\.png/ })).toBeVisible()
      await expect(entry.getByText('Could not load outputs.', { exact: true })).not.toBeVisible()
    }
    expect(submissions).toBe(0)
    expect(reads).not.toContain('live-job-read')
    await writeFile(info.outputPath('observations.json'), JSON.stringify({ mode, version, packVersion,
      restored, storedReference, terminalReads, reads, submissions }, null, 2))
  })
}
