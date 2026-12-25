import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect } from '../visual.js'
import { executionDetails, expectRunFailure, nativeTest as test, mockProjectPacks, waitForWorkspaceReady, type Page } from './fixtures.js'

const proofDir = resolve(import.meta.dirname, '../../../.amp/in/artifacts/native-output-preview')
const longIdentityName = `middle-${'complete-identity-'.repeat(6)}.png`

const imageOutput = (names: readonly string[]) => ({
  images: { typeId: 'list<ASSET>', elements: names.map((name, index) => {
    const digest = `blake3:${'abc'[index]!.repeat(64)}`
    return { typeId: 'ASSET', fingerprint: digest, meta: { digest, name, mediaType: 'image/png' } }
  }) },
})

async function mockBackend(page: Page): Promise<void> {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated proof' }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'output-proof', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('**/api/assets/*', async (route) => {
    const digest = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!)
    if (digest === `blake3:${'c'.repeat(64)}`) {
      void route.fulfill({ status: 404, body: 'missing proof image' })
      return
    }
    const filename = digest === `blake3:${'b'.repeat(64)}` ? longIdentityName : 'first.png'
    const color = filename === 'first.png' ? '#3b82f6' : filename.startsWith('middle-') ? '#a855f7' : '#22c55e'
    const png = await page.evaluate(({ color, filename }) => {
      const canvas = document.createElement('canvas')
      canvas.width = 960
      canvas.height = 640
      const context = canvas.getContext('2d')!
      context.fillStyle = color
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = 'white'
      context.font = '72px sans-serif'
      context.textAlign = 'center'
      context.fillText(filename.startsWith('middle-') ? 'long identity image' : filename, 480, 330)
      return canvas.toDataURL('image/png').split(',')[1]!
    }, { color, filename })
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') })
  })
}

async function installExecution(page: Page): Promise<void> {
  await page.evaluate(async (output) => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'OutputPreviewProof', displayName: 'Save Image', category: 'proof', source: 'v3', isOutputNode: true,
      body: [{ kind: 'output', id: 'images', type: { kind: 'concrete', name: 'IMAGE' } }],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'output-preview-proof', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { save: { id: 'save', type: 'OutputPreviewProof', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { save: { position: { x: 150, y: 100 }, size: { width: 520, height: 420 }, previewFolded: false } } } } },
    } as never, 'Output Preview Proof')
    const app = window.__dinksterTest!.app
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(JSON.stringify(compiled?.diagnostics))
    const ref = { connection: compiled.artifact.connection, prompt: 'output-preview-run-1' }
    const store = app.store as unknown as { register(ref: unknown, artifact: unknown, now: number): void; apply(event: unknown): void }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({ kind: 'nodeStates', execution: ref, timestamp: Date.now(), nodes: { save: { state: 'done' } } })
    store.apply({
      kind: 'nodeOutput', execution: ref, runtimeNodeId: 'save', timestamp: Date.now(),
      output,
    })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, imageOutput(['first.png', longIdentityName, 'unavailable.png']))
}

test.beforeEach(async ({ page }) => {
  mkdirSync(proofDir, { recursive: true })
  await mockBackend(page)
  await mockProjectPacks(page)
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app !== undefined)).toBe(true)
  await expect.poll(() => page.evaluate(() => {
    const backend = window.__dinksterTest?.app.backends.get()[0]
    return backend?.connection.status.get() === 'connected' && backend.schemaState.get().status === 'ready'
  })).toBe(true)
  await waitForWorkspaceReady(page)
  await installExecution(page)
  await page.locator('.dock-zone').getByRole('tab', { name: 'Runs', exact: true }).click()
  await expect(page.locator('.output-thumbnail')).toHaveCount(3)
  await expect(page.getByTestId('node-output-pager')).toHaveCount(1)
})

test('preview captions follow their node while dragging and stay behind overlapping nodes', async ({ page }) => {
  const pager = page.getByTestId('node-output-pager')
  const detail = pager.locator('.node-output-heading-detail')
  await expect(detail).toHaveText('960\u00d7640')
  const before = (await detail.boundingBox())!
  const start = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'save')!
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + 180, y: canvas.top + node.y + node.layout.headerHeight / 2 }
  })
  await page.screenshot({ path: `${proofDir}/caption-before.png` })
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 130, start.y + 75, { steps: 10 })
  await page.screenshot({ path: `${proofDir}/caption-during.png` })
  const during = (await detail.boundingBox())!
  expect(during.x - before.x).toBeCloseTo(130)
  expect(during.y - before.y).toBeCloseTo(75)
  await page.mouse.up()
  await page.screenshot({ path: `${proofDir}/caption-after.png` })
  await expect.poll(() => detail.boundingBox()).toEqual(during)
  // Browser hit testing honors clipping, including text that normally ignores pointers.
  await detail.evaluate((element) => { (element as HTMLElement).style.pointerEvents = 'auto' })
  const captionIsExposed = () => detail.evaluate((element) => {
    const box = element.getBoundingClientRect()
    return document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2).includes(element)
  })
  await expect.poll(captionIsExposed).toBe(true)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    for (const position of [{ x: 650, y: 230 }, { x: 670, y: 240 }]) {
      const result = await app.dispatchTo(app.activeTab()!, { command: 'node.add', params: {
        graphId: 'g0', type: 'OutputPreviewProof', position, values: {},
      } })
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    }
  })
  await page.mouse.move(0, 0)
  for (const scale of [1, 0.6, 1.4]) {
    await page.evaluate((scale) => window.__dinksterTest!.renderer!.setViewport({ x: -150, y: 0, scale }), scale)
    await expect.poll(captionIsExposed).toBe(false)
    await page.screenshot({ path: `${proofDir}/caption-overlap-${scale}.png` })
  }
  await detail.evaluate((element) => { (element as HTMLElement).style.removeProperty('pointer-events') })
})

test('saved output captions name files and reveal full paths without repeating the folder', async ({ page }) => {
  const short = 'mounts/output/review/pass-through_00001_.png'
  const long = `mounts/output/review/important-start-${'asymmetric-image-name-'.repeat(12)}-important-finish.png`
  const caption = page.locator('.node-output-path')
  for (const paths of [[short], [long], [short, long]]) {
    await page.evaluate((paths) => {
      const app = window.__dinksterTest!.app
      const execution = [...app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'output-preview-run-1')!
      ;(app.store as unknown as { apply(event: unknown): void }).apply({
        kind: 'nodeOutput', execution: execution.ref, runtimeNodeId: 'save', timestamp: Date.now(),
        output: { images: { typeId: 'list<ASSET>', elements: paths.map((path, index) => {
          const digest = `blake3:${'ab'[index]!.repeat(64)}`
          return { typeId: 'ASSET', fingerprint: digest, meta: {
            digest, name: path.split('/').at(-1), mediaType: 'image/png', virtualPath: path,
          } }
        }) } },
      })
    }, paths)
    await expect(caption).toBeVisible()
    const strip = (await caption.boundingBox())!
    const preview = (await page.getByTestId('node-output-pager').boundingBox())!
    expect(strip.x).toBeCloseTo(preview.x)
    expect(strip.width).toBeCloseTo(preview.width)
    expect(strip.y + strip.height).toBeCloseTo(preview.y + preview.height)
    if (paths.length === 1) {
      await expect(caption).toContainText('Saved')
      const name = caption.locator('code')
      const visibleName = name.locator('[aria-hidden="true"]').last()
      await expect(visibleName).not.toContainText('mounts/')
      if (paths[0] === short) await expect(visibleName).toHaveText('pass-through_00001_.png')
      else await expect(visibleName).toHaveText(/^\.\.\..*-important-finish\.png$/)
      await name.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(name).toBeFocused()
      await expect(page.getByRole('tooltip')).toHaveText(paths[0]!)
      await expect(page.getByRole('tooltip').getByText(paths[0]!, { exact: true })).toHaveCSS('font-family', /Noto Sans Mono/)
    } else {
      await expect(caption).toHaveText('Saved 2 files')
      await caption.hover()
      await expect(page.getByRole('tooltip')).toHaveText(`pass-through_00001_.png\n${long.split('/').at(-1)}`)
    }
    await page.keyboard.press('Escape')
    await page.mouse.move(0, 0)
  }
})

test('a chosen finished run shows four thumbnails in one row and pages the remaining images in the viewer', async ({ page }) => {
  // Isolate the rail's requests: a visible 520px canvas strip also needs all nine pictures.
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -1000, y: 0, scale: 1 }))
  await expect(page.getByTestId('node-output-pager')).toHaveCount(0)
  const requested: number[] = []
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 32
    const context = canvas.getContext('2d')!
    context.fillStyle = '#3b82f6'
    context.fillRect(0, 0, 64, 32)
    const revoked: string[] = []
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = (url) => { revoked.push(url); revoke(url) }
    ;(window as unknown as { revokedOutputUrls: string[] }).revokedOutputUrls = revoked
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  const descriptor = { typeId: 'IMAGE', fingerprint: 'native-batch', meta: { shape: [9, 32, 64, 3] } }
  await page.route('**/api/values?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    if (!query.has('rendition')) return route.fulfill({ json: {
      available: true, descriptor, renditions: [{ kind: 'png', mime: 'image/png', parameters: ['batch'] }],
    } })
    requested.push(Number(query.get('batch')))
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64'), headers: {
      'X-Dinkster-Fingerprint': 'native-batch', 'X-Dinkster-Rendition': 'png',
    } })
  })
  await page.evaluate((descriptor) => {
    const app = window.__dinksterTest!.app
    const execution = [...app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'output-preview-run-1')!
    ;(app.store as unknown as { apply(event: unknown): void }).apply({
      kind: 'nodeOutput', execution: execution.ref, runtimeNodeId: 'save', timestamp: Date.now(), output: { images: descriptor },
    })
  }, descriptor)
  const thumbnails = page.locator('.output-thumbnail')
  await expect(thumbnails).toHaveCount(4)
  await expect.poll(() => [...new Set(requested)].sort()).toEqual([0, 1, 2, 3])
  for (const image of await thumbnails.locator('img').all()) await expect(image).toHaveJSProperty('naturalWidth', 64)
  const boxes = await thumbnails.evaluateAll((elements) => elements.map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  }))
  expect(boxes[1]!.x).toBeGreaterThanOrEqual(boxes[0]!.x + boxes[0]!.width)
  expect(boxes[2]!.x).toBeGreaterThanOrEqual(boxes[1]!.x + boxes[1]!.width)
  expect(boxes[3]!.x).toBeGreaterThanOrEqual(boxes[2]!.x + boxes[2]!.width)
  for (const box of boxes) expect(Math.abs(box.y - boxes[0]!.y)).toBeLessThan(1)
  const all = page.getByRole('button', { name: 'Show all 9 outputs' })
  await expect(all).toHaveText('+5')
  await page.getByTestId('runs-panel').screenshot({ path: `${proofDir}/native-batch-four-thumbnails.png` })
  await all.click()
  const strip = page.getByTestId('output-viewer').getByRole('list', { name: 'Results' })
  await expect(page.getByTestId('output-viewer-position')).toContainText('5 of 9')
  await expect(strip.getByRole('button')).toHaveCount(9)
  await expect.poll(() => [...new Set(requested)].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  await page.getByTestId('output-viewer').screenshot({ path: `${proofDir}/native-batch-strip.png` })
  await strip.getByRole('button').last().click()
  await expect(page.getByTestId('output-viewer-position')).toContainText('9 of 9')
  await expect(page.getByTestId('output-viewer').getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  await page.getByTestId('output-viewer').screenshot({ path: `${proofDir}/native-batch-last.png` })
  await page.keyboard.press('Escape')
  await expect(all).toBeFocused()
})

test('playback stays centered and bounded across screens and app zoom while its tab fills the workspace', async ({ page }, info) => {
  const portraits = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 480; canvas.height = 960
    const context = canvas.getContext('2d')!
    context.fillStyle = '#a855f7'; context.fillRect(0, 0, 480, 960)
    context.strokeStyle = 'white'; context.lineWidth = 12; context.strokeRect(6, 6, 468, 948)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await page.route(`**/api/assets/*${'b'.repeat(64)}*`, (route) => route.fulfill({ contentType: 'image/png', body: Buffer.from(portraits, 'base64') }))
  for (const [width, height, zoom] of [[1440, 900, 1], [2560, 1440, 1], [390, 844, 1], [1366, 768, 1.25], [1366, 768, 1.5], [1366, 768, 2]] as const) {
    await page.setViewportSize({ width, height })
    await page.evaluate((zoom) => { document.documentElement.style.zoom = String(zoom) }, zoom)
    await page.locator('.output-thumbnail').first().click()
    const viewer = page.getByTestId('output-viewer')
    await expect(viewer).toBeVisible()
    const box = (await viewer.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(15)
    expect(box.y).toBeGreaterThanOrEqual(15)
    expect(box.x * 2 + box.width).toBeCloseTo(width, 0)
    expect(box.y * 2 + box.height).toBeCloseTo(height, 0)
    if (width > 700) {
      expect(box.width).toBeLessThanOrEqual(Math.min(1100 * zoom, width * 0.8) + 2)
      expect(box.height).toBeLessThanOrEqual(Math.min(760 * zoom, height * 0.8) + 2)
    }
    const strip = viewer.getByRole('list', { name: 'Results' })
    for (const item of [0, 1]) {
      await strip.getByRole('button').nth(item).click()
      const image = viewer.getByTestId('output-viewer-image').locator('img')
      await expect(image).toBeVisible()
      expect(await image.evaluate((image: HTMLImageElement) => {
        const stage = image.closest('.viewer-stage')!.getBoundingClientRect()
        const box = image.getBoundingClientRect()
        return image.naturalWidth > 0 && box.left >= stage.left && box.top >= stage.top && box.right <= stage.right && box.bottom <= stage.bottom
      })).toBe(true)
      await expect(strip.getByRole('button').nth(item)).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: info.outputPath(`bounded-${width}-${zoom}-${item === 0 ? 'landscape' : 'portrait'}.png`) })
    }
    await viewer.getByRole('button', { name: 'Info', exact: true }).click()
    await expect(viewer.locator('.asset-rail-details')).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath(`details-${width}-${zoom}.png`) })
    await viewer.getByRole('button', { name: 'Info', exact: true }).click()
    await viewer.getByRole('button', { name: 'Compare', exact: true }).click()
    await strip.getByRole('button').first().click()
    await expect(viewer.getByRole('slider', { name: 'Split line' })).toBeVisible()
    await viewer.getByRole('button', { name: 'Side by side', exact: true }).click()
    await expect(viewer.locator('.viewer-side img')).toHaveCount(2)
    expect(await viewer.evaluate((element) => {
      const title = element.querySelector('.viewer-title')!.getBoundingClientRect()
      const actions = element.querySelector('.viewer-actions')!.getBoundingClientRect()
      return title.right <= actions.left || title.bottom <= actions.top
    })).toBe(true)
    for (const image of await strip.locator('img').all()) await expect(image).toBeInViewport({ ratio: 1 })
    expect(await viewer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(`comparison-${width}-${zoom}.png`) })
    await page.keyboard.press('Escape')
  }
  await page.evaluate(() => { document.documentElement.style.zoom = '' })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.locator('.output-thumbnail').first().click()
  await page.getByTestId('output-viewer').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab', exact: true }).click()
  await expect(page.getByTestId('output-viewer')).toHaveCount(0)
  const tabViewer = page.getByTestId('viewer')
  await expect(tabViewer).toBeVisible()
  expect((await tabViewer.boundingBox())!.width).toBeGreaterThan(1100)
  await page.screenshot({ path: info.outputPath('full-workspace-tab.png') })
})

test('rail viewer and canvas paging remain ordered, accessible, ephemeral, and responsive', async ({ page }) => {
  await expect.poll(() => page.evaluate(() =>
    typeof window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs['g0']?.nodes['save']?.previewHeight,
  )).toBe('number')
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  const pictures = page.getByTestId('node-output-pager')
  await pictures.getByRole('button', { name: 'Item 2 of 3' }).click()
  await expect(pictures.locator('.node-output-count')).toHaveText('2/3')
  await pictures.press('ArrowLeft')
  await expect(pictures.locator('.node-output-count')).toHaveText('1/3')
  await expect(pictures.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  await expect(pictures.getByRole('spinbutton')).toHaveCount(0)
  await expect(pictures.getByRole('button', { name: 'More', exact: true })).toHaveCount(1)
  await pictures.press('Shift+F10')
  await expect(page.getByText('12 a second', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pictures).toBeFocused()
  const thumbnails = page.locator('.output-thumbnail')
  await expect(thumbnails.nth(0)).toHaveAttribute('aria-label', /Image 1 of 3, node save, output images, descriptor 1, first.png/)
  await expect(thumbnails.nth(1)).toHaveAttribute('aria-label', /Image 2 of 3, node save, output images, descriptor 2, middle-/)
  await expect(thumbnails.nth(1)).toHaveAccessibleName(new RegExp(longIdentityName))
  await executionDetails(page.getByTestId('execution-row'))
  await page.screenshot({ path: `${proofDir}/01-rail-grid-1920.png`, animations: 'disabled' })
  await page.getByTestId('runs-panel').screenshot({ path: `${proofDir}/01a-output-panel-complete.png`, animations: 'disabled' })
  await thumbnails.nth(2).scrollIntoViewIfNeeded()
  await expect(thumbnails.nth(2)).toBeInViewport()
  await page.screenshot({ path: `${proofDir}/01b-output-panel-scroll-tail.png`, animations: 'disabled' })
  await thumbnails.nth(1).scrollIntoViewIfNeeded()

  await thumbnails.nth(1).click()
  await expect(page.getByTestId('output-viewer-position')).toContainText('2 of 3')
  await page.screenshot({ path: `${proofDir}/02-viewer-single-middle-1920.png`, animations: 'disabled' })
  const strip = page.getByTestId('output-viewer').getByRole('list', { name: 'Results' })
  await expect(strip.getByRole('button')).toHaveCount(3)
  await expect(strip.getByRole('img', { name: 'Image unavailable' })).toBeVisible()
  await strip.getByRole('button', { name: /first.png, 1 of 3/ }).click()
  await page.getByTestId('output-viewer').getByRole('button', { name: 'Zoom' }).click()
  await page.getByRole('menuitemradio', { name: '200%' }).click()
  await expect(page.getByTestId('output-viewer-image')).toHaveAttribute('data-scale', '200')
  await page.screenshot({ path: `${proofDir}/04-viewer-zoom-1920.png`, animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('output-viewer')).toBeVisible()
  expect(await page.getByTestId('output-viewer').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.getByTestId('output-viewer').getByRole('button', { name: 'Info' }).click()
  await page.screenshot({ path: `${proofDir}/04a-viewer-narrow-390x844.png`, animations: 'disabled' })
  await page.locator('.asset-rail-details').evaluate((element) => { element.scrollTop = element.scrollHeight })
  await page.screenshot({ path: `${proofDir}/04b-viewer-narrow-scroll-tail.png`, animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('output-viewer').getByRole('button', { name: 'Info' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(thumbnails.nth(1)).toBeFocused()
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.evaluate(() => { document.documentElement.style.zoom = '2' })
  await thumbnails.nth(0).click()
  expect(await page.getByTestId('output-viewer').evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return bounds.left >= 0 && bounds.top >= 0 && bounds.right <= window.innerWidth && bounds.bottom <= window.innerHeight
  })).toBe(true)
  await page.screenshot({ path: `${proofDir}/04c-viewer-css-zoom-200.png`, animations: 'disabled' })
  await page.getByTestId('output-viewer').getByRole('button', { name: 'Info' }).click()
  await page.locator('.asset-rail-details').getByText('PNG image', { exact: true }).scrollIntoViewIfNeeded()
  await expect(page.locator('.asset-rail-details').getByText('PNG image', { exact: true })).toBeInViewport()
  await page.screenshot({ path: `${proofDir}/04c2-viewer-css-zoom-200-tail.png`, animations: 'disabled' })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.evaluate(() => { document.documentElement.style.zoom = '' })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await thumbnails.nth(0).click()
  await page.screenshot({ path: `${proofDir}/04d-viewer-reduced-motion.png`, animations: 'disabled' })
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('output-viewer-position')).toContainText('2 of 3')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('output-viewer')).toHaveCount(0)
  await expect(thumbnails.nth(0)).toBeFocused()
  await thumbnails.nth(0).click()
  await page.getByTestId('output-viewer').getByRole('button', { name: /Close/ }).click()
  await expect(thumbnails.nth(0)).toBeFocused()
  await thumbnails.nth(0).click()
  await page.getByTestId('output-viewer').dispatchEvent('pointerdown', { clientX: 0, clientY: 0 })
  await expect(page.getByTestId('output-viewer')).toHaveCount(0)
  await expect(thumbnails.nth(0)).toBeFocused()

  const pager = page.getByTestId('node-output-pager')
  await expect(pager.getByLabel(/Image 1 of 3/)).toBeVisible()
  await page.screenshot({ path: `${proofDir}/05-canvas-first-1920.png`, animations: 'disabled' })
  await pager.getByRole('button', { name: /Next image/ }).focus()
  await page.keyboard.press('Enter')
  await expect(pager.getByLabel(/Image 2 of 3/)).toBeVisible()
  await expect(pager.getByRole('button', { name: /Next image/ })).toBeFocused()
  await page.screenshot({ path: `${proofDir}/06-canvas-middle-1920.png`, animations: 'disabled' })
  await pager.getByRole('button', { name: /Next image/ }).click()
  await expect(pager.getByLabel(/Image 3 of 3/)).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['save']?.status)).toBe('unavailable')
  await page.screenshot({ path: `${proofDir}/07-canvas-last-unavailable-1920.png`, animations: 'disabled' })
  await pager.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await expect(page.getByTestId('output-viewer-position')).toContainText('3 of 3')
  await expect(page.getByTestId('output-viewer').getByRole('alert')).toContainText('Image unavailable')
  await page.screenshot({ path: `${proofDir}/08-viewer-unavailable-1920.png`, animations: 'disabled' })
  await page.getByTestId('output-viewer').getByRole('button', { name: /Close/ }).click()

  // More is drawn while the pointer is over the preview.
  const pointAtPreview = async () => {
    const box = (await page.getByTestId('node-output-pager').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  }
  await pointAtPreview()
  await pager.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await page.evaluate((output) => {
    const app = window.__dinksterTest!.app
    const execution = (app as unknown as { executionForTab(tab: unknown): { ref: unknown } }).executionForTab(app.activeTab()!)
    ;(app.store as unknown as { apply(event: unknown): void }).apply({
      kind: 'nodeOutput', execution: execution.ref, runtimeNodeId: 'save', timestamp: Date.now(),
      output,
    })
  }, imageOutput(['first.png', longIdentityName, 'unavailable.png']))
  await page.keyboard.press('Escape')
  await expect(pager.getByRole('button', { name: 'More', exact: true })).toBeFocused()

  await page.evaluate(() => {
    const { app, renderer } = window.__dinksterTest!
    app.settings.set('canvas.detailMode', 'fixed')
    app.settings.set('canvas.detailMinPercent', 30)
    renderer!.setViewport({ x: 0, y: 0, scale: 0.2 })
  })
  await expect(page.getByTestId('node-output-pager')).toHaveCount(0)
  await page.screenshot({ path: `${proofDir}/09-low-zoom-simplification-1920.png`, animations: 'disabled' })
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  await expect(page.getByTestId('node-output-pager')).toHaveCount(1)
  await page.screenshot({ path: `${proofDir}/10-rail-canvas-1366.png`, animations: 'disabled' })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await pointAtPreview()
  await page.getByTestId('node-output-pager').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await expect(page.getByTestId('output-viewer-position')).toContainText('3 of 3')

  await page.evaluate((output) => {
    const app = window.__dinksterTest!.app
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error('second compile failed')
    const ref = { connection: compiled.artifact.connection, prompt: 'output-preview-run-2' }
    const store = app.store as unknown as { register(ref: unknown, artifact: unknown, now: number): void; apply(event: unknown): void }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({ kind: 'nodeStates', execution: ref, timestamp: Date.now(), nodes: { save: { state: 'done' } } })
    store.apply({ kind: 'nodeOutput', execution: ref, runtimeNodeId: 'save', timestamp: Date.now(), output })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  }, imageOutput(['first.png', longIdentityName]))
  await expect(page.getByTestId('output-viewer')).toHaveCount(0)
  await expect(page.getByTestId('node-output-pager').getByLabel(/Image 1 of 2/)).toBeVisible()
  await page.screenshot({ path: `${proofDir}/11-new-execution-reset-1366.png`, animations: 'disabled' })
  await page.getByTestId('node-output-pager').getByRole('button', { name: /Next image/ }).click()
  await expect(page.getByTestId('node-output-pager').getByLabel(/Image 2 of 2/)).toBeVisible()
  await page.getByTestId('node-output-pager').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await page.evaluate((output) => {
    const app = window.__dinksterTest!.app
    const execution = (app as unknown as { executionForTab(tab: unknown): { ref: unknown } }).executionForTab(app.activeTab()!)
    ;(app.store as unknown as { apply(event: unknown): void }).apply({
      kind: 'nodeOutput', execution: execution.ref, runtimeNodeId: 'save', timestamp: Date.now(),
      output,
    })
  }, imageOutput(['first.png']))
  await expect(page.getByTestId('output-viewer')).toHaveCount(1)
  await expect(page.getByTestId('output-viewer-position')).not.toContainText(' of ')
  await expect(pager.getByRole('button', { name: /Previous image/ })).toHaveCount(0)
  await expect(pager.getByRole('button', { name: /Next image/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await pointAtPreview()
  await pager.getByRole('button', { name: 'More', exact: true }).click()
  const saved = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Download image' }).click()
  expect((await saved).suggestedFilename()).toBe('first.png')
  await expect.poll(() => page.evaluate(() => {
    const preview = window.__dinksterTest!.renderer!.getNodePreviews()['save'] as { index?: number; count?: number } | undefined
    return [preview?.index, preview?.count]
  })).toEqual([0, 1])
  await page.screenshot({ path: `${proofDir}/12-shrink-clamp-single-1366.png`, animations: 'disabled' })

  await page.evaluate(async () => (await window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'output-preview-empty', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
    view: { graphs: { g0: { nodes: {} } } },
  }, 'Output Preview Empty')))
  await expect(page.getByTestId('node-output-pager')).toHaveCount(0)
  await expect(page.locator('.output-thumbnail')).toHaveCount(0)
  await expect(page.getByTestId('runs-panel')).toContainText('No runs for this workflow')
  await page.screenshot({ path: `${proofDir}/13-no-execution-1366.png`, animations: 'disabled' })
})

test('run outputs distinguish lifecycle, errors, and unavailable owners', async ({ page }) => {
  // Rows sit under Running, Queued and Finished, newest first in each.
  const section = { queued: 'runs-queued', running: 'runs-running' } as const
  let row = page.getByTestId('execution-row').first()
  const installState = async (kind: 'queued' | 'running' | 'loading' | 'empty' | 'error' | 'asset' | 'disconnected-owner' | 'removed-owner') => {
    await page.evaluate((stateKind) => {
      const app = window.__dinksterTest!.app as any
      const compiled = app.compileTab(app.activeTab())
      if (!compiled?.ok) throw new Error(`compile failed for ${stateKind}`)
      let connection = compiled.artifact.connection
      if (stateKind === 'disconnected-owner' || stateKind === 'removed-owner') {
        const removed = stateKind === 'removed-owner'
        const backend = app.addBackend(
          `http://127.0.0.1:5382/${removed ? 'removed' : 'disconnected'}-output-owner`,
          removed ? 'Removed output owner' : 'Configured disconnected owner',
          false, 'dinkster', false,
        )
        if (!backend) throw new Error(`${stateKind} fixture failed`)
        connection = backend.id
      } else {
        ;(app.backendFor(connection).connection.status as any).set('connected')
      }
      const ref = { connection, prompt: `output-state-${stateKind}-${Date.now()}` }
      app.store.register(ref, compiled.artifact, Date.now() + 100)
      if (stateKind !== 'queued') app.store.apply({ kind: 'started', execution: ref, timestamp: Date.now() + 101 })
      if (stateKind === 'error') {
        app.store.apply({
          kind: 'error', execution: ref, timestamp: Date.now() + 102, runtimeNodeId: 'save',
          detail: { exceptionType: 'OutputProofError', exceptionMessage: 'Exact output proof failure.', traceback: [] },
        })
      } else if (stateKind === 'asset') {
        const digest = `blake3:${'a'.repeat(64)}`
        app.store.apply({
          kind: 'nodeOutput', execution: ref, runtimeNodeId: 'save', timestamp: Date.now() + 102,
          output: { result: {
            typeId: 'ASSET', fingerprint: digest,
            meta: { digest, mediaType: 'image/png', name: `asset-${'complete-identity-'.repeat(6)}.png` },
          } },
        })
        app.store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() + 103 })
        app.store.hydrateArtifacts(ref, [])
      } else if (stateKind === 'removed-owner') {
        const digest = `blake3:${'a'.repeat(64)}`
        app.store.apply({
          kind: 'nodeOutput', execution: ref, runtimeNodeId: 'save', timestamp: Date.now() + 102,
          output: { images: {
            typeId: 'ASSET', fingerprint: digest,
            meta: { digest, mediaType: 'image/png', name: 'first.png', virtualPath: 'mounts/output/retained/owner/path/first.png' },
          } },
        })
        app.store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() + 103 })
        app.store.hydrateArtifacts(ref, [])
        app.removeBackend(connection, false)
      } else if (stateKind === 'disconnected-owner') {
        app.store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() + 103 })
        app.store.hydrateArtifacts(ref, [])
      } else if (stateKind === 'loading' || stateKind === 'empty') {
        app.store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() + 102 })
        if (stateKind === 'empty') app.store.hydrateArtifacts(ref, [])
      }
    }, kind)
    row = kind === 'queued' || kind === 'running' ? page.getByTestId(section[kind]).getByTestId('execution-row').first()
      : kind === 'disconnected-owner' ? page.getByRole('list', { name: 'Configured disconnected owner', exact: true }).getByTestId('execution-row')
      : kind === 'removed-owner' ? page.getByRole('list', { name: /removed machine executions/ }).getByTestId('execution-row')
      : page.getByTestId('runs-finished').getByTestId('execution-row').first()
    if (await row.locator('.runs-output-thumbnails').count() === 0) await row.locator('.run-row-toggle').click()
    state = row.locator('.runs-output-thumbnails > [data-state]')
  }
  let state = row.locator('.runs-output-thumbnails > [data-state]')
  await installState('queued')
  await expect(state).toHaveCount(0)
  await page.screenshot({ path: `${proofDir}/20-state-queued.png`, animations: 'disabled' })

  await installState('running')
  await expect(state).toHaveCount(0)
  await page.screenshot({ path: `${proofDir}/21-state-running.png`, animations: 'disabled' })

  await installState('loading')
  await expect(state).toHaveText('Loading outputs')
  await expect(state).not.toHaveAttribute('data-tooltip-label')
  await page.screenshot({ path: `${proofDir}/22-state-loading.png`, animations: 'disabled' })

  // A chosen finished run without pictures shows no strip line; a failed one says why on its reason line.
  await installState('empty')
  await expect(row.getByTestId('chosen-run')).toBeAttached()
  await expect(state).toHaveCount(0)
  await page.screenshot({ path: `${proofDir}/23-state-empty.png`, animations: 'disabled' })

  await installState('error')
  await expectRunFailure(row, 'Exact output proof failure.')
  await expect(state).toHaveCount(0)
  await executionDetails(row)
  await expect(row).not.toContainText('Exact output proof failure')
  await page.screenshot({ path: `${proofDir}/24-state-error.png`, animations: 'disabled' })

  await installState('asset')
  await executionDetails(row)
  await expect(row.locator('.output-thumbnail')).toHaveCount(1)
  await expect(row.locator('.output-thumbnail')).toHaveAccessibleName(/asset-complete-identity-/)
  await expect.poll(() => row.locator('.output-thumbnail img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(960)
  await page.screenshot({ path: `${proofDir}/25-state-asset-long-identity.png`, animations: 'disabled' })

  await installState('disconnected-owner')
  const disconnected = page.getByRole('list', { name: 'Configured disconnected owner', exact: true }).getByTestId('execution-row')
  const disconnectedState = disconnected.locator('.runs-output-thumbnails > [data-state]')
  await expect(disconnectedState).toHaveText('Could not load outputs. The engine is not connected.')
  await expect(disconnectedState).not.toHaveAttribute('data-tooltip-label')
  await executionDetails(disconnected)
  await expect(disconnected).toContainText('Configured disconnected owner')
  await disconnected.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${proofDir}/26-state-disconnected-owner.png`, animations: 'disabled' })

  await installState('removed-owner')
  const removed = page.getByRole('list', { name: /removed machine executions/ }).getByTestId('execution-row')
  await executionDetails(removed)
  await expect(removed.locator('.output-thumbnail')).toHaveAccessibleName(/first.png/)
  await removed.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${proofDir}/27-state-removed-owner.png`, animations: 'disabled' })
})
