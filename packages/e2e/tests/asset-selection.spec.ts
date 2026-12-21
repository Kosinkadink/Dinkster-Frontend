import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'
import type { DinksterConnection } from '@dinkster/client'

test('asset chooser gaps and preview resize and remember their sizes across windows and reloads', async ({ page }, testInfo) => {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502 }))
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route(/\/api\/assets\/blake3[^/]+(?:\/thumbnail)?(?:\?.*)?$/, (route) => route.fulfill({
    contentType: 'image/png', path: new URL('../fixtures/media-overlay/with_metadata.png', import.meta.url).pathname,
  }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mountChangesAllowed: false, mounts: [
    { id: 'pictures', mode: 'read', state: 'ready', kind: 'media/image' },
  ] } }))
  await page.route(/\/api\/mounts\/(?:pictures\/)?entries/, (route) => route.fulfill({ json: { entries: [
    { virtualPath: 'mounts/pictures/landscape.png', name: 'landscape.png', digest: `blake3:${'a'.repeat(64)}`,
      size: 42, mediaType: 'image/png', kind: 'media/image' },
  ] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { uploadLimits: null, version: 'asset-widths', schemaWire: 2 },
    nodes: Object.fromEntries(['ImageFile', 'AudioFile', 'ModelFile'].map((type) => [type, { schemaVersion: 2, displayName: type, body: [
      { kind: 'input', id: 'file', type: { kind: 'concrete', types: ['ASSET'] },
        widget: { type: 'ASSET', kind: type === 'ModelFile' ? 'model/checkpoint' : type === 'ImageFile' ? 'media/image' : 'media/audio',
          accept: [type === 'ModelFile' ? 'application/x-safetensors' : type === 'ImageFile' ? 'image/png' : 'audio/wav'], allowUpload: type !== 'ModelFile' },
        ...(type === 'ModelFile' ? {} : { sourceFilename: { kind: type === 'ImageFile' ? 'media/image' : 'media/audio', category: 'input' } }) },
    ] }])),
  } }))
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 3)
  const open = async (type = 'ImageFile') => {
    await page.evaluate(async (type) => {
      const app = window.__dinksterTest!.app
      await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'asset-widths', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: { file: { id: 'file', type, values: { file: null } } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
        view: { graphs: { g0: { nodes: { file: { position: { x: 100, y: 100 } } } } } },
      }, 'Asset widths')
      app.dock.setOpen('right', false)
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, type)
    const point = await page.waitForFunction(() => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'file')
      const row = node?.layout.rows.find((item) => item.kind === 'widget')
      if (!node || !row) return undefined
      const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + row.y + row.height / 2 }
    })
    const { x, y } = (await point.jsonValue())!
    await page.mouse.click(x, y)
    const browse = page.getByRole('button', { name: 'Browse', exact: true })
    if (await browse.isVisible()) await browse.click()
    await expect(page.getByTestId('asset-folders-resize')).toBeVisible()
    if (type === 'ImageFile') await page.getByRole('option', { name: /landscape\.png/ }).click()
  }
  await open()
  const columns = page.locator('.asset-chooser-columns')
  const panels = columns.locator(':scope > .dinkster-panel')
  const folders = page.getByTestId('asset-folders-resize')
  const details = page.getByTestId('asset-details-resize')
  const picture = page.locator('.asset-chooser-picture')
  const previewHandle = picture.getByRole('button', { name: 'Resize Details' })
  const reset = page.getByRole('button', { name: 'Reset spacing', exact: true })
  await expect(reset).toHaveCount(0)
  const defaultWidths = await panels.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().width))
  await expect(picture.locator('img')).toBeVisible()
  await expect.poll(() => picture.locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
  const pictureHeight = () => picture.evaluate((element) => element.getBoundingClientRect().height)
  const initialHeight = await pictureHeight()
  const expectGripBelowPicture = async () => {
    const bounds = (await picture.boundingBox())!
    const handle = (await previewHandle.boundingBox())!
    const gripHeight = await previewHandle.evaluate((element) => parseFloat(getComputedStyle(element, '::before').height))
    expect(handle.y + (handle.height - gripHeight) / 2).toBeGreaterThanOrEqual(bounds.y + bounds.height)
  }
  await expectGripBelowPicture()
  for (const [offset, delta, height] of [[-3, 80, 80], [7, 100, 180]] as const) {
    const handleBox = (await previewHandle.boundingBox())!
    const x = handleBox.x + handleBox.width / 2
    const y = handleBox.y + handleBox.height / 2 + offset
    await page.mouse.move(x, y)
    await expect(previewHandle).toHaveCSS('cursor', 'ns-resize')
    await page.mouse.down()
    await page.mouse.move(x, y + delta)
    await page.mouse.up()
    expect(await pictureHeight()).toBeCloseTo(initialHeight + height, 0)
  }
  expect(await pictureHeight()).toBeCloseTo(initialHeight + 180, 0)
  await expect(reset).toBeVisible()
  await expectGripBelowPicture()
  await expect(previewHandle).toHaveCSS('outline-style', 'none')
  expect(await previewHandle.evaluate((element) => getComputedStyle(element, '::before').outlineStyle)).toBe('none')
  await previewHandle.press('ArrowUp')
  expect(await previewHandle.evaluate((element) => getComputedStyle(element, '::before').outlineStyle)).toBe('solid')
  const rememberedHeight = await pictureHeight()
  expect(rememberedHeight).toBeCloseTo(initialHeight + 164, 0)
  const widths = () => panels.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().width))
  const capture = async (name: string) => {
    await page.mouse.move(0, 0)
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
  }
  await capture('at-rest')
  await folders.hover()
  await expect(folders).toHaveCSS('cursor', 'col-resize')
  await page.screenshot({ path: testInfo.outputPath('gap-hover.png') })
  const drag = async (side: 'folders' | 'details', delta: number) => {
    const handle = side === 'folders' ? folders : details
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2)
    await page.mouse.up()
  }
  await drag('folders', -1000)
  expect((await widths())[0]).toBe(128)
  await capture('folders-minimum')
  await drag('folders', 1000)
  expect((await widths())[1]).toBeCloseTo(384, 0)
  const search = (await columns.getByTestId('collection-search').boundingBox())!
  const view = (await columns.locator('.asset-view-switch').boundingBox())!
  expect(search.x + search.width).toBeLessThanOrEqual(view.x)
  await capture('folders-wide')
  await folders.press('Home')
  await drag('details', 1000)
  expect((await widths())[2]).toBe(192)
  await capture('details-minimum')
  await drag('details', -1000)
  expect((await widths())[1]).toBeCloseTo(384, 0)
  await capture('details-wide')
  await details.press('Home')
  await folders.press('ArrowRight')
  await details.press('ArrowLeft')
  expect(await widths()).toEqual([144, expect.any(Number), 208])
  const remembered = await widths()
  await page.getByTestId('asset-cancel').click()
  await open('AudioFile')
  expect(await widths()).toEqual(remembered)
  await capture('reopened-audio')
  await page.getByTestId('asset-cancel').click()
  await open('ModelFile')
  expect(await widths()).toEqual(remembered)
  await page.reload()
  await waitForWorkspaceReady(page, 3)
  await open()
  expect(await widths()).toEqual(remembered)
  expect(await pictureHeight()).toBeCloseTo(rememberedHeight, 0)
  await capture('reloaded-image')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(folders).toHaveCount(0)
  await expect(details).toHaveCount(0)
  const stacked = await panels.all()
  for (const panel of stacked) expect((await panel.boundingBox())!.width).toBeGreaterThan(300)
  await capture('stacked')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(folders).toBeVisible()
  expect(await widths()).toEqual(remembered)
  await reset.click()
  await expect(reset).toHaveCount(0)
  expect(await widths()).toEqual(defaultWidths)
  expect(await pictureHeight()).toBeCloseTo(initialHeight, 0)
  await expectGripBelowPicture()
  await capture('reset-defaults')
  const minimumHandle = (await previewHandle.boundingBox())!
  await page.mouse.move(minimumHandle.x + minimumHandle.width / 2, minimumHandle.y + minimumHandle.height / 2)
  await page.mouse.down()
  await page.mouse.move(minimumHandle.x + minimumHandle.width / 2, minimumHandle.y - 1000)
  await page.mouse.up()
  expect(await pictureHeight()).toBe(40)
  await expectGripBelowPicture()
  await expect(previewHandle).toHaveCSS('outline-style', 'none')
  expect(await previewHandle.evaluate((element) => getComputedStyle(element, '::before').outlineStyle)).toBe('none')
  await capture('preview-minimum')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(reset).toBeVisible()
  await capture('stacked-reset')
  await reset.click()
  await expect(reset).toHaveCount(0)
  await capture('stacked-defaults')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await waitForWorkspaceReady(page, 3)
  await open()
  expect(await widths()).toEqual(defaultWidths)
  await expect.poll(pictureHeight).toBeCloseTo(initialHeight, 0)
  await expect(reset).toHaveCount(0)
})

test('node-opened asset lists keep screen size at every canvas zoom', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mountChangesAllowed: false, mounts: [
    { id: 'pictures', mode: 'read', state: 'ready', kind: 'media/image' },
  ] } }))
  await page.route(/\/api\/mounts\/(?:pictures\/)?entries/, (route) => route.fulfill({ json: { entries: [
    { virtualPath: 'mounts/pictures/landscape.png', name: 'landscape.png', digest: `blake3:${'a'.repeat(64)}`,
      size: 42, mediaType: 'image/png', kind: 'media/image' },
  ] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { uploadLimits: null, version: 'screen-size-lists', schemaWire: 2, mergeableTypes: ['IMAGE'] },
    nodes: { LoadImage: { schemaVersion: 2, displayName: 'Load Image', body: [
      // The engine's Load Image: its pin carries IMAGE, which is mergeable, but the field stores one file.
      { kind: 'input', id: 'image', type: { kind: 'union', types: ['ASSET', 'IMAGE'] },
        widget: { type: 'ASSET', kind: 'media/image', accept: ['image/png'], allowUpload: true },
        fileReader: { nodeType: 'LoadImage', input: 'image', output: 'IMAGE' },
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
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'image')?.layout.rows.some((row) => row.kind === 'widget'))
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
    await expect(popup.getByRole('button', { name: 'Browse', exact: true })).toBeVisible()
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
  await expect(popup.getByRole('button', { name: 'Browse', exact: true })).toBeVisible()
  await expect(popup.locator('[data-collection-state="loading"], [aria-busy="true"]')).toHaveCount(0)
  const field = (await page.locator('.dinkster-canvas-field-row').boundingBox())!
  // The list places itself again once its loaded height is known.
  await expect.poll(async () => { const placed = (await popup.boundingBox())!; return placed.y + placed.height }).toBeLessThanOrEqual(field.y + 1)
  const box = (await popup.boundingBox())!
  expect(box.x).toBeCloseTo(field.x, 0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  await page.screenshot({ path: testInfo.outputPath('asset-list-bottom-edge-dark.png') })
})

test('refused file notes retain specific reasons and keep Details usable on narrow nodes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let knownReason = true
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mountChangesAllowed: false, mounts: [] } }))
  await page.route('/api/assets/media*', (route) => route.fulfill({ status: 415,
    json: knownReason ? { error: 'asset-media-unsupported-media', message: 'uploaded bytes are malformed or unsupported' } : {},
  }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { uploadLimits: null, version: 'file-note-reasons', schemaWire: 2 },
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
    await expect(popup).toContainText('The file refused.png is malformed or unsupported.')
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
  const kinds = ['media/image', 'media/video', 'media/audio', 'model/checkpoint']
  let kind = 'media/image'
  let mountsFail = false
  let previewFails = false
  let listedMount = false
  let entriesFail = false
  const mount = { id: 'pictures', path: '/pictures', mode: 'readwrite', state: 'ready', kind: 'media/image' }
  let mountRequests = 0
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/models/settings?*', (route) => route.fulfill({ json: {
    settings: { version: 1, downloadLocation: null, locations: [] }, locations: [], revision: '1', project: 'default',
    changesAllowed: false, restartRequired: false, pendingRemovals: [],
  } }))
  await page.route('/api/mounts', (route) => {
    mountRequests++
    return mountsFail ? route.fulfill({ status: 503 }) : route.fulfill({ json: { mountChangesAllowed: false, mounts: listedMount ? [mount] : [] } })
  })
  await page.route('/api/assets/catalog*', (route) => route.fulfill({ json: { assets: [] } }))
  await page.route('/api/assets/availability*', (route) => route.fulfill({ json: { statuses: [] } }))
  await page.route('/api/assets/blake3%3A*', (route) => previewFails
    ? route.fulfill({ status: 503 }) : route.fulfill({ status: 404 }))
  await page.route('/api/mounts/entries?*', (route) => entriesFail
    ? route.fulfill({ status: 503 }) : route.fulfill({ json: { entries: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { uploadLimits: null, version: 'picker-folder-messages', schemaWire: 2 },
    nodes: Object.fromEntries(kinds.map((kind) => [kind, { schemaVersion: 2, displayName: 'File', body: [
      { kind: 'input', id: 'file', type: { kind: 'concrete', types: ['ASSET'] },
        widget: { type: 'ASSET', kind, accept: [], ...(!kind.startsWith('model/') ? { allowUpload: true } : {}) },
        ...(!kind.startsWith('model/') ? { sourceFilename: { kind, category: 'input' } } : {}),
      },
    ] }])),
  } }))
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, kinds.length)
  const open = async (selected = false) => {
    const editor = page.getByTestId('asset-editor')
    if (await editor.isVisible()) {
      await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(editor).toHaveCount(0)
    }
    await page.evaluate(async ({ asset, selected, kind }) => {
      const app = window.__dinksterTest!.app
      ;(app.backends.get()[0]!.connection as DinksterConnection).invalidateMountSettings()
      await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'picker-folder-messages', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: { file: { id: 'file', type: kind, values: { file: selected ? asset : null } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
        view: { graphs: { g0: { nodes: { file: { position: { x: 100, y: 100 } } } } } },
      }, 'File')
      app.dock.setOpen('right', false)
    }, { asset, selected, kind })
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
    const browse = page.getByRole('button', { name: 'Browse', exact: true })
    if (await browse.isVisible()) await browse.click()
    await expect(page.getByTestId('asset-editor')).toBeVisible()
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    for (kind of kinds) {
      await open()
      const list = page.locator('.asset-chooser-files')
      await expect(list.getByRole('status')).toHaveText(kind.startsWith('model/') ? 'No model folders' : 'No folders to browse')
      if (kind === 'media/image' || kind.startsWith('model/'))
        await page.screenshot({ path: testInfo.outputPath(`empty-${kind.startsWith('model/') ? 'models' : 'pictures'}-${width}.png`) })
    }
    kind = 'media/image'
    await open()
    let editor = page.getByTestId('asset-editor')
    mountsFail = true
    previewFails = true
    await page.evaluate(() => (window.__dinksterTest!.app.backends.get()[0]!.connection as DinksterConnection).disconnect())
    await expect(editor.locator('.asset-chooser-files').getByRole('status')).toHaveText('The engine is not connected.')
    await expect(editor.getByRole('alert')).toHaveCount(0)
    await expect(editor.getByTestId('asset-upload-trigger')).toHaveCount(0)
    await expect(editor).not.toContainText('Could not load')
    await page.screenshot({ path: testInfo.outputPath(`backend-offline-${width}.png`) })
    mountsFail = false
    previewFails = false
    const beforeReconnect = mountRequests
    await page.evaluate(() => (window.__dinksterTest!.app.backends.get()[0]!.connection as DinksterConnection).connect())
    await expect(editor.locator('.asset-chooser-files').getByRole('status')).toHaveText('No folders to browse')
    expect(mountRequests).toBeGreaterThan(beforeReconnect)
    listedMount = true
    entriesFail = true
    await open()
    editor = page.getByTestId('asset-editor')
    await expect(editor.getByRole('alert').locator('[data-message-copy]')).toContainText('Could not load files.')
    await expect(editor.getByRole('alert').locator('.dinkster-message-detail')).toHaveText('GET /api/mounts/entries failed: 503')
    await expect(editor.getByRole('alert').locator('.dinkster-message-detail')).toBeVisible()
    await expect(editor.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled()
    await expect(editor.getByTestId('asset-upload-trigger')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`list-only-failed-${width}.png`) })
    listedMount = false
    entriesFail = false
    mountsFail = true
    previewFails = true
    await open(true)
    editor = page.getByTestId('asset-editor')
    const list = editor.locator('.asset-chooser-files')
    await expect(list.getByRole('alert')).toHaveText('Could not load files. Retry')
    await expect(editor.getByTestId('asset-error')).toHaveCount(0)
    await expect(editor.getByTestId('asset-selection-summary')).toContainText('Could not load preview')
    await page.screenshot({ path: testInfo.outputPath(`failed-files-${width}.png`) })
    mountsFail = false
    const retry = list.getByRole('button', { name: 'Retry', exact: true })
    if (width === 1440) await retry.click()
    else { await retry.focus(); await page.keyboard.press('Enter') }
    await expect(list.getByRole('status')).toHaveText('No folders to browse')
    await expect(list.getByRole('alert')).toHaveCount(0)
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.file!.values.file)).toEqual(asset)
    previewFails = false
  }
})

test('native source choices preserve names, cancel, unavailable values and backend failures', async ({ page }, testInfo) => {
  let fail = false
  const queries: string[] = []
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { uploadLimits: null, version: 'source-choice-contract', schemaWire: 2 },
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
  await expect(page.getByTestId('asset-selection-editor')).toHaveCount(0)
  expect(await value()).toBe('datasets/portraits')
  expect(new URL(queries[0]!).searchParams.get('kind')).toBe('directory/dataset')
  expect(new URL(queries[0]!).searchParams.get('project')).toBe('default')
  await open()
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('source-choice-ready.png') })
  await page.keyboard.press('Escape')
  fail = true
  await open()
  await expect(page.getByTestId('asset-selection-editor').getByRole('alert')).toHaveText('Could not load assets. Retry')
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
    schemaVersion: 1, epoch: 1, dinkster: { uploadLimits: null, version: 'vae-source-contract', schemaWire: 2 },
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
    await page.locator('.dinkster-canvas-row-popup').getByRole('button', { name: 'Browse', exact: true }).click()
    const back = page.getByRole('button', { name: 'Back to source options', exact: true })
    if (await back.isVisible()) await back.click()
    await expect(page.getByTestId('asset-selection-editor')).toBeVisible()
  }
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  await open()
  await expect.poll(() => closedStarted).toBe(true)
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toBeDisabled()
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
  await expect(page.getByTestId('asset-selection-editor')).toHaveCount(0)
  expect(await value()).toBe('pixel_space')
  mode = 'stale'
  await open()
  await expect.poll(() => staleStarted).toBe(true)
  await expect(page.getByRole('button', { name: 'Use selection', exact: true })).toBeDisabled()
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
  await expect(page.getByTestId('asset-selection-editor')).toHaveCount(0)
  expect(await value()).toBe('new-epoch.vae')
})
