import { expect, mockEmptyHistory, nativeTest as test, type Page, waitForWorkspaceReady } from './fixtures.js'

test.beforeEach(async ({ page }) => {
  await mockEmptyHistory(page)
  await page.route('/supervisor/status', route => route.fulfill({ status: 404, body: 'no supervisor' }))
  await page.route('/system_stats', route => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/diagnostics', route => route.fulfill({ json: {} }))
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, packs: {}, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const type = { kind: 'concrete', name: 'IMAGE' }
    app.registerSchemas([
      { type: 'Source', displayName: 'Image Source', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'image', type }] },
      { type: 'Sink', displayName: 'Image Preview', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image', type, optional: false }] },
    ])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: crypto.randomUUID(), root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Canvas', nextOrdinal: 4, nodes: {
        source: { id: 'source', type: 'Source', values: {} },
        sink: { id: 'sink', type: 'Sink', values: {} },
        other: { id: 'other', type: 'Sink', values: {} },
      }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 450, y: 200 } }, sink: { position: { x: 1550, y: 300 } },
        other: { position: { x: 2400, y: 200 } },
      } } } },
    }, 'Wiring')
  })
  await waitForWorkspaceReady(page)
  await page.waitForFunction(() => window.__dinksterTest!.renderer?.getScene().nodes.some(n => n.id === 'sink'))
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
})

function wiring(page: Page) {
  const canvas = page.getByTestId('graph-canvas')
  const pin = (id: string) => canvas.evaluate((el, id) => {
    const r = window.__dinksterTest!.renderer!
    const n = r.getScene().nodes.find(n => n.id === id)!
    const v = r.getViewport()
    const b = el.getBoundingClientRect()
    return { x: b.left + v.x + (n.x + (id === 'source' ? n.layout.width : 0)) * v.scale,
      y: b.top + v.y + (n.y + n.layout.pins[0]!.y) * v.scale }
  }, id)
  const links = () => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links).map(l => l.to))
  const viewport = () => page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  return { canvas, pin, links, viewport }
}

test('click a socket, navigate, then click a destination without holding the wire', async ({ page }) => {
  const { pin, links, viewport } = wiring(page)
  const ghost = () => page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)
  const start = await pin('source')
  await page.mouse.click(start.x, start.y)
  await page.mouse.move(750, 480)
  expect(await ghost()).toBeDefined()
  expect(await links()).toEqual([])
  await page.mouse.move(1000, 520)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(240, 520, { steps: 10 })
  await page.mouse.up({ button: 'middle' })
  expect((await viewport()).x).toBe(-760)
  await page.mouse.move(690, 400)
  await page.mouse.wheel(0, -100)
  await expect.poll(async () => (await viewport()).scale).toBeCloseTo(Math.exp(0.12), 5)
  expect(await ghost()).toBeDefined()
  const sink = await pin('sink')
  await page.mouse.click(sink.x, sink.y)
  await expect.poll(links).toEqual([{ node: 'sink', port: 'image' }])
  expect(await ghost()).toBeUndefined()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(links).toEqual([])
})

test('held wires reach offscreen inputs and cancelled rewires keep the connection', async ({ page }) => {
  const { canvas, pin, links, viewport } = wiring(page)
  const box = (await canvas.boundingBox())!
  const edge = box.x + box.width - 6
  const zoom = async (delta: number, scale: number, ticks = 1) => {
    for (let i = 0; i < ticks; i++) await page.mouse.wheel(0, delta)
    await expect.poll(async () => (await viewport()).scale, { intervals: [25] }).toBeCloseTo(scale, 10)
    await page.evaluate(() => new Promise(requestAnimationFrame))
  }
  const stationary = async () => {
    const before = await viewport()
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await viewport()).toEqual(before)
  }
  let from = await pin('source')
  for (const id of ['sink', 'other']) {
    expect((await pin(id)).x).toBeGreaterThan(box.x + box.width)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(edge, box.y + 420)
    await expect.poll(async () => (await pin(id)).x, { intervals: [50] }).toBeLessThan(edge - 240)
    expect((await pin('source')).x).toBeLessThan(box.x)
    // A real wheel can report zero buttons even though the mouse is still down.
    // Smooth zoom must finish and stationary edge pan must then resume.
    const original = await links()
    await zoom(125, Math.exp(-0.9), 6)
    const settled = await viewport()
    await expect.poll(async () => (await viewport()).x, { intervals: [25] }).toBeLessThan(settled.x - 15)
    const tip = await page.evaluate(() => {
      const r = window.__dinksterTest!.renderer!
      return r.getOverlay().ghostLink!.x2 * r.getViewport().scale + r.getViewport().x
    })
    expect(tip).toBeCloseTo(edge - box.x, 0)
    await page.mouse.move(edge - 140, box.y + 420)
    await zoom(1650, Math.exp(-2.88))
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getDetailLevel())).toBe('overview')
    expect(await links()).toEqual(original)
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)).toBeDefined()
    await zoom(-2400, 1)
    await stationary()
    from = await pin(id)
    await page.mouse.move(from.x, from.y)
    await page.mouse.up()
    await expect.poll(links).toEqual([{ node: id, port: 'image' }])
    await waitForWorkspaceReady(page)
    await stationary()
  }
  const before = await viewport()
  await page.mouse.down()
  await page.mouse.move(box.x + 6, box.y + 6)
  await page.waitForFunction(v => {
    const current = window.__dinksterTest!.renderer!.getViewport()
    return current.x > v.x + 20 && current.y > v.y + 20
  }, before)
  await canvas.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse' })
  await stationary()
  await page.mouse.up()
  await waitForWorkspaceReady(page)
  expect(await links()).toEqual([{ node: 'other', port: 'image' }])
})
