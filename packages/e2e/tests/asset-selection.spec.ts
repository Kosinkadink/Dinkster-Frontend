import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'
import type { DinksterConnection } from '@dinkster/client'

test('node-opened asset lists keep screen size at every canvas zoom', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mounts: [
    { id: 'pictures', mode: 'read', state: 'ready', kind: 'media/image' },
  ] } }))
  await page.route(/\/api\/mounts\/(?:pictures\/)?entries/, (route) => route.fulfill({ json: { entries: [
    { virtualPath: 'mounts/pictures/landscape.png', name: 'landscape.png', digest: `blake3:${'a'.repeat(64)}`,
      size: 42, mediaType: 'image/png', kind: 'media/image' },
  ] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'screen-size-lists', schemaWire: 2 },
    nodes: { LoadImage: { schemaVersion: 2, displayName: 'Load Image', body: [
      { kind: 'input', id: 'image', type: { kind: 'concrete', types: ['ASSET'] },
        widget: { type: 'ASSET', kind: 'media/image', accept: ['image/png'], allowUpload: true },
        sourceFilename: { kind: 'media/image', category: 'input' } },
    ] } },
  } }))
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'screen-size-lists', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { image: { id: 'image', type: 'LoadImage', values: { image: null } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { image: { position: { x: 100, y: 100 }, size: { width: 360, height: 0 } } } } } },
    }, 'Load Image')
    app.dock.setOpen('right', false)
  })
  const popup = page.locator('.dinkster-canvas-row-popup')
  let normal: { width: number; height: number } | undefined
  let normalField: { width: number; height: number } | undefined
  for (const scale of [1, 0.3, 2]) {
    const point = await page.evaluate((scale) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'image')!
      const row = node.layout.rows.find((item) => item.kind === 'widget')!
      const x = 240 - node.x * scale
      const y = 180 - (node.y + row.y) * scale
      renderer.setViewport({ x, y, scale })
      const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: canvas.left + 240 + node.layout.width * scale / 2,
        y: canvas.top + 180 + row.height * scale / 2 }
    }, scale)
    await page.mouse.click(point.x, point.y)
    await expect(popup.getByRole('button', { name: 'Browse folders', exact: true })).toBeVisible()
    await expect(popup.locator('[data-collection-state="loading"], [aria-busy="true"]')).toHaveCount(0)
    const box = (await popup.boundingBox())!
    const field = (await page.locator('.dinkster-canvas-field-row').boundingBox())!
    normalField ??= field
    expect(field.width).toBeCloseTo(normalField.width * Math.max(1, scale), 0)
    expect(field.height).toBeCloseTo(normalField.height * Math.max(1, scale), 0)
    expect(box.x).toBeCloseTo(field.x, 0)
    await page.screenshot({ path: testInfo.outputPath(`asset-list-${scale * 100}-dark.png`) })
    normal ??= box
    expect(box.width).toBeCloseTo(normal.width, 0)
    expect(box.height).toBeCloseTo(normal.height, 0)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(1440)
    expect(box.y + box.height).toBeLessThanOrEqual(1000)
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
  }
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'image')!
    const row = node.layout.rows.find((item) => item.kind === 'widget')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const top = canvas.height - row.height * 2 - 12
    renderer.setViewport({ x: 240 - node.x * 2, y: top - (node.y + row.y) * 2, scale: 2 })
    return { x: canvas.left + 240 + node.layout.width, y: canvas.top + top + row.height }
  })
  await page.mouse.click(point.x, point.y)
  await expect(popup.getByRole('button', { name: 'Browse folders', exact: true })).toBeVisible()
  const box = (await popup.boundingBox())!
  const field = (await page.locator('.dinkster-canvas-field-row').boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(field.y + 1)
  expect(box.x).toBeCloseTo(field.x, 0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  await page.screenshot({ path: testInfo.outputPath('asset-list-bottom-edge-dark.png') })
})

test('refused file notes retain specific reasons and keep Details usable on narrow nodes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let knownReason = true
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mounts: [] } }))
  await page.route('/api/assets/media*', (route) => route.fulfill({ status: 400,
    json: knownReason ? { message: 'Unsupported image' } : {},
  }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'file-note-reasons', schemaWire: 2 },
    nodes: { File: { schemaVersion: 2, displayName: 'File', body: [
      { kind: 'input', id: 'file', type: { kind: 'concrete', types: ['ASSET'] },
        widget: { type: 'ASSET', kind: 'media/image', accept: ['image/png'], allowUpload: true },
        sourceFilename: { kind: 'media/image', category: 'input' } },
    ] } },
  } }))
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'file-note-reasons', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { file: { id: 'file', type: 'File', values: { file: null } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { file: { position: { x: 100, y: 100 }, size: { width: 360, height: 0 } } } } } },
    }, 'File')
    app.dock.setOpen('right', false)
    window.__dinksterTest!.renderer!.setViewport({ x: 240, y: 150, scale: 1 })
  })
  const upload = async () => {
    const point = await page.waitForFunction(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'file')
      const row = node?.layout.rows.find((item) => item.kind === 'widget')
      if (!node || !row) return undefined
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
      return { x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
        y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y }
    })
    const { x, y } = (await point.jsonValue())!
    await page.mouse.click(x, y)
    const quickList = page.locator('[data-editor-surface="asset-quick-list"]')
    await expect(quickList.getByRole('textbox')).toBeVisible()
    await quickList.locator('input[type=file]').setInputFiles({ name: 'refused.png', mimeType: 'image/png', buffer: Buffer.from('refused-image') })
    await expect(page.getByTestId('asset-field-import-status')).toHaveAttribute('data-phase', 'refused')
  }
  await upload()
  const note = page.getByTestId('asset-field-import-status')
  const summary = note.locator('.dinkster-canvas-editor-note-summary')
  const details = note.getByRole('button', { name: 'Details', exact: true })
  const popup = page.locator('.dinkster-canvas-editor-problem-note')
  for (const width of [360, 160, 360]) {
    await page.evaluate((width) => window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'view.setNodeSize',
      params: { graphId: 'g0', nodeId: 'file', size: { width, height: 0 } } }), width)
    if (width === 160) await expect(summary).toBeHidden()
    else await expect(summary).toBeVisible()
    await expect(details).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`note-${width}.png`) })
    await details.click()
    await expect(popup).toContainText('File not added')
    await expect(popup).toContainText('Unsupported image')
    await expect(popup).not.toContainText('The action could not be completed.')
    await page.screenshot({ path: testInfo.outputPath(`details-${width}.png`) })
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
  }
  knownReason = false
  await upload()
  await details.click()
  await expect(popup).toContainText('The action could not be completed.')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.file!.values.file)).toBeNull()
})

test('file picker distinguishes empty folders, failed lists and selected-file failures', async ({ page }, testInfo) => {
  const asset = { digest: `blake3:${'b'.repeat(64)}`, name: 'selected.png', size: 42, mediaType: 'image/png', virtualPath: 'mounts/pictures/selected.png' }
  let kind = 'media/image'
  let mountsFail = false
  let previewFails = false
  let locationsFail = false
  let storageFails = false
  let listedMount = false
  let entriesFail = false
  const mount = { id: 'pictures', path: '/pictures', mode: 'readwrite', state: 'ready', kind: 'media/image' }
  let mountRequests = 0
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/mounts', (route) => {
    mountRequests++
    return mountsFail ? route.fulfill({ status: 503 }) : route.fulfill({ json: { mounts: listedMount ? [mount] : [] } })
  })
  await page.route('/api/assets/catalog*', (route) => route.fulfill({ json: { assets: [] } }))
  await page.route('/api/assets/availability*', (route) => route.fulfill({ json: { statuses: [] } }))
  await page.route('/api/assets/blake3%3A*', (route) => previewFails
    ? route.fulfill({ status: 503 }) : route.fulfill({ status: 404 }))
  await page.route('/api/mounts/locations*', (route) => new URL(route.request().url()).searchParams.has('digest')
    ? locationsFail ? route.fulfill({ status: 503 }) : route.fulfill({ json: { locations: [] } })
    : storageFails ? route.fulfill({ status: 503 }) : route.fulfill({ json: {
      mounts: listedMount ? [mount] : [], activeMounts: listedMount ? [mount] : [], ...(listedMount ? { importMount: mount.id } : {}),
    } }))
  await page.route('**/api/mounts/*/entries*', (route) => entriesFail
    ? route.fulfill({ status: 503 }) : route.fulfill({ json: { entries: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'picker-folder-messages', schemaWire: 2 },
    nodes: { File: { schemaVersion: 2, displayName: 'File', body: [
      { kind: 'input', id: 'file', type: { kind: 'concrete', types: ['ASSET'] },
        widget: { type: 'ASSET', kind, accept: [], ...(!kind.startsWith('model/') ? { allowUpload: true } : {}) },
        ...(!kind.startsWith('model/') ? { sourceFilename: { kind, category: 'input' } } : {}),
      },
    ] } },
  } }))
  const open = async (selected = false) => {
    await page.goto('/?dinksterTheme=dark')
    await waitForWorkspaceReady(page, 1)
    await page.evaluate(async ({ asset, selected }) => {
      const app = window.__dinksterTest!.app
      await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'picker-folder-messages', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: { file: { id: 'file', type: 'File', values: { file: selected ? asset : null } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
        view: { graphs: { g0: { nodes: { file: { position: { x: 100, y: 100 } } } } } },
      }, 'File')
      app.dock.setOpen('right', false)
    }, { asset, selected })
    const point = await page.waitForFunction(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'file')
      const row = node?.layout.rows.find((item) => item.kind === 'widget')
      const canvas = document.querySelector('[data-testid="graph-canvas"]')!
      const bounds = canvas.getBoundingClientRect()
      if (!node || !row || !bounds.width) return undefined
      renderer.setViewport({ x: bounds.width / 2 - node.x - node.layout.width / 2, y: bounds.height / 2 - node.y - row.y - row.height / 2, scale: 1 })
      const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2
      return document.elementFromPoint(x, y) === canvas ? { x, y } : undefined
    })
    const { x, y } = (await point.jsonValue())!
    await page.mouse.click(x, y)
    const browse = page.getByRole('button', { name: 'Browse folders', exact: true })
    if (await browse.isVisible()) await browse.click()
    await expect(page.getByTestId('asset-editor')).toBeVisible()
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    for (kind of ['media/image', 'media/video', 'media/audio', 'model/checkpoint']) {
      await open()
      const list = page.locator('.asset-browser-section')
      await expect(list.getByRole('status')).toHaveText(kind.startsWith('model/') ? 'No model folders' : 'No folders to browse')
      if (kind === 'media/image' || kind.startsWith('model/'))
        await page.screenshot({ path: testInfo.outputPath(`empty-${kind.startsWith('model/') ? 'models' : 'pictures'}-${width}.png`) })
    }
    kind = 'media/image'
    storageFails = true
    await open()
    let editor = page.getByTestId('asset-editor')
    await expect(editor.getByRole('alert')).toHaveText('Could not load storage settings Try again')
    await expect(editor.getByTestId('asset-upload-trigger')).toHaveCount(0)
    await expect(editor.getByRole('button', { name: 'Change', exact: true })).toHaveCount(0)
    await expect(editor.locator('.asset-import-line')).toHaveText('')
    await page.screenshot({ path: testInfo.outputPath(`storage-failed-${width}.png`) })
    storageFails = false
    await editor.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(editor.getByTestId('upload-destination-summary')).toContainText('The imports folder cannot be used. Choose another folder.')
    await expect(editor.getByTestId('asset-upload-trigger')).toHaveCount(0)
    await expect(editor.getByRole('button', { name: 'Change', exact: true })).toBeVisible()
    await expect(editor.getByRole('alert')).toHaveCount(0)
    mountsFail = true
    previewFails = true
    locationsFail = true
    storageFails = true
    await page.evaluate(() => (window.__dinksterTest!.app.backends.get()[0]!.connection as DinksterConnection).disconnect())
    await expect(editor.locator('.asset-browser-section').getByRole('status')).toHaveText('The backend is not connected.')
    await expect(editor.getByRole('alert')).toHaveCount(0)
    await expect(editor.getByTestId('asset-selection-summary')).toHaveCount(0)
    await expect(editor.getByTestId('asset-upload-trigger')).toHaveCount(0)
    await expect(editor).not.toContainText('Could not load')
    const offlineBody = await editor.locator('.asset-editor-body').boundingBox()
    const offlineList = await editor.locator('.asset-browser-section').boundingBox()
    expect(offlineList!.width).toBeCloseTo(offlineBody!.width, 0)
    await page.screenshot({ path: testInfo.outputPath(`backend-offline-${width}.png`) })
    mountsFail = false
    previewFails = false
    locationsFail = false
    storageFails = false
    const beforeReconnect = mountRequests
    await page.evaluate(() => (window.__dinksterTest!.app.backends.get()[0]!.connection as DinksterConnection).connect())
    await expect(editor.locator('.asset-browser-section').getByRole('status')).toHaveText('No folders to browse')
    await expect(editor.getByTestId('upload-destination-summary')).toContainText('The imports folder cannot be used. Choose another folder.')
    await expect(editor.getByTestId('asset-upload-trigger')).toHaveCount(0)
    expect(mountRequests).toBeGreaterThan(beforeReconnect)
    listedMount = true
    entriesFail = true
    await open()
    editor = page.getByTestId('asset-editor')
    await expect(editor.getByRole('alert')).toHaveText('Could not load files Try again')
    await expect(editor.getByTestId('asset-upload-trigger')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`list-only-failed-${width}.png`) })
    listedMount = false
    entriesFail = false
    mountsFail = true
    previewFails = true
    locationsFail = true
    await open(true)
    editor = page.getByTestId('asset-editor')
    const list = editor.locator('.asset-browser-section')
    await expect(list.getByRole('alert')).toHaveText('Could not load files Try again')
    await expect(editor.getByTestId('asset-error')).toHaveCount(0)
    await expect(editor.locator('.asset-selection-content')).toContainText('Could not load preview')
    await expect(editor.getByTestId('asset-file-location')).toContainText('Could not load assets')
    await page.screenshot({ path: testInfo.outputPath(`failed-files-${width}.png`) })
    mountsFail = false
    const retry = list.getByRole('button', { name: 'Try again', exact: true })
    if (width === 1440) await retry.click()
    else { await retry.focus(); await page.keyboard.press('Enter') }
    await expect(list.getByRole('status')).toHaveText('No folders to browse')
    await expect(list.getByRole('alert')).toHaveCount(0)
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.file!.values.file)).toEqual(asset)
    previewFails = false
    locationsFail = false
  }
})

test('native source choices preserve names, cancel, unavailable values and backend failures', async ({ page }, testInfo) => {
  let fail = false
  const queries: string[] = []
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'source-choice-contract', schemaWire: 2 },
    nodes: { SourceChoice: { schemaVersion: 2, displayName: 'Source choice', body: [
      { kind: 'input', id: 'source', type: { kind: 'concrete', types: ['COMBO'] }, default: 'old/source', widget: { type: 'ASSET', accept: [], kind: 'directory/dataset', selection: true } },
    ] } },
  } }))
  await page.route('/api/assets/selections*', (route) => {
    queries.push(route.request().url())
    return fail ? route.fulfill({ status: 503 }) : route.fulfill({ json: { kind: 'directory/dataset', options: [
      { name: 'datasets/portraits', shape: 'directory' }, { name: 'datasets/landscapes', shape: 'directory' },
    ] } })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'source-choice', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { source: { id: 'source', type: 'SourceChoice', values: { source: 'old/source' } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { source: { position: { x: 100, y: 100 } } } } } },
    }, 'Source choices')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const value = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.source!.values.source)
  const open = async () => {
    const point = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((node) => node.id === 'source')!
      const row = node.layout.rows.find((row) => row.kind === 'widget')!
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
      return { x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x, y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y }
    })
    await page.mouse.click(point.x, point.y)
    await expect(page.getByTestId('asset-selection-editor')).toBeVisible()
  }
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  await open()
  await expect(page.getByTestId('asset-selection-editor')).toContainText('old/source')
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toBeDisabled()
  await expect(page.locator('[data-entry="datasets/portraits"]')).toBeVisible()
  await expect(page.locator('[data-entry="datasets/landscapes"]')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('source-choice-options.png') })
  await page.locator('[data-entry="datasets/landscapes"]').click()
  await page.setViewportSize({ width: 430, height: 600 })
  await page.getByTestId('asset-selection-editor').hover({ position: { x: 5, y: 5 } })
  await page.mouse.wheel(0, 1200)
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport()
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('source-choice-short.png') })
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await value()).toBe('old/source')
  await page.setViewportSize({ width: 1440, height: 900 })
  await open()
  await page.locator('[data-entry="datasets/portraits"]').click()
  await page.getByRole('button', { name: 'Use selection', exact: true }).click()
  expect(await value()).toBe('datasets/portraits')
  expect(new URL(queries[0]!).searchParams.get('kind')).toBe('directory/dataset')
  expect(new URL(queries[0]!).searchParams.get('project')).toBe('default')
  await open()
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('source-choice-ready.png') })
  await page.keyboard.press('Escape')
  fail = true
  await open()
  await expect(page.getByTestId('asset-selection-editor').getByRole('alert')).toHaveText('Could not load assets Try again')
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('source-choice-error.png') })
  await page.keyboard.press('Escape')
  expect(await value()).toBe('datasets/portraits')
})

test('VAE source picker preserves file identity and rejects closed-editor and stale-schema replies', async ({ page }, testInfo) => {
  const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'explicit.vae', size: 42, mediaType: 'application/octet-stream', virtualPath: 'mounts/vae/explicit.vae' }
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let releaseStale!: () => void
  const staleGate = new Promise<void>((resolve) => { releaseStale = resolve })
  let mode: 'closed' | 'ready' | 'stale' | 'new' = 'closed'
  let closedStarted = false
  let staleStarted = false
  let closedFinished = false
  let staleFinished = false
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'vae-source-contract', schemaWire: 2 },
    nodes: { VaeSource: { schemaVersion: 2, displayName: 'VAE source', body: [
      { kind: 'input', id: 'source', type: { kind: 'union', types: ['COMBO', 'ASSET'] }, widget: { type: 'ASSET', accept: [], kind: 'model/vae', selection: true } },
    ] } },
  } }))
  await page.route('/api/assets/selections*', async (route) => {
    const requestMode = mode
    if (requestMode === 'closed') { closedStarted = true; await gate }
    if (requestMode === 'stale') { staleStarted = true; await staleGate }
    await route.fulfill({ json: { kind: 'model/vae', options: requestMode === 'closed'
      ? [{ name: 'late/retired.vae', shape: 'file' }]
      : requestMode === 'new' ? [{ name: 'new-epoch.vae', shape: 'file' }]
      : [{ name: 'pixel_space', shape: 'literal' }, { name: 'paired/taesd', shape: 'pair' }, { name: 'nested/new.vae', shape: 'file' }],
    } })
    if (requestMode === 'closed') closedFinished = true
    if (requestMode === 'stale') staleFinished = true
  })
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async (asset) => {
    await window.__dinksterTest!.app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'vae-source', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { source: { id: 'source', type: 'VaeSource', values: { source: asset } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { source: { position: { x: 100, y: 100 } } } } } },
    }, 'VAE sources')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, asset)
  const value = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.source!.values.source)
  const open = async () => {
    const point = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((node) => node.id === 'source')!
      const row = node.layout.rows.find((row) => row.kind === 'widget')!
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
      return { x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x, y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y }
    })
    await page.mouse.click(point.x, point.y)
    const back = page.getByRole('button', { name: 'Back to source options', exact: true })
    if (await back.isVisible()) await back.click()
    await expect(page.getByTestId('asset-selection-editor')).toBeVisible()
  }
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  await open()
  await expect.poll(() => closedStarted).toBe(true)
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  expect(await value()).toEqual(asset)
  mode = 'ready'
  await open()
  await expect(page.locator('[data-entry="pixel_space"]')).toBeVisible()
  await expect(page.locator('[data-entry="paired/taesd"]')).toBeVisible()
  await expect(page.locator('[data-entry="nested/new.vae"]')).toBeVisible()
  release()
  await expect.poll(() => closedFinished).toBe(true)
  await expect(page.locator('[data-entry="late/retired.vae"]')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('vae-reference-and-source-options.png') })
  await page.locator('[data-entry="paired/taesd"]').click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await value()).toEqual(asset)
  await open()
  await page.locator('[data-entry="pixel_space"]').click()
  await page.getByRole('button', { name: 'Use selection', exact: true }).click()
  expect(await value()).toBe('pixel_space')
  mode = 'stale'
  await open()
  await expect.poll(() => staleStarted).toBe(true)
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toHaveCount(0)
  mode = 'new'
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.refreshBackendSchemas(app.backendForTab(app.activeTab()!))
  })
  await expect(page.locator('[data-entry="new-epoch.vae"]')).toBeVisible()
  await expect(page.locator('[data-entry="pixel_space"]')).toHaveCount(0)
  releaseStale()
  await expect.poll(() => staleFinished).toBe(true)
  await expect(page.locator('[data-entry="new-epoch.vae"]')).toBeVisible()
  await expect(page.locator('[data-entry="pixel_space"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toBeDisabled()
  await page.locator('[data-entry="new-epoch.vae"]').click()
  await page.getByRole('button', { name: 'Use selection', exact: true }).click()
  expect(await value()).toBe('new-epoch.vae')
})

test('picker location failures leave retry and clear actions readable and usable', async ({ page }, testInfo) => {
  const asset = { digest: `blake3:${'a'.repeat(64)}`, name: 'selected.png', size: 42, mediaType: 'image/png', virtualPath: 'mounts/pictures/selected.png' }
  let locationRequests = 0
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route(/\/api\//, (route) => {
    if (route.request().url().includes('/locations')) locationRequests++
    return route.fulfill({ status: 503 })
  })
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mounts: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'picker-error-actions', schemaWire: 2 },
    nodes: { Picture: { schemaVersion: 2, displayName: 'Picture', body: [
      { kind: 'input', id: 'image', type: { kind: 'concrete', types: ['ASSET'] }, widget: { type: 'ASSET', kind: 'media/image', accept: ['image/png'] } },
    ] } },
  } }))
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async (asset) => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'picker-error-actions', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { picture: { id: 'picture', type: 'Picture', values: { image: asset } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { picture: { position: { x: 100, y: 100 } } } } } },
    }, 'Picture')
    app.dock.setOpen('right', false)
  }, asset)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const point = await page.waitForFunction(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'picture')
      const row = node?.layout.rows.find((item) => item.kind === 'widget')
      const canvas = document.querySelector('[data-testid="graph-canvas"]')!
      const bounds = canvas.getBoundingClientRect()
      if (!node || !row || !bounds.width) return undefined
      renderer.setViewport({ x: bounds.width / 2 - node.x - node.layout.width / 2, y: bounds.height / 2 - node.y - row.y - row.height / 2, scale: 1 })
      const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2
      return document.elementFromPoint(x, y) === canvas ? { x, y } : undefined
    })
    const coordinates = (await point.jsonValue())!
    await page.mouse.click(coordinates.x, coordinates.y)
    await page.getByRole('button', { name: 'Browse folders', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Choose image', exact: true })
    const clear = dialog.getByRole('button', { name: 'Clear selection', exact: true })
    const retry = dialog.getByTestId('asset-file-location').getByRole('button', { name: 'Try again', exact: true })
    await expect(retry).toBeVisible()
    await expect(clear).toBeVisible()
    await expect.poll(() => clear.evaluate((button) => {
      const card = button.closest('.asset-selection-summary')!.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(button)
      const text = range.getBoundingClientRect()
      return text.left >= card.left && text.right <= card.right && text.width <= button.clientWidth + 1
    })).toBe(true)
    await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`picker-error-${width}.png`) })
    const requests = locationRequests
    if (width === 1440) await retry.click()
    else { await retry.focus(); await page.keyboard.press('Enter') }
    await expect.poll(() => locationRequests).toBe(requests + 1)
    if (width === 1440) await clear.click()
    else { await clear.focus(); await page.keyboard.press('Enter') }
    await expect(clear).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.picture!.values.image)).toEqual(asset)
  }
})
