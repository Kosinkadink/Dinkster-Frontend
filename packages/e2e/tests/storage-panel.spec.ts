import type { Page } from '@playwright/test'
import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

declare global {
  interface Window {
    storageReads?: number
  }
}

// The scanning folders below keep the panel re-reading its places. An open
// menu must still be open after the next read.
const nextStorageRead = async (page: Page) => {
  const seen = await page.evaluate(() => window.storageReads ?? 0)
  await expect.poll(() => page.evaluate(() => window.storageReads ?? 0)).toBeGreaterThan(seen)
}

test('Storage keeps plain folder problems and logs the detail until retry succeeds', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const backend = window.__dinksterTest!.app.backends.get().find((row) => row.protocol === 'dinkster')!
    if (backend.protocol !== 'dinkster') throw new Error('Native backend missing')
    let mounts = [
      { id: 'archive', path: '/offline/archive', mode: 'read' as const, state: 'failed', error: 'asset library root is not a directory: /offline/archive' },
      { id: 'restricted', path: '/restricted', mode: 'read' as const, state: 'failed', error: 'Permission denied: /restricted' },
      { id: 'models-lora', path: '/models/loras', mode: 'read' as const, state: 'failed', source: 'shared-models', kind: 'model/lora', error: 'model root unavailable' },
    ]
    const location = { id: 'models', path: '/models', mode: 'read' as const, visibility: 'default-on' as const }
    backend.connection.fetchMountSettings = async () => ({ mounts, mountChangesAllowed: true })
    backend.connection.fetchMountLocations = async () => ({ mounts })
    backend.connection.fetchModelSettings = async () => ({ settings: { version: 1, locations: [location], downloadLocation: null }, locations: [{ ...location, enabled: true, active: true, mounts: ['models-lora'] }], revision: 'failed-fixture', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
    backend.connection.api.mounts.retry = async (id) => { mounts = mounts.map((row) => row.id === id ? { ...row, state: 'ready', error: '' } : row) }
  })
  await page.getByTestId('storage-sidebar-toggle').click()
  const panel = page.getByTestId('storage-panel')
  const archive = panel.locator('[data-mount-id="archive"]')
  const restricted = panel.locator('[data-mount-id="restricted"]')
  const model = panel.locator('[data-model-location="models"]')
  await expect(model).toContainText('This folder cannot be reached')
  await expect(archive).toContainText('This is not a folder.')
  await expect(restricted).toContainText('Dinkster is not allowed to read this folder.')
  expect(await page.evaluate(() => window.__dinksterTest!.app.logs.get().filter((entry) => entry.source === 'Storage').map((entry) => entry.message))).toEqual([
    'asset library root is not a directory: /offline/archive', 'Permission denied: /restricted', 'model root unavailable',
  ])
  await panel.screenshot({ path: testInfo.outputPath('storage-unavailable-dark.png') })
  await archive.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(archive).not.toContainText('This is not a folder.')
  await expect(archive.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  await expect(restricted).toContainText('Dinkster is not allowed to read this folder.')
  await expect(model).toContainText('This folder cannot be reached')
  await panel.screenshot({ path: testInfo.outputPath('storage-retried-dark.png') })
  await model.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(model).not.toContainText('This folder cannot be reached')
  await expect(model).toBeVisible()
  await expect(restricted).toContainText('Dinkster is not allowed to read this folder.')
  await panel.screenshot({ path: testInfo.outputPath('storage-model-retried-dark.png') })
})

test('Storage shows engine file and byte reading progress on model folders and mounts', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find((row) => row.protocol === 'dinkster')!
    if (backend.protocol !== 'dinkster') throw new Error('Native backend missing')
    const mounts = [
      { id: 'models-checkpoint', path: '/home/kosin/ComfyUI/models/checkpoints', mode: 'read' as const, state: 'scanning', source: 'shared-models', kind: 'model/checkpoint', entryCount: 212, scanProgress: { filesDone: 136, filesTotal: 212, bytesDone: 61 * 1024 ** 3, bytesTotal: 96 * 1024 ** 3, elapsedSeconds: 4 } },
      ...[
        { kind: 'lora', entryCount: 38 }, { kind: 'controlnet', entryCount: 9 },
        { kind: 'text-encoder', entryCount: 6 }, { kind: 'vae', entryCount: 4 },
        { kind: 'upscaler', entryCount: 3 }, { kind: 'future', entryCount: 1 },
      ].map(({ kind, entryCount }) => ({ id: `models-${kind}`, path: `/home/kosin/ComfyUI/models/${kind}`, mode: 'read' as const, state: 'ready', source: 'shared-models', kind: `model/${kind}`, entryCount })),
      { id: 'input', path: '/home/kosin/Dinkster/Portraits/input', mode: 'readwrite' as const, state: 'scanning', scanProgress: { filesDone: 7, filesTotal: 10, bytesDone: 8 * 1024 ** 2, bytesTotal: 32 * 1024 ** 2, elapsedSeconds: 2 } },
      { id: 'renders', path: '/home/kosin/Dinkster/Portraits/renders', mode: 'readwrite' as const, state: 'ready', entryCount: 24 },
    ]
    const location = { id: 'ComfyUI', path: '/home/kosin/ComfyUI/models', mode: 'read' as const, visibility: 'default-on' as const }
    const unused = { id: 'shared', path: '/network/projects/shared-models', mode: 'read' as const, visibility: 'opt-in' as const }
    backend.connection.fetchMountSettings = async () => {
      window.storageReads = (window.storageReads ?? 0) + 1
      return { mounts, outputMount: 'renders', mountChangesAllowed: true }
    }
    // A mount on the unused model folder's own folder, whose reading advances on every read.
    let pairedReads = 0
    const paired = () => {
      pairedReads += 1
      return { id: 'shared-folder', path: unused.path, mode: 'read' as const, state: 'scanning',
        scanProgress: { filesDone: pairedReads, filesTotal: 50, bytesDone: pairedReads * 1024 ** 2, bytesTotal: 50 * 1024 ** 2, elapsedSeconds: pairedReads } }
    }
    backend.connection.fetchMountLocations = async () => ({ mounts: [...mounts, paired(), { id: 'archive', path: '/home/kosin/comfy-vibe-station/lanes/retained-projects/source-footage/from-last-month/archive', mode: 'read', state: 'ready', entryCount: 37, folderSize: { status: 'available', files: 37, bytes: 4096, folder: 'archive' } }], importMount: 'input' })
    backend.connection.fetchModelSettings = async () => ({ settings: { version: 1, locations: [location, unused], downloadLocation: null },
      locations: [{ ...location, enabled: true, active: true, mounts: mounts.filter((row) => row.source === 'shared-models').map((row) => row.id) }, { ...unused, enabled: false, active: true, mounts: [] }], revision: 'reading-fixture', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
  })
  await page.getByTestId('storage-sidebar-toggle').click()
  const panel = page.getByTestId('storage-panel')
  await expect(panel.locator('.storage-places-heading')).toHaveText(/^3 places/)
  await expect(panel.getByRole('button', { name: 'Default save folder', exact: true })).toHaveCount(0)
  await expect(panel).toContainText('Added files are copied here')
  await expect(panel).toContainText('Reading, 136 of 212')
  await expect(panel).toContainText('Reading, 7 of 10')
  await expect(panel.getByRole('progressbar', { name: 'Reading, 7 of 10' })).toHaveAttribute('aria-valuenow', '0.25')
  await expect(panel).toContainText('8 of 32 MB read')
  await expect(panel).toContainText('61 of 96 GB read')
  await panel.screenshot({ path: testInfo.outputPath('storage-reading-dark.png') })
  const unused = panel.locator('details').filter({ has: page.locator('summary', { hasText: 'not used by this project' }) })
  await expect(unused).not.toHaveAttribute('open')
  await expect(unused.locator('summary')).toContainText('2 more')
  await unused.locator('summary').click()
  await expect(unused.locator('[data-model-location="shared"]')).toBeVisible()
  await expect(unused.locator('[data-mount-id="archive"]')).toContainText('37 files')
  const archivePath = unused.locator('[data-mount-id="archive"] code')
  await expect(archivePath.locator(':scope > span').last()).toHaveText(/^\/home(?:\/[^/]+)*\/\.\.\.\/(?:[^/]+\/)*archive$/)
  const pathDisclosure = unused.locator('[data-mount-id="archive"] button[aria-haspopup="dialog"]')
  await pathDisclosure.click()
  const fullPath = '/home/kosin/comfy-vibe-station/lanes/retained-projects/source-footage/from-last-month/archive'
  const pathDialog = page.getByRole('dialog', { name: fullPath, exact: true })
  await expect(pathDialog.locator('code')).toHaveText(fullPath)
  await expect(pathDialog.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pathDialog).not.toBeVisible()
  await expect(pathDisclosure).toBeFocused()
  await panel.screenshot({ path: testInfo.outputPath('storage-unused-open-dark.png') })
  // The row's reading moves on in place under its open menu.
  const shared = unused.locator('[data-model-location="shared"]')
  const sharedRead = async () => Number((await shared.textContent())?.match(/Reading, (\d+) of 50/)?.[1] ?? 0)
  await shared.getByRole('button', { name: 'Actions for shared', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Edit model folder', exact: true })).toBeVisible()
  const sharedBefore = await sharedRead()
  await expect.poll(sharedRead).toBeGreaterThan(sharedBefore)
  await expect(page.getByRole('menuitem', { name: 'Edit model folder', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await unused.locator('summary').click()
  const model = panel.locator('[data-model-location="ComfyUI"]')
  const toggle = model.locator('button[aria-expanded]').first()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(model.getByRole('definition')).toHaveText(['212', '38', '9', '6', '4', '3', '1'])
  await expect(model.getByRole('term')).toHaveText(['Checkpoints', 'LoRAs', 'ControlNet', 'Text encoders', 'VAEs', 'Upscalers', 'Other'])
  await expect(model.getByRole('progressbar')).toBeVisible()
  await panel.screenshot({ path: testInfo.outputPath('storage-model-open-dark.png') })
  await model.getByRole('button', { name: 'Actions for ComfyUI', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Edit model folder', exact: true })).toBeVisible()
  await nextStorageRead(page)
  await expect(page.getByRole('menuitem', { name: 'Edit model folder', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('storage-model-menu-dark.png') })
  await page.keyboard.press('Escape')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByTestId('dock-zone-right').getByTestId('dock-zone-close').click()
  await expect(model.getByRole('definition')).toHaveText(['212', '38', '9', '6', '4', '3', '1'])
  await expect(panel.locator('[data-mount-id="input"]')).toBeVisible()
  await panel.screenshot({ path: testInfo.outputPath('storage-model-open-390-dark.png') })
  await page.setViewportSize({ width: 1280, height: 900 })
  await toggle.click()
  await expect(model.getByRole('progressbar')).toBeVisible()
  const renders = panel.locator('[data-mount-id="renders"]')
  await renders.getByRole('button', { name: 'Actions for renders' }).click()
  await expect(page.getByRole('menuitem', { name: 'Move up', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('storage-mount-menu-dark.png') })
  await expect(page.getByRole('menuitem', { name: 'Refresh', exact: true })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Stop using', exact: true }).click()
  const stop = renders.getByRole('button', { name: 'Stop using', exact: true })
  await expect(stop).toBeDisabled()
  const replacement = renders.getByRole('combobox', { name: 'New saves go to' })
  await expect(replacement).toBeVisible()
  await expect(replacement).toHaveText('Choose a mount')
  await panel.screenshot({ path: testInfo.outputPath('storage-stop-using-dark.png') })
  await replacement.click()
  await expect(page.getByRole('option', { name: 'Choose a mount', exact: true })).toBeDisabled()
  await nextStorageRead(page)
  await page.getByRole('option', { name: 'Inputs', exact: true }).click()
  await expect(stop).toBeEnabled()
  await page.route('**/api/mounts/projects/*', async (route) => {
    expect(route.request().method()).toBe('PUT')
    expect(route.request().postDataJSON()).toMatchObject({ outputMount: 'input' })
    await route.fulfill({ status: 503, json: { error: 'mount-settings-unavailable', message: 'Unable to write config at /private/project' } })
  })
  await stop.click()
  await expect(renders.getByRole('alert')).toHaveText('Could not stop using "renders". The engine reported an error.')
  await expect(replacement).toHaveText('Inputs')
  await panel.screenshot({ path: testInfo.outputPath('storage-stop-refused-dark.png') })
  await renders.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(renders).toContainText('New saves go here')
  await panel.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add a mount', exact: true }).click()
  await expect(panel.getByRole('heading', { name: 'Add a mount', exact: true })).toBeVisible()
  await expect(page.getByTestId('dock-panel').locator('[data-panel-title]')).toHaveText('Storage')
  const folder = panel.getByRole('textbox', { name: 'Folder', exact: true })
  const name = panel.getByRole('textbox', { name: 'Name', exact: true })
  const saving = panel.getByRole('switch', { name: 'Allow saving to this folder' })
  await folder.fill('/archive/source-footage')
  await name.fill('footage')
  await expect(saving).toBeChecked()
  await panel.screenshot({ path: testInfo.outputPath('storage-add-mount-dark.png') })
  await page.route('**/api/mounts', async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    expect(route.request().postDataJSON()).toMatchObject({ id: 'footage', path: '/archive/source-footage', mode: 'readwrite' })
    await route.fulfill({ status: 400, json: { error: 'mount-directory-missing', message: 'Not a directory: /archive/source-footage.' } })
  })
  await panel.getByRole('button', { name: 'Add mount', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('This is not a folder.')
  await expect(folder).toHaveValue('/archive/source-footage')
  await expect(name).toHaveValue('footage')
  await expect(saving).toBeChecked()
  await panel.screenshot({ path: testInfo.outputPath('storage-mount-refusal-dark.png') })
  await saving.focus()
  await page.keyboard.press('Space')
  await expect(saving).not.toBeChecked()
  await panel.screenshot({ path: testInfo.outputPath('storage-mount-read-only-dark.png') })
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(panel.locator('.storage-places-heading')).toBeVisible()
  await panel.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add a model folder', exact: true }).click()
  await expect(panel.getByRole('heading', { name: 'Add a model folder', exact: true })).toBeVisible()
  await page.route('**/api/models/inspect', (route) => route.fulfill({ json: { path: '/mnt/big/models', knownKinds: ['model/checkpoint', 'model/lora'],
    children: { status: 'available', entries: [{ name: 'checkpoints', kinds: ['model/checkpoint'], state: 'available' }, { name: 'loras', kinds: ['model/lora'], state: 'available' }] } } }))
  const modelFolder = panel.getByRole('textbox', { name: 'Folder', exact: true })
  await modelFolder.fill('/mnt/big/models')
  await expect(panel).toContainText('Found inside: checkpoints, loras')
  await expect(panel.getByRole('combobox', { name: 'Used by' })).toHaveText('Every project')
  const download = panel.getByRole('switch', { name: 'Download new models into this folder' })
  await expect(download).not.toBeChecked()
  await panel.screenshot({ path: testInfo.outputPath('storage-add-model-dark.png') })
  await download.check()
  await panel.screenshot({ path: testInfo.outputPath('storage-add-model-download-dark.png') })
  await page.route('**/api/models/settings?*', async (route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return }
    expect(route.request().postDataJSON()).toMatchObject({ settings: { downloadLocation: 'models', locations: [expect.anything(), expect.anything(), { id: 'models', path: '/mnt/big/models', mode: 'readwrite', visibility: 'always-on' }] } })
    await route.fulfill({ status: 400, json: { error: 'invalid-request', message: 'Folder is unavailable' } })
  })
  await panel.getByRole('button', { name: 'Add folder', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('This folder cannot be reached')
  await expect(modelFolder).toHaveValue('/mnt/big/models')
  await expect(download).toBeChecked()
  await panel.screenshot({ path: testInfo.outputPath('storage-model-refusal-dark.png') })
  await page.keyboard.press('Escape')
  await expect(panel.locator('.storage-places-heading')).toBeVisible()
  await page.evaluate(async () => {
    const backend = window.__dinksterTest!.app.backends.get().find((row) => row.protocol === 'dinkster')!
    const settings = await backend.connection.fetchMountSettings()
    backend.connection.fetchMountSettings = async () => ({ ...settings, mounts: settings.mounts.map(({ scanProgress: _progress, ...mount }) => ({ ...mount, state: 'ready' })) })
  })
  await page.route('**/api/mounts/*/entries?*', async (route) => {
    const input = new URL(route.request().url()).pathname.includes('/input/')
    await route.fulfill({ json: { entries: input ? [{ virtualPath: 'input-note.txt', name: 'input-note.txt', digest: `blake3:${'a'.repeat(64)}`, size: 7, mediaType: 'text/plain' }] : [] } })
  })
  await panel.locator('[data-mount-id="input"] button:not([aria-haspopup])').click()
  const assets = page.getByTestId('assets-overlay')
  await expect(assets).toBeVisible()
  const source = assets.locator('.asset-place [data-open]')
  await expect(source).toHaveText('Inputs')
  await expect(assets.getByTestId('collection-entry')).toContainText('input-note.txt')
  await assets.screenshot({ path: testInfo.outputPath('storage-opens-input-assets-dark.png') })
  await assets.getByRole('button', { name: 'Place', exact: true }).click()
  await page.getByRole('menuitem', { name: 'renders', exact: true }).click()
  await expect(source).toHaveText('renders')
  await expect(assets.getByTestId('collection-entry')).toHaveCount(0)
  await page.getByTestId('storage-sidebar-toggle').click()
  await expect(panel).toBeVisible()
  await panel.locator('[data-mount-id="input"] button:not([aria-haspopup])').click()
  await expect(source).toHaveText('Inputs')
  await expect(assets.getByTestId('collection-entry')).toContainText('input-note.txt')
  const targetBefore = await page.evaluate(() => [...window.__dinksterTest!.app.tabTargets.get()])
  await page.evaluate(() => {
    const backend = window.__dinksterTest!.app.addBackend('http://studio.test:8188', 'Studio', false, 'dinkster', false)!
    backend.connection.fetchMountSettings = async () => ({ mounts: [], mountChangesAllowed: true })
    backend.connection.fetchMountLocations = async () => ({ mounts: [] })
    backend.connection.fetchModelSettings = async () => ({ settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'empty-fixture', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
    ;(backend.connection.status as unknown as { set(value: string): void }).set('connected')
    return backend.id
  })
  await page.getByTestId('storage-sidebar-toggle').click()
  const backendPicker = panel.getByRole('combobox', { name: 'Machine folders' })
  await expect(backendPicker).toBeVisible()
  await panel.screenshot({ path: testInfo.outputPath('storage-multiple-backends-dark.png') })
  await backendPicker.click()
  await page.screenshot({ path: testInfo.outputPath('storage-backend-picker-open-dark.png') })
  await page.getByRole('option', { name: 'Studio', exact: true }).click()
  await expect(panel).toContainText('No folders used by this project.')
  await expect(panel.locator('.storage-places-heading')).toHaveText('Add')
  expect(await page.evaluate(() => [...window.__dinksterTest!.app.tabTargets.get()])).toEqual(targetBefore)
  await panel.screenshot({ path: testInfo.outputPath('storage-empty-backend-dark.png') })
})
