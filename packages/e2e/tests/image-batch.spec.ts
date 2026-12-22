import { expect, nativeAppViewTest as test } from './fixtures.js'
import { parseDinksterNodes, type NodeSchema } from '@dinkster/core'
import recordedEditsCatalog from '../../core/fixtures/recorded-edits-catalog.json' with { type: 'json' }

for (const kind of ['IMAGE', 'POINTS'] as const) for (const nested of kind === 'POINTS' ? [false] : [false, true]) for (const batchSupported of kind === 'POINTS' ? [true] : [false, true]) test(`${kind} batch in Canvas and App View (nested list: ${nested}, batch capability: ${batchSupported})`, async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(/\/api\//, (route) => route.fulfill({ status: 404, json: { error: 'Isolated fixture' } }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'test' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'image-test', schemaWire: 2 }, nodes: {} } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined)).toBe(true)
  const pngs = await page.evaluate((grayAlpha) => Array.from({ length: 9 }, (_, index) => {
    const canvas = document.createElement('canvas')
    canvas.width = 480; canvas.height = 300
    const context = canvas.getContext('2d')!
    context.fillStyle = (grayAlpha ? ['#333333cc', '#555555cc', '#777777cc'] : ['#0f766e', '#1d4ed8', '#9f1239'])[index % 3]!
    context.fillRect(0, 0, 480, 300)
    context.fillStyle = '#ffffff'; context.font = 'bold 42px sans-serif'
    context.fillText(`Batch image ${index + 1}`, 65, 160)
    return canvas.toDataURL('image/png').split(',')[1]!
  }), nested)
  const typeId = kind === 'POINTS' ? 'POINTS' : 'comfy.IMAGE'
  const imageDescriptor = { typeId, fingerprint: 'immutable-batch', meta: kind === 'POINTS' ? {
    frameCount: 9, width: 480, height: 300,
  } : {
    shape: nested ? [9, 6000, 9600, 2] : [9, 300, 480, 3],
    channels: nested ? { layout: 'gray_alpha', alpha: 'straight' } : { layout: 'rgb', alpha: 'none' },
    dtype: 'float32', storage_dtype: 'fp32', color: { primaries: 9, transfer: 16, range: 2 },
  } }
  const descriptor = nested ? { typeId: 'list<comfy.IMAGE>', fingerprint: 'immutable-list', length: 2, elements: [imageDescriptor, imageDescriptor] } : imageDescriptor
  const count = nested ? 18 : 9
  const colorTransform = 'PQ-to-sRGB; reinhard; reference-display'
  const requests: URL[] = []
  await page.route('**/api/values?*', (route) => {
    const url = new URL(route.request().url()); requests.push(url)
    const element = url.searchParams.get('element')
    if (!url.searchParams.has('rendition')) return route.fulfill({ json: { available: true,
      descriptor: nested && element === null ? descriptor : imageDescriptor,
      renditions: [{ kind: 'png', mime: 'image/png', default: true, ...(batchSupported ? {
        version: 'png-test-v1', parameters: ['batch'], defaults: { batch: '0' }, limits: { maxEdge: 1024 },
      } : {}) }],
    } })
    const index = Number(url.searchParams.get('batch') ?? 0)
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(pngs[index]!, 'base64'), headers: {
      ETag: `"immutable-${element}-${index}"`, 'X-Dinkster-Fingerprint': imageDescriptor.fingerprint,
      'X-Dinkster-Rendition': 'png', 'X-Dinkster-Color-Transform': colorTransform, 'X-Dinkster-Preview-Color-Space': 'sRGB',
    } })
  })
  const ref = await page.evaluate(async ({ descriptor, typeId }) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'ImageBatchTest', displayName: 'Image batch', category: 'test', source: 'v3', isOutputNode: true, emitsPreviews: true,
      body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', name: typeId }, preview: true }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'image-batch', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Image batch', nodes: { image: { id: 'image', type: 'ImageBatchTest', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { image: { position: { x: 80, y: 80 }, size: { width: 460, height: 380 } } } } } },
      ext: { 'dinkster.exposedPreviews': [{ graphId: 'g0', nodeId: 'image' }] },
    }, 'Image batch')
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(JSON.stringify(compiled?.diagnostics))
    const ref = { connection: compiled.artifact.connection, prompt: 'image-batch-run' }
    const store = app.store as unknown as { register(ref: unknown, artifact: unknown, now: number): void; apply(event: unknown): void }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({ kind: 'nodeStates', execution: ref, timestamp: Date.now(), nodes: { image: { state: 'done', outputs: { image: descriptor } } } })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    return ref
  }, { descriptor, typeId })
  if (kind === 'IMAGE' && batchSupported) await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getNodePreviews()['image']?.image !== undefined,
  )).toBe(true)
  await page.evaluate(({ ref, descriptor }) => {
    const store = window.__dinksterTest!.app.store as unknown as { apply(event: unknown): void }
    store.apply({ kind: 'nodeOutput', execution: ref, runtimeNodeId: 'image', timestamp: Date.now(), output: { image: descriptor } })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  }, { ref, descriptor })
  if (batchSupported) await expect.poll(() => page.evaluate(() =>
    typeof window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs['g0']?.nodes['image']?.previewHeight,
  )).toBe('number')
  const before = await page.evaluate(() => ({
    doc: window.__dinksterTest!.app.activeTab()!.store.doc,
    outputs: [...window.__dinksterTest!.app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'image-batch-run')!.outputs,
  }))
  const pager = page.getByTestId('node-output-pager')
  if (!batchSupported) {
    const reason = 'Image batch preview is unavailable because the engine does not advertise the PNG batch parameter.'
    await expect(pager.getByRole('alert')).toHaveText(reason)
    await expect(pager.getByRole('button')).toHaveCount(0)
    // The caption row paints the same reason.
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['image']?.statusMessage)).toBe(reason)
    await page.screenshot({ path: testInfo.outputPath('canvas-unsupported-batch.png') })
    await page.getByTestId('views-switcher').click()
    await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
    await expect(page.getByTestId('app-preview-row').getByRole('alert')).toHaveText(reason)
    await expect(page.getByRole('button', { name: 'Open image', exact: true })).toHaveCount(0)
    await page.getByTestId('app-preview-row').screenshot({ path: testInfo.outputPath('app-unsupported-batch.png') })
    expect(requests.some((url) => url.searchParams.has('rendition') || url.searchParams.has('batch'))).toBe(false)
    expect(errors).toEqual([])
    return
  }
  await expect(pager).toContainText(`1/${count}`)
  const pagerControls = pager.getByRole('group', { name: 'Image batch execution images' })
  // The controls sit in the "Preview" heading row, at rest and under the pointer; none is over the picture.
  const headingRow = async () => {
    const [controls, area] = await Promise.all([pagerControls.boundingBox(), pager.boundingBox()])
    return Math.round(controls!.y + controls!.height - area!.y)
  }
  // Download is drawn only while the pointer is over the preview.
  const drawnWidth = async (locator: typeof pager) => (await locator.boundingBox())?.width ?? 0
  await page.mouse.move(0, 0)
  await expect(pagerControls).toBeVisible()
  expect(await headingRow()).toBeLessThanOrEqual(22)
  await expect.poll(() => drawnWidth(pager.getByRole('link', { name: 'Download' }))).toBeLessThanOrEqual(1)
  // The buttons appear without moving the chevrons and count.
  const countAt = async () => (await pager.getByLabel(/^Image \d+ of \d+ for Image batch$/).boundingBox())!.x
  const countAtRest = await countAt()
  const pagerBox = (await pager.boundingBox())!
  await page.mouse.move(pagerBox.x + pagerBox.width / 2, pagerBox.y + pagerBox.height / 2)
  expect(await headingRow()).toBeLessThanOrEqual(22)
  await expect.poll(() => drawnWidth(pager.getByRole('link', { name: 'Download' }))).toBeGreaterThan(10)
  expect(await countAt()).toBe(countAtRest)
  const previousImage = pager.getByRole('button', { name: 'Previous image for Image batch' })
  const nextImage = pager.getByRole('button', { name: 'Next image for Image batch' })
  await previousImage.focus()
  await expect(previousImage).toBeEnabled()
  await previousImage.press('ArrowLeft')
  await expect(pager.getByRole('button', { name: `Open image ${count} of ${count} for Image batch` })).toBeVisible()
  await expect(pager).toContainText(`${count}/${count}`)
  await expect(nextImage).toBeEnabled()
  await nextImage.click()
  await expect(pager.getByRole('button', { name: `Open image 1 of ${count} for Image batch` })).toBeVisible()
  await expect(pager).toContainText(`1/${count}`)
  await nextImage.click()
  await expect(pager).toContainText(`2/${count}`)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['image']?.index)).toBe(1)
  await expect(nextImage).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(pager).toContainText(`3/${count}`)
  await expect(nextImage).toBeFocused()
  await expect(pager.getByRole('button', { name: `Open image 3 of ${count} for Image batch` })).toHaveAttribute('data-tooltip-label', 'Open image')
  await page.screenshot({ path: testInfo.outputPath('canvas-batch-pager.png') })
  for (const scale of [0.75, 0.5, 1]) {
    await page.evaluate((scale) => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale }), scale)
    await expect(pager.getByRole('button', { name: `Open image 3 of ${count} for Image batch` })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`canvas-batch-zoom-${scale}.png`) })
  }
  await pager.getByRole('button', { name: `Open image 3 of ${count} for Image batch` }).click()
  for (const view of ['Canvas', 'App View']) {
    const viewer = page.getByTestId('output-viewer')
    await expect(viewer).toBeVisible()
    await expect(viewer.getByTestId('output-viewer-image').locator('.output-preview-color')).toContainText(colorTransform)
    const strip = viewer.getByRole('list', { name: 'Results' })
    await expect(viewer.getByTestId('output-viewer-position')).toContainText(` of ${count}`)
    await expect(strip.getByRole('button', { name: new RegExp(`, 1 of ${count}$`) })).toBeVisible()
    await viewer.screenshot({ path: testInfo.outputPath(`${view}-batch-strip.png`) })
    await strip.getByRole('button', { name: new RegExp(`, 5 of ${count}$`) }).click()
    await expect(viewer.getByTestId('output-viewer-position')).toContainText(`5 of ${count}`)
    await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([]))
    await expect(strip.locator('[aria-current="true"]')).toHaveAccessibleName(new RegExp(`, 5 of ${count}$`))
    await viewer.getByRole('button', { name: 'Compare' }).click()
    await strip.getByRole('button', { name: new RegExp(`, 7 of ${count}$`) }).click()
    await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([]))
    await expect(strip.locator('[data-mark="A"]')).toHaveAccessibleName(new RegExp(`, 5 of ${count}$`))
    await expect(strip.locator('[data-mark="B"]')).toHaveAccessibleName(new RegExp(`, 7 of ${count}$`))
    const split = viewer.getByRole('slider', { name: 'Split line' })
    await split.press('Home')
    for (let i = 0; i < 35; i++) await split.press('ArrowRight')
    await expect(split).toHaveAttribute('aria-valuenow', '35')
    await expect(viewer.locator('.viewer-layer[data-clipped]')).toHaveCSS('clip-path', 'inset(0px 0px 0px 35%)')
    await viewer.screenshot({ path: testInfo.outputPath(`${view}-compare-split.png`) })
    await viewer.getByRole('button', { name: 'Side by side' }).click()
    await page.keyboard.press('ArrowLeft')
    await expect(strip.locator('[data-mark="B"]')).toHaveAccessibleName(new RegExp(`, 6 of ${count}$`))
    await expect(viewer.locator('.viewer-side img')).toHaveCount(2)
    await viewer.screenshot({ path: testInfo.outputPath(`${view}-side-by-side.png`) })
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
    if (view === 'Canvas') {
      await page.getByTestId('views-switcher').click()
      await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
      const controls = page.getByRole('group', { name: 'Image batch controls' })
      await expect(controls).toContainText(`1/${count}`)
      await expect(page.getByTestId('app-preview-row').locator('.app-view-row-head').getByRole('group', { name: 'Image batch controls' })).toBeVisible()
      await controls.getByRole('button', { name: 'Previous image', exact: true }).press('ArrowLeft')
      await expect(controls).toContainText(`${count}/${count}`)
      await controls.getByRole('button', { name: 'Next image', exact: true }).click()
      await expect(controls).toContainText(`1/${count}`)
      await controls.getByRole('button', { name: 'Next image', exact: true }).press('ArrowRight')
      await expect(controls).toContainText(`2/${count}`)
      await expect(page.getByTestId('app-preview-color-transform')).toHaveText(`Preview color: ${colorTransform}`)
      await page.getByTestId('app-preview-row').screenshot({ path: testInfo.outputPath('app-batch-pager.png') })
      if (nested) {
        await page.getByRole('button', { name: 'Toggle right rail' }).click()
        await page.setViewportSize({ width: 390, height: 844 })
      }
      await page.getByTestId('app-preview-row').hover()
      await controls.getByRole('button', { name: 'Open image', exact: true }).click()
    }
  }
  const after = await page.evaluate(() => ({
    doc: window.__dinksterTest!.app.activeTab()!.store.doc,
    outputs: [...window.__dinksterTest!.app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'image-batch-run')!.outputs,
  }))
  expect(after).toEqual(before)
  const renditions = requests.filter((url) => url.searchParams.has('rendition'))
  expect(renditions.length).toBeGreaterThan(5)
  expect(renditions.every((url) => url.searchParams.get('rendition') === 'png' && url.searchParams.get('jobId') === 'image-batch-run' && url.searchParams.get('nodeId') === 'image' && url.searchParams.get('outputId') === 'image')).toBe(true)
  expect(renditions.every((url) => (nested ? /^[01]$/.test(url.searchParams.get('element')!) : !url.searchParams.has('element')) && /^[0-8]$/.test(url.searchParams.get('batch')!))).toBe(true)
  expect(errors).toEqual([])
})

test('Save Video plays the returned batch only until the saved file arrives', async ({ page }) => {
  await page.route(/\/api\//, (route) => route.fulfill({ status: 404, json: { error: 'Isolated fixture' } }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'test' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'image-test', schemaWire: 2 }, nodes: {} } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined)).toBe(true)
  const descriptor = { typeId: 'comfy.IMAGE', fingerprint: 'saving-rate-batch', meta: { shape: [24, 48, 64, 3] } }
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 64; canvas.height = 48
    canvas.getContext('2d')!.fillRect(0, 0, 64, 48)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await page.route('**/api/values?*', (route) => new URL(route.request().url()).searchParams.has('rendition')
    ? route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') })
    : route.fulfill({ json: { available: true, descriptor, renditions: [{ kind: 'png', mime: 'image/png', default: true, parameters: ['batch'], defaults: { batch: '0' } }] } }))
  const catalog = parseDinksterNodes(recordedEditsCatalog).schemas
  const schema = catalog.get('dinkster.video.save_video')!
  const source = catalog.get('dinkster.image.empty_image')!
  await page.evaluate(async ({ schemas, descriptor }) => {
    const [schema, source] = JSON.parse(schemas) as [NodeSchema, NodeSchema]
    const app = window.__dinksterTest!.app
    app.registerSchemas([schema, source])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'saving-rate', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Saving rate', nodes: {
        source: { id: 'source', type: source.type, values: { width: 64, height: 48, batch_size: 24 } },
        save: { id: 'save', type: schema.type, values: { 'video.fps': 8 }, dynamic: { video: { selected: 'images' }, format: { selected: 'webp' } } },
      }, links: { images: { id: 'images', from: { node: 'source', port: 'IMAGE' }, to: { node: 'save', port: 'video' } } }, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: { save: { position: { x: 80, y: 80 }, size: { width: 440, height: 550 } } } } } },
    }, 'Saving rate')
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(JSON.stringify(compiled?.diagnostics))
    const ref = { connection: compiled.artifact.connection, prompt: 'saving-rate-run' }
    const store = app.store as unknown as { register(ref: unknown, artifact: unknown, now: number): void; apply(event: unknown): void }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({ kind: 'nodeStates', execution: ref, timestamp: Date.now(), nodes: { save: { state: 'done', outputs: { result: descriptor } } } })
    store.apply({ kind: 'nodeOutput', execution: ref, runtimeNodeId: 'save', timestamp: Date.now(), output: { result: descriptor } })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
    app.dock.setOpen('right', false)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, { schemas: JSON.stringify([schema, source]), descriptor })
  const pager = page.getByTestId('node-output-pager')
  const rate = pager.getByLabel('Frames per second')
  await expect(rate).toHaveAttribute('aria-valuenow', '8')
  await page.clock.install()
  for (const width of [170, 208, 440]) {
    await page.clock.resume()
    await page.evaluate(async (width) => {
      const app = window.__dinksterTest!.app
      await app.dispatchEditTo(app.activeTab()!, { command: 'view.setNodeSize', params: { graphId: 'g0', nodeId: 'save', size: { width, height: 550 } } })
    }, width)
    await expect.poll(() => page.evaluate((width) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'save')!
      return node.layout.width === Math.max(width, node.layout.minWidth)
    }, width)).toBe(true)
    const pausedAt = await page.evaluate(() => Date.now())
    await page.clock.setFixedTime(pausedAt)
    await page.clock.pauseAt(pausedAt)
    await page.clock.setSystemTime(pausedAt)
    if (width === 440) await expect(rate).toBeVisible()
    else await expect(rate).toBeHidden()
    const index = () => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['save']!.index!)
    const before = await index()
    await pager.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 3000 })
    await page.clock.runFor(250)
    await expect.poll(index).toBe((before + 2) % 24)
    await pager.getByRole('button', { name: 'Pause', exact: true }).click()
    await page.clock.runFor(250)
    expect(await index()).toBe((before + 2) % 24)
    await pager.getByRole('button', { name: 'Play', exact: true }).press('Space')
    await page.clock.runFor(125)
    await expect.poll(index).toBe((before + 3) % 24)
    await pager.getByRole('button', { name: 'Pause', exact: true }).press('Space')
  }
  await page.clock.resume()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchEditTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'save', inputId: 'video.fps', value: 12 } })
  })
  await expect(rate).toHaveAttribute('aria-valuenow', '12')
  await rate.fill('16')
  await rate.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['save']!.values)).toEqual({ 'video.fps': 16 })
  await expect(rate).toHaveAttribute('aria-valuenow', '16')
  const digest = `blake3:${'a'.repeat(64)}`
  // Two 20x12 frames at 8 fps, unlike the returned 64x48 batch or the edited rate.
  const webp = Buffer.from('UklGRoQAAABXRUJQVlA4WAoAAAACAAAAEwAACwAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAABMAAAsAAH0AAAJWUDhMDwAAAC8TwAIABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAABMAAAsAAH0AAABWUDhMDwAAAC8TwAIABxDR//4HIqL/AQA=', 'base64')
  await page.route('**/api/assets/blake3*', route => route.fulfill({ contentType: 'image/webp', body: webp }))
  await page.evaluate((digest) => {
    const { app } = window.__dinksterTest!
    const execution = app.executionsForTab(app.activeTab()!)[0]!
    const store = app.store as unknown as { hydrateArtifacts(ref: unknown, artifacts: readonly unknown[]): void }
    store.hydrateArtifacts(execution.ref, [{ nodeId: 'save', digest, name: 'animation.webp', size: 140,
      mediaType: 'image/webp', virtualPath: 'output/animation.webp' }])
  }, digest)
  await expect.poll(() => page.evaluate(() => {
    const saved = window.__dinksterTest!.renderer!.getNodePreviews()['save'] as {
      count?: number; width?: number; animation?: { fps: number }; download?: { digest?: string; name: string }
    } | undefined
    return [saved?.count, saved?.width, saved?.animation?.fps, saved?.download?.digest, saved?.download?.name]
  })).toEqual([1, 20, 8, digest, 'animation.webp'])
  await expect(rate).toBeHidden()
})
