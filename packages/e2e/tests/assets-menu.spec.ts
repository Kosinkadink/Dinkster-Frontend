import { mkdir } from 'node:fs/promises'
import { expect, test } from '../visual.js'

const PROOF = '/tmp/audit-assets-m1-proof'
const digest = (character: string): string => `blake3:${character.repeat(64)}`
const ZETA_DIGEST = `blake3:${'0123456789abcdef'.repeat(4)}`
const AMBER_DIGEST = digest('b')

test('every folder remains reachable after leaving Models with cached listings', async ({ page }) => {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'assets', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol)).toBe('dinkster')
  await page.evaluate(() => {
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    const mounts = [{ id: 'output', mode: 'readwrite', state: 'ready' },
      { id: 'checkpoint', mode: 'read', state: 'ready', kind: 'model/checkpoint' }]
    Object.assign(connection, {
      listMounts: async () => mounts,
      fetchMountSettings: async () => ({ mounts, outputMount: 'output', mountChangesAllowed: false }),
      fetchModelSettings: async () => ({ locations: [{ id: 'models', path: '/test-models', mode: 'read',
        visibility: 'always-on', enabled: true, active: true, mounts: ['checkpoint'] }],
        settings: { version: 1, downloadLocation: null, locations: [] }, revision: '1',
        project: 'default', changesAllowed: false, restartRequired: false, pendingRemovals: [] }),
      listMountEntries: async (mount: string | undefined, request?: { mountIds?: readonly string[] }) =>
        mount === 'checkpoint' || request?.mountIds?.includes('checkpoint') ? { entries: [{
          name: 'base.safetensors', virtualPath: 'mounts/checkpoint/base.safetensors', size: 7,
          digest: `blake3:${'1'.repeat(64)}`, mediaType: 'application/octet-stream', kind: 'model/checkpoint',
        }] } : { entries: [], folders: Array.from({ length: 240 }, (_, index) => `Folder ${String(index).padStart(3, '0')}`) },
    })
  })
  await page.getByTestId('assets-toggle').click()
  const panel = page.getByTestId('assets-overlay')
  await panel.getByRole('radio', { name: 'Text', exact: true }).click()
  await expect(panel.getByRole('list', { name: 'Folders' })).toBeVisible()
  await panel.getByRole('radio', { name: 'Models', exact: true }).click()
  await expect(panel.getByText('base.safetensors', { exact: true })).toBeVisible()
  await panel.getByRole('radio', { name: 'Text', exact: true }).click()
  const folders = panel.getByRole('list', { name: 'Folders' })
  await expect(folders).toBeVisible()
  await folders.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(folders.getByRole('button', { name: 'Folder 239', exact: true })).toBeVisible()
})

test('recorded local assets keep exact identity and provenance without reading missing bytes', async ({ page }, testInfo) => {
  const held = { digest: digest('1'), name: 'uploaded.png', size: 17, mediaType: 'image/png', virtualPath: 'mounts/imports/uploaded.png' }
  const missing = { ...held, digest: digest('2'), name: 'missing.png' }
  let offline = false
  const writes: string[] = []
  const missingReads: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/api/assets')) writes.push(request.url())
    if (decodeURIComponent(request.url()).includes(`/api/assets/${missing.digest}`)) missingReads.push(request.url())
  })
  await page.route('/supervisor/status', (route) => void route.fulfill({ status: 502 }))
  await page.route('/api/nodes*', (route) => void route.fulfill({ json: { schemaVersion: 1, epoch: 1,
    dinkster: { version: 'local-assets-test', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('**/api/mounts', (route) => void route.fulfill({ status: 503, body: 'Mount discovery offline' }))
  await page.route('**/api/assets/catalog?*', (route) => {
    if (offline) return void route.fulfill({ status: 503 })
    const query = new URL(route.request().url()).searchParams
    expect(query.get('scope')).toBe('local')
    expect(query.get('project')).toBe('default')
    return void route.fulfill({ json: { assets: [held, missing].filter((asset) =>
      asset.name.includes(query.get('q') ?? '')).map((asset) => ({ asset, aliases: ['original.png', asset.name], observations: [{
        id: asset.digest, asset, originalName: 'original.png', kind: 'media/image', project: 'default', created: 1793250000,
        origin: { kind: 'produced', job: 'job-example', node: 'save-image' },
      }] })) } })
  })
  await page.route('**/api/assets/availability?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    expect(query.has('project')).toBe(false)
    return void route.fulfill({ json: { assets: query.getAll('digest').map((value) => ({
      digest: value, status: value === held.digest ? 'available' : 'missing',
    })) } })
  })
  await page.route(`**/api/assets/${encodeURIComponent(held.digest)}`, (route) => void route.fulfill({
    contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'),
  }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol)).toBe('dinkster')
  await page.getByTestId('assets-toggle').click()
  const panel = page.getByTestId('assets-overlay')
  await expect(panel.getByRole('option', { name: /uploaded\.png/ })).toBeVisible()
  await panel.getByTestId('asset-source-health').locator('summary').click()
  await expect(panel.getByTestId('asset-source-health')).toContainText('GET /api/mounts failed: 503')
  await expect(panel.getByTestId('assets-retry')).toBeVisible()
  const missingRow = panel.getByRole('option', { name: /missing\.png/ })
  await expect(missingRow).toContainText('missing')
  await panel.getByRole('option', { name: /uploaded\.png/ }).click()
  await panel.getByTestId('asset-rail-details').locator('summary').click()
  await expect(panel.getByTestId('asset-selection-summary')).toContainText('job-example')
  await page.screenshot({ path: testInfo.outputPath('local-assets-normal.png'), fullPage: true })
  const provenance = panel.getByTestId('asset-selection-summary').getByText('job-example', { exact: true })
  await provenance.scrollIntoViewIfNeeded()
  await expect(provenance).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('local-assets-provenance.png'), fullPage: true })
  await missingRow.click()
  await panel.getByTestId('asset-rail-details').locator('summary').click()
  await expect(panel.getByTestId('asset-selection-summary').locator('img')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.__dinksterTest!.app.dock.setOpen('right', false))
  await expect(missingRow).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('local-assets-missing-narrow.png'), fullPage: true })
  offline = true
  await panel.getByTestId('collection-search').fill('missing')
  await expect(panel.locator('[data-collection-state="error"]')).toContainText('503')
  await page.screenshot({ path: testInfo.outputPath('local-assets-offline-narrow.png'), fullPage: true })
  expect(writes).toEqual([])
  expect(missingReads).toEqual([])
})

const mounted = {
  alpha: [
    { virtualPath: 'models/zeta.safetensors', name: 'zeta.safetensors', digest: ZETA_DIGEST, size: 20, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
    { virtualPath: 'images/amber.png', name: 'amber.png', digest: AMBER_DIGEST, size: 10, mediaType: 'image/png', kind: 'media/image' },
  ],
  beta: [
    { virtualPath: 'images/blue.png', name: 'blue.png', digest: digest('c'), size: 12, mediaType: 'image/png', kind: 'media/image' },
  ],
} as const

test('global Assets browse surface is aggregated, honest, persistent, and read-only', async ({ page }) => {
  await mkdir(PROOF, { recursive: true })
  await page.route('/supervisor/status', (route) => void route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => void route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => void route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'assets-menu-e2e', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('**/api/mounts', (route) => void route.fulfill({ json: { mounts: [
    { id: 'alpha', mode: 'read', state: 'ready' },
    { id: 'beta', mode: 'read', state: 'ready' },
    { id: 'offline', mode: 'read', state: 'offline' },
  ] } }))
  await page.route('**/api/mounts/*/entries?*', (route) => {
    const url = new URL(route.request().url())
    const mount = decodeURIComponent(url.pathname.split('/')[3]!) as keyof typeof mounted
    const query = (url.searchParams.get('q') ?? '').toLowerCase()
    const entries = (mounted[mount] ?? []).filter((entry) => entry.name.toLowerCase().includes(query))
    return void route.fulfill({ json: { entries } })
  })
  await page.route('**/api/assets/*/metadata', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    await route.fulfill({ json: { tensorCount: 2, dtypes: { F16: 2 } } })
  })
  await page.route('**/api/assets/*', (route) => void route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAgUlEQVR42u3YsRUAEBBEwWtCrFf1qUcgoQNibgLhBSb6b2P2sk6vtnF8r98HAAAAAAAAkBjg9w/e7gEAAAAAAIDMAEoQAAAAAAAAsAcoQQAAAAAAAMAeoAQBAAAAAAAAe4ASBAAAAAAAAOwBShAAAAAAAACwByhBAAAAAAAA4DuADXYIgobovTz/AAAAAElFTkSuQmCC', 'base64'),
  }))

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol ?? 'pending')).toBe('dinkster')
  const initialRevision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await expect(page.getByTestId('assets-toggle')).toBeVisible()
  await page.getByTestId('assets-toggle').click()
  const assetsPanel = page.getByTestId('assets-overlay')
  await expect(assetsPanel).toBeVisible()
  await page.screenshot({ path: `${PROOF}/01-assets-dock-open.png`, fullPage: true })

  const sourceSelect = assetsPanel.getByTestId('asset-source-select')
  await expect(sourceSelect).toHaveAttribute('data-selected-id', 'all-assets')
  const titles = await page.locator('[data-testid="collection-entry"] .collection-title').allTextContents()
  expect(titles.slice(0, 3)).toEqual(['amber.png', 'blue.png', 'zeta.safetensors'])
  await page.screenshot({ path: `${PROOF}/02-all-assets-interleaved.png`, fullPage: true })

  await sourceSelect.click()
  await page.getByRole('listbox', { name: 'Asset source' }).getByRole('option', { name: 'Other / Alpha', exact: true }).click()
  await expect(page.getByRole('option', { name: /amber\.png/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /blue\.png/ })).toHaveCount(0)
  await page.screenshot({ path: `${PROOF}/03-single-mount.png`, fullPage: true })

  await sourceSelect.click()
  await page.getByRole('listbox', { name: 'Asset source' }).getByRole('option', { name: 'All assets', exact: true }).click()
  await assetsPanel.getByTestId('collection-search').fill('blue')
  await expect(page.getByRole('option', { name: /blue\.png/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /amber\.png/ })).toHaveCount(0)
  await page.screenshot({ path: `${PROOF}/04-search-narrowed.png`, fullPage: true })

  await assetsPanel.getByTestId('collection-search').fill('')
  await assetsPanel.getByTestId('collection-mode').click()
  await expect(assetsPanel.getByTestId('collection-items')).toHaveAttribute('data-mode', 'grid')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(initialRevision)
  await page.reload()
  await expect(page.getByTestId('assets-toggle')).toBeVisible()
  if (!await assetsPanel.isVisible()) await page.getByTestId('assets-toggle').click()
  await expect(assetsPanel).toBeVisible()
  await expect(assetsPanel.getByTestId('collection-items')).toHaveAttribute('data-mode', 'grid')
  await expect(assetsPanel.getByTestId('asset-selection-empty')).toContainText('Click an asset')
  const reloadRevision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await page.screenshot({ path: `${PROOF}/05-grid-persists-reload.png`, fullPage: true })

  await page.getByRole('option', { name: /zeta\.safetensors/ }).click()
  const selection = assetsPanel.getByTestId('asset-selection-summary')
  await expect(selection.getByRole('heading', { name: 'zeta.safetensors' })).toBeVisible()
  await expect(selection.getByTestId('asset-rail-details')).not.toHaveAttribute('open', '')
  await selection.getByTestId('asset-rail-details').locator('summary').focus()
  await page.mouse.move(1000, 700)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${PROOF}/06-selection-panel.png`, fullPage: true })
  await selection.getByTestId('asset-rail-details').locator('summary').click()
  await expect(selection).toContainText(`${ZETA_DIGEST.slice(0, 12)}...${ZETA_DIGEST.slice(-8)}`)
  await expect(selection.locator('.asset-digest code')).toHaveAttribute('title', ZETA_DIGEST)
  await expect(selection.getByRole('button', { name: 'Copy digest' })).toBeVisible()
  await page.mouse.move(1000, 700)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${PROOF}/06a-digest-details.png`, fullPage: true })
  await selection.getByRole('button', { name: 'Inspect model metadata' }).click()
  await page.getByRole('option', { name: /amber\.png/ }).click()
  await expect(selection.getByRole('heading', { name: 'amber.png' })).toBeVisible()
  await expect(selection.getByRole('img', { name: 'Preview of amber.png' })).toBeVisible()
  await expect(selection.getByTestId('asset-preview-caption')).toHaveText('64 x 64')
  await page.waitForTimeout(400)
  await expect(selection.locator('pre')).toHaveCount(0)
  await selection.getByTestId('asset-rail-details').locator('summary').focus()
  await page.mouse.move(1000, 700)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${PROOF}/06b-image-selection.png`, fullPage: true })

  const health = page.getByTestId('asset-source-health')
  await health.locator('summary').click()
  const unavailable = health.locator('[data-source="mount:offline"]')
  await expect(unavailable).toHaveAttribute('data-state', 'offline')
  await expect(unavailable.locator('strong')).toHaveText('Offline')
  await expect(unavailable.locator(':scope > span')).toHaveText('offline')
  await expect(unavailable.locator('small')).toHaveText('Mount offline')
  await page.screenshot({ path: `${PROOF}/07-offline-reason.png`, fullPage: true })

  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(reloadRevision)
  await page.screenshot({ path: `${PROOF}/08-read-only-final.png`, fullPage: true })
})

test('mount scan progress stays visible while the scan is active', async ({ page }) => {
  const proof = '/tmp/dinkster-116-proof/mount-scan-progress.png'
  await mkdir('/tmp/dinkster-116-proof', { recursive: true })
  await page.route('/supervisor/status', (route) => void route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => void route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => void route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'mount-scan-progress-e2e', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('**/api/mounts', (route) => void route.fulfill({ json: { mounts: [{
    id: 'checkpoints',
    mode: 'read',
    state: 'scanning',
    entryCount: 37,
    scanProgress: {
      filesDone: 37,
      filesTotal: 120,
      bytesDone: 4_831_838_208,
      bytesTotal: 19_327_352_832,
      elapsedSeconds: 48.7,
    },
  }] } }))
  await page.route('**/api/mounts/checkpoints/entries?*', (route) => void route.fulfill({ json: { entries: [{
    virtualPath: 'models/indexed.ckpt',
    name: 'indexed.ckpt',
    digest: digest('d'),
    size: 2048,
    mediaType: 'application/octet-stream',
    kind: 'model/checkpoint',
  }] } }))

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol ?? 'pending')).toBe('dinkster')
  await page.getByTestId('assets-toggle').click()
  await expect(page.getByRole('option', { name: /indexed\.ckpt/ })).toBeVisible()
  const health = page.getByTestId('asset-source-health')
  await health.locator('summary').click()
  const scanning = health.locator('[data-source="mount:checkpoints"]')
  await expect(scanning).toHaveAttribute('data-state', 'scanning')
  await expect(scanning).toContainText('Indexed 37/120 files, 4.5 GiB/18 GiB, 48s elapsed')
  await page.screenshot({ path: proof, fullPage: true })
})
