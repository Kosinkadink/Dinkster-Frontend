import type { Page } from '@playwright/test'
import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'
import english from '../../app/src/locales/en.json' with { type: 'json' }
import chinese from '../../app/src/locales/zh.json' with { type: 'json' }

declare global {
  interface Window {
    storageReads?: number
  }
}

// A folder change refreshes the reading without closing its open menu.
const nextStorageRead = async (page: Page) => {
  const seen = await page.evaluate(() => window.storageReads ?? 0)
  await page.evaluate(() => {
    const backend = window.__dinksterTest!.app.backends.get().find((row) => row.protocol === 'dinkster')!
    if (backend.protocol !== 'dinkster') throw new Error('Native backend missing')
    backend.connection.ingest({ type: 'mounts_changed' })
  })
  await expect.poll(() => page.evaluate(() => window.storageReads ?? 0)).toBeGreaterThan(seen)
}

for (const locale of ['en', 'zh'] as const) test(`Storage uses folder codes, never diagnostic prose, and clears retries (${locale})`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1800 })
  const text = locale === 'en' ? english : chinese
  const notFolder = locale === 'en' ? 'This is not a folder.' : '\u8fd9\u4e0d\u662f\u6587\u4ef6\u5939\u3002'
  const denied = locale === 'en' ? 'Dinkster is not allowed to read this folder.' : 'Dinkster \u65e0\u6743\u8bfb\u53d6\u6b64\u6587\u4ef6\u5939\u3002'
  const unreachable = locale === 'en' ? 'This folder cannot be reached' : '\u65e0\u6cd5\u8bbf\u95ee\u6b64\u6587\u4ef6\u5939'
  await page.addInitScript((locale) => {
    localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'dinkster.locale': locale } }))
  }, locale)
  await page.route('/api/**', (route) => route.fulfill({ status: 503 }))
  await mockProjectPacks(page)
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.route('/supervisor/folders/places', (route) => route.fulfill({ json: { places: [] } }))
  await page.route('/memory/**', (route) => route.fulfill({ status: 503 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'e2e', schemaWire: 2 }, packs: {}, nodes: {},
  } }))
  let mounts = [
    { id: 'archive', mode: 'read', state: 'failed', error: 'EACCES private diagnostic', errorCode: 'not-a-folder' },
    { id: 'restricted', mode: 'read', state: 'failed', error: 'ENOTDIR private diagnostic', errorCode: 'permission-denied' },
    { id: 'unknown', mode: 'read', state: 'failed', error: 'EACCES ENOTDIR private diagnostic', errorCode: 'future-code' },
    { id: 'redacted', mode: 'read', state: 'failed', error: 'Permission denied private diagnostic' },
    { id: 'missing', mode: 'read', state: 'failed', error: 'EACCES private diagnostic', errorCode: 'folder-missing' },
    { id: 'model-grant', mode: 'read', state: 'failed', source: 'shared-models', error: 'ENOTDIR private diagnostic', errorCode: 'permission-denied' },
    { id: 'disk', mode: 'readwrite', state: 'ready', saveError: 'EACCES private diagnostic', saveErrorCode: 'read-only-volume' },
    { id: 'write', mode: 'readwrite', state: 'ready', saveError: 'EROFS private diagnostic', saveErrorCode: 'permission-denied' },
    { id: 'unknown-write', mode: 'readwrite', state: 'ready', saveError: 'EROFS private diagnostic', saveErrorCode: 'future-code' },
    { id: 'access', mode: 'read', state: 'ready' },
  ]
  let rootFailed = true
  let grantCode: string | undefined = 'not-a-folder'
  const location = { id: 'models', path: '/models', mode: 'read', visibility: 'default-on' }
  await page.route('**/api/mounts?*', (route) => route.fulfill({ json: { mounts, revision: 'one', mountChangesAllowed: true } }))
  await page.route('**/api/mounts', (route) => route.request().method() === 'GET'
    ? route.fulfill({ json: { mounts, revision: 'one', mountChangesAllowed: true } })
    : route.fulfill({ status: 400, json: { error: 'mount-directory-missing', ...(grantCode === undefined ? {} : { folderErrorCode: grantCode }), message: 'EACCES ENOTDIR private grant diagnostic' } }))
  await page.route('**/api/mounts/locations*', (route) => route.fulfill({ json: { mounts: mounts.map((mount) => ({ ...mount, path: `/${mount.id}` })) } }))
  await page.route('**/api/mounts/removal', (route) => route.fulfill({ json: { folders: [], revision: 1 } }))
  await page.route('**/api/models/settings*', (route) => route.request().method() === 'GET'
    ? route.fulfill({ json: { settings: { version: 1, locations: [location], downloadLocation: null },
      locations: [{ ...location, enabled: true, active: true, mounts: ['model-grant'], ...(rootFailed ? { readError: 'ENOTDIR private root diagnostic', readErrorCode: 'permission-denied' } : {}) }],
      revision: 'one', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] } })
    : route.fulfill({ status: 400, json: { error: 'invalid-request', folderErrorCode: 'permission-denied', message: 'ENOTDIR private model diagnostic' } }))
  await page.route('**/api/models/inspect*', (route) => route.fulfill({ json: { path: '/new-models', knownKinds: ['model/checkpoint'],
    children: { status: 'available', entries: [{ name: 'checkpoints', kinds: ['model/checkpoint'], state: 'available' }] } } }))
  await page.route('**/api/mounts/*/retry', (route) => {
    const id = route.request().url().split('/').at(-2)!
    mounts = mounts.map((row) => row.id === id ? { id: row.id, mode: row.mode, state: 'ready' } : row)
    if (id === 'model-grant') rootFailed = false
    return route.fulfill({ json: { ok: true } })
  })
  let accessRefused = true
  await page.route('**/api/mounts/access/access?*', (route) => {
    if (accessRefused) return route.fulfill({ status: 400, json: { error: 'mount-not-writable', folderErrorCode: 'read-only-volume', message: 'EACCES private access diagnostic' } })
    mounts = mounts.map((row) => row.id === 'access' ? { ...row, mode: 'readwrite' } : row)
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page, 0)
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
  await page.getByTestId('storage-sidebar-toggle').click()
  const panel = page.getByTestId('storage-panel')
  const row = (id: string) => panel.locator(`[data-mount-id="${id}"]`)
  await expect(row('archive')).toContainText(notFolder)
  await expect(row('restricted')).toContainText(denied)
  await expect(row('missing')).toContainText(text['product.folderMissing'])
  for (const id of ['unknown', 'redacted']) await expect(row(id)).toContainText(unreachable)
  await expect(row('disk')).toContainText(text['storagePanel.readOnlyDisk'])
  await expect(row('write')).toContainText(text['storagePanel.writeDenied'])
  await expect(row('unknown-write')).toContainText(text['storagePanel.writeFailed'])
  const model = panel.locator('[data-model-location="models"]')
  await expect(model).toContainText(denied)
  await expect(panel).not.toContainText('private diagnostic')
  expect(await page.evaluate(() => window.__dinksterTest!.app.logs.get().filter((entry) => entry.source === 'Storage').map((entry) => entry.message)))
    .toEqual(expect.arrayContaining(['EACCES private diagnostic', 'ENOTDIR private diagnostic', 'EROFS private diagnostic']))
  await panel.screenshot({ path: testInfo.outputPath(`folder-codes-${locale}.png`) })
  await page.setViewportSize({ width: 1440, height: 900 })
  await row('archive').getByRole('button', { name: text['common.retry'], exact: true }).click()
  await expect(row('archive')).not.toContainText(notFolder)
  await row('disk').getByRole('button', { name: text['common.retry'], exact: true }).click()
  await expect(row('disk')).not.toContainText(text['storagePanel.readOnlyDisk'])
  await model.getByRole('button', { name: text['common.retry'], exact: true }).click()
  await expect(model).not.toContainText(denied)
  await expect(row('restricted')).toContainText(denied)
  await row('access').getByRole('button', { name: text['storagePanel.actions'].replace('{folder}', 'access'), exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: text['storagePanel.readOnly'], exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText(text['storagePanel.readOnlyDisk'])
  await panel.getByRole('alert').scrollIntoViewIfNeeded()
  await panel.screenshot({ path: testInfo.outputPath(`folder-access-${locale}.png`) })
  accessRefused = false
  await row('access').getByRole('button', { name: text['storagePanel.actions'].replace('{folder}', 'access'), exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: text['storagePanel.readOnly'], exact: true }).click()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await panel.getByRole('button', { name: text['storagePanel.add'], exact: true }).click()
  await page.getByRole('menuitem', { name: text['storagePanel.addMount'], exact: true }).click()
  await panel.getByRole('textbox', { name: text['storagePanel.mountFolder'], exact: true }).fill('/new-folder')
  await panel.getByRole('button', { name: text['storagePanel.addMountAction'], exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText(notFolder)
  await panel.screenshot({ path: testInfo.outputPath(`folder-grant-${locale}.png`) })
  for (const code of ['future-code', undefined]) {
    grantCode = code
    await panel.getByRole('button', { name: text['storagePanel.addMountAction'], exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText(unreachable)
  }
  await panel.getByRole('button', { name: text['projectFolders.cancel'], exact: true }).click()
  await panel.getByRole('button', { name: text['storagePanel.add'], exact: true }).click()
  await page.getByRole('menuitem', { name: text['storagePanel.addModelFolder'], exact: true }).click()
  await panel.getByRole('textbox', { name: text['storagePanel.mountFolder'], exact: true }).fill('/new-models')
  await expect(panel).toContainText(text['storagePanel.foundInside'].replace('{names}', 'checkpoints'))
  await panel.getByRole('button', { name: text['storagePanel.addFolder'], exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText(denied)
  await panel.screenshot({ path: testInfo.outputPath(`folder-model-${locale}.png`) })
})

test('Storage keeps an unfinished removal choice through same-mount scan progress', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  let progress = 1
  const mounts = () => ['renders', 'input'].map((id) => ({ id, path: `/studio/${id}`, mode: 'readwrite', state: 'scanning',
    ...(id === 'renders' && progress >= 3 ? { name: 'Current renders' } : {}),
    scanProgress: { filesDone: progress, filesTotal: 50, bytesDone: progress, bytesTotal: 50, elapsedSeconds: progress } }))
  await page.route('/api/**', (route) => route.fulfill({ status: 404 }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 503 }))
  await page.route('/memory/**', (route) => route.fulfill({ status: 503 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  await page.route('/api/principals', (route) => route.fulfill({ json: [{ principalId: 'local', kind: 'person', categories: {}, self: true }] }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'e2e', schemaWire: 2 }, packs: {}, nodes: {} } }))
  await page.route('/api/environment', (route) => route.fulfill({ json: { environment: null } }))
  await page.route('/api/mounts?*', (route) => route.fulfill({ json: { mounts: mounts(), outputMount: 'renders', mountChangesAllowed: true } }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mounts: mounts(), outputMount: 'renders', mountChangesAllowed: true } }))
  await page.route('/api/mounts/locations*', (route) => route.fulfill({ json: { mounts: mounts() } }))
  await page.route('/api/mounts/removal', (route) => route.fulfill({ json: { folders: [], revision: 1 } }))
  await page.route('/api/models/settings*', (route) => route.fulfill({ json: { settings: { version: 1, locations: [], downloadLocation: null },
    locations: [], revision: 'one', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] } }))
  await page.goto('/')
  await waitForWorkspaceReady(page, 0)
  await page.getByTestId('storage-sidebar-toggle').click()
  const panel = page.getByTestId('storage-panel')
  const renders = panel.locator('[data-mount-id="renders"]')
  const input = panel.locator('[data-mount-id="input"]')
  await expect(input).toContainText('Reading, 1 of 50')
  await renders.getByRole('button', { name: 'Actions for renders', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Stop using', exact: true }).click()
  const replacement = renders.getByRole('combobox', { name: 'New saves go to' })
  await replacement.click()
  const option = page.getByRole('option', { name: 'Inputs', exact: true })
  await expect(option).toBeVisible()
  const refresh = async () => {
    progress++
    await page.evaluate(() => {
      window.__dinksterTest!.app.backends.get()[0]!.connection.ingest({ type: 'mounts_changed' })
    })
    await expect(input).toContainText(`Reading, ${progress} of 50`)
  }
  await refresh()
  await page.screenshot({ path: testInfo.outputPath('same-mount-refresh-open.png') })
  await expect(option).toBeVisible()
  await option.click()
  await refresh()
  await expect(renders).toContainText('Stop using "Current renders"?')
  await expect(replacement).toHaveText('Inputs')
  await expect(renders.getByRole('button', { name: 'Stop using', exact: true })).toBeEnabled()
  await page.route('/api/mounts/projects/*', (route) => route.fulfill({ status: 503, json: { error: 'mount-settings-unavailable' } }))
  await renders.getByRole('button', { name: 'Stop using', exact: true }).click()
  await expect(renders.getByRole('alert')).toContainText('Could not stop using')
  await replacement.click()
  await refresh()
  await expect(option).toBeVisible()
  await expect(replacement).toHaveText('Inputs')
  await expect(renders.getByRole('alert')).toContainText('Could not stop using')
  await page.keyboard.press('Escape')
  await panel.screenshot({ path: testInfo.outputPath('same-mount-refresh-selected.png') })
  await renders.getByRole('button', { name: 'Cancel', exact: true }).click()
  await renders.getByRole('button', { name: 'Actions for Current renders', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Stop using', exact: true }).click()
  await expect(replacement).toHaveText('Choose a mount')
  await expect(renders.getByRole('button', { name: 'Stop using', exact: true })).toBeDisabled()
})

test('Storage keeps plain folder problems and logs the detail until retry succeeds', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const backend = window.__dinksterTest!.app.backends.get().find((row) => row.protocol === 'dinkster')!
    if (backend.protocol !== 'dinkster') throw new Error('Native backend missing')
    let mounts = [
      { id: 'archive', path: '/offline/archive', mode: 'read' as const, state: 'failed', error: 'asset library root is not a directory: /offline/archive', errorCode: 'not-a-folder' },
      { id: 'restricted', path: '/restricted', mode: 'read' as const, state: 'failed', error: 'Permission denied: /restricted', errorCode: 'permission-denied' },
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
  await page.route('/supervisor/folders/places', route => route.fulfill({ json: { places: [] } }))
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
  await nextStorageRead(page)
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
    await route.fulfill({ status: 400, json: { error: 'mount-directory-missing', message: 'Not a directory: /archive/source-footage.', folderErrorCode: 'not-a-folder' } })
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
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find(row => row.protocol === 'dinkster')!
    app.modelDownloads.storageOpenRequest.set({ id: backend.id, hiddenModels: true })
  })
  const addModel = panel.getByRole('button', { name: 'Add a model folder', exact: true })
  await addModel.click()
  const back = panel.getByRole('button', { name: 'Back to Model management' })
  await expect(back).toBeFocused()
  await back.click()
  await expect(addModel).toBeFocused()
  await panel.getByRole('button', { name: 'Back to Storage' }).click()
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
  await page.getByRole('menuitemradio', { name: 'renders', exact: true }).click()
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
