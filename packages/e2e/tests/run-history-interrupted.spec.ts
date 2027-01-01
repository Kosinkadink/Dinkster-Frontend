/**
 * Interrupted durable-history records through the production Runs panel,
 * against a fully route-stubbed page-origin backend (no live server):
 *
 * - a chosen restart-swept record (state 'interrupted', Dinkster #556) says in
 *   one line whether the engine stopped while it ran or before it started;
 * - only a STAMPED interrupted record offers 'Run again'; an unstamped one
 *   (no sourceDocument) has nothing to run again and must not offer it;
 * - 'Run again' reopens the exact producing document and queues it through
 *   the normal compile/submit pipeline as a FRESH submission: the POST
 *   /api/jobs body carries a NEW job identity, never the interrupted one.
 *   Nothing auto-resumes, by contract.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, mockProjectPacks, openRailPanel, nativeTest as test, waitForWorkspaceReady, type Page, chooseRunScope } from './fixtures.js'

const DIGEST = `blake3:${'a'.repeat(64)}`

const nativeTable = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { version: 'interrupted-history-e2e', schemaWire: 2 },
  packs: { test: { displayName: 'Test' } },
  nodes: {
    'test.ImageSource': {
      schemaVersion: 2,
      nodeType: 'test.ImageSource',
      displayName: 'Image Source',
      category: 'test',
      body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', types: ['comfy.IMAGE'] } }],
      signature: 'image-source-e2e',
    },
    'test.ImageSink': {
      schemaVersion: 2,
      nodeType: 'test.ImageSink',
      displayName: 'Image Sink',
      category: 'test',
      outputNode: true,
      body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', types: ['comfy.IMAGE'] } }],
      signature: 'image-sink-e2e',
    },
  },
}

/** The exact producing document the stamped record points at. */
const producingDoc = {
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'interrupted-resubmit-e2e',
  root: 'g0',
  meta: { title: 'Interrupted Producer' },
  graphs: {
    g0: {
      id: 'g0',
      name: 'root',
      nodes: {
        source: { id: 'source', type: 'test.ImageSource', values: {} },
        sink: { id: 'sink', type: 'test.ImageSink', values: {} },
      },
      links: {
        l1: { id: 'l1', from: { node: 'source', port: 'image' }, to: { node: 'sink', port: 'image' } },
      },
      nets: {},
      reroutes: {},
      nextOrdinal: 3,
    },
  },
  view: { graphs: { g0: { nodes: {
    source: { position: { x: 40, y: 120 } },
    sink: { position: { x: 320, y: 120 } },
  } } } },
}

const INTERRUPTED_JOB_ID = 'job-int-stamped-1'

/** Swept mid-execution; stamped, so resubmission is possible. */
const stampedRecord = {
  runId: 'run-int-stamped',
  jobRef: 'run-int-stamped',
  scope: 'local',
  clientId: 'client-e2e',
  jobId: INTERRUPTED_JOB_ID,
  state: 'interrupted',
  priority: 0,
  submittedAt: 1_755_345_600,
  startedAt: 1_755_345_650,
  finishedAt: 1_755_345_700,
  executed: 0,
  cached: 0,
  skipped: 0,
  sourceDocument: DIGEST,
  nodeReceipts: [],
  error: {
    kind: 'interrupted',
    phase: 'running',
    message: 'the server exited (while this job was running); it was not re-run - resubmit it to run it',
  },
}

/** Swept before it started AND unstamped: no producing document recorded. */
const unstampedRecord = {
  runId: 'run-int-queued',
  jobRef: 'run-int-queued',
  scope: 'local',
  clientId: 'client-e2e',
  jobId: 'job-int-queued-2',
  state: 'interrupted',
  priority: 0,
  submittedAt: 1_755_345_500,
  finishedAt: 1_755_345_700,
  executed: 0,
  cached: 0,
  skipped: 0,
  nodeReceipts: [],
  error: {
    kind: 'interrupted',
    phase: 'queued',
    message: 'the server exited (before this job started); it was not re-run - resubmit it to run it',
  },
}

/** Route-stub the page-origin backend: catalog, quiet library, history. */
async function installFixture(page: Page, records: readonly unknown[] = [stampedRecord, unstampedRecord]): Promise<{ submitted(): Record<string, unknown> | undefined }> {
  let submitted: Record<string, unknown> | undefined
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: nativeTable }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('/api/mounts*', (route) => route.fulfill({ json: { mountChangesAllowed: false, mounts: [] } }))
  await page.route('/api/library*', (route) => route.fulfill({ json: { records: [] } }))
  await page.route('/api/templates*', (route) => route.fulfill({ json: { templates: [] } }))
  await page.route('/api/jobs/**', (route) => route.fulfill({ status: 404, json: {} }))
  // Durable history list: path is exactly /api/history (query carries scope).
  await page.route((url) => url.pathname === '/api/history', (route) =>
    route.fulfill({ json: { records } }))
  await page.route((url) => url.pathname === `/api/history/${stampedRecord.runId}`, (route) =>
    route.fulfill({ json: stampedRecord }))
  // Content-addressed vault: GET serves the producing document's bytes;
  // POST (the resubmission's stamp upload) acknowledges the same digest.
  // The client percent-encodes the digest (blake3%3A...) in the asset path.
  await page.route((url) => url.pathname === `/api/assets/${encodeURIComponent(DIGEST)}`, (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(producingDoc) }))
  await page.route('/api/assets', async (route) => {
    if (route.request().method() === 'POST') await route.fulfill({ status: 201, json: { digest: DIGEST } })
    else await route.fulfill({ status: 404, json: { error: 'no library' } })
  })
  await page.route('/api/jobs', async (route) => {
    submitted = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
    await route.fulfill({
      status: 202,
      json: { clientId: submitted['clientId'], jobId: submitted['jobId'], state: 'queued' },
    })
  })
  return { submitted: () => submitted }
}

async function bootAndOpenRuns(page: Page): Promise<void> {
  await page.goto('/')
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.has('test.ImageSink') ?? false,
  )).toBe(true)
  await waitForWorkspaceReady(page)
  await openRailPanel(page, 'Runs')
  await chooseRunScope(page, 'all')
}

const entryFor = (page: Page, jobId: string) =>
  page.getByTestId('runs-panel').getByTestId('collection-entry').filter({ has: page.locator(`[data-job="${jobId}"]`) })

test('finished rows keep their recorded status without local execution memory', async ({ page }) => {
  await mockProjectPacks(page)
  await installFixture(page, ['completed', 'failed'].map((state, index) => ({
    ...unstampedRecord, state, runId: `recorded-${state}`, jobRef: `recorded-${state}`,
    jobId: `job-${state}`, workflowName: `${state} workflow`, executed: 1,
    finishedAt: 1_755_345_700 - index * 60,
  })))
  await bootAndOpenRuns(page)
  expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
  await expect(entryFor(page, 'job-completed').locator('.run-row-note')).toHaveText(/^Completed, .+ago$/)
  await expect(entryFor(page, 'job-failed').locator('.run-row-note')).toHaveText(/^Failed, .+ago$/)
})

test('cold workflow history pages across earlier clients without mixing same-name workflows', async ({ page }) => {
  await mockProjectPacks(page)
  await installFixture(page)
  const records = [0, 1, 2].map(index => ({
    ...stampedRecord, runId: `cold-${index}`, jobRef: `cold-${index}`, jobId: `cold-job-${index}`,
    clientId: `earlier-client-${index}`, state: 'completed', executed: 1,
    workflowName: 'Same title', sourceDocument: `blake3:${String(index + 1).repeat(64)}`,
  }))
  const queries: Record<string, string>[] = []
  let deduplicatedFirstPage = false
  await page.route(url => url.pathname === '/api/history', route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams)
    queries.push(query)
    const lineage = query['workflowLineage']
    const matching = lineage === producingDoc.lineage || lineage === 'deduplicated-page' ? (deduplicatedFirstPage ? [records[1], records[0]] : records.slice(0, 2))
      : lineage === 'unrelated' ? records.slice(2) : []
    const offset = query['cursor'] === 'next' ? 1 : 0
    return route.fulfill({ json: {
      ...(lineage ? { project: query['project'], workflowLineage: lineage } : {}),
      records: matching.slice(offset, offset + 1), ...(offset + 1 < matching.length ? { cursor: 'next' } : {}),
    } })
  })
  await bootAndOpenRuns(page)
  await page.evaluate(async doc => { await window.__dinksterTest!.app.openDocument(doc as never, 'Same title') }, producingDoc)
  await chooseRunScope(page, 'workflow')
  await expect(entryFor(page, 'cold-job-0')).toBeVisible()
  await page.getByTestId('collection-more').click()
  await expect(entryFor(page, 'cold-job-1')).toBeVisible()
  await expect(entryFor(page, 'cold-job-2')).toHaveCount(0)
  expect(queries.filter(query => query['workflowLineage'] === producingDoc.lineage)
    .every(query => query['project'] === 'default' && query['clientId'] === undefined)).toBe(true)
  expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app, tab = app.activeTab()!, compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('Cold history control did not compile')
    const ref = { connection: compiled.artifact.connection, prompt: 'cold-job-1' }
    app.registerRun(tab, ref, compiled.artifact)
    app.store.register(ref, compiled.artifact, Date.now(), { jobRef: 'cold-1' })
    app.store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  })
  await expect(page.getByTestId('execution-row')).toHaveCount(1)
  await expect(entryFor(page, 'cold-job-1')).toHaveCount(0)
  await expect(entryFor(page, 'cold-job-0')).toBeVisible()
  await page.evaluate(async doc => {
    await window.__dinksterTest!.app.openDocument({ ...doc, lineage: 'unrelated' } as never, 'Same title')
  }, producingDoc)
  await expect(entryFor(page, 'cold-job-2')).toBeVisible()
  await expect(entryFor(page, 'cold-job-0')).toHaveCount(0)
  await expect(entryFor(page, 'cold-job-1')).toHaveCount(0)
  deduplicatedFirstPage = true
  await chooseRunScope(page, 'all')
  await expect(page.getByTestId('collection-entry')).toHaveCount(0)
  await page.evaluate(async doc => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ ...doc, lineage: 'deduplicated-page' } as never, 'Same title')
    const tab = app.activeTab()!, compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('Deduplicated page control did not compile')
    const ref = { connection: compiled.artifact.connection, prompt: 'deduplicated-live' }
    app.registerRun(tab, ref, compiled.artifact)
    app.store.register(ref, compiled.artifact, Date.now(), { jobRef: 'cold-1' })
    app.store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  }, producingDoc)
  await chooseRunScope(page, 'workflow')
  await expect(page.getByTestId('execution-row')).toHaveCount(1)
  await expect(entryFor(page, 'cold-job-0')).toHaveCount(0)
  await expect(entryFor(page, 'cold-job-1')).toHaveCount(0)
  await expect(page.getByTestId('collection-more')).toBeVisible()
  await page.getByTestId('collection-more').click()
  await expect(entryFor(page, 'cold-job-0')).toBeVisible()
  await expect(entryFor(page, 'cold-job-1')).toHaveCount(0)
})

test('visible stored rows load details once and keep image/video thumbnails when details are unavailable', async ({ page }) => {
  const asset = (char: string, mediaType: string) => ({ digest: `blake3:${char.repeat(64)}`, name: '', size: 1, mediaType, virtualPath: '' })
  const image = asset('b', 'image/png'), video = asset('c', 'video/webm'), missing = asset('d', 'image/png')
  const records = [image, video, undefined, missing].map((thumbnail, index) => ({
    ...unstampedRecord, runId: `stored-${index}`, jobRef: `stored-${index}`, jobId: ['Image output', 'Video output', 'No media output', 'Unavailable image'][index],
    state: 'completed', executed: 1, finishedAt: 1_755_345_700 - index, ...(thumbnail === undefined ? {} : { thumbnail }),
  }))
  await mockProjectPacks(page)
  await installFixture(page, records)
  await page.route('/api/models/downloads*', (route) => route.fulfill({ json: { instance: 'thumbnail-fixture', jobs: [] } }))
  const still = `/api/assets/${encodeURIComponent(image.digest)}`
  await page.route((url) => url.pathname === `${still}/thumbnail`, (route) =>
    route.fulfill({ path: join(import.meta.dirname, '../fixtures/media-overlay/with_metadata.png'), contentType: 'image/png' }))
  const movie = `/api/assets/${encodeURIComponent(video.digest)}`
  const movies: string[] = []
  await page.route((url) => url.pathname === movie, (route) => {
    movies.push(route.request().url())
    return route.fulfill({ path: join(import.meta.dirname, '../fixtures/media-overlay/visible-2s.webm'), contentType: 'video/webm' })
  })
  await page.route((url) => url.pathname === `${movie}/thumbnail`, (route) =>
    route.fulfill({ path: join(import.meta.dirname, '../fixtures/media-overlay/visible-2s.png'), contentType: 'image/png' }))
  let missingRequests = 0
  await page.route((url) => url.pathname === `/api/assets/${encodeURIComponent(missing.digest)}/thumbnail`, (route) => {
    missingRequests++
    return route.fulfill({ status: 404 })
  })
  const hydrated: string[] = []
  await page.route((url) => /^\/api\/(history\/stored-|jobs\/)/.test(url.pathname), (route) => {
    hydrated.push(route.request().url())
    return route.fulfill({ status: 404 })
  })
  await bootAndOpenRuns(page)
  const panel = page.getByTestId('runs-panel')
  const row = (jobId: string) => panel.getByTestId('collection-entry').filter({ has: page.locator(`[data-job="${jobId}"]`) })
  // Blob URLs hide the route. Distinct decoded sizes identify the rendition and its owner.
  const expectThumbnail = async (entry: ReturnType<typeof row>, width: number) => {
    const picture = entry.locator('img.run-thumbnail')
    await expect(picture).toHaveAttribute('data-ready', 'true')
    await expect(picture).toHaveJSProperty('naturalWidth', width)
  }
  await expectThumbnail(row('Image output'), 1)
  const dragged = await row('Image output').locator('img.run-thumbnail').evaluate((element) => {
    const dataTransfer = new DataTransfer()
    element.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    return dataTransfer.getData('text/uri-list')
  })
  expect(new URL(dragged).pathname).toBe(still)
  await expectThumbnail(row('Video output'), 320)
  expect(movies).toEqual([])
  await expect.poll(() => missingRequests).toBe(1)
  await expect(row('Unavailable image').getByTestId('run-thumbnail')).toHaveCount(0)
  await expect(row('No media output').getByTestId('run-thumbnail')).toHaveCount(0)
  await expect.poll(() => hydrated.map((url) => new URL(url).pathname).sort()).toEqual([
    '/api/history/stored-0', '/api/history/stored-1', '/api/history/stored-2', '/api/history/stored-3',
  ])
  expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
  const proof = process.env['DINKSTER_THUMBNAIL_PROOF_DIR']
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect(row('Image output').getByTestId('run-thumbnail')).toBeVisible()
    await expect(row('Video output').getByTestId('run-thumbnail')).toBeVisible()
    if (proof) {
      mkdirSync(proof, { recursive: true })
      await page.mouse.move(10, 10)
      await page.screenshot({ path: join(proof, `stored-thumbnails-${width}.png`), animations: 'disabled' })
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await row('Image output').click()
  await expect(row('Image output')).toHaveAttribute('aria-selected', 'true')
  await expect(row('Image output').getByRole('button', { name: /^More for / })).toBeVisible()
  expect(hydrated).toHaveLength(4)
  await expect(row('Image output').getByTestId('run-thumbnail')).toBeVisible()

  await page.evaluate(async ({ doc, image, video }) => {
    const app = window.__dinksterTest!.app
    await app.openDocument(doc, 'Retained outputs')
    const tab = app.activeTab()!, compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('Thumbnail workflow did not compile')
    const store = app.store as unknown as Pick<import('@dinkster/client').ExecutionStore, 'hydrateArtifacts'>
    for (const [index, asset] of [image, video, undefined].entries()) {
      const ref = { connection: compiled.artifact.connection, prompt: `thumbnail-live-${index}` }
      app.registerRun(tab, ref, compiled.artifact)
      store.hydrateArtifacts(ref as never, asset === undefined ? [] : [{ ...asset, nodeId: 'sink' }])
      app.store.apply({ kind: 'completed', execution: ref, timestamp: index + 10 })
    }
  }, { doc: producingDoc, image, video })
  await chooseRunScope(page, 'workflow')
  const live = page.getByTestId('execution-row')
  await expect(live).toHaveCount(3)
  const liveRow = (index: number) => live.filter({ has: page.locator(`.execution-open[aria-label*="thumbnail-live-${index}"]`) })
  await expectThumbnail(liveRow(0).locator('.run-row-line'), 1)
  await expectThumbnail(liveRow(1).locator('.run-row-line'), 320)
  expect(movies).toEqual([])
  await expect(live.locator('.run-row-line .execution-open')).toHaveCount(3)
  if (proof) await page.screenshot({ path: join(proof, 'workflow-thumbnails-1440.png'), animations: 'disabled' })
  await liveRow(1).locator('.execution-open').click()
  await expect(page.getByTestId('frozen-banner')).toBeVisible()

  await page.route('**/thumbnail-owner/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/api/nodes')) return route.fulfill({ json: nativeTable })
    if (path.endsWith('/api/history')) return route.fulfill({ json: { records } })
    if (path.endsWith(`${still}/thumbnail`)) return route.fulfill({
      path: join(import.meta.dirname, '../fixtures/media-overlay/visible-2s.png'), contentType: 'image/png',
    })
    if (path.endsWith(`${movie}/thumbnail`)) return route.fulfill({
      path: join(import.meta.dirname, '../fixtures/media-overlay/with_metadata.png'), contentType: 'image/png',
    })
    return route.fulfill({ status: 404 })
  })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const owner = app.addBackend('/thumbnail-owner', 'Thumbnail owner', false, 'dinkster')!
    const tab = await app.createWorkflow()
    app.setTabTarget(tab.id, owner.id)
  })
  await chooseRunScope(page, 'all')
  await expectThumbnail(row('Image output'), 320)
  await expectThumbnail(row('Video output'), 1)
  if (proof) await page.screenshot({ path: join(proof, 'owning-backend-thumbnails-1440.png'), animations: 'disabled' })
})

test('Run again reopens the producing document and queues a FRESH submission', async ({ page }) => {
  const fixture = await installFixture(page)
  await bootAndOpenRuns(page)

  // Swept before it started and unstamped: the reason, but nothing to run again or open.
  const unstamped = entryFor(page, 'job-int-queued-2')
  await unstamped.click()
  await expect(unstamped.getByTestId('chosen-run').locator('.run-chosen-reason')).toHaveText('The engine stopped before this started.')
  await expect(unstamped.getByTestId('chosen-run-again')).toHaveCount(0)
  await expect(unstamped.getByTestId('chosen-run-open')).toHaveCount(0)

  const stamped = entryFor(page, INTERRUPTED_JOB_ID)
  await stamped.click()
  await expect(stamped.getByTestId('chosen-run').locator('.run-chosen-reason')).toHaveText('The engine stopped while this was running.')
  // An interrupted run kept no outputs: once its record has loaded, only the reason shows, never a load failure.
  await expect(stamped.getByText('Loading retained outputs...')).toHaveCount(0)
  await expect(stamped.getByText(/Could not load outputs/)).toHaveCount(0)
  await stamped.getByTestId('chosen-run-again').click()

  // Runs stays available while the producing document opens in the active tab.
  await expect(page.getByTestId('runs-panel')).toBeVisible()
  await expect(page.getByTestId('library-overlay')).not.toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest?.app.activeTab()?.store.doc
    return doc?.graphs['g0']?.nodes['sink']?.type
  })).toBe('test.ImageSink')

  // The queue went through the normal pipeline with a NEW job identity.
  await expect.poll(() => fixture.submitted()).toBeDefined()
  const submitted = fixture.submitted()!
  expect(typeof submitted['jobId']).toBe('string')
  expect(submitted['jobId']).not.toBe(INTERRUPTED_JOB_ID)
  const graph = submitted['graph'] as { nodes?: Record<string, unknown> } | undefined
  expect(graph?.nodes?.['sink']).toMatchObject({ nodeType: 'test.ImageSink' })
})
