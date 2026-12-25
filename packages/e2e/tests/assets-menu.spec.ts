import { mkdir } from 'node:fs/promises'
import { expect, test } from '../visual.js'
import { waitForWorkspaceReady } from './fixtures.js'

const digest = (character: string): string => `blake3:${character.repeat(64)}`
const ZETA_DIGEST = `blake3:${'0123456789abcdef'.repeat(4)}`
const AMBER_DIGEST = digest('b')

test('the current Assets location opens its menu across the whole control', async ({ page }, testInfo) => {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'assets', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol)).toBe('dinkster')
  await page.evaluate(() => {
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    const mounts = [{ id: 'output', mode: 'readwrite', state: 'ready' }, { id: 'input', mode: 'read', state: 'ready' }]
    Object.assign(connection, {
      listMounts: async () => mounts,
      fetchMountSettings: async () => ({ mounts, outputMount: 'output', mountChangesAllowed: false }),
      listMountEntries: async (_mount: string | undefined, request?: { path?: string }) => ({ entries: [],
        folders: ({ '': ['portraits'], portraits: ['a long intermediate folder'],
          'portraits/a long intermediate folder': ['a very long current folder name'] } as Record<string, string[]>)[request?.path ?? ''] ?? [],
      }),
    })
  })
  await page.getByTestId('assets-toggle').click()
  const panel = page.getByTestId('assets-overlay')
  const place = panel.locator('.asset-place')
  const trigger = place.getByRole('button', { name: 'Place', exact: true })
  const menu = page.getByRole('menu', { name: 'Place', exact: true })
  await trigger.click()
  await page.getByRole('menuitemradio', { name: 'All', exact: true }).click()
  await expect(place.locator('.dinkster-menu-popover')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('location-root.png') })
  await place.getByText('All', { exact: true }).click()
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await trigger.press('Space')
  await page.getByRole('menuitemradio', { name: 'Outputs', exact: true }).click()
  await expect(menu).toBeHidden()
  await place.locator('svg').first().click()
  await expect(menu).toBeVisible()
  await trigger.click()
  await expect(menu).toBeHidden()
  const gap = await trigger.evaluate((button) => {
    const icon = button.querySelector('svg')!.getBoundingClientRect()
    const label = button.querySelector('.asset-place-name')!.getBoundingClientRect()
    return { x: (icon.right + label.left) / 2, y: (icon.top + icon.bottom) / 2 }
  })
  await page.mouse.click(gap.x, gap.y)
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await trigger.press('Enter')
  await panel.getByTestId('collection-search').click()
  await expect(menu).toBeHidden()
  for (const name of ['portraits', 'a long intermediate folder', 'a very long current folder name']) {
    await panel.getByRole('button', { name, exact: true }).click()
  }
  await expect.poll(() => place.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await place.getByText('a very long current folder name', { exact: true }).click()
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(place.locator('.dinkster-menu-popover')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('location-nested.png') })
  await page.setViewportSize({ width: 900, height: 700 })
  await expect(place.getByTestId('asset-place-up')).toBeVisible()
  await place.getByText('a very long current folder name', { exact: true }).click()
  await expect(menu).toBeVisible()
  await expect(menu).toHaveCSS('opacity', '1')
  await page.screenshot({ path: testInfo.outputPath('location-narrow-menu.png') })
  await page.keyboard.press('Escape')
  await place.getByTestId('asset-place-up').click()
  await expect(panel.getByRole('button', { name: 'a very long current folder name', exact: true })).toBeVisible()
  await trigger.press('ArrowDown')
  await page.getByRole('menuitemradio', { name: 'Outputs', exact: true }).click()
  await expect(panel.getByRole('button', { name: 'portraits', exact: true })).toBeVisible()
  await expect(menu).toBeHidden()
})

test('asset tabs share layout while single-layout Models preserves it and cached folders remain reachable', async ({ page }) => {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'assets', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol)).toBe('dinkster')
  await page.evaluate(() => {
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    const mounts = [{ id: 'output', mode: 'readwrite', state: 'ready', kinds: ['data/latent'] },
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
  for (const name of ['All', 'All except models', 'Images', 'Video', 'Audio', '3D', 'Text', 'Latent']) {
    await panel.getByRole('radio', { name, exact: true }).click()
    await expect(panel.getByRole('radio', { name: 'Grid', exact: true })).toBeChecked()
  }
  await panel.getByRole('radio', { name: 'Text', exact: true }).click()
  await panel.getByRole('radio', { name: 'List', exact: true }).press('Space')
  for (const name of ['Images', 'All', 'Audio']) {
    await panel.getByRole('radio', { name, exact: true }).click()
    await expect(panel.getByRole('radio', { name: 'List', exact: true })).toBeChecked()
  }
  await panel.getByRole('radio', { name: 'Grid', exact: true }).press('Space')
  await expect(panel.getByRole('list', { name: 'Folders' })).toBeVisible()
  await panel.getByRole('radio', { name: 'Models', exact: true }).click()
  await expect(panel.getByText('base.safetensors', { exact: true })).toBeVisible()
  await panel.getByRole('radio', { name: 'Text', exact: true }).click()
  await expect(panel.getByRole('radio', { name: 'Grid', exact: true })).toBeChecked()
  const folders = panel.getByRole('list', { name: 'Folders' })
  await expect(folders).toBeVisible()
  await folders.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(folders.getByRole('button', { name: 'Folder 239', exact: true })).toBeVisible()
})

const mounted = {
  alpha: [
    { virtualPath: 'mounts/alpha/models/zeta.safetensors', name: 'zeta.safetensors', digest: ZETA_DIGEST, size: 20, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
    { virtualPath: 'mounts/alpha/images/amber.png', name: 'amber.png', digest: AMBER_DIGEST, size: 10, mediaType: 'image/png', kind: 'media/image' },
  ],
  beta: [
    { virtualPath: 'mounts/beta/images/blue.png', name: 'blue.png', digest: digest('c'), size: 12, mediaType: 'image/png', kind: 'media/image' },
  ],
}

test('global Assets browse surface is aggregated, persistent, and read-only', async ({ page }, testInfo) => {
  const PROOF = testInfo.outputPath('assets')
  await mkdir(PROOF, { recursive: true })
  await page.route('/supervisor/status', (route) => void route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => void route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => void route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'assets-menu-e2e', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('**/api/mounts', (route) => void route.fulfill({ json: { mountChangesAllowed: false, mounts: [
    { id: 'alpha', name: 'Alpha', mode: 'read', state: 'ready' },
    { id: 'beta', name: 'Beta', mode: 'read', state: 'ready' },
  ] } }))
  await page.route(/\/api\/mounts(?:\/[^/?]+)?\/entries\?/, (route) => {
    const url = new URL(route.request().url())
    const mount = url.pathname.split('/')[3]!
    const ids = mount === 'entries' ? url.searchParams.getAll('mount') : [decodeURIComponent(mount)]
    const query = (url.searchParams.get('q') ?? '').toLowerCase()
    const entries = ids.flatMap((id) => mounted[id as keyof typeof mounted] ?? [])
      .filter((entry) => entry.name.toLowerCase().includes(query))
      .filter((entry) => url.searchParams.get('excludeModels') !== 'true' || !entry.kind.startsWith('model/'))
      .filter((entry) => !url.searchParams.has('kind') || entry.kind === url.searchParams.get('kind'))
      .sort((a, b) => a.name.localeCompare(b.name))
    return void route.fulfill({ json: { entries } })
  })
  await page.route('**/api/assets/*/metadata', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    await route.fulfill({ json: { tensorCount: 2, dtypes: { F16: 2 } } })
  })
  let previewRequests = 0
  await page.route('**/api/assets/*', (route) => {
    if (decodeURIComponent(route.request().url()).includes(AMBER_DIGEST)) previewRequests++
    return void route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAgUlEQVR42u3YsRUAEBBEwWtCrFf1qUcgoQNibgLhBSb6b2P2sk6vtnF8r98HAAAAAAAAkBjg9w/e7gEAAAAAAIDMAEoQAAAAAAAAsAcoQQAAAAAAAMAeoAQBAAAAAAAAe4ASBAAAAAAAAOwBShAAAAAAAACwByhBAAAAAAAA4DuADXYIgobovTz/AAAAAElFTkSuQmCC', 'base64'),
    })
  })

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol ?? 'pending')).toBe('dinkster')
  const initialRevision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await expect(page.getByTestId('assets-toggle')).toBeVisible()
  await page.getByTestId('assets-toggle').click()
  const assetsPanel = page.getByTestId('assets-overlay')
  await expect(assetsPanel).toBeVisible()
  await page.screenshot({ path: `${PROOF}/01-assets-dock-open.png`, fullPage: true })

  const sourceSelect = assetsPanel.getByRole('button', { name: 'Place', exact: true })
  await assetsPanel.getByRole('button', { name: 'Sort files', exact: true }).click()
  await expect(page.getByRole('menu').getByText('Sort by', { exact: true })).toBeVisible()
  await expect(page.getByRole('menuitemradio', { name: 'Newest first' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Name', exact: true })).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('sidebar-sort.png') })
  await page.getByRole('menuitemradio', { name: 'Name', exact: true }).click()
  await page.keyboard.press('Escape')
  const titles = page.locator('[data-testid="collection-entry"] .asset-card-name')
  await expect(titles).toHaveText(['amber.png', 'blue.png', 'zeta.safetensors'])
  await page.screenshot({ path: `${PROOF}/02-all-assets-interleaved.png`, fullPage: true })
  await assetsPanel.getByRole('radio', { name: 'All except models', exact: true }).click()
  await expect(titles).toHaveText(['amber.png', 'blue.png'])
  await page.screenshot({ path: `${PROOF}/02a-all-except-models.png`, fullPage: true })
  await assetsPanel.getByTestId('collection-search').fill('zeta')
  await expect(assetsPanel.getByRole('option')).toHaveCount(0)
  await assetsPanel.getByRole('radio', { name: 'All', exact: true }).click()
  await expect(assetsPanel.getByRole('option', { name: /zeta\.safetensors/ })).toBeVisible()
  await assetsPanel.getByTestId('collection-search').fill('')

  await sourceSelect.click()
  const alphaPlace = page.getByRole('menuitemradio', { name: 'Alpha', exact: true })
  await expect(alphaPlace).not.toBeChecked()
  await expect(alphaPlace.locator(':scope > .dinkster-icon')).toBeVisible()
  await alphaPlace.click()
  await expect(page.getByRole('option', { name: /amber\.png/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /blue\.png/ })).toHaveCount(0)
  await page.screenshot({ path: `${PROOF}/03-single-mount.png`, fullPage: true })

  await sourceSelect.click()
  await expect(alphaPlace).toBeChecked()
  await expect(alphaPlace.locator('.dinkster-canvas-list-check')).toHaveCSS('color', 'rgb(50, 230, 197)')
  await page.getByRole('menuitemradio', { name: 'All', exact: true }).click()
  await assetsPanel.getByTestId('collection-search').fill('blue')
  await expect(page.getByRole('option', { name: /blue\.png/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /amber\.png/ })).toHaveCount(0)
  await page.screenshot({ path: `${PROOF}/04-search-narrowed.png`, fullPage: true })

  await assetsPanel.getByTestId('collection-search').fill('')
  await assetsPanel.getByRole('radio', { name: 'Images', exact: true }).click()
  await assetsPanel.getByRole('radio', { name: 'List', exact: true }).press('Space')
  await assetsPanel.getByRole('radio', { name: 'All', exact: true }).click()
  await expect(assetsPanel.getByTestId('collection-items')).toHaveAttribute('data-mode', 'list')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(initialRevision)
  await page.reload()
  await expect(page.getByTestId('assets-toggle')).toBeVisible()
  if (!await assetsPanel.isVisible()) await page.getByTestId('assets-toggle').click()
  await expect(assetsPanel).toBeVisible()
  await expect(assetsPanel.getByTestId('collection-items')).toHaveAttribute('data-mode', 'list')
  await expect(assetsPanel.getByTestId('asset-selection-summary')).toHaveCount(0)
  const reloadRevision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await page.screenshot({ path: `${PROOF}/05-list-persists-reload.png`, fullPage: true })

  await page.getByRole('option', { name: /zeta\.safetensors/ }).click()
  const selection = assetsPanel.getByTestId('asset-selection-summary')
  await expect(selection.getByRole('heading', { name: 'zeta.safetensors' })).toBeVisible()
  await expect(selection.getByTestId('asset-rail-details')).toHaveCount(0)
  await selection.getByRole('button', { name: 'Info', exact: true }).focus()
  await page.mouse.move(1000, 700)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${PROOF}/06-selection-panel.png`, fullPage: true })
  await selection.getByRole('button', { name: 'Info', exact: true }).click()
  await selection.getByRole('button', { name: /^blake3:/ }).click()
  const checksum = page.getByRole('dialog', { name: ZETA_DIGEST, exact: true })
  await expect(checksum).toContainText(ZETA_DIGEST)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await checksum.getByRole('button', { name: 'Copy', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ZETA_DIGEST)
  await page.mouse.move(1000, 700)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${PROOF}/06a-digest-details.png`, fullPage: true })
  await page.keyboard.press('Escape')
  await selection.getByRole('button', { name: 'Inspect model metadata' }).click()
  await page.getByRole('option', { name: /amber\.png/ }).click()
  await expect(selection.getByRole('heading', { name: 'amber.png' })).toBeVisible()
  await expect(selection.getByRole('img', { name: 'Preview of amber.png' })).toBeVisible()
  await expect(selection.getByTestId('asset-preview-caption')).toHaveText('64\u00d764')
  await page.waitForTimeout(400)
  await expect(selection.locator('pre')).toHaveCount(0)
  await selection.getByRole('button', { name: 'Info', exact: true }).focus()
  await page.mouse.move(1000, 700)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${PROOF}/06b-image-selection.png`, fullPage: true })
  const area = assetsPanel.locator('.asset-selection-area')
  await assetsPanel.getByTestId('asset-selection-resize').focus()
  await page.keyboard.press('ArrowUp')
  const selectedHeight = (await area.boundingBox())!.height
  const selectedImage = await selection.locator('img.asset-preview').elementHandle()
  const settledRequests = previewRequests
  expect(settledRequests).toBeGreaterThan(0)
  for (const view of ['Grid', 'List', 'Grid']) {
    await assetsPanel.getByRole('radio', { name: view, exact: true }).press('Space')
    const selectedRow = assetsPanel.getByRole('option', { name: /amber\.png/ })
    await expect(selectedRow).toHaveAttribute('aria-selected', 'true')
    expect(await selectedImage!.evaluate((image) => image.isConnected)).toBe(true)
    expect((await area.boundingBox())!.height).toBe(selectedHeight)
    expect(previewRequests).toBe(settledRequests)
    await expect(selection.locator('video, audio')).toHaveCount(0)
    if (view === 'List') {
      expect((await selectedRow.boundingBox())!.height).toBe((await assetsPanel.getByRole('option', { name: /blue\.png/ }).boundingBox())!.height)
    }
    await selection.getByRole('button', { name: 'Info', exact: true }).click()
    await expect(selection.getByRole('dialog')).toBeVisible()
    await expect(selection.getByRole('dialog')).toContainText('mounts/alpha/images/amber.png')
    await page.screenshot({ path: `${PROOF}/selected-${view.toLowerCase()}-dark.png` })
    await selection.getByRole('button', { name: 'Info', exact: true }).click()
  }

  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(reloadRevision)
  await page.screenshot({ path: `${PROOF}/08-read-only-final.png`, fullPage: true })
  await assetsPanel.getByRole('radio', { name: 'Audio', exact: true }).click()
  await assetsPanel.getByRole('radio', { name: 'Grid', exact: true }).press('Space')
  await page.reload()
  await waitForWorkspaceReady(page, 0)
  if (!await assetsPanel.isVisible()) await page.getByTestId('assets-toggle').click()
  await expect(assetsPanel.getByRole('radio', { name: 'Grid', exact: true })).toBeChecked()
  await assetsPanel.getByRole('radio', { name: 'All', exact: true }).click()
  await assetsPanel.getByRole('option', { name: /amber\.png/ }).click()
  expect((await area.boundingBox())!.height).toBe(selectedHeight)
})
