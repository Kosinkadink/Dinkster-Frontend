import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, nativeTest as test, openRailPanel, waitForWorkspaceReady, type Page } from './fixtures.js'

const nativeFrontend = process.env['DINKSTER_E2E_NATIVE_FRONTEND']
if (!nativeFrontend) throw new Error('Native frontend is required')
test.use({ baseURL: nativeFrontend })

async function openPicker(page: Page): Promise<void> {
  await expect(page.getByTestId('widget-modal-surface')).toHaveCount(0)
  await page.getByTestId('graph-canvas').focus()
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab?.id === 'local-catalog-proof' && 'status' in tab.store
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((entry) => entry.id === 'asset')?.layout.rows.some((entry) => entry.kind === 'widget' && entry.inputId === 'file'))).toBe(true)
  const point = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((entry) => entry.id === 'asset')!
    const row = node.layout.rows.find((entry) => entry.kind === 'widget' && entry.inputId === 'file')!
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    const bounds = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: bounds.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: bounds.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  })
  await page.mouse.click(point.x, point.y)
  await page.getByRole('button', { name: 'Browse folders', exact: true }).click()
  await expect(page.getByTestId('asset-editor')).toBeVisible()
}

test('reopened workflow checks exact asset presence without acquiring or rewriting refs', async ({ context, page, request }, info) => {
  const response = await request.post(`${process.env['DINKSTER_NATIVE_BACKEND']}/api/assets?scope=local&name=workflow-presence-${Date.now()}.bin`, {
    headers: { 'Content-Type': 'application/octet-stream' }, data: Buffer.from('workflow presence fixture'),
  })
  expect(response.status()).toBe(201)
  const { asset: available } = await response.json()
  const missing = { ...available, digest: 'blake3:' + '0'.repeat(64) }
  const writes: string[] = []
  const missingReads: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET' && path.startsWith('/api/assets') &&
        path !== '/api/assets/local-upload-challenge' && path !== '/api/assets/local-upload-redeem') writes.push(request.url())
    // File-fact metadata is read-only; missing asset bytes must never be fetched.
    if (decodeURIComponent(path) === `/api/assets/${missing.digest}`) missingReads.push(request.url())
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async ({ available, missing }) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'WorkflowAssetPresence', displayName: 'Workflow asset presence', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
        widget: { widgetType: 'ASSET', options: {}, default: null } }],
    }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'workflow-asset-presence', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        existing: { id: 'existing', type: 'WorkflowAssetPresence', values: { file: available } },
        absent: { id: 'absent', type: 'WorkflowAssetPresence', values: { file: missing } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        existing: { position: { x: 100, y: 100 } }, absent: { position: { x: 100, y: 300 } },
      } } } },
      meta: { ext: { 'dinkster.assetLocations': { version: 1, observations: [{
        graph: 'g0', node: 'absent', input: 'file', index: 0, digest: missing.digest,
        machine: 'Original workstation', paths: ['/recorded/location/workflow-presence.bin'],
      }] } } },
    } as never, 'Saved asset references')
  }, { available, missing })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get()
    .filter((entry) => entry.code === 'asset.availability.missing').map((entry) => entry.code))).toEqual(['asset.availability.missing'])
  await openRailPanel(page, 'Problems')
  const problem = page.getByTestId('problems-panel').getByTestId('problem-box-line').filter({ hasText: 'is missing on' })
  await expect(problem).toHaveCount(1)
  await expect(problem).toContainText(missing.name)
  // Where the asset was recorded is bug-report detail: Copy details carries it, the line does not.
  await expect(problem).not.toContainText('/recorded/location/workflow-presence.bin')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await problem.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy details' }).click()
  const details = await page.evaluate(() => navigator.clipboard.readText())
  expect(details).toContain('Original workstation')
  expect(details).toContain('/recorded/location/workflow-presence.bin')
  for (const width of [1440, 600]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(problem).toBeVisible()
    await page.screenshot({ path: info.outputPath(`workflow-missing-${width}.png`) })
  }
  const saved = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return { revision: tab.store.revision, values: Object.values(tab.store.doc.graphs['g0']!.nodes).map((node) => node.values['file']) }
  })
  expect(saved).toEqual({ revision: 0, values: [available, missing] })
  await problem.getByRole('button', { name: 'Locate or replace', exact: true }).click()
  await page.getByRole('button', { name: 'Browse folders', exact: true }).click()
  const editor = page.getByTestId('asset-editor')
  await expect(editor).toBeVisible()
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(0)
  let finishLocation: (() => Promise<void>) | undefined
  await page.route((url) => url.pathname === '/api/mounts/locations' && url.searchParams.get('digest') === available.digest, async (route) => {
    const response = await route.fetch()
    const body = await response.json() as { locations: { path: string }[] }
    finishLocation = async () => {
      await route.fulfill({ response })
      expect(body.locations.length).toBeGreaterThan(0)
      for (const [index, location] of body.locations.entries()) {
        await page.getByTestId('asset-file-location').getByRole('button', { name: 'Copy path', exact: true }).click()
        if (body.locations.length > 1) {
          const choices = page.getByRole('menuitem')
          await expect(choices).toHaveCount(body.locations.length)
          await choices.nth(index).click()
        }
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(location.path)
      }
    }
  }, { times: 1 })
  await problem.getByRole('button', { name: 'Locate or replace', exact: true }).click()
  await page.getByRole('button', { name: 'Browse folders', exact: true }).click()
  await editor.getByTestId('collection-search').fill(available.name)
  await editor.getByTestId('collection-entry').filter({ hasText: available.name }).click()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['absent']!.values['file'])).toEqual(missing)
  await editor.getByTestId('asset-apply').scrollIntoViewIfNeeded()
  await expect(editor.getByTestId('asset-apply')).toBeInViewport()
  await expect.poll(() => finishLocation !== undefined).toBe(true)
  await finishLocation!()
  await expect(editor.getByTestId('asset-apply')).toBeInViewport()
  await expect(editor.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport()
  await page.screenshot({ path: info.outputPath('workflow-explicit-replacement.png') })
  await editor.getByTestId('asset-apply').click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['absent']!.values['file'])).toEqual(available)
  await expect(problem).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['absent']!.values['file'])).toEqual(missing)
  await expect(problem).toHaveCount(1)
  expect(writes).toEqual([])
  expect(missingReads).toEqual([])
})

for (const state of ['retired', 'inactive', 'linked'] as const) {
  test(`missing ${state} asset reports unavailable replacement without editing its stored value`, async ({ page }, info) => {
    let finishPlan: (() => Promise<void>) | undefined
    if (state === 'inactive') await page.route('**/api/workflows/plan', async (route) => {
      if (!route.request().postData()?.includes('unavailable-asset-inactive')) return route.continue()
      finishPlan = () => route.fulfill({ status: 503, json: { error: 'Requirements service unavailable' } })
    })
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.schemaState.get().status)).toBe('ready')
    await page.evaluate(async (state) => {
      const app = window.__dinksterTest!.app
      const assetType = { kind: 'concrete', name: 'ASSET' } as const
      const file = { kind: 'input', id: 'file', type: assetType, optional: false,
        widget: { widgetType: 'ASSET', kind: 'asset/file', options: {}, default: null } } as const
      app.registerSchemas([{
        type: 'UnavailableAssetInput', displayName: 'Unavailable asset input', category: 'test', source: 'v3', isOutputNode: false,
        body: state === 'retired' ? [] : [{
          kind: 'choice', id: 'choice', required: true, default: 'empty', shared: [],
          options: [{ key: 'empty', rows: [] }, { key: 'file', rows: [file] }],
        }],
      }, {
        type: 'AssetInputProducer', displayName: 'Asset input producer', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: assetType }],
      }])
      const key = state === 'retired' ? 'file' : 'choice.file'
      await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: `unavailable-asset-${state}`, root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: {
          target: { id: 'target', type: 'UnavailableAssetInput', values: { [key]: {
            digest: 'blake3:' + '0'.repeat(64), name: 'missing.bin', size: 12,
            mediaType: 'application/octet-stream', virtualPath: 'uploads/missing.bin',
          } }, ...(state === 'retired' ? {} : { dynamic: { choice: { selected: state === 'linked' ? 'file' : 'empty' } } }) },
          source: { id: 'source', type: 'AssetInputProducer', values: {} },
        }, links: state === 'linked' ? {
          wire: { id: 'wire', from: { node: 'source', port: 'out' }, to: { node: 'target', port: 'choice.file' } },
        } : {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
        view: { graphs: { g0: { nodes: {
          target: { position: { x: 400, y: 200 } }, source: { position: { x: 80, y: 200 } },
        } } } },
      } as never, 'Unavailable stored asset')
    }, state)
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    if (state === 'linked') {
      const row = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
        .find((node) => node.id === 'target')!.layout.rows.find((row) => row.kind === 'widget' && row.inputId !== 'choice'))
      expect(row!.inputId).toBe('choice.file')
    }
    await openRailPanel(page, 'Problems')
    const problem = page.getByTestId('problems-panel').getByTestId('problem-box-line').filter({ hasText: 'is missing on' })
    await expect(problem).toHaveCount(1)
    if (state === 'inactive') await expect.poll(() => finishPlan !== undefined).toBe(true)
    if (state === 'inactive') {
      await finishPlan!()
      await expect(page.getByTestId('problems-panel')).toContainText('Workflow requirement plan unavailable.')
      await expect(problem).toHaveCount(1)
    }
    await problem.getByRole('button', { name: 'Locate or replace', exact: true }).click()
    await expect(page.locator('.dinkster-toast-message')).toHaveText('Cannot make that change: it is not supported here.')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.logs.get()
      .filter((entry) => entry.source === 'canvas' && entry.message.startsWith('asset.replacement.unavailable:'))
      .map((entry) => entry.message))).toEqual([expect.stringContaining('This stored asset has no editable ASSET row')])
    await expect(page.getByTestId('asset-editor')).toHaveCount(0)
    if (state === 'linked') {
      await page.getByRole('button', { name: 'Dismiss notification', exact: true }).click()
      await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
      const point = await page.evaluate(() => {
        const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'target')!
        const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId !== 'choice')!
        const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
        return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
      })
      await page.mouse.click(point.x, point.y)
      await expect(page.getByTestId('asset-editor')).toHaveCount(0)
    }
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(0)
    if (state === 'retired') await page.screenshot({ path: info.outputPath('replacement-unavailable.png') })
  })
}

for (const fixture of [
  { name: 'catalog-image.png', mime: 'image/png', kind: 'media/image', path: 'with_metadata.png' },
  { name: 'catalog-video.webm', mime: 'video/webm', kind: 'media/video' },
  { name: 'catalog-model.safetensors', mime: 'application/octet-stream', kind: 'asset/file' },
] as const) {
  test(`uploaded ${fixture.kind} remains searchable and byte-exact in dock and picker`, async ({ page, request }, info) => {
    const name = fixture.name.replace('catalog-', `catalog-${Date.now()}-`)
    const header = Buffer.from(JSON.stringify({ weight: { dtype: 'F32', shape: [1], data_offsets: [0, 4] } }))
    const length = Buffer.alloc(8)
    length.writeBigUInt64LE(BigInt(header.length))
    let bytes = 'path' in fixture
      ? await readFile(new URL(`../fixtures/media-overlay/${fixture.path}`, import.meta.url))
      : Buffer.concat([length, header, Buffer.alloc(4)])
    await page.goto('/')
    await waitForWorkspaceReady(page)
    if (fixture.kind === 'media/video') {
      bytes = Buffer.from(await page.evaluate(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 32
        canvas.height = 32
        const stream = canvas.captureStream(10)
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
        const chunks: Blob[] = []
        recorder.ondataavailable = (event) => chunks.push(event.data)
        const complete = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })
        recorder.start()
        canvas.getContext('2d')!.fillRect(0, 0, 32, 32)
        await new Promise((resolve) => setTimeout(resolve, 300))
        recorder.stop()
        await complete
        stream.getTracks().forEach((track) => track.stop())
        return [...new Uint8Array(await new Blob(chunks).arrayBuffer())]
      }))
    }
    await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol)).toBe('dinkster')
    await waitForWorkspaceReady(page)
    await page.evaluate(async ({ kind, mime }) => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([{
        type: 'LocalCatalogProof', displayName: 'Local catalog proof', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', ...(kind === 'asset/file' ? {} : { kind }), options: { accept: [mime] }, default: null } }],
      }])
      await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'local-catalog-proof', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: { asset: { id: 'asset', type: 'LocalCatalogProof', values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
        view: { graphs: { g0: { nodes: { asset: { position: { x: 100, y: 100 } } } } } },
      } as never, 'Local catalog proof')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, fixture)
    await openPicker(page)
    const editor = page.getByTestId('asset-editor')
    const uploaded = page.waitForResponse((response) => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === (fixture.kind === 'asset/file' ? '/api/assets' : '/api/assets/media'))
    await editor.locator('input[type=file]').setInputFiles({ name, mimeType: fixture.mime, buffer: bytes })
    const response = await uploaded
    expect(response.status(), await response.text()).toBe(201)
    const { asset } = await response.json() as { asset: { digest: string; name: string; virtualPath: string } }
    expect(asset.virtualPath).toMatch(/^mounts\/imports\//)
    await expect(editor).toContainText(asset.virtualPath)
    await editor.getByTestId('asset-apply').click()
    await expect(editor).toHaveCount(0)
    const saved = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['asset']!.values['file'])
    expect(saved).toEqual(asset)
    const fetched = await request.get(`${process.env['DINKSTER_NATIVE_BACKEND']}/api/assets/${encodeURIComponent(asset.digest)}`)
    expect(fetched.ok()).toBe(true)
    expect(createHash('sha256').update(await fetched.body()).digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'))
    await page.getByTestId('assets-toggle').click()
    const dock = page.getByTestId('assets-overlay')
    await dock.getByTestId('collection-search').fill(name)
    await expect(dock.getByTestId('collection-entry').filter({ hasText: name })).toHaveCount(1)
    await page.getByTestId('assets-toggle').click()
    await openPicker(page)
    await editor.getByTestId('collection-search').fill(name)
    await expect(editor.getByTestId('collection-entry').filter({
      has: page.getByText(name, { exact: true }).or(page.locator(`[data-tooltip-label="${name}"]`)),
    })).toHaveCount(1)
    await page.screenshot({ path: info.outputPath(`${fixture.kind.replace('/', '-')}-catalog.png`) })
    if (fixture.kind === 'asset/file') {
      for (const width of [1440, 600]) {
        await page.setViewportSize({ width, height: 900 })
        const apply = editor.getByTestId('asset-apply')
        await apply.scrollIntoViewIfNeeded()
        await expect(apply).toBeInViewport()
        await expect(editor.getByTestId('asset-upload-trigger')).toBeInViewport()
        await expect(editor.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport()
        await page.screenshot({ path: info.outputPath(`asset-file-actions-${width}.png`) })
      }
    }
  })
}
