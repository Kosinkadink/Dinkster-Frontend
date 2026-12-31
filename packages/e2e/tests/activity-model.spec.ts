import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, expectRunFailure, mockProjectPacks, nativeTest as test, waitForWorkspaceReady, type Page, chooseRunScope } from './fixtures.js'

const proofDir = process.env['DINKSTER_ACTIVITY_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

const long = (label: string): string => `${label}-${'0123456789abcdef'.repeat(4)}`
const digest = (character: string): string => `blake3:${character.repeat(64)}`

const records = Array.from({ length: 27 }, (_, index) => ({
  runId: long(`run-${index}`),
  jobRef: long(`run-${index}`),
  scope: 'local',
  clientId: long(`client-${index % 3}`),
  jobId: long(`job-${index}`),
  state: index === 2 ? 'failed' : index === 3 ? 'cancelled' : 'completed',
  priority: 0,
  submittedAt: 1_755_345_600 - index * 20,
  startedAt: 1_755_345_602 - index * 20,
  finishedAt: 1_755_345_612 - index * 20,
  executed: index < 2 ? 0 : index % 5,
  cached: index < 2 ? 3 : index % 4,
  skipped: index % 4,
  ...(index === 4 ? {} : { sourceDocument: index < 2 ? digest('a') : digest(((index % 6) + 10).toString(16)) }),
  ...(index === 2 ? { error: { kind: 'execution', message: 'The sampler failed after preserving two exact node receipts.' } } : {}),
  nodeReceipts: [
    { nodeId: 'loader-with-long-runtime-identity', disposition: index < 2 ? 'cached' : 'executed', executionArm: 'native' },
    { nodeId: 'sampler-with-long-runtime-identity', disposition: 'cached', executionArm: 'comfyui' },
  ],
}))

async function installFixture(page: Page): Promise<void> {
  await mockProjectPacks(page)
  await page.route('/api/auth/authority', route => route.fulfill({ json: {
    principalId: 'local', local: true, sessionId: null, grants: { local: ['history:read', 'jobs:cancel'] },
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'fixture has no supervisor' }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mountChangesAllowed: false, mounts: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'activity-proof', schemaWire: 2 },
    packs: {},
    nodes: {},
  } }))
  await page.route('/api/history*', async (route) => {
    const request = route.request()
    if (request.method() === 'DELETE') {
      await route.fulfill({ status: 204, body: '' })
      return
    }
    const url = new URL(request.url())
    const pageRecords = url.searchParams.get('cursor') === 'activity-page-2' ? records.slice(24) : records.slice(0, 24)
    await route.fulfill({ json: {
      records: pageRecords,
      ...(url.searchParams.get('cursor') === null ? { cursor: 'activity-page-2' } : {}),
    } })
  })
}

async function seedExecutions(page: Page, withProgress = false): Promise<void> {
  await page.evaluate(async (withProgress) => {
    const app = window.__dinksterTest!.app
    const document = {
      format: 'dinkster-workflow', formatVersion: 1,
      lineage: 'activity-model-long-workflow-lineage', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: {} } } },
    }
    await app.openDocument(document as never, 'Workflow with a deliberately long activity identity')
    const tab = app.activeTab()!
    const connection = (app as unknown as { backendForTab(tab: unknown): { id: string } }).backendForTab(tab).id
    const artifact = {
      snapshot: tab.store.doc,
      scope: { kind: 'partial' },
      partialTargets: ['target-a', 'target-b'],
      prompt: withProgress ? Object.fromEntries(['loader', 'sampler', 'preview'].map((id) => [id, { class_type: id, inputs: {} }])) : {},
      provenance: { toSource: {}, toRuntime: {} },
      schemaHash: 'activity-proof',
    }
    const ref = (prompt: string) => ({ connection, prompt })
    const add = (prompt: string, status: 'queued' | 'running' | 'completed' | 'error' | 'interrupted') => {
      const execution = ref(prompt)
      app.store.register(execution as never, artifact as never, Date.now())
      if (status !== 'queued') app.store.apply({ kind: 'started', execution, timestamp: Date.now() + 1 } as never)
      if (status === 'running') {
        app.store.apply({ kind: 'nodeStates', execution, timestamp: Date.now() + 2, snapshot: false, nodes: {
          loader: { state: 'cached' }, sampler: { state: 'running', value: 0.63 }, preview: { state: 'done' },
        } } as never)
      } else if (status === 'completed') {
        app.store.apply({ kind: 'nodeStates', execution, timestamp: Date.now() + 2, snapshot: false, nodes: {
          loader: { state: 'cached' }, sampler: { state: 'done' }, preview: { state: 'done' },
        } } as never)
        app.store.apply({ kind: 'completed', execution, timestamp: Date.now() + 3 } as never)
      } else if (status === 'error') {
        app.store.apply({ kind: 'error', execution, timestamp: Date.now() + 3, runtimeNodeId: 'sampler', detail: {
          exceptionType: 'FixtureError', exceptionMessage: 'Fixture execution failed with retained provenance.', traceback: [],
        } } as never)
      } else if (status === 'interrupted') {
        app.store.apply({ kind: 'interrupted', execution, timestamp: Date.now() + 3 } as never)
      }
    }
    add('queued-fixture-prompt', 'queued')
    add('running-' + 'r'.repeat(64), 'running')
    add('failed-fixture-prompt', 'error')
    add('cancelled-fixture-prompt', 'interrupted')
    add('completed-fixture-prompt', 'completed')
    const removed = app.addBackend('/removed-activity-proof', 'Removed render backend', false, 'dinkster') as { id: string } | undefined
    if (removed === undefined) throw new Error('failed to create removed-backend fixture')
    const removedExecution = { connection: removed.id, prompt: 'removed-backend-fixture-prompt' }
    app.store.register(removedExecution as never, artifact as never, Date.now() + 4)
    app.store.apply({ kind: 'started', execution: removedExecution, timestamp: Date.now() + 5 } as never)
    app.store.apply({ kind: 'completed', execution: removedExecution, timestamp: Date.now() + 6 } as never)
    app.removeBackend(removed.id)
    app.store.apply({
      kind: 'started',
      execution: ref('external-incomplete-' + 'e'.repeat(64)),
      timestamp: Date.now() + 7,
    } as never)
  }, withProgress)
}

async function capture(page: Page, name: string): Promise<void> {
  if (!proofDir) return
  const viewport = page.viewportSize()
  if (viewport !== null) await page.mouse.move(viewport.width / 2, viewport.height - 2)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(page.getByTestId('app-tooltip')).toBeHidden()
  await page.screenshot({ path: join(proofDir, `${name}.png`), animations: 'disabled', fullPage: true })
}

test('run summaries toggle across live states and stored history without activating independent actions', async ({ page }) => {
  await installFixture(page)
  const output = { images: { typeId: 'list<ASSET>', elements: [
    { typeId: 'ASSET', fingerprint: digest('a'), meta: { digest: digest('a'), name: 'output.png', mediaType: 'image/png' } },
  ] } }
  await page.route('**/api/assets/**', (route) => route.fulfill({ contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=', 'base64'),
  }))
  await page.route('/api/history*', (route) => route.fulfill({ json: { records: [records[16]] } }))
  await page.route(/\/api\/(?:history|jobs\/by-ref)\/[^/?]+/, (route) => route.fulfill({ json: {
    ...records[16], outputs: { preview: output }, nodes: {},
  } }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await seedExecutions(page, true)
  await page.evaluate((output) => {
    const app = window.__dinksterTest!.app
    const run = [...app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'completed-fixture-prompt')!
    ;(app as unknown as { pinExecutionOverlay(tabId: string, ref: unknown): boolean }).pinExecutionOverlay(app.activeTab()!.id, run.ref)
    app.store.apply({ kind: 'nodeOutput', execution: run.ref, runtimeNodeId: 'preview', timestamp: Date.now(), output } as never)
  }, output)
  const panel = page.getByTestId('runs-panel')
  const completed = panel.locator('[data-testid="execution-row"][data-status="completed"]').first()
  // The automatically chosen finished run must also collapse on its first press.
  await expect(completed.locator('.run-row-toggle')).toHaveAttribute('aria-expanded', 'true')
  await completed.locator('.run-row-toggle').click()
  await expect(completed.locator('.run-row-toggle')).toHaveAttribute('aria-expanded', 'false')

  for (const status of ['queued', 'running', 'completed', 'error']) {
    const row = panel.locator(`[data-testid="execution-row"][data-status="${status}"]${status === 'running' ? ':has(.run-row-bar)' : ''}`).first()
    const toggle = row.locator('.run-row-toggle')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await capture(page, `summary-${status}-collapsed`)
    if (proofDir) await row.screenshot({ path: join(proofDir, `card-${status}-collapsed.png`), animations: 'disabled' })
    await toggle.hover()
    expect(await toggle.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    expect(await row.locator('.run-row-name').evaluate((element) => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    const targets = [
      status === 'queued' || status === 'running' ? '.run-row-mark' : '.run-row-thumbnail',
      '.run-row-name',
      ...(status === 'queued' ? ['.run-row-detail'] : ['.run-row-note']),
      ...(status === 'running' ? ['.run-row-detail', '.run-row-bar'] : []),
      '.run-row-summary',
    ]
    for (const selector of targets) {
      const bounds = await row.locator(selector).boundingBox()
      expect(bounds).not.toBeNull()
      // Summary padding is deliberately outside the name, status and thumbnail.
      const point = selector === '.run-row-summary'
        ? { x: bounds!.x + 3, y: bounds!.y + 3 }
        : { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 }
      await page.mouse.click(point.x, point.y)
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await expect(row.locator(status === 'queued' || status === 'running' ? '.dinkster-disclosure' : '.run-row-menu button')).toBeVisible()
      await page.mouse.click(point.x, point.y)
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    }
    await toggle.focus()
    await page.keyboard.press('Enter')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Space')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Space')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(await toggle.evaluate((element) => element.matches(':focus-visible'))).toBe(true)
    expect(await row.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe('solid')
    if (proofDir && status === 'queued') await page.screenshot({ path: join(proofDir, 'summary-keyboard-focus.png'), animations: 'disabled' })
    if (status === 'queued' || status === 'running') {
      await row.locator('summary').click()
      await expect(row.getByTestId('chosen-run-details')).toBeVisible()
    } else {
      await row.getByRole('button', { name: /^More for / }).click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
      await expect(row.getByTestId('chosen-run-details')).toBeVisible()
    }
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    if (status === 'completed') {
      await row.locator('.output-thumbnail').click()
      await expect(page.getByTestId('output-viewer')).toBeVisible()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('output-viewer')).toHaveCount(0)
    }
    await capture(page, `summary-${status}-expanded`)
    if (proofDir) await row.screenshot({ path: join(proofDir, `card-${status}-expanded.png`), animations: 'disabled' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  }

  const queued = panel.locator('[data-testid="execution-row"][data-status="queued"]')
  await page.route('**/api/jobs/*/queued-fixture-prompt', (route) => route.fulfill({ json: {
    jobId: 'queued-fixture-prompt', clientId: decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-2)!),
    state: 'cancelled', outputs: {}, nodes: {},
  } }))
  await queued.getByTestId('cancel-execution').click()
  const cancelled = panel.locator('[data-testid="execution-row"][data-status="cancelled"]')
  await expect(cancelled).toHaveCount(1)
  await expect(cancelled.locator('.run-row-toggle')).toHaveAttribute('aria-expanded', 'false')

  // Opening the frozen view is independent even while this run is collapsed.
  await completed.locator('.execution-open').click()
  await expect(completed.locator('.run-row-toggle')).toHaveAttribute('aria-expanded', 'false')
  await chooseRunScope(page, 'all')
  const stored = panel.getByTestId('collection-entry').filter({ has: page.locator('[data-job^="job-16-"]') })
  const toggle = stored.locator('.run-row-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await capture(page, 'summary-stored-collapsed')
  if (proofDir) await stored.screenshot({ path: join(proofDir, 'card-stored-collapsed.png'), animations: 'disabled' })
  for (const selector of ['.run-row-thumbnail', '.run-row-name', '.run-row-note', '.run-row-summary']) {
    const bounds = (await stored.locator(selector).boundingBox())!
    const point = selector === '.run-row-summary'
      ? { x: bounds.x + 3, y: bounds.y + 3 }
      : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
    await page.mouse.click(point.x, point.y)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await page.mouse.click(point.x, point.y)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  }
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Space')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Space')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await stored.getByRole('button', { name: /^More for / }).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
  await stored.getByTestId('chosen-run-details').click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await stored.locator('.output-thumbnail').click()
  await expect(page.getByTestId('output-viewer')).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('output-viewer')).toHaveCount(0)
  await capture(page, 'summary-stored-expanded')
  if (proofDir) await stored.screenshot({ path: join(proofDir, 'card-stored-expanded.png'), animations: 'disabled' })
})

test('Runs resolves live and stored agent attribution and discards names when access changes', async ({ page }) => {
  await installFixture(page)
  let denied = false
  let reads = 0
  await page.route('/api/principals', (route) => {
    reads++
    return denied ? route.fulfill({ status: 403, json: { detail: 'restricted' } }) : route.fulfill({ json: [
      { principalId: 'person-owner', kind: 'human', local: false, categories: {}, scopes: ['local'], self: true },
      { principalId: 'agent:named', kind: 'agent', displayName: 'Render helper', ownerId: 'person-owner', categories: {} },
      { principalId: 'agent:local', kind: 'agent', local: true, categories: {} },
    ] })
  })
  await page.route('/api/history*', (route) => route.fulfill({ json: {
    records: [{ ...records[16], principalId: 'agent:named', principalKind: 'agent' }],
  } }))
  await page.route(/\/api\/(?:history|jobs\/by-ref)\/[^/?]+/, (route) => route.fulfill({ json: {
    ...records[16], outputs: {}, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  expect(reads).toBe(0)
  await seedExecutions(page)
  const panel = page.getByTestId('runs-panel')
  const completed = panel.locator('[data-testid="runs-finished"] [data-testid="execution-row"]').filter({ hasText: 'Completed' }).first()
  await completed.click()
  expect(reads).toBe(0)
  await completed.getByRole('button', { name: /^More for / }).click()
  await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
  const details = completed.getByTestId('chosen-run-details')
  await expect(details).toBeVisible()
  expect(reads).toBe(0)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const run = [...app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'completed-fixture-prompt')!
    const store = app.store as unknown as import('@dinkster/client').ExecutionStore
    store.hydrateSubmittedBy(run.ref as never, { principalId: 'local', kind: 'human' })
  })
  await expect(details.locator('dt').filter({ hasText: 'Submitted by' })).toHaveCount(0)
  expect(reads).toBe(0)
  await page.evaluate(() => window.__dinksterTest!.app.dock.setOpen('right', false))
  await expect(panel).toBeHidden()
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const run = [...app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'completed-fixture-prompt')!
    const store = app.store as unknown as import('@dinkster/client').ExecutionStore
    store.hydrateSubmittedBy(run.ref as never, { principalId: 'agent:named', kind: 'agent' })
  })
  await expect(details).toBeHidden()
  expect(reads).toBe(0)
  await page.evaluate(() => window.__dinksterTest!.app.dock.setOpen('right', true))
  await expect(completed.locator('.run-row-toggle')).toHaveAttribute('aria-expanded', 'true')
  expect(reads).toBe(0)
  await completed.getByRole('button', { name: /^More for / }).click()
  await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
  await expect(details.locator('dt').filter({ hasText: 'Submitted by' })).toHaveCount(1)
  await expect(details.locator('dd').last()).toHaveText('Render helper (owner: you)')
  expect(reads).toBe(1)
  await expect(details).not.toContainText('person-owner')
  await capture(page, 'attribution-named-owner')
  let otherReads = 0
  await page.route('/attribution-other/api/principals', (route) => {
    otherReads++
    return route.fulfill({ json: [
      { principalId: 'agent:named', kind: 'agent', displayName: 'Other machine helper', categories: {} },
    ] })
  })
  const otherBackend = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const backend = app.addBackend('/attribution-other', 'Other attribution machine', false, 'dinkster') as { id: string }
    const store = app.store as unknown as import('@dinkster/client').ExecutionStore
    const source = [...store.executions.get().values()].find((entry) => entry.ref.prompt === 'completed-fixture-prompt')!
    const ref = { connection: backend.id, prompt: 'other-attribution-run' }
    store.register(ref as never, source.artifact!, Date.now(), {
      workflowName: 'Other machine run', submittedBy: { principalId: 'agent:named', kind: 'agent' },
    })
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() } as never)
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() } as never)
    return backend.id
  })
  const other = panel.getByTestId('execution-row').filter({ hasText: 'Other machine run' })
  await other.click()
  expect(otherReads).toBe(0)
  await other.getByRole('button', { name: /^More for / }).click()
  await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
  await expect(other.getByTestId('chosen-run-details').locator('dd').last()).toHaveText('Other machine helper')
  expect(otherReads).toBe(1)
  await expect(other.getByTestId('chosen-run-details')).not.toContainText('owner: you')
  await page.evaluate((id) => window.__dinksterTest!.app.removeBackend(id), otherBackend)
  await completed.click()
  for (const [id, expected, picture] of [
    ['agent:local', 'Built-in agent', 'attribution-built-in'],
    ['agent:missing', 'Unknown agent', 'attribution-unresolved'],
  ] as const) {
    await page.evaluate((principalId) => {
      const app = window.__dinksterTest!.app
      const run = [...app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'completed-fixture-prompt')!
      const store = app.store as unknown as import('@dinkster/client').ExecutionStore
      store.hydrateSubmittedBy(run.ref as never, { principalId, kind: 'agent' })
    }, id)
    await expect(details.locator('dd').last()).toHaveText(expected)
    await expect(details).not.toContainText('agent:')
    await capture(page, picture)
  }
  await chooseRunScope(page, 'all')
  const stored = panel.getByTestId('collection-entry').filter({ has: page.locator('[data-job^="job-16-"]') })
  await stored.click()
  await stored.getByRole('button', { name: /^More for / }).click()
  await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
  const storedDetails = stored.getByTestId('chosen-run-details')
  await expect(storedDetails.locator('dt').filter({ hasText: 'Submitted by' })).toHaveCount(1)
  await expect(storedDetails.locator('dd').last()).toHaveText('Render helper (owner: you)')
  await expect(storedDetails).not.toContainText('person-owner')
  await capture(page, 'attribution-stored')
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('dinkster.locale', 'zh'))
  await expect(storedDetails.locator('dt').filter({ hasText: '提交者' })).toHaveCount(1)
  await expect(storedDetails.locator('dd').last()).toHaveText('Render helper（所有者：您）')
  await capture(page, 'attribution-chinese')
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('dinkster.locale', 'en'))
  denied = true
  const before = reads
  await page.evaluate(() => {
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    const generation = connection.principalGeneration as unknown as { get(): number; set(value: number): void }
    generation.set(generation.get() + 1)
  })
  // Principal changes also clear the history selection.
  await expect(storedDetails).toHaveCount(0)
  await stored.click()
  await stored.getByRole('button', { name: /^More for / }).click()
  await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
  await expect.poll(() => reads).toBeGreaterThan(before)
  await expect(storedDetails.locator('dd').last()).toHaveText('Unknown agent')
  await expect(storedDetails).not.toContainText('Render helper')
  await expect(storedDetails).not.toContainText('owner: you')
  await expect(storedDetails).not.toContainText('person-owner')
  await expect(panel).not.toContainText('restricted')
  await capture(page, 'attribution-restricted')
})

test('Runs names singular and plural executed counts while preserving cache counts', async ({ page }) => {
  await installFixture(page)
  await page.route('/api/history*', (route) => route.fulfill({ json: {
    records: [records[16], records[7]],
  } }))
  await page.route(/\/api\/(?:history|jobs\/by-ref)\/[^/?]+/, (route) => {
    const runId = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!)
    return route.fulfill({ json: { ...records.find((record) => record.runId === runId), jobRef: runId, outputs: {}, nodes: {} } })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await chooseRunScope(page, 'all')
  const entries = page.getByTestId('runs-panel').getByRole('listbox', { name: 'Runs results', exact: true }).getByTestId('collection-entry')
  await expect(entries).toHaveCount(2)
  for (const [index, text, picture] of [
    [16, '1 node ran, 0 from cache', 'runs-single-zero-cache'],
    [7, '2 nodes ran, 3 from cache', 'runs-plural-cached'],
  ] as const) {
    const entry = entries.filter({ has: page.locator(`[data-job^="job-${index}-"]`) })
    await entry.click()
    await expect(entry.getByTestId('chosen-run')).toBeVisible()
    await entry.getByRole('button', { name: /^More for / }).click()
    await page.getByRole('menuitem', { name: 'Details', exact: true }).click()
    await capture(page, picture)
    await expect(entry.getByTestId('chosen-run-details').locator('dd').filter({ hasText: 'ran' })).toHaveText(text)
  }
})

test('activity model remains truthful and usable across wide, narrow, and zoom-equivalent states', async ({ page }) => {
  await installFixture(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest !== undefined)).toBe(true)
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected')
  await waitForWorkspaceReady(page)
  await expect(page.getByTestId('runs-panel').getByTestId('runs-running')).toHaveCount(0)
  await seedExecutions(page)
  await capture(page, 'after-activity-workflow-counts')

  await page.getByTestId('workflow-queue-toggle').click()
  await expect(page.getByTestId('workflow-queue-summary')).toContainText('1 running, 1 queued')
  await expect(page.getByTestId('workflow-queue-entry')).toHaveCount(6)
  await expect(page.getByTestId('execution-row')).toHaveCount(6)
  await expect(page.getByTestId('runs-panel').getByTestId('runs-running').getByRole('heading')).toHaveText('Running (1)')
  await expect(page.getByTestId('runs-panel').getByTestId('runs-queued').getByRole('heading')).toHaveText('Queued (1)')
  await expect(page.getByTestId('backend-group').filter({ hasText: 'machine removed or disconnected' })).toContainText('/removed-activity-proof')
  const runningEntry = page.locator('[data-testid="workflow-queue-entry"][data-status="running"]')
  await expect(runningEntry).toContainText(/Running|running/)
  if (process.env['DINKSTER_ACTIVITY_EXPECT_REDESIGN'] === '1') {
    await expect(runningEntry).toContainText(/63%/)
    await runningEntry.locator('.execution-open').focus()
  } else {
    await runningEntry.focus()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await page.locator('.workflow-queue-list').evaluate((element) => { element.scrollTop = 0 })
  const railScroll = page.locator('.dock-zone .product-tabpanel:not([hidden])')
  await railScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(page.getByTestId('backend-group').filter({ hasText: 'machine removed or disconnected' })).toBeInViewport()
  await capture(page, 'after-activity-wide-queue-and-executions')
  await railScroll.evaluate((element) => { element.scrollTop = 0 })

  await page.getByTestId('workflow-queue-toggle').click()
  await chooseRunScope(page, 'all')
  const panel = page.getByTestId('runs-panel')
  await expect(panel.getByTestId('runs-running').getByRole('heading')).toHaveText('Running (2)')
  await expect(panel.getByTestId('runs-queued').getByRole('heading')).toHaveText('Queued (1)')
  const runs = panel.getByRole('listbox', { name: 'Runs results', exact: true })
  const runEntries = runs.getByTestId('collection-entry')
  await expect(panel.getByTestId('execution-row')).toHaveCount(3)
  await capture(page, 'after-activity-all-workflows-counts')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(panel.getByTestId('runs-running').getByRole('heading')).toBeInViewport()
  await capture(page, 'after-activity-narrow-counts')
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.evaluate(() => {
    const store = window.__dinksterTest!.app.store
    const external = [...store.executions.get().values()].find((entry) => entry.ref.prompt.startsWith('external-incomplete-'))!
    store.apply({ kind: 'completed', execution: external.ref, timestamp: Date.now() + 8 } as never)
  })
  await expect(panel.getByTestId('runs-running').getByRole('heading')).toHaveText('Running (1)')
  await expect(panel.getByTestId('execution-row')).toHaveCount(2)
  await expect(runEntries).toHaveCount(23)
  const group = runEntries.filter({ hasText: /2 runs|x2/ }).first()
  await group.getByTestId('collection-expand').click()
  await expect(runs.locator('.collection-entry.collection-child')).toHaveCount(2)
  await panel.getByTestId('collection-more').click()
  await expect(runEntries).toHaveCount(28)
  const failed = runEntries.filter({ has: page.locator('[data-job^="job-2-"]') }).first()
  await failed.click()
  await expectRunFailure(failed, 'The sampler failed after preserving two exact node receipts.')
  await failed.scrollIntoViewIfNeeded()
  await capture(page, 'after-activity-runs-grouped-paged')

  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await capture(page, 'after-activity-narrow-runs')

  await page.setViewportSize({ width: 720, height: 450 })
  await chooseRunScope(page, 'workflow')
  await page.getByTestId('workflow-queue-toggle').focus()
  await page.keyboard.press('Enter')
  await page.locator('.workflow-queue-list').evaluate((element) => { element.scrollTop = element.scrollHeight })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await capture(page, 'after-activity-200-percent-equivalent-tail')
})
