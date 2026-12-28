import { expect, selectProductOption, nativeTest as test, type Page } from './fixtures.js'

test.use({ trace: 'retain-on-failure' })

const MOCK = 'http://logical-model-picker.test'
const A = `blake3:${'a'.repeat(64)}`
const B = `blake3:${'b'.repeat(64)}`
const C = `blake3:${'c'.repeat(64)}`
const IMAGE = `blake3:${'d'.repeat(64)}`

const mountEntries = {
  left: [
    { digest: A, name: 'zeta.safetensors', size: 100, mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: 'models/zeta.safetensors' },
    { digest: B, name: 'shared.safetensors', size: 200, mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: 'models/a/shared.safetensors' },
    { digest: IMAGE, name: 'photo.png', size: 10, mediaType: 'image/png', kind: 'media/image', virtualPath: 'images/photo.png' },
  ],
  right: [
    { digest: A, name: 'alpha.safetensors', size: 100, mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: 'renamed/alpha.safetensors' },
    { digest: C, name: 'shared.safetensors', size: 300, mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: 'models/b/shared.safetensors' },
  ],
} as const

async function installRoutes(page: Page): Promise<void> {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/api/assets/catalog?*', (route) => route.fulfill({ status: 503, body: 'Catalog offline' }))
  await page.route('**/api/nodes*', (route) => void route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { uploadLimits: null, version: 'test', schemaWire: 2 },
    nodes: {},
  } }))
  const imports = { id: 'imports', path: '/imports', mode: 'readwrite', state: 'ready', kind: 'media/image' }
  await page.route('**/api/models/settings?*', (route) => route.fulfill({ json: {
    locations: ['left', 'right'].map((id) => ({ id, path: `/${id}`, mode: 'read', visibility: 'always-on', enabled: true, active: true, mounts: [id] })),
    settings: { version: 1, downloadLocation: null, locations: ['left', 'right'].map((id) => ({ id, path: `/${id}`, mode: 'read', visibility: 'always-on' })) }, revision: '1', project: 'default',
    changesAllowed: false, restartRequired: false, pendingRemovals: [],
  } }))
  await page.route('**/api/mounts**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/mounts') {
      await route.fulfill({ json: { mountChangesAllowed: false, mounts: [
        { id: 'left', mode: 'read', state: 'ready' },
        { id: 'right', mode: 'read', state: 'ready' },
        imports,
      ] } })
      return
    }
    if (url.pathname === '/api/mounts/locations' && !url.searchParams.has('digest')) {
      await route.fulfill({ json: { mounts: [
        { id: 'left', path: '/left', mode: 'read', state: 'ready' },
        { id: 'right', path: '/right', mode: 'read', state: 'ready' },
        imports,
      ], activeMounts: [imports], importMount: 'imports' } })
      return
    }
    if (url.pathname === '/api/mounts/imports/entries') {
      await route.fulfill({ json: { entries: [] } })
      return
    }
    const match = url.pathname.match(/^\/api\/mounts\/(left|right)\/entries$/)
    if (match !== null) {
      const kind = url.searchParams.get('kind')
      const entries = mountEntries[match[1] as 'left' | 'right'].filter((entry) => kind === null || entry.kind === kind)
      await route.fulfill({ json: { entries } })
      return
    }
    await route.fulfill({ status: 404 })
  })
}

async function openWidget(page: Page, nodeId: string, inputId: string): Promise<void> {
  await expect.poll(() => page.evaluate(({ nodeId, inputId }) => window.__dinksterTest!.renderer!.getScene().nodes
    .find((item) => item.id === nodeId)?.layout.rows.some((item) => item.kind === 'widget' && item.inputId === inputId),
  { nodeId, inputId })).toBe(true)
  const point = await page.evaluate(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
  }, { nodeId, inputId })
  await page.mouse.click(point.x, point.y)
}

test('groups model versions and stages exact assets before applying', async ({ page }) => {
  await installRoutes(page)
  await page.goto('/')
  await page.waitForFunction(() => window.__dinksterTest !== undefined)
  await page.getByTestId('status-connection').click()
  await page.getByRole('button', { name: 'Add machine', exact: true }).click()
  await page.getByTestId('backend-url-input').fill(MOCK)
  await page.getByTestId('backend-add').click()
  await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
  await expect.poll(() => page.evaluate((url) =>
    window.__dinksterTest!.app.backends.get().find((backend) => backend.baseUrl === url)?.registry.get() !== undefined, MOCK)).toBe(true)
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'ModelPickerProof', displayName: 'Model picker proof', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'model', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', kind: 'model/checkpoint', options: { accept: ['application/x-safetensors'] }, default: null } }],
      },
      {
        type: 'MediaPickerProof', displayName: 'Media picker proof', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/png'] }, default: null } }],
      },
    ])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'logical-model-picker', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        model: { id: 'model', type: 'ModelPickerProof', values: { model: null } },
        media: { id: 'media', type: 'MediaPickerProof', values: { image: null } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        model: { position: { x: 100, y: 100 } },
        media: { position: { x: 500, y: 100 } },
      } } } },
    }, 'Logical model picker')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab?.id === 'logical-model-picker' && 'status' in tab.store
  })

  await openWidget(page, 'model', 'model')
  await page.getByRole('button', { name: 'Browse', exact: true }).click()
  const modelEditor = page.getByTestId('asset-editor')
  await expect(modelEditor).toBeVisible()
  const models = modelEditor.getByRole('list', { name: 'Models', exact: true })
  await expect(models).toBeVisible()
  const alpha = models.getByRole('button', { name: /^alpha\.safetensors\b/ })
  const shared = models.getByRole('button', { name: /^shared\.safetensors\b/ })
  await expect(alpha).toBeVisible()
  await expect(shared).toContainText('2 versions')
  await expect(shared).toHaveAttribute('aria-expanded', 'false')
  const search = modelEditor.getByTestId('asset-models-search')
  await expect(search).toBeVisible()
  await expect(search).toHaveAttribute('placeholder', 'Search checkpoints')
  await search.fill('zeta')
  await expect(models.getByRole('button')).toHaveCount(1)
  await expect(alpha).toBeVisible()
  await expect(shared).toHaveCount(0)
  await search.fill('shared')
  await expect(alpha).toHaveCount(0)
  await expect(shared).toContainText('2 versions')
  await search.fill('')
  await expect(alpha).toBeVisible()
  await shared.click()
  await expect(shared).toHaveAttribute('aria-expanded', 'true')
  const versions = models.getByRole('list', { name: 'shared.safetensors', exact: true })
  await expect(versions.getByRole('button')).toHaveCount(2)
  await expect(versions.getByRole('button', { name: /left.*200 B/ })).toBeVisible()
  await expect(versions.getByRole('button', { name: /right.*300 B/ })).toBeVisible()
  await expect(shared.getByTestId('logical-model-conflict')).toHaveCount(0)
  await expect(modelEditor.getByTestId('asset-upload-trigger')).toHaveCount(0)
  await expect(modelEditor).not.toContainText(/\bcompatible\b/i)

  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await alpha.click()
  await expect(alpha).toHaveAttribute('aria-pressed', 'true')
  const selection = modelEditor.getByTestId('asset-selection-summary')
  await expect(selection).toContainText('alpha.safetensors')
  await selection.getByTestId('asset-picked-model').getByText('Details', { exact: true }).click()
  const providers = selection.getByText('model folder', { exact: true }).locator('..')
  await expect(providers).toContainText('left')
  await expect(providers).toContainText('right')
  await page.screenshot({ path: test.info().outputPath('model-selection-details.png') })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.model!.values.model)).toBeNull()

  await modelEditor.getByRole('button', { name: 'Sort and options', exact: true }).click()
  await expect(page.getByRole('menu').getByText('Sort by', { exact: true })).toBeVisible()
  await expect(page.getByRole('menuitemradio', { name: 'Newest first' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Name', exact: true })).toBeFocused()
  await page.screenshot({ path: test.info().outputPath('model-sort.png') })
  await page.getByRole('menuitem', { name: 'Refresh', exact: true }).click()
  await expect(alpha).toBeVisible()
  await expect(shared).toContainText('2 versions')
  await expect(versions.getByRole('button')).toHaveCount(2)

  await versions.getByRole('button', { name: /right.*300 B/ }).click()
  await page.getByTestId('asset-apply').click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.model!.values.model)).toEqual({
    digest: C,
    name: 'shared.safetensors',
    size: 300,
    mediaType: 'application/x-safetensors',
    virtualPath: 'models/b/shared.safetensors',
  })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision + 1)

  await openWidget(page, 'media', 'image')
  await page.getByRole('button', { name: 'Browse', exact: true }).click()
  const mediaEditor = page.getByTestId('asset-editor')
  await expect(mediaEditor).toBeVisible()
  await expect(mediaEditor.getByTestId('collection-panel')).toBeVisible()
  await mediaEditor.getByTestId('asset-chooser-place').filter({ hasText: /^left$/ }).click()
  await expect(mediaEditor.getByTestId('collection-items')).toHaveAttribute('data-mode', 'grid')
  await expect(mediaEditor.getByTestId('asset-upload-trigger')).toBeEnabled()
  await expect(mediaEditor.getByRole('option', { name: /photo\.png/ })).toBeVisible()
})
