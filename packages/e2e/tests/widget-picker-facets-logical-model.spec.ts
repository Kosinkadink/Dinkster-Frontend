import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

const LOCAL = `blake3:${'a'.repeat(64)}`

async function installRoutes(page: Page): Promise<void> {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated proof' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { uploadLimits: null, version: 'proof', schemaWire: 2 }, nodes: {} } }))
  const mounts = [
    { id: 'comfy-input', mode: 'readwrite', state: 'ready', kind: 'media/image' },
    { id: 'comfy-output', mode: 'read', state: 'ready', kind: 'media/image' },
    { id: 'custom-library', mode: 'read', state: 'ready' },
    { id: 'models', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
  ]
  await page.route('**/api/models/settings?*', (route) => route.fulfill({ json: {
    locations: [{ id: 'models', path: '/models', mode: 'read', visibility: 'always-on', enabled: true, active: true, mounts: ['models'] }],
    settings: { version: 1, downloadLocation: null, locations: [{ id: 'models', path: '/models', mode: 'read', visibility: 'always-on' }] }, revision: '1', project: 'default',
    changesAllowed: false, restartRequired: false, pendingRemovals: [],
  } }))
  await page.route('**/api/mounts', (route) => route.fulfill({ json: { mountChangesAllowed: false, mounts, importMount: 'comfy-input' } }))
  await page.route('**/api/mounts/locations', (route) => {
    const locations = mounts.map((mount) => ({ ...mount, path: `/fixture/${mount.id}` }))
    return route.fulfill({ json: { mounts: locations, activeMounts: locations, importMount: 'comfy-input' } })
  })
  await page.route(/\/api\/mounts\/(?:[^/]+\/)?entries\?/, async (route) => {
    const url = new URL(route.request().url())
    const mount = url.pathname.match(/^\/api\/mounts\/([^/]+)\/entries$/)?.[1]
    const rows = {
      'comfy-input': [{ digest: `blake3:${'1'.repeat(64)}`, name: 'imported.png', size: 11, mediaType: 'image/png', kind: 'media/image', virtualPath: 'input/imported.png' }],
      'comfy-output': [{ digest: `blake3:${'2'.repeat(64)}`, name: 'generated.png', size: 12, mediaType: 'image/png', kind: 'media/image', virtualPath: 'output/generated.png' }],
      'custom-library': [{ digest: `blake3:${'3'.repeat(64)}`, name: 'custom.png', size: 13, mediaType: 'image/png', kind: 'media/image', virtualPath: 'custom/custom.png' }],
      models: [{ digest: LOCAL, name: 'local.safetensors', size: 100, mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: 'models/local.safetensors' }],
    }
    const mounts = mount === undefined ? url.searchParams.getAll('mount') : [mount]
    const kind = url.searchParams.get('kind')
    const entries = mounts.flatMap((id) => rows[id as keyof typeof rows] ?? [])
      .filter((entry) => kind === null || entry.kind === kind)
    await route.fulfill({ json: { entries } })
  })
  await page.route('**/api/assets/**', (route) => route.fulfill({ status: 404 }))
}

async function openWidget(page: Page, nodeId: string, inputId: string): Promise<void> {
  await expect.poll(() => page.evaluate(({ nodeId, inputId }) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === nodeId &&
      node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === inputId)),
  { nodeId, inputId })).toBe(true)
  const point = await page.evaluate(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
  }, { nodeId, inputId })
  await page.mouse.click(point.x, point.y)
}

for (const viewport of [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }]) {
  test(`local model selection and media mounts at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.setViewportSize(viewport)
    await installRoutes(page)
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(async () => {
      window.__dinksterTest!.app.registerSchemas([
        { type: 'PickerModel', displayName: 'Picker model', category: 'proof', source: 'v3', isOutputNode: false, body: [{ kind: 'input', id: 'model', type: { kind: 'concrete', name: 'ASSET' }, optional: false, widget: { widgetType: 'ASSET', kind: 'model/checkpoint', options: { accept: ['application/x-safetensors'] }, default: null } }] },
        { type: 'PickerMedia', displayName: 'Picker media', category: 'proof', source: 'v3', isOutputNode: false, body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false, widget: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/png'] }, default: null } }] },
      ])
      await window.__dinksterTest!.app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'picker-proof', root: 'g0', graphs: { g0: { id: 'g0', name: 'root', nodes: { model: { id: 'model', type: 'PickerModel', values: { model: null } }, media: { id: 'media', type: 'PickerMedia', values: { image: null } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } }, view: { graphs: { g0: { nodes: { model: { position: { x: 100, y: 100 } }, media: { position: { x: 500, y: 100 } } } } } } }, 'Picker proof')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    })
    await openWidget(page, 'model', 'model')
    await page.getByRole('button', { name: 'Browse', exact: true }).click()
    const modelEditor = page.getByTestId('asset-editor')
    const models = modelEditor.getByRole('list', { name: 'Models', exact: true })
    await expect(models).toBeVisible()
    await expect(modelEditor.getByTestId('asset-models-search')).toBeVisible()
    await expect(models.getByRole('button')).toHaveCount(1)
    await expect(modelEditor.getByText('downloadable')).toHaveCount(0)
    await expect(modelEditor.getByTestId('asset-upload-trigger')).toHaveCount(0)
    await expect(modelEditor).not.toContainText(/\bcompatible\b/i)
    await expect(page.getByText('Auto', { exact: true })).toHaveCount(0)
    const localModel = models.getByRole('button', { name: /^local\.safetensors\b/ })
    await localModel.click()
    await expect(localModel).toHaveAttribute('aria-pressed', 'true')
    await modelEditor.getByTestId('asset-picked-model').getByText('Details', { exact: true }).click()
    await page.screenshot({ path: test.info().outputPath(`logical-${viewport.width}x${viewport.height}.png`), fullPage: true })
    await page.reload()
    await waitForWorkspaceReady(page)
    await page.evaluate(async () => {
      window.__dinksterTest!.app.registerSchemas([
        { type: 'PickerModel', displayName: 'Picker model', category: 'proof', source: 'v3', isOutputNode: false, body: [{ kind: 'input', id: 'model', type: { kind: 'concrete', name: 'ASSET' }, optional: false, widget: { widgetType: 'ASSET', kind: 'model/checkpoint', options: { accept: ['application/x-safetensors'] }, default: null } }] },
        { type: 'PickerMedia', displayName: 'Picker media', category: 'proof', source: 'v3', isOutputNode: false, body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false, widget: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/png'] }, default: null } }] }])
      await window.__dinksterTest!.app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'media-picker-proof', root: 'g0', graphs: { g0: { id: 'g0', name: 'root', nodes: { media: { id: 'media', type: 'PickerMedia', values: { image: null } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } }, view: { graphs: { g0: { nodes: { media: { position: { x: 100, y: 100 } } } } } } }, 'Media picker proof')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    })
    await openWidget(page, 'media', 'image')
    await page.getByRole('button', { name: 'Browse', exact: true }).click()
    const mediaEditor = page.getByTestId('asset-editor')
    await mediaEditor.getByTestId('asset-chooser-place').filter({ hasText: /^All$/ }).click()
    await expect(mediaEditor.getByTestId('collection-items')).toHaveAttribute('data-mode', 'grid')
    await expect(mediaEditor.getByTestId('asset-upload-trigger')).toBeEnabled()
    await expect(mediaEditor.getByTestId('collection-entry')).toHaveCount(3)
    await expect(mediaEditor.getByText('custom.png', { exact: true })).toBeVisible()
    await mediaEditor.getByTestId('asset-chooser-place').filter({ hasText: /^comfy-input$/ }).click()
    await expect(mediaEditor.getByTestId('collection-entry')).toHaveCount(1)
    await expect(mediaEditor.getByText('imported.png', { exact: true })).toBeVisible()
    await expect(mediaEditor.getByText('custom.png', { exact: true })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath(`media-imported-${viewport.width}x${viewport.height}.png`), fullPage: true })
    await mediaEditor.getByTestId('asset-chooser-place').filter({ hasText: /^comfy-output$/ }).click()
    await expect(mediaEditor.getByTestId('collection-entry')).toHaveCount(1)
    await expect(mediaEditor.getByText('generated.png', { exact: true })).toBeVisible()
    await expect(mediaEditor.getByText('imported.png', { exact: true })).toHaveCount(0)
    await expect(mediaEditor.getByText('custom.png', { exact: true })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath(`media-generated-${viewport.width}x${viewport.height}.png`), fullPage: true })
    expect(pageErrors).toEqual([])
  })
}
