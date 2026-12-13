/**
 * Native built-in pins display their canonical identities and palette colors.
 */
import { expect, nativeTest as test, type Page } from './fixtures.js'

const schema = {
  type: 'TypeDisplayNative',
  displayName: 'Native Dinkster Types',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: [
    { kind: 'input', id: 'te', displayName: 'text encoder', type: { kind: 'concrete', name: 'CLIP' }, optional: false },
    { kind: 'input', id: 'codec', displayName: 'codec', type: { kind: 'concrete', name: 'VAE' }, optional: false },
    { kind: 'input', id: 'control', displayName: 'control', type: { kind: 'concrete', name: 'CONTROL_NET' }, optional: false },
    { kind: 'input', id: 'guider', displayName: 'guider', type: { kind: 'concrete', name: 'GUIDER' }, optional: false },
    { kind: 'input', id: 'noise', displayName: 'noise', type: { kind: 'concrete', name: 'NOISE' }, optional: false },
    { kind: 'output', id: 'model', displayName: 'model', type: { kind: 'concrete', name: 'MODEL' } },
    { kind: 'output', id: 'sampler', displayName: 'sampler', type: { kind: 'concrete', name: 'SAMPLER' } },
    { kind: 'output', id: 'sigmas', displayName: 'sigmas', type: { kind: 'concrete', name: 'SIGMAS' } },
    { kind: 'output', id: 'cond', displayName: 'conditioning', type: { kind: 'concrete', name: 'CONDITIONING' } },
    { kind: 'output', id: 'latent', displayName: 'latent', type: { kind: 'concrete', name: 'LATENT' } },
  ],
}

const document_ = {
  format: 'dinkster-workflow', formatVersion: 1, lineage: 'dinkster-type-display', root: 'g0',
  graphs: { g0: { id: 'g0', name: 'root', nodes: {
    native: { id: 'native', type: 'TypeDisplayNative', values: {} },
  }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
  view: { graphs: { g0: { nodes: { native: { position: { x: 120, y: 120 } } } } } },
}

test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.title === 'tuple pins retain positional types in the tooltip') {
    await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
    await page.route('/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'tuple-e2e', schemaWire: 2 }, nodes: {},
    } }))
    await page.route('/api/diagnostics', (route) => route.fulfill({ json: {} }))
  }
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.evaluate(async ({ schema, doc }) => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([schema] as never)
    const diags = (await test.app.openDocument(doc, 'Native dinkster type display'))
    if (diags.length > 0) throw new Error(`failed to open: ${JSON.stringify(diags)}`)
    test.renderer!.setViewport({ x: 40, y: 40, scale: 1 })
  }, { schema, doc: document_ })
})

test('tuple pins retain positional types in the tooltip', async ({ page }, testInfo) => {
  await page.evaluate((schema) => {
    window.__dinksterTest!.app.registerSchemas([{
      ...schema,
      body: [{ kind: 'output', id: 'tuple', type: { kind: 'tuple', elements: [
        { kind: 'concrete', name: 'INT' },
        { kind: 'concrete', name: 'STRING' },
      ] } }],
    }] as never)
  }, schema)
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'native')!
    return node?.layout.pins.some((pin) => pin.direction === 'out' && pin.portId === 'tuple') ?? false
  })).toBe(true)
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'native')!
    const pin = node.layout.pins.find((candidate) => candidate.portId === 'tuple')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const vp = renderer.getViewport()
    return { x: rect.left + (node.x + node.layout.width) * vp.scale + vp.x, y: rect.top + (node.y + pin.y) * vp.scale + vp.y }
  })
  await page.mouse.move(point.x, point.y)
  await expect(page.getByTestId('app-tooltip')).toContainText('tuple<0: INT, 1: STRING>')
  const path = testInfo.outputPath('tuple-type-tooltip.png')
  await page.screenshot({ path })
  await testInfo.attach('tuple-type-tooltip', { path, contentType: 'image/png' })
})

const imageSchemas = [
  {
    type: 'DinksterImageProducer',
    displayName: 'Native Image Producer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [{ kind: 'output', id: 'image', displayName: 'image', type: { kind: 'concrete', name: 'IMAGE' } }],
  },
  {
    type: 'ComfyImageConsumer',
    displayName: 'Comfy Image Consumer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [
      { kind: 'input', id: 'image', displayName: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
      { kind: 'input', id: 'mask', displayName: 'mask', type: { kind: 'concrete', name: 'MASK' }, optional: false },
    ],
  },
]

/** Page coordinates of a pin on a scene node. */
async function imagePinPoint(page: Page, nodeId: string, direction: 'in' | 'out', portId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(({ nodeId, direction, portId }) => {
    const renderer = window.__dinksterTest!.renderer!
    const vp = renderer.getViewport()
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === nodeId)
    if (!node) throw new Error(`no scene node '${nodeId}'`)
    const pin = node.layout.pins.find((candidate) => candidate.direction === direction && candidate.portId === portId)
    if (!pin) throw new Error(`no pin ${direction}:${portId} on '${nodeId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + (node.x + (direction === 'in' ? 0 : node.layout.width)) * vp.scale + vp.x,
      y: rect.top + (node.y + pin.y) * vp.scale + vp.y,
    }
  }, { nodeId, direction, portId })
}

test('a native IMAGE output connects only to the canonical IMAGE input', async ({ page }, testInfo) => {
  const diagnostics = await page.evaluate(async ({ schemas }) => {
    const test = window.__dinksterTest!
    test.app.registerSchemas(schemas as never)
    const diags = (await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'dinkster-image-compat', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        src: { id: 'src', type: 'DinksterImageProducer', values: {} },
        sink: { id: 'sink', type: 'ComfyImageConsumer', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { src: { position: { x: 80, y: 160 } }, sink: { position: { x: 460, y: 160 } } } } } },
    } as never, 'Dinkster image compat'))
    test.renderer!.setViewport({ x: 40, y: 40, scale: 1 })
    return diags
  }, { schemas: imageSchemas })
  expect(diagnostics).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)

  // The native pin presents as IMAGE with the canonical id in the tooltip.
  const srcPin = await imagePinPoint(page, 'src', 'out', 'image')
  const tooltip = page.getByTestId('app-tooltip')
  await page.mouse.move(srcPin.x, srcPin.y)
  await expect(tooltip.getByText('IMAGE', { exact: true })).toBeVisible({ timeout: 1_500 })
  await page.mouse.move(srcPin.x, srcPin.y + 250)
  await expect(tooltip).toBeHidden()

  // The native pin paints in the exact ComfyUI IMAGE blue (#64B5F6).
  const pixel = await page.evaluate(async () => {
    const renderer = window.__dinksterTest!.renderer!
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'src')!
    const pin = node.layout.pins.find((candidate: any) => candidate.portId === 'image')!
    const canvas = document.querySelector('[data-testid=graph-canvas]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const vp = renderer.getViewport()
    const dpr = canvas.width / canvas.getBoundingClientRect().width
    const x = ((node.x + node.layout.width) * vp.scale + vp.x) * dpr
    const y = ((node.y + pin.y) * vp.scale + vp.y) * dpr
    const data = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data
    return { r: data[0]!, g: data[1]!, b: data[2]! }
  })
  expect(Math.abs(pixel.r - 0x64)).toBeLessThanOrEqual(8)
  expect(Math.abs(pixel.g - 0xb5)).toBeLessThanOrEqual(8)
  expect(Math.abs(pixel.b - 0xf6)).toBeLessThanOrEqual(8)

  // IMAGE and MASK remain distinct drop targets.
  const imageIn = await imagePinPoint(page, 'sink', 'in', 'image')
  await page.mouse.move(srcPin.x, srcPin.y)
  await page.mouse.down()
  await page.mouse.move((srcPin.x + imageIn.x) / 2, (srcPin.y + imageIn.y) / 2)
  await page.mouse.move(imageIn.x, imageIn.y)
  const dropTargets = await page.evaluate(() => {
    const overlay = window.__dinksterTest!.renderer!.getOverlay() as unknown as { dropTargets?: Set<string> }
    return [...(overlay.dropTargets ?? [])]
  })
  expect(dropTargets).toContain('sink:image:in')
  expect(dropTargets).not.toContain('sink:mask:in')
  await page.mouse.up()

  // Release created the link, and the solver keeps it verdict-clean.
  const state = await page.evaluate(() => {
    const test = window.__dinksterTest!
    const links = Object.values(test.app.activeTab()!.store.doc.graphs['g0']!.links)
    return {
      links: links.map((link) => ({ from: link.from, to: link.to })),
      mismatches: test.renderer!.getScene().links.map((link) => link.mismatch).filter((flag) => flag === true),
    }
  })
  expect(state.links).toEqual([{ from: { node: 'src', port: 'image' }, to: { node: 'sink', port: 'image' } }])
  expect(state.mismatches).toEqual([])

  await page.waitForTimeout(250)
  const path = testInfo.outputPath('dinkster-image-comfy-image-connection.png')
  await page.getByTestId('graph-canvas').screenshot({ path })
  await testInfo.attach('dinkster-image-comfy-image-connection', { path, contentType: 'image/png' })
})

const maskSchemas = [
  {
    type: 'DinksterMaskProducer',
    displayName: 'Native Mask Producer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [{ kind: 'output', id: 'mask', displayName: 'mask', type: { kind: 'concrete', name: 'MASK' } }],
  },
  {
    type: 'ComfyMaskConsumer',
    displayName: 'Comfy Mask Consumer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [
      { kind: 'input', id: 'mask', displayName: 'mask', type: { kind: 'concrete', name: 'MASK' }, optional: false },
      { kind: 'input', id: 'image', displayName: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
    ],
  },
]

test('a native MASK output connects only to the canonical MASK input', async ({ page }, testInfo) => {
  const diagnostics = await page.evaluate(async ({ schemas }) => {
    const test = window.__dinksterTest!
    test.app.registerSchemas(schemas as never)
    const diags = (await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'dinkster-mask-compat', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        src: { id: 'src', type: 'DinksterMaskProducer', values: {} },
        sink: { id: 'sink', type: 'ComfyMaskConsumer', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { src: { position: { x: 80, y: 160 } }, sink: { position: { x: 460, y: 160 } } } } } },
    } as never, 'Dinkster mask compat'))
    test.renderer!.setViewport({ x: 40, y: 40, scale: 1 })
    return diags
  }, { schemas: maskSchemas })
  expect(diagnostics).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)

  // The native pin presents as MASK with the canonical id in the tooltip.
  const srcPin = await imagePinPoint(page, 'src', 'out', 'mask')
  const tooltip = page.getByTestId('app-tooltip')
  await page.mouse.move(srcPin.x, srcPin.y)
  await expect(tooltip.getByText('MASK', { exact: true })).toBeVisible({ timeout: 1_500 })
  await page.mouse.move(srcPin.x, srcPin.y + 250)
  await expect(tooltip).toBeHidden()

  // The native pin paints in the exact ComfyUI MASK green (#81C784).
  const pixel = await page.evaluate(async () => {
    const renderer = window.__dinksterTest!.renderer!
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'src')!
    const pin = node.layout.pins.find((candidate: any) => candidate.portId === 'mask')!
    const canvas = document.querySelector('[data-testid=graph-canvas]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const vp = renderer.getViewport()
    const dpr = canvas.width / canvas.getBoundingClientRect().width
    const x = ((node.x + node.layout.width) * vp.scale + vp.x) * dpr
    const y = ((node.y + pin.y) * vp.scale + vp.y) * dpr
    const data = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data
    return { r: data[0]!, g: data[1]!, b: data[2]! }
  })
  expect(Math.abs(pixel.r - 0x81)).toBeLessThanOrEqual(8)
  expect(Math.abs(pixel.g - 0xc7)).toBeLessThanOrEqual(8)
  expect(Math.abs(pixel.b - 0x84)).toBeLessThanOrEqual(8)

  // MASK and IMAGE remain distinct drop targets.
  const maskIn = await imagePinPoint(page, 'sink', 'in', 'mask')
  await page.mouse.move(srcPin.x, srcPin.y)
  await page.mouse.down()
  await page.mouse.move((srcPin.x + maskIn.x) / 2, (srcPin.y + maskIn.y) / 2)
  await page.mouse.move(maskIn.x, maskIn.y)
  const dropTargets = await page.evaluate(() => {
    const overlay = window.__dinksterTest!.renderer!.getOverlay() as unknown as { dropTargets?: Set<string> }
    return [...(overlay.dropTargets ?? [])]
  })
  expect(dropTargets).toContain('sink:mask:in')
  expect(dropTargets).not.toContain('sink:image:in')
  await page.mouse.up()

  // Release created the link, and the solver keeps it verdict-clean.
  const state = await page.evaluate(() => {
    const test = window.__dinksterTest!
    const links = Object.values(test.app.activeTab()!.store.doc.graphs['g0']!.links)
    return {
      links: links.map((link) => ({ from: link.from, to: link.to })),
      mismatches: test.renderer!.getScene().links.map((link) => link.mismatch).filter((flag) => flag === true),
    }
  })
  expect(state.links).toEqual([{ from: { node: 'src', port: 'mask' }, to: { node: 'sink', port: 'mask' } }])
  expect(state.mismatches).toEqual([])

  await page.waitForTimeout(250)
  const path = testInfo.outputPath('dinkster-mask-comfy-mask-connection.png')
  await page.getByTestId('graph-canvas').screenshot({ path })
  await testInfo.attach('dinkster-mask-comfy-mask-connection', { path, contentType: 'image/png' })
})
