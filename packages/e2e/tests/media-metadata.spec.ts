import { readFile } from 'node:fs/promises'
import { expect, executionDetails, mockOutputImages, mockProjectPacks, waitForWorkspaceReady, nativeAppViewTest as test } from './fixtures.js'

const descriptors = {
  image: { typeId: 'comfy.IMAGE', fingerprint: 'image-source', meta: { channels: { layout: 'rgba', alpha: 'straight' }, dtype: 'float32', color: { primaries: 1, transfer: 13, range: 2 }, storage_dtype: 'fp32' } },
  video: { typeId: 'VIDEO', fingerprint: 'video-source', meta: { container: 'mkv', probe: { video_codec: 'hevc', pix_fmt: 'yuv420p10le', alpha: false, bit_depth: 10, color_space: 'HDR PQ' }, effective: { width: 320, height: 200, duration: [7, 2], fps: [30000, 1001], frame_count: 105 } } },
}

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\//, (route) => route.fulfill({ status: 404, json: { error: 'Not part of this isolated fixture' } }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404, body: 'isolated test' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'test' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'media-test', schemaWire: 2 }, nodes: {} } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
})

for (const [colorTransform, video] of [[undefined, false], ['PQ to sRGB', false], [undefined, true]] as const)
test(`shows transparent pixels without changing source bytes, server conversion ${colorTransform ?? 'absent'}, video poster ${video}`, async ({ page }, testInfo) => {
  if (video) await page.addInitScript(() => { Object.defineProperty(window, 'OffscreenCanvas', { value: undefined }) })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined)).toBe(true)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 200
    const context = canvas.getContext('2d')!
    context.fillStyle = '#f43f5e'
    context.fillRect(60, 40, 120, 120)
    context.fillStyle = '#3b82f680'
    context.fillRect(140, 70, 120, 90)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await mockOutputImages(page, (route) => route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }))
  const requests: string[] = []
  const descriptor = video ? descriptors.video : descriptors.image
  await page.route('**/api/values?*', (route) => {
    const url = new URL(route.request().url())
    const kind = url.searchParams.get('rendition')
    if (kind !== null) requests.push(kind)
    if (video && kind === 'preview') return route.fulfill({ status: 406, json: {
      available: false, reason: 'unavailable-rendition', error: 'Preview encoder unavailable',
    } })
    return url.searchParams.has('rendition')
      ? route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64'), headers: {
          'X-Dinkster-Fingerprint': descriptor.fingerprint, 'X-Dinkster-Rendition': video ? 'poster' : 'png',
          ...(colorTransform === undefined ? {} : { 'X-Dinkster-Color-Transform': colorTransform }),
        } })
      : route.fulfill({ json: { available: true, descriptor, renditions: video ? [
          { kind: 'original', mime: 'video/x-matroska', default: true },
          { kind: 'preview', mime: 'video/mp4' }, { kind: 'poster', mime: 'image/png' },
        ] : [{ kind: 'png', mime: 'image/png', default: true }] } })
  })
  await page.evaluate(async ({ converted, descriptor }) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'TransparentMediaTest', displayName: 'Transparent image', category: 'test', source: 'v3', isOutputNode: true,
      emitsPreviews: true,
      body: [{ kind: 'output', id: 'images', type: { kind: 'concrete', name: descriptor.typeId }, preview: true }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'transparent-media', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Transparent media', nodes: { image: { id: 'image', type: 'TransparentMediaTest', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { image: { position: { x: 80, y: 80 }, size: { width: 400, height: 320 } } } } } },
      ext: { 'dinkster.exposedPreviews': [{ graphId: 'g0', nodeId: 'image' }] },
    }, 'Transparent media')
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(JSON.stringify(compiled?.diagnostics))
    const ref = { connection: compiled.artifact.connection, prompt: 'transparent-media-run' }
    const store = app.store as unknown as { register(ref: unknown, artifact: unknown, now: number): void; apply(event: unknown): void }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({ kind: 'nodeStates', execution: ref, timestamp: Date.now(), nodes: { image: { state: 'done' } } })
    const digest = `blake3:${'a'.repeat(64)}`
    store.apply({ kind: 'nodeOutput', execution: ref, runtimeNodeId: 'image', timestamp: Date.now(), output: { images: converted ? descriptor : {
      typeId: 'ASSET', fingerprint: digest, meta: { digest, mediaType: 'image/png', name: 'transparent.png' },
    } } })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, { converted: colorTransform !== undefined || video, descriptor })
  await page.waitForFunction(() => 'previewHeight' in window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes.image!)
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  const outputs = await page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'transparent-media-run')!.outputs)
  await page.locator('.dock-zone').getByRole('tab', { name: 'Runs', exact: true }).click()
  await executionDetails(page.getByTestId('runs-panel').getByTestId('execution-row').first())
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['image']?.width)).toBe(320)
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['image']?.colorTransform)).toBe(colorTransform)
  await page.screenshot({ path: testInfo.outputPath('transparent-canvas-output.png') })
  if (colorTransform === undefined && !video) {
    await expect(page.locator('.output-thumbnail img')).toBeVisible()
    await page.locator('.output-thumbnail').click()
    await expect(page.getByTestId('output-viewer-image')).toBeVisible()
    await page.getByTestId('output-viewer').screenshot({ path: testInfo.outputPath('transparent-viewer.png') })
    await page.keyboard.press('Escape')
  }
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  const preview = video
    ? page.getByTestId('app-preview-row').locator('.video-preview-picture img')
    : page.getByTestId('app-preview-image')
  await expect(preview).toBeVisible()
  await expect(preview).toHaveCSS('background-image', /conic-gradient/)
  const alpha = await preview.evaluate((element) => {
    const canvas = element instanceof HTMLCanvasElement ? element : document.createElement('canvas')
    if (element instanceof HTMLImageElement) {
      canvas.width = element.naturalWidth
      canvas.height = element.naturalHeight
      canvas.getContext('2d')!.drawImage(element, 0, 0)
    }
    return canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data[3]
  })
  expect(alpha).toBe(0)
  if (colorTransform !== undefined) await expect(page.getByTestId('app-preview-color-transform')).toHaveText(`Preview color: ${colorTransform}`)
  if (colorTransform !== undefined || video) {
    await preview.hover()
    const link = page.getByTestId('app-preview-download')
    await expect(link).toHaveAccessibleName('Download')
    const pending = page.waitForEvent('download')
    await link.click()
    const downloaded = await pending
    expect(await readFile(await downloaded.path(), 'base64')).toBe(png)
  }
  if (video) {
    expect(requests).toContain('preview')
    expect(requests).toContain('poster')
    expect(requests.every((kind) => kind === 'preview' || kind === 'poster')).toBe(true)
  }
  await page.getByTestId('app-preview-row').screenshot({ path: testInfo.outputPath('transparent-app-view.png') })
  if (video) {
    await expect(page.getByTestId('app-preview-row').getByRole('status', { name: 'Playback unavailable. Showing a still frame.' })).toBeVisible()
    await expect(page.getByTestId('app-preview-row').locator('.video-preview-picture')).toHaveCSS('background-image', 'none')
  }
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  expect(await page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'transparent-media-run')!.outputs)).toEqual(outputs)
  expect(errors).toEqual([])
})
