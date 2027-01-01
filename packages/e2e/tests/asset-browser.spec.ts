import { expect, openFileDetails, selectProductOption, nativeTest as test, waitForWorkspaceReady, type Page, type Request } from './fixtures.js'
import { mkdir } from 'node:fs/promises'

interface AssetValue {
  digest: string
  name: string
  size: number
  mediaType: string
  virtualPath: string
}

const MOCK = 'http://asset-browser.test'
const IMAGE_DIGEST = `blake3:${'1'.repeat(64)}`
const SECOND_DIGEST = `blake3:${'2'.repeat(64)}`
const MODEL_DIGEST = `blake3:${'3'.repeat(64)}`
const OTHER_DIGEST = `blake3:${'4'.repeat(64)}`
const BROKEN_DIGEST = `blake3:${'5'.repeat(64)}`
const CORRUPT_DIGEST = `blake3:${'6'.repeat(64)}`
const WIDE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAYAAADl5PURAAAB60lEQVR42u3UMQEAIAzEwCphRh3CmBGGg1bI33AGMqTWeQ2QqEQADBDAAAEMEMAAAQwQwAABDBDAAAEMEMAAAQwQwAABDBDAAAEMEMAAAQwQwAABDBDAAAEMEMAAAQwQwAABDBDAAAEMEMAAAQMUAjBAAAMEMEAAAwQwQAADBDBAAAMEMEAAAwQwQAADBDBAAAMEMEAAAwQwQAADBDBAAAMEMEAAAwQwQAADBDBAAAMEMEAAAwQMEMAAAQwQwAABDBDAAAEMEMAAAQwQwAABDBDAAAEMEMAAAQwQwAABDBDAAAEMEMAAAQwQwAABDBDAAAEMEMAAAQwQwAABAxQBMEAAAwQIGeC/uwESGSBggAAGCGCAAAYIYIAABghggAAGCGCAAAYIYIAABghggAAGCGCAAAYIYIAABghggAAGCGCAAAYIYIAABghggAAGCGCAAAYIGKAIgAECGCCAAQIYIIABAhgggAECGCCAAQIYIIABAhgggAECGCCAAQIYIIABAhgggAECGCCAAQIYIIABAhgggAECGCCAAQIYIGCAAAYIYIAABghggAAGCGCAAAYIYIAABghggAAGCGCAAAYIYIAABghggAAGCGCAAAYIYIAABghggAAGCGCAAAYIYIAABghggIABAhggQIgBRMCg70K8+3IAAAAASUVORK5CYII=', 'base64')
const PORTRAIT_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAPAAAAFACAYAAACC6PFTAAACwklEQVR42u3TQQ0AIAwAsSlBBMKQgxKUYGgTsdeSPmrgkou7XwIzhQhgYMDAgIHBwICBAQMDBgYDAwYGDAwGBgwMGBgwMBgYMDBgYMDAYGDAwICBwcCAgQEDAwYGAwMGBgwMGBgMDBgYMDAYGDAwYGDAwGBgwMCAgcHAIoCBAQMDBgYDAwYGDAwYGAwMGBgwMBgYMDBgYMDAYGDAwICBAQODgQEDAwYGAwMGBgwMGBgMDBgYMDBgYDAwYGDAwGBgwMCAgQEDg4EBAwMGBgMDBgYMDBgYDAwYGDAwYGAwMGBgwMBgYMDAgIEBA4OBAQMDBgYMDAYGDAwYGAwMGBgwMGBgMDBgYMDAgIHBwICBAQODgQEDAwYGDAwGBgwMGBgMDBgYMDBgYDAwYGDAwICBwcCAgQEDg4EBAwMGBgwMBgYMDBgYMDAYGDAwYGAwMGBgwMCAgcHAgIEBA4OBRQADAwYGDAwGBgwMGBgwMBgYMDDQHHj9k8BMBgYDAwYGDAwGBgwMGBgwMBgYMDBgYDAwYGDAwICBwcCAgQEDAwYGAwMGBgwMBgYMDBgYMDAYGDAwYGDAwGBgwMCAgcHAgIEBAwMGBgMDBgYMDAYWAQwMGBgwMBgYMDBgYMDAYGDAwICBwcCAgQEDAwYGAwMGBgwMGBgMDBgYMDAYGDAwYGDAwGBgwMCAgQEDg4EBAwMGBgMDBgYMDBgYDAwYGDAwGFgIMDBgYMDAYGDAwICBAQODgQEDAwYGAwMGBgwMGBgMDBgYMDBgYDAwYGDAwGBgwMCAgQEDg4EBAwMGBgwMBgYMDBgYDAwYGDAwYGAwMGBgwMBgYMDAgIEBA4OBAQMDBgYMDAYGDAwYGAwMGBgwMGBgMDBgYMDAgIHBwICBAQODgQEDAwYGDAwGBgwMGBgMLAIYGDAwYGAwMGBgwMCAgcHAgIGBpgIasbqLXIbSyAAAAABJRU5ErkJggg==', 'base64')
const PROOF_DIR = `${process.env['TMPDIR'] ?? '/tmp'}/assets-node-preview-proof`
const value = (page: Page): Promise<AssetValue | null> => page.evaluate(() =>
  window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.asset!.values.image as AssetValue | null)

const entries = [
  { virtualPath: 'photos/sunset.png', name: 'sunset.png', digest: IMAGE_DIGEST, size: 2048, mediaType: 'image/png', kind: 'media/image' },
  { virtualPath: 'photos/style.safetensors', name: 'style.safetensors', digest: MODEL_DIGEST, size: 4096, mediaType: 'application/x-safetensors', kind: 'model/lora' },
  { virtualPath: 'photos/readme.txt', name: 'readme.txt', digest: OTHER_DIGEST, size: 12, mediaType: 'text/plain', kind: 'document/text' },
  { virtualPath: 'photos/moon.png', name: 'moon.png', digest: SECOND_DIGEST, size: 3072, mediaType: 'image/png', kind: 'media/image' },
  { virtualPath: 'photos/trips/coast.png', name: 'coast.png', digest: SECOND_DIGEST, size: 1024, mediaType: 'image/png', kind: 'media/image' },
  { virtualPath: 'photos/broken.png', name: 'broken.png', digest: BROKEN_DIGEST, size: 12, mediaType: 'image/png', kind: 'media/image' },
  { virtualPath: 'photos/corrupt.png', name: 'corrupt.png', digest: CORRUPT_DIGEST, size: 12, mediaType: 'image/png', kind: 'media/image' },
]

const assetRef = (entry: typeof entries[number]): AssetValue => ({
  digest: entry.digest,
  name: entry.name,
  size: entry.size,
  mediaType: entry.mediaType,
  virtualPath: entry.virtualPath,
})

async function captureProof(page: Page, name: string): Promise<void> {
  await mkdir(PROOF_DIR, { recursive: true })
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }]) {
    await page.setViewportSize(viewport)
    await page.screenshot({ path: `${PROOF_DIR}/${name}-${viewport.width}x${viewport.height}.png` })
  }
}

async function installMockBackend(page: Page, requests: Request[]): Promise<void> {
  await page.route('**/api/nodes*', (route) => void route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { uploadLimits: null, version: 'test', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('**/api/mounts**', async (route) => {
    const request = route.request()
    requests.push(request)
    const url = new URL(request.url())
    if (url.pathname === '/api/mounts') {
      // 'read' is the server's word (dinkster_assets MOUNT_MODES). This mock
      // once said 'readonly', which let the frontend ship a decoder that
      // silently hid every real read mount - the fixture must speak the
      // server vocabulary, never the frontend's guess.
      await route.fulfill({ json: { mountChangesAllowed: false, mounts: [
        { id: 'input', mode: 'read', state: 'ready' },
        { id: 'shared', mode: 'readwrite', state: 'ready' },
        { id: 'indexing', mode: 'read', state: 'scanning' },
        { id: 'queued', mode: 'read', state: 'pending' },
        { id: 'failed', mode: 'read', state: 'failed' },
      ] } })
      return
    }
    if (url.pathname.match(/^\/api\/mounts\/[^/]+\/entries$/)) {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      const path = url.searchParams.get('path') ?? ''
      const recursive = url.searchParams.get('recursive') !== 'false'
      const prefix = path === '' ? '' : `${path}/`
      const matching = entries.filter((entry) => {
        if (!entry.virtualPath.toLowerCase().includes(q) || !entry.virtualPath.startsWith(prefix)) return false
        return recursive || !entry.virtualPath.slice(prefix.length).includes('/')
      })
      const cursor = url.searchParams.get('cursor')
      const hasCursor = url.searchParams.has('cursor')
      const cursorKey = `page-2:${path}:${recursive}:${q}`
      if (hasCursor && cursor !== cursorKey) {
        await route.fulfill({ status: 400, body: 'cursor does not belong to query' })
        return
      }
      const pageEntries = hasCursor ? matching.slice(2) : matching.slice(0, 2)
      await route.fulfill({ json: {
        entries: pageEntries,
        ...(!recursive && !hasCursor ? { folders: path === '' ? ['photos'] : path === 'photos' ? ['trips'] : [] } : {}),
        ...(matching.length > 2 && !hasCursor ? { cursor: cursorKey } : {}),
      } })
      return
    }
    await route.fulfill({ status: 404 })
  })
  await page.route('**/api/assets/**', async (route) => {
    const request = route.request()
    requests.push(request)
    const url = new URL(request.url())
    if (url.pathname === '/api/assets/catalog') {
      await route.fulfill({ json: { assets: [] } })
    } else if (url.pathname.endsWith('/metadata')) {
      await route.fulfill({ json: { format: 'safetensors', tensorCount: 17, parameterCount: 123456, dtypes: { F16: 16, F32: 1 } } })
    } else if (url.pathname.endsWith(encodeURIComponent(BROKEN_DIGEST)) || url.pathname.endsWith(BROKEN_DIGEST)) {
      await route.fulfill({ status: 404 })
    } else if (url.pathname.endsWith(encodeURIComponent(CORRUPT_DIGEST)) || url.pathname.endsWith(CORRUPT_DIGEST)) {
      await route.fulfill({ contentType: 'image/png', body: Buffer.from('not a decodable image') })
    } else if (url.pathname.endsWith(encodeURIComponent(SECOND_DIGEST)) || url.pathname.endsWith(SECOND_DIGEST)) {
      await route.fulfill({ contentType: 'image/png', body: PORTRAIT_PNG })
    } else {
      await route.fulfill({ contentType: 'image/png', body: WIDE_PNG })
    }
  })
}

async function openAsset(page: Page, enterFolder = true, nodeId = 'asset'): Promise<void> {
  await ensureDockClosed(page)
  const point = await page.evaluate((id) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === id)!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'image')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x: rect.left + viewport.x + (node.x + node.layout.width / 2) * viewport.scale,
      y: rect.top + viewport.y + (node.y + row.y + row.height / 2) * viewport.scale,
    }
  }, nodeId)
  await page.mouse.click(point.x, point.y)
  const editor = page.getByTestId('asset-editor')
  const browse = page.getByRole('button', { name: 'Browse', exact: true })
  await expect(editor.or(browse)).toBeVisible()
  if (await browse.isVisible()) await browse.click()
  await expect(page.getByTestId('collection-panel')).toBeVisible()
  await page.getByTestId('asset-chooser-place').filter({ hasText: /^Inputs$/ }).click()
  await page.getByRole('button', { name: 'Sort and options', exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Include subfolders', exact: true }).click()
  if (enterFolder) {
    await page.getByRole('button', { name: 'photos', exact: true }).click()
    await expect(page.getByTestId('asset-chooser-folder').filter({ hasText: /^photos$/ })).toBeVisible()
  }
}

// Dock panels keep their own collection panels mounted (and a page reload
// restores them); close the dock so the asset editor's collection panel is
// the only one on the page.
async function ensureDockClosed(page: Page): Promise<void> {
  for (const name of ['Close Primary dock panels', 'Close Inspector panels']) {
    const closeDock = page.getByRole('button', { name, exact: true })
    if (await closeDock.isVisible()) await closeDock.click()
  }
  await expect(page.getByTestId('collection-panel')).toHaveCount(0)
}

async function closeAsset(page: Page): Promise<void> {
  await page.getByTestId('asset-editor').getByRole('button', { name: 'cancel' }).click()
  await expect(page.getByTestId('asset-editor')).not.toBeVisible()
}

test.beforeEach(async ({ page }) => {
  const requests: Request[] = []
  await page.routeWebSocket('**/api/events?*', () => {})
  await installMockBackend(page, requests)
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => localStorage.setItem('dinkster.assetBrowser.view.v1', 'list'))
  await page.getByTestId('status-connection').click()
  await page.getByRole('button', { name: 'Add machine', exact: true }).click()
  await page.getByTestId('backend-url-input').fill(MOCK)
  await page.getByTestId('backend-add').click()
  await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'AssetBrowserTest', displayName: 'Asset Browser', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
        widget: { widgetType: 'ASSET', options: { accept: ['image/png', 'application/x-safetensors'] }, default: null } }],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'asset-browser', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { asset: { id: 'asset', type: 'AssetBrowserTest', values: { image: null } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { asset: { position: { x: 100, y: 100 } } } } } },
    }, 'Asset Browser')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'AssetBrowserTest', displayName: 'Asset Browser', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
      widget: { widgetType: 'ASSET', options: { accept: ['image/png', 'application/x-safetensors'] }, default: null } }],
  }]))
  await ensureDockClosed(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'asset')?.layout.rows.some((item) => item.kind === 'widget' && item.inputId === 'image'))).toBe(true)
})

test('lists ready and scanning sources and filters incompatible MIME types', async ({ page }, testInfo) => {
  await openAsset(page)
  await expect(page.getByTestId('asset-chooser-place')).toHaveText(['All', 'Inputs', 'shared', 'indexing'])
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /style\.safetensors/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /readme\.txt/ })).toHaveCount(0)
  await page.getByTestId('asset-chooser-place').filter({ hasText: /^indexing$/ }).click()
  await page.getByRole('button', { name: 'Sort and options', exact: true }).click()
  await expect(page.getByRole('menu').getByText('Sort by', { exact: true })).toBeVisible()
  await expect(page.getByRole('menuitemradio', { name: 'Newest first' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Name', exact: true })).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('picker-sort.png') })
  await page.getByRole('menuitemcheckbox', { name: 'Include subfolders', exact: true }).click()
  await page.getByRole('button', { name: 'photos', exact: true }).click()
  await expect(page.getByTestId('asset-chooser-folder').filter({ hasText: /^photos$/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /readme\.txt/ })).toHaveCount(0)
})

test('server search resets query-bound paging and paging appends page two', async ({ page }) => {
  const entryRequests: string[] = []
  page.on('request', (request) => { if (new URL(request.url()).pathname.endsWith('/entries')) entryRequests.push(request.url()) })
  await openAsset(page)
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()
  await page.getByTestId('collection-items').dispatchEvent('scroll')
  await expect(page.getByRole('option', { name: /moon\.png/ })).toBeVisible()
  expect(entryRequests.some((url) => new URL(url).searchParams.get('cursor') === 'page-2:photos:false:')).toBe(true)

  await page.getByTestId('collection-search').fill('moon')
  await expect(page.getByRole('option', { name: /moon\.png/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toHaveCount(0)
  await expect.poll(() => entryRequests.some((url) => new URL(url).searchParams.get('q') === 'moon' && !new URL(url).searchParams.has('cursor'))).toBe(true)
  await page.getByTestId('collection-search').fill('')
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()
  await expect.poll(() => entryRequests.filter((url) => !new URL(url).searchParams.has('q') && !new URL(url).searchParams.has('cursor')).length).toBeGreaterThanOrEqual(2)
})

test('click and keyboard Enter stage the pick; Apply commits the complete AssetRef', async ({ page }, testInfo) => {
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/assets')) writes.push(request.url())
  })
  await openAsset(page)
  await page.getByRole('option', { name: /sunset\.png/ }).click()
  // Staging alone must not commit or close.
  await expect(page.getByTestId('asset-selection-summary')).toContainText('sunset.png')
  expect(await value(page)).toBeNull()
  await page.getByTestId('asset-apply').click()
  await expect(page.getByTestId('asset-editor')).not.toBeVisible()
  expect(await value(page)).toEqual({ digest: IMAGE_DIGEST, name: 'sunset.png', size: 2048, mediaType: 'image/png', virtualPath: 'photos/sunset.png' })

  await openAsset(page)
  const first = page.getByRole('option', { name: /sunset\.png/ })
  await first.focus()
  await first.press('ArrowDown')
  await expect(page.getByRole('option', { name: /style\.safetensors/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('asset-selection-summary')).toContainText('style.safetensors')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'view.setNodeSize', params: { graphId: 'g0', nodeId: 'asset', size: { width: 260, height: 220 } },
  }).ok)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('staged-pick-after-node-resize.png') })
  await page.getByTestId('asset-apply').click()
  await expect(page.getByTestId('asset-editor')).not.toBeVisible()
  const model = { digest: MODEL_DIGEST, name: 'style.safetensors', size: 4096, mediaType: 'application/x-safetensors', virtualPath: 'photos/style.safetensors' }
  expect(await value(page)).toEqual(model)
  await page.screenshot({ path: testInfo.outputPath('accepted-pick-after-node-resize.png') })

  await openAsset(page)
  await page.getByRole('option', { name: /sunset\.png/ }).click()
  await expect(page.getByTestId('asset-selection-summary')).toContainText('sunset.png')
  await closeAsset(page)
  expect(await value(page)).toEqual(model)
  expect(writes).toEqual([])

  await openAsset(page)
  await page.getByRole('option', { name: /sunset\.png/ }).click()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'asset', title: 'Changed node' },
  }).ok)).toBe(true)
  await page.getByTestId('asset-apply').click()
  await expect(page.getByTestId('asset-error')).toContainText('The edit was not accepted')
  expect(await value(page)).toEqual(model)
  await page.screenshot({ path: testInfo.outputPath('refused-pick-after-node-change.png') })
})

test('native picker references stage exact identity and never copy on errors or after cancellation', async ({ page }, testInfo) => {
  const mounted = { digest: SECOND_DIGEST, name: 'mounted.png', size: 9876, mediaType: 'image/png', virtualPath: 'mounts/input/nested/mounted.png' }
  await page.evaluate((mounted) => {
    const app = window.__dinksterTest!.app
    const backend = (app as unknown as { backendForTab(tab: unknown): { connection: {
      fetchMountSettings: () => Promise<unknown>; fetchMountLocations: () => Promise<unknown>
      fetchAssetLocations: () => Promise<readonly string[]>; uploadNamedAsset: (file: File) => Promise<unknown>
    } } }).backendForTab(app.activeTab()!)
    const mount = { id: 'input', path: '/studio/input', mode: 'readwrite', state: 'ready' }
    backend.connection.fetchMountSettings = async () => ({ mounts: [mount], mountChangesAllowed: false })
    backend.connection.fetchMountLocations = async () => ({ mounts: [mount], activeMounts: [mount] })
    backend.connection.fetchAssetLocations = async () => ['/studio/input/nested/mounted.png']
    const state = window as unknown as { nativePickerMode: string; pickerUploads: number; dinksterDesktop: unknown; completeNativePick?: () => void }
    state.nativePickerMode = 'resolved'
    state.pickerUploads = 0
    backend.connection.uploadNamedAsset = async (file) => {
      state.pickerUploads += 1
      return { digest: `blake3:${'7'.repeat(64)}`, name: file.name, size: file.size, mediaType: file.type, virtualPath: `imports/${file.name}` }
    }
    state.dinksterDesktop = {
      fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: false, resolvePath: true }),
      resolveDroppedFile: async (_url: string, file: File) => {
        if (!(file instanceof File) || file.name !== 'selected.png') throw new Error('Expected original selected File')
        if (state.nativePickerMode.startsWith('pending-')) return new Promise((resolve) => {
          const resolved = state.nativePickerMode === 'pending-resolved'
          state.completeNativePick = () => resolve(resolved ? { status: 'resolved', asset: { ...mounted, digest: `blake3:${'8'.repeat(64)}` } } : { status: 'refused', reason: 'not-resolvable' })
        })
        if (state.nativePickerMode === 'error') throw new Error('/private/native/path')
        if (state.nativePickerMode === 'malformed') return { status: 'refused', reason: 'unknown' }
        if (state.nativePickerMode === 'incompatible') return { status: 'resolved', asset: { ...mounted, mediaType: 'text/plain' } }
        if (state.nativePickerMode !== 'resolved') return { status: 'refused', reason: state.nativePickerMode }
        return { status: 'resolved', asset: mounted }
      },
    }
  }, mounted)
  await openAsset(page)
  const editor = page.getByTestId('asset-editor')
  const preferences = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('dinkster.uploadDestination.'))))
  const before = await preferences()
  await editor.locator('input[type=file]').setInputFiles({ name: 'selected.png', mimeType: 'text/html', buffer: Buffer.from('not image bytes') })
  await expect(editor.getByTestId('asset-selection-summary')).toContainText('mounted.png')
  expect(await value(page)).toBeNull()
  expect(await preferences()).toEqual(before)
  expect(await page.evaluate(() => (window as unknown as { pickerUploads: number }).pickerUploads)).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('native-picker-no-copy.png') })
  await editor.getByTestId('asset-apply').click()
  await expect(editor).not.toBeVisible()
  expect(await value(page)).toEqual(mounted)
  await openAsset(page)
  for (const mode of ['error', 'malformed', 'incompatible']) {
    await page.evaluate((mode) => { (window as unknown as { nativePickerMode: string }).nativePickerMode = mode }, mode)
    await editor.locator('input[type=file]').setInputFiles({ name: 'selected.png', mimeType: 'image/png', buffer: WIDE_PNG })
    await expect(editor).toContainText(mode === 'incompatible' ? 'not compatible with this input' : 'Nothing was uploaded.')
    await expect(editor).not.toContainText('/private/native/path')
    expect(await value(page)).toEqual(mounted)
    expect(await page.evaluate(() => (window as unknown as { pickerUploads: number }).pickerUploads)).toBe(0)
    expect(await preferences()).toEqual(before)
  }
  await editor.getByTestId('asset-error').scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('native-picker-error.png') })
  for (const mode of ['not-resolvable', 'not-native-file', 'unsupported-backend']) {
    await page.evaluate((mode) => { (window as unknown as { nativePickerMode: string }).nativePickerMode = mode }, mode)
    await editor.locator('input[type=file]').setInputFiles({ name: 'selected.png', mimeType: 'image/png', buffer: WIDE_PNG })
    await expect(editor.getByTestId('asset-upload-trigger')).toBeEnabled()
    const details = await openFileDetails(editor.getByTestId('asset-picked-file'))
    await expect(details.getByRole('button', { name: 'imports/selected.png', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    expect(await value(page)).toEqual(mounted)
  }
  expect(await page.evaluate(() => (window as unknown as { pickerUploads: number }).pickerUploads)).toBe(3)
  for (const mode of ['pending-resolved', 'pending-refused']) {
    await page.evaluate((mode) => {
      const state = window as unknown as { nativePickerMode: string; completeNativePick?: () => void }
      state.nativePickerMode = mode
      delete state.completeNativePick
    }, mode)
    await editor.locator('input[type=file]').setInputFiles({ name: 'selected.png', mimeType: 'image/png', buffer: WIDE_PNG })
    await page.waitForFunction(() => typeof (window as unknown as { completeNativePick?: unknown }).completeNativePick === 'function')
    await closeAsset(page)
    await page.evaluate(() => (window as unknown as { completeNativePick: () => void }).completeNativePick())
    await openAsset(page)
    await expect(editor.getByTestId('asset-upload-trigger')).toBeEnabled()
    await expect(editor.getByTestId('asset-selection-summary')).toContainText('mounted.png')
    const details = await openFileDetails(editor.getByTestId('asset-picked-file'))
    await expect(details.getByRole('button', { name: '/studio/input/nested/mounted.png', exact: true })).toBeVisible()
    await expect(details).not.toContainText('imports/selected.png')
    await page.keyboard.press('Escape')
    await editor.getByTestId('asset-apply').click()
    await expect(editor).not.toBeVisible()
    expect(await value(page)).toEqual(mounted)
    await openAsset(page)
  }
  expect(await page.evaluate(() => (window as unknown as { pickerUploads: number }).pickerUploads)).toBe(3)
  expect(await value(page)).toEqual(mounted)
  expect(await preferences()).toEqual(before)
})

test('selected image assets preview immediately inside the node and follow import, change, clear, reload, and failure', async ({ page }) => {
  const pageErrors: Error[] = []
  page.on('pageerror', (error) => pageErrors.push(error))
  let previewNodeId = 'imported'
  const previewState = () => page.evaluate((id) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === id)!
    return {
      preview: window.__dinksterTest!.renderer!.getNodePreviews()[id],
      region: node.layout.preview,
      node: { width: node.layout.width, height: node.layout.height },
    }
  }, previewNodeId)
  const expectGeometry = async (scale: number, width: number, height: number, count: number) => {
    await page.evaluate(({ nextScale, y }) => window.__dinksterTest!.renderer!.setViewport({ x: -80, y, scale: nextScale }),
      { nextScale: scale, y: previewNodeId === 'asset' ? -455 : -55 })
    const state = await previewState()
    expect(state.preview).toMatchObject({ width, height, count })
    expect(state.region).toBeDefined()
    expect(state.region!.x).toBeGreaterThanOrEqual(0)
    expect(state.region!.y).toBeGreaterThanOrEqual(0)
    expect(state.region!.x + state.region!.width).toBeLessThanOrEqual(state.node.width)
    expect(state.region!.y + state.region!.height).toBeLessThanOrEqual(state.node.height)
  }

  const imported = [assetRef(entries[0]!), assetRef(entries[3]!)]
  await page.evaluate(async (images) => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'AssetBrowserListTest', displayName: 'Asset Browser', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type: { kind: 'list', element: { kind: 'concrete', name: 'ASSET' } }, optional: false,
        widget: { widgetType: 'ASSET', options: { accept: ['image/png', 'application/x-safetensors'] }, default: [] } }],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'asset-browser-import', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'root', nodes: {
          imported: { id: 'imported', type: 'AssetBrowserListTest', values: { image: images } },
          asset: { id: 'asset', type: 'AssetBrowserTest', values: { image: null } },
          empty: { id: 'empty', type: '#g1', values: {} },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 4 },
        g1: { id: 'g1', name: 'empty', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
      },
      view: { graphs: { g0: { nodes: {
        imported: { position: { x: 100, y: 100 } },
        asset: { position: { x: 100, y: 500 } },
        empty: { position: { x: 600, y: 100 } },
      } }, g1: { nodes: {} } } },
    }, 'Imported Asset Browser')
  }, imported)
  await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
  await expect.poll(() => page.evaluate(() => {
    const store = window.__dinksterTest!.app.activeTab()!.store
    return 'status' in store && (store.status as { get(): string }).get() === 'live'
  })).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'imported'))).toBe(true)
  await expect.poll(async () => (await previewState()).preview?.width).toBe(320)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.imported!.values.image)).toEqual(imported)
  const accessiblePreview = page.getByTestId('canvas-preview-a11y')
  await expect(accessiblePreview).toHaveRole('img')
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input sunset.png, 2 selected images: 320 by 180 pixels')
  expect(await accessiblePreview.evaluate((element) => element.tabIndex)).toBe(-1)
  await expectGeometry(1, 320, 180, 2)

  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.instancePath.set(['empty'])
    tab.graphStack.set(['g0', 'g1'])
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('g1')
  await expect(accessiblePreview).toHaveCount(0)
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.instancePath.set([])
    tab.graphStack.set(['g0'])
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('g0')
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input sunset.png, 2 selected images: 320 by 180 pixels')

  const tab = (title: string) => page.getByTestId('tab-bar').locator('.tab', {
    has: page.locator('.tab-select', { hasText: new RegExp(`^${title}$`) }),
  }).locator('.tab-select')
  await tab('Asset Browser').click()
  await expect(accessiblePreview).toHaveCount(0)
  await tab('Imported Asset Browser').click()
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input sunset.png, 2 selected images: 320 by 180 pixels')

  await page.getByTestId('status-connection').click()
  await captureProof(page, 'imported-selected')
  for (const scale of [0.5, 1, 1.6]) {
    await expectGeometry(scale, 320, 180, 2)
    await captureProof(page, `zoom-${String(scale).replace('.', '_')}x`)
  }

  await page.reload()
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => {
    const store = window.__dinksterTest!.app.activeTab()!.store
    return 'status' in store && (store.status as { get(): string }).get() === 'live'
  })).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'AssetBrowserListTest', displayName: 'Asset Browser', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'image', type: { kind: 'list', element: { kind: 'concrete', name: 'ASSET' } }, optional: false,
      widget: { widgetType: 'ASSET', options: { accept: ['image/png', 'application/x-safetensors'] }, default: [] } }],
  }, {
    type: 'AssetBrowserTest', displayName: 'Asset Browser', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
      widget: { widgetType: 'ASSET', options: { accept: ['image/png', 'application/x-safetensors'] }, default: null } }],
  }]))
  await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'imported'))).toBe(true)
  await expect.poll(async () => (await previewState()).preview?.width).toBe(320)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.imported!.values.image)).toEqual(imported)
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input sunset.png, 2 selected images: 320 by 180 pixels')

  await expect.poll(() => page.evaluate(() => {
    const store = window.__dinksterTest!.app.activeTab()!.store
    return 'status' in store && (store.status as { get(): string }).get() === 'live'
  })).toBe(true)
  await openAsset(page, true, 'imported')
  for (let remaining = await page.getByTestId('asset-chip').count(); remaining > 1; remaining--) await page.getByTestId('asset-chip').first().getByRole('button', { name: /^Remove / }).click()
  await page.getByTestId('collection-items').dispatchEvent('scroll')
  await page.getByTestId('collection-entry').filter({ hasText: 'moon.png' }).click()
  await expect(page.getByTestId('asset-clear')).toHaveText('Clear')
  await page.getByTestId('asset-clear').click()
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.imported!.values.image)).toEqual([])
  await expect.poll(async () => (await previewState()).region).toBeUndefined()
  await expect(accessiblePreview).toHaveCount(0)
  await captureProof(page, 'cleared')

  previewNodeId = 'asset'
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -80, y: -455, scale: 1 }))
  await openAsset(page, false)
  await captureProof(page, 'empty-picker')
  await page.getByRole('button', { name: 'photos', exact: true }).click({ trial: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'photos', exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${PROOF_DIR}/empty-picker-390x844.png` })
  await page.getByTestId('asset-cancel').scrollIntoViewIfNeeded()
  await expect(page.getByTestId('asset-cancel')).toBeVisible()
  await page.screenshot({ path: `${PROOF_DIR}/empty-picker-footer-390x844.png` })
  await page.getByRole('button', { name: 'photos', exact: true }).click()
  await expect(page.getByTestId('asset-chooser-folder').filter({ hasText: /^photos$/ })).toBeVisible()
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.getByRole('option', { name: /sunset\.png/ }).click()
  await page.getByTestId('asset-apply').click()
  await expect.poll(async () => (await previewState()).preview?.width).toBe(320)
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input sunset.png: 320 by 180 pixels')
  await captureProof(page, 'picker-selected')

  await openAsset(page)
  await page.getByTestId('collection-items').dispatchEvent('scroll')
  const secondRequest = page.waitForRequest((request) => request.url().includes(encodeURIComponent(SECOND_DIGEST)))
  const moon = page.getByRole('option', { name: /moon\.png/ })
  await moon.focus()
  await moon.press('Enter')
  await page.getByTestId('asset-apply').click()
  await secondRequest
  await expect.poll(() => value(page).then((asset) => asset?.digest)).toBe(SECOND_DIGEST)
  await expect.poll(async () => (await previewState()).preview?.width).toBe(240)
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input moon.png: 240 by 320 pixels')
  await expectGeometry(1, 240, 320, 1)
  await captureProof(page, 'changed-digest')

  await openAsset(page)
  await page.getByTestId('collection-items').dispatchEvent('scroll')
  await page.getByRole('option', { name: /corrupt\.png/ }).click()
  await page.getByTestId('asset-apply').click()
  await expect.poll(async () => (await previewState()).preview?.status).toBe('unavailable')
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input corrupt.png: unavailable')
  await captureProof(page, 'unavailable-corrupt')

  await openAsset(page)
  await page.getByTestId('collection-items').dispatchEvent('scroll')
  await page.getByRole('option', { name: /broken\.png/ }).click()
  await page.getByTestId('asset-apply').click()
  await expect.poll(async () => (await previewState()).preview?.status).toBe('unavailable')
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input broken.png: unavailable')

  await openAsset(page)
  await page.getByRole('option', { name: /sunset\.png/ }).click()
  await page.getByTestId('asset-apply').click()
  await expect.poll(async () => (await previewState()).preview?.width).toBe(320)
  await expect(accessiblePreview).toHaveAccessibleName('Asset Browser, selected input sunset.png: 320 by 180 pixels')

  await openAsset(page)
  await page.getByTestId('asset-editor').getByRole('option', { name: /sunset\.png/ }).click()
  await page.getByTestId('asset-clear').click()
  await expect.poll(async () => (await previewState()).region).toBeUndefined()
  await expect(accessiblePreview).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('a typed query supersedes the in-flight page immediately: no stale commit, no old cursor', async ({ page }) => {
  // The debounce delays only the FETCH. The moment a query keystroke lands,
  // the old request and the old page's cursor are dead: a slow response for
  // the previous query must never render, and continuation must never send
  // the new query with the old query's continuation.
  let releaseStale: (() => void) | undefined
  await page.route('**/api/mounts/*/entries*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('q') !== 'slow') return route.fallback()
    await new Promise<void>((resolve) => { releaseStale = resolve })
    try {
      await route.fulfill({ json: { entries: [
        { virtualPath: 'stale/stale-page.png', name: 'stale-page.png', digest: SECOND_DIGEST, size: 1, mediaType: 'image/png', kind: 'media/image' },
      ], total: 1 } })
    } catch {
      /* the aborted request may already be gone - exactly the point */
    }
  })
  await openAsset(page)
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()

  await page.getByTestId('collection-search').fill('slow')
  await expect.poll(() => releaseStale !== undefined).toBe(true) // q=slow is now in flight
  await page.getByTestId('collection-search').fill('moon') // supersedes it during its flight
  await expect(page.getByRole('option', { name: /moon\.png/ })).toBeVisible()
  releaseStale!()
  await page.waitForTimeout(200) // let the stale response settle
  await expect(page.getByRole('option', { name: /stale-page\.png/ })).toHaveCount(0)
  await expect(page.getByRole('option', { name: /moon\.png/ })).toBeVisible()
})

test('reopening the editor shows the current asset selected with its selection panel populated', async ({ page }) => {
  await openAsset(page)
  await page.getByRole('option', { name: /sunset\.png/ }).click()
  await page.getByTestId('asset-apply').click()
  await expect(page.getByTestId('asset-editor')).not.toBeVisible()

  await openAsset(page)
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('asset-selection-summary')).toContainText('sunset.png')
})

test('Tab reaches the entry list roving stop after the view switch', async ({ page }) => {
  await openAsset(page)
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()
  await page.getByRole('radio', { name: 'List', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('option', { name: /style\.safetensors/ })).toBeFocused()
})

test('navigates mount folders through places and searches within the open folder', async ({ page }) => {
  const entryRequests: string[] = []
  page.on('request', (request) => { if (/\/api\/mounts\/[^/]+\/entries/.test(request.url())) entryRequests.push(request.url()) })
  await openAsset(page, false)
  await expect(page.getByRole('button', { name: 'photos', exact: true })).toBeVisible()
  await expect(page.getByTestId('asset-chooser-place').filter({ hasText: /^Inputs$/ })).toHaveAttribute('aria-current', 'location')

  await page.getByRole('button', { name: 'photos', exact: true }).click()
  await expect(page.getByRole('button', { name: 'trips', exact: true })).toBeVisible()
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()
  await page.getByRole('button', { name: 'trips', exact: true }).click()
  await expect(page.getByRole('option', { name: /coast\.png/ })).toBeVisible()
  await page.getByRole('button', { name: 'photos' }).click()
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toBeVisible()
  await page.getByRole('button', { name: 'Sort and options', exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Include subfolders', exact: true }).click()
  await page.getByTestId('collection-search').fill('coast')
  await expect(page.getByRole('option', { name: /coast\.png/ })).toBeVisible()
  await expect.poll(() => entryRequests.some((raw) => {
    const url = new URL(raw)
    return url.searchParams.get('path') === 'photos' && url.searchParams.get('recursive') === 'true'
      && url.searchParams.get('q') === 'coast' && !url.searchParams.has('cursor')
  })).toBe(true)
  await page.getByTestId('collection-search').fill('')
  await page.getByRole('button', { name: 'Sort and options', exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Include subfolders', exact: true }).click()
  await expect(page.getByRole('button', { name: 'trips', exact: true })).toBeVisible()
  await page.getByTestId('asset-chooser-place').filter({ hasText: /^Inputs$/ }).click()
  await expect(page.getByRole('button', { name: 'photos', exact: true })).toBeVisible()
})

test('changing from an image to a model clears image-only preview facts', async ({ page }) => {
  await openAsset(page)
  await page.getByRole('option', { name: /sunset\.png/ }).click()
  const rail = page.getByTestId('asset-selection-summary')
  await expect(rail.getByTestId('asset-picked-fact').filter({ hasText: '320\u00d7180' })).toHaveCount(1)
  const info = rail.getByRole('button', { name: 'Info', exact: true })
  await info.click()
  const details = page.getByTestId('asset-rail-details')
  await expect(details).toContainText('320\u00d7180')
  await page.keyboard.press('Escape')
  await expect(info).toBeFocused()

  await page.getByRole('option', { name: /style\.safetensors/ }).click()
  await expect(rail).toContainText('style.safetensors')
  await expect(rail).not.toContainText('320\u00d7180')
  await expect(rail.getByRole('img')).toHaveCount(0)
  await info.click()
  await expect(details).toContainText('style.safetensors')
  await expect(details).not.toContainText('Resolution')
})

test('view switch preserves selection and the preference survives editor reopen', async ({ page }) => {
  await openAsset(page)
  const sunset = page.getByRole('option', { name: /sunset\.png/ })
  await sunset.click()
  await page.getByTestId('asset-editor').locator('.dinkster-segment').filter({ has: page.getByRole('radio', { name: 'Grid', exact: true }) }).click()
  await expect(page.getByRole('option', { name: /sunset\.png/ })).toHaveAttribute('aria-selected', 'true')
  expect(await page.evaluate(() => localStorage.getItem('dinkster.assetBrowser.view.v1'))).toBe('grid')
  await closeAsset(page)
  await openAsset(page)
  await expect(page.getByRole('radio', { name: 'Grid', exact: true })).toBeChecked()
})
