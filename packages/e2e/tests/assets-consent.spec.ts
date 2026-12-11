import { mkdirSync } from 'node:fs'
import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'
import { evidencePath, evidenceGroupDir } from './evidence-output.js'

const digest = (character: string) => `blake3:${character.repeat(64)}`

async function prepare(page: Page): Promise<void> {
  await page.route('**/supervisor/status', (route) => route.fulfill({ status: 404, body: 'isolated editor' }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'model-download-e2e', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('**/api/assets', (route) => route.fulfill({ status: 404, body: 'source document storage unavailable in isolated proof' }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => {
    const backend = window.__dinksterTest?.app.backends.get()[0]
    return backend?.registry.get() !== undefined && backend.connection.status.get() === 'connected' &&
      backend.schemaState.get().status === 'ready'
  })).toBe(true)
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'DownloadOutput', displayName: 'Download output', category: 'test', source: 'v3', isOutputNode: true, body: [],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'model-download-e2e', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { output: { id: 'output', type: 'DownloadOutput', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { output: { position: { x: 100, y: 100 } } } } } },
    } as never, 'Missing models')
  })
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab?.id === 'model-download-e2e' && 'status' in tab.store
  })
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
}

async function submitSelection(page: Page): Promise<void> {
  await page.getByTestId('queue-button').focus()
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    void app.queueSelection(app.activeTab()!, ['output'])
  })
}

test('raw missing assets stay in Problems without a dialog or acquisition retry', async ({ page }) => {
  await prepare(page)
  let requests = 0
  await page.route('**/api/jobs', async (route) => {
    requests++
    await route.fulfill({ status: 409, json: { error: 'assets-missing', assets: [
      { digest: digest('c'), name: 'source.png', status: 'missing', sources: ['https://example.com/source.png'], fetchable: true },
    ] } })
  })
  await submitSelection(page)
  await page.getByRole('tab', { name: /^Problems/ }).click()
  await expect(page.getByTestId('problems-panel')).toContainText('Some files this run needs are missing.')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(requests).toBe(1)
  if (process.env['DINKSTER_CAPTURE_ISSUE_998'] === '1') {
    mkdirSync(evidenceGroupDir('issue-2415'), { recursive: true })
    await page.screenshot({ path: evidencePath('issue-2415', 'missing-media.png'), animations: 'disabled' })
  }
})

test('model review separates download, retry and a single captured-body Run', async ({ page }) => {
  await prepare(page)
  const bodies: Record<string, unknown>[] = []
  let starts = 0
  let job: Record<string, unknown> | undefined
  const selection = {
    name: 'requested-vae.safetensors', kind: 'model/vae', project: 'default', provider: 'huggingface',
    source: 'https://huggingface.co/example/vae/resolve/main/weights.safetensors', repo: 'example/vae',
    revision: 'd'.repeat(40), file: 'weights.safetensors', sha256: 'b'.repeat(64), size: 8192,
    license: 'apache-2.0', destination: '/models/vae/requested-vae.safetensors', mount: 'models',
  }
  await page.route('**/api/jobs', async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ status: bodies.length === 1 ? 409 : 200, json: bodies.length === 1
      ? { error: 'assets-missing', assets: [{ name: selection.name, kind: selection.kind, status: 'missing' }] }
      : { ok: true } })
  })
  await page.route('**/api/models/downloads**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const project = (route.request().postDataJSON() as Record<string, unknown> | null)?.['project']
    if (typeof project === 'string') selection.project = project
    if (route.request().method() === 'DELETE') {
      job = { ...job, status: 'cancelled' }
      await route.fulfill({ json: job })
    } else if (path.endsWith('/start')) {
      starts++
      expect(route.request().postDataJSON()).toEqual({ planId: 'reviewed-plan', consent: true })
      job = { ...selection, jobId: 'owned-job', status: 'downloading', received: 3072 }
      await route.fulfill({ json: job })
    } else if (path.endsWith('/plan')) await route.fulfill({ json: job?.['status'] === 'completed'
      ? { ...selection, status: 'local' } : { ...selection, planId: 'reviewed-plan', status: 'consent-required' } })
    else if (path.endsWith('/owned-job')) await route.fulfill({ status: job ? 200 : 404, json: job ?? {} })
    else await route.fulfill({ json: { instance: 'test-instance', jobs: job ? [job] : [] } })
  })
  await submitSelection(page)
  const dialog = page.getByRole('dialog', { name: 'Download models', exact: true })
  const row = dialog.locator('.dinkster-model-download-row')
  await expect(dialog.getByRole('button', { name: 'Download 1 model', exact: true })).toBeEnabled()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(page.getByTestId('asset-consent-dialog')).toHaveCount(0)
  await row.getByRole('button', { name: `Source details for ${selection.name}`, exact: true }).click()
  await expect(dialog).not.toContainText(selection.revision)
  await expect(dialog).not.toContainText(selection.sha256)
  await expect(dialog).toContainText(selection.destination)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await dialog.getByRole('button', { name: 'Copy revision and checksum', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`Revision: ${selection.revision}\nSHA-256: ${selection.sha256}`)
  expect(starts).toBe(0)
  const captureModel = async (name: string) => {
    if (process.env['DINKSTER_CAPTURE_ISSUE_998'] === '1') {
      mkdirSync(evidenceGroupDir('issue-998'), { recursive: true })
      await page.screenshot({ path: evidencePath('issue-998', name + '.png'), animations: 'disabled' })
    }
  }
  await captureModel('review')
  await dialog.getByRole('button', { name: 'Download 1 model', exact: true }).click()
  await expect(row.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0.375')
  expect(bodies).toHaveLength(1)
  await captureModel('progress')
  await row.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(row).toHaveAttribute('data-state', 'failed')
  await expect(row).toContainText('The download stopped.')
  await captureModel('cancelled')
  expect(starts).toBe(1)
  await row.getByRole('button', { name: 'Try again', exact: true }).click()
  await dialog.getByRole('button', { name: 'Download 1 model', exact: true }).click()
  await expect.poll(() => starts).toBe(2)
  job = undefined
  await expect(row).toContainText('The engine no longer has this download.')
  await captureModel('interrupted')
  expect(starts).toBe(2)
  await row.getByRole('button', { name: 'Try again', exact: true }).click()
  await dialog.getByRole('button', { name: 'Download 1 model', exact: true }).click()
  await expect(row.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0.375')
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(dialog).not.toBeVisible()
  expect(starts).toBe(3)
  // Requeue to reopen discovers the same owned job rather than starting another.
  bodies.length = 0
  await submitSelection(page)
  await expect(row.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0.375')
  job = { ...selection, jobId: 'owned-job', status: 'completed', received: 8192, path: '/models/unconventional/existing.safetensors',
    reused: true, renamed: true, asset: { digest: digest('a'), name: 'existing.safetensors', size: 8192,
      mediaType: 'application/octet-stream', virtualPath: 'models/unconventional/existing.safetensors' } }
  await expect(dialog).toContainText('an identical file was already here')
  await expect(dialog.getByRole('button', { name: 'Run', exact: true })).toBeEnabled()
  await captureModel('completed')
  await page.setViewportSize({ width: 480, height: 800 })
  await captureModel('completed-narrow')
  expect(starts).toBe(3)
  expect(bodies).toHaveLength(1)
  await dialog.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(bodies).toHaveLength(2)
  const { acquireAssets, ...captured } = bodies[1]!
  expect(acquireAssets).toEqual([])
  expect(captured).toEqual(bodies[0])
})
