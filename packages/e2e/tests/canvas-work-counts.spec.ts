import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

declare global {
  interface Window {
    canvasWorkCounts: { armed?: string | undefined; calls: number; nextFrame?: number | undefined }
    canvasDragDrawCounts: { armed: boolean; calls: number; immediate?: number | undefined; nextFrame?: number | undefined }
  }
}

test('select, context menu and drag release do not compile availability before the next frame', async ({ page }, info) => {
  await mockProjectPacks(page)
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'e2e', schemaWire: 2 },
    packs: { demo: { displayName: 'Demo' } }, nodes: {
      'demo.node': { schemaVersion: 2, displayName: 'Demo node', pack: 'demo', signature: 's', body: [] },
    },
  } }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'demo.node', displayName: 'Demo node', category: 'test', source: 'v3', isOutputNode: true, body: [] }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'canvas-counting', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nodes: {
        n0: { id: 'n0', type: 'demo.node', values: {} },
        n1: { id: 'n1', type: 'demo.node', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 160, y: 180 } }, n1: { position: { x: 500, y: 300 } } } } } },
    }, 'Canvas counting')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    const counts = window.canvasWorkCounts = { calls: 0 } as Window['canvasWorkCounts']
    const original = app.selectionExecutionScopes.bind(app)
    app.selectionExecutionScopes = (...args) => { counts.calls += 1; return original(...args) }
    for (const type of ['pointerdown', 'pointerup']) window.addEventListener(type, () => {
      if (counts.armed !== type) return
      // Start at event dispatch, not the earlier Playwright arming command.
      counts.calls = 0
      counts.armed = undefined
      requestAnimationFrame(() => { counts.nextFrame = counts.calls })
    }, { capture: true })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())).toEqual({ x: 0, y: 0, scale: 1 })
  const point = await page.evaluate(() => {
    const r = window.__dinksterTest!.renderer!, vp = r.getViewport()
    const n = r.getScene().nodes.find((node) => node.id === 'n0')!
    const c = document.querySelector('canvas.graph-canvas')!.getBoundingClientRect()
    return { x: c.left + (n.x + n.layout.width / 2) * vp.scale + vp.x, y: c.top + (n.y + 12) * vp.scale + vp.y }
  })
  const arm = (event: string) => page.evaluate((event) => {
    const c = window.canvasWorkCounts
    c.nextFrame = undefined; c.armed = event
  }, event)
  const check = async () => {
    await expect.poll(() => page.evaluate(() => window.canvasWorkCounts.nextFrame)).toBe(0)
  }
  await page.mouse.move(point.x, point.y)
  await arm('pointerdown')
  await page.mouse.click(point.x, point.y)
  await check()
  await page.screenshot({ path: info.outputPath('selection.png') })
  await arm('pointerdown')
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await check()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.screenshot({ path: info.outputPath('context-menu.png') })
  await page.keyboard.press('Escape')
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.graph-canvas')!
    const ctx = canvas.getContext('2d')!
    const original = ctx.fillRect.bind(ctx)
    const counts = window.canvasDragDrawCounts = { armed: false, calls: 0 } as Window['canvasDragDrawCounts']
    ctx.fillRect = (...args) => {
      if (typeof ctx.fillStyle === 'string' && args[0] === 0 && args[1] === 0 && args[2] === canvas.clientWidth && args[3] === canvas.clientHeight) counts.calls++
      original(...args)
    }
    window.addEventListener('pointermove', () => {
      if (counts.armed) { counts.calls = 0; counts.nextFrame = undefined }
    }, { capture: true })
    window.addEventListener('pointermove', () => {
      if (!counts.armed) return
      counts.armed = false
      counts.immediate = counts.calls
      requestAnimationFrame(() => { counts.nextFrame = counts.calls })
    })
  })
  for (const offset of [1, 2, 3]) {
    await page.evaluate(() => { window.canvasDragDrawCounts.armed = true })
    await page.mouse.move(point.x + 80 * offset / 3, point.y + 50 * offset / 3)
    await expect.poll(() => page.evaluate(() => window.canvasDragDrawCounts.nextFrame)).toBe(1)
    expect(await page.evaluate(() => window.canvasDragDrawCounts.immediate)).toBe(0)
  }
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().dragOffsets?.has('n0'))).toBe(true)
  await arm('pointerup')
  await page.mouse.up()
  await check()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0?.nodes?.n0?.position)).toEqual({ x: 240, y: 230 })

  const picturePaints = await page.evaluate(() => {
    const current = window.__dinksterTest!.renderer!
    const renderer = current as typeof current & {
      invalidate(): void
      renderNow(): void
      setNodeOutputTexts(texts: Record<string, { text: string }>): void
      setOverlay(overlay: { selection: Set<string>; dragOffsets?: Map<string, { dx: number; dy: number }> }): void
    }
    const source = new OffscreenCanvas(19, 13)
    const pixels = source.getContext('2d')!.createImageData(19, 13)
    for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i * (i % 4 === 3 ? 19 : 37) % 256
    source.getContext('2d')!.putImageData(pixels, 0, 0)
    const image = source.transferToImageBitmap()
    renderer.setNodePreviews({ n1: { kind: 'image', image, width: 19, height: 13 } })
    renderer.setOverlay({ selection: new Set() })
    const prototype = OffscreenCanvasRenderingContext2D.prototype
    const drawImage = prototype.drawImage
    let paints = 0
    prototype.drawImage = new Proxy(drawImage, { apply(target, context, args) {
      if (args[0] === image) paints++
      return Reflect.apply(target, context, args)
    } })
    try {
      renderer.invalidate()
      renderer.renderNow()
      const initial = paints
      paints = 0
      renderer.setNodeOutputTexts({ n0: { text: 'Changed output' } })
      renderer.renderNow()
      renderer.setOverlay({ selection: new Set(['n0']), dragOffsets: new Map([['n0', { dx: 180.5, dy: 160.25 }]]) })
      renderer.renderNow()
      return { initial, unrelated: paints }
    } finally {
      prototype.drawImage = drawImage
      renderer.setOverlay({ selection: new Set() })
      renderer.renderNow()
    }
  })
  expect(picturePaints.initial).toBeGreaterThan(0)
  expect(picturePaints.unrelated).toBe(0)

  // Accepted worker scenes replace objects even when their painted content is unchanged.
  for (const scale of [0.5, 1]) {
    const differences = await page.evaluate((scale) => {
      const current = window.__dinksterTest!.renderer!
      const renderer = current as typeof current & {
        renderNow(): void
        invalidate(): void
        retainGesturePresentation(): () => void
        setScene(scene: ReturnType<typeof current.getScene>): void
        setOverlay(overlay: { selection: Set<string>; dragOffsets?: Map<string, { dx: number; dy: number }> }): void
      }
      renderer.setViewport({ x: 0, y: 0, scale })
      renderer.renderNow()
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.graph-canvas')!
      const ctx = canvas.getContext('2d')!
      const differences: number[] = []
      const comparePaint = () => {
        const retained = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        renderer.invalidate()
        renderer.renderNow()
        const full = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        let different = 0
        for (let i = 0; i < retained.length; i += 4) {
          if (retained[i] !== full[i] || retained[i + 1] !== full[i + 1] || retained[i + 2] !== full[i + 2] || retained[i + 3] !== full[i + 3]) different++
        }
        differences.push(different)
      }
      for (const dx of [40, 120, 220, 300, 380, 460]) {
        renderer.setOverlay({ selection: new Set(['n0']), dragOffsets: new Map([['n0', { dx, dy: 70 }]]) })
        renderer.renderNow()
        const scene = renderer.getScene()
        renderer.setScene({ ...scene, nodes: scene.nodes.map((node) => ({ ...node })), links: scene.links.map((link) => ({ ...link })) })
        renderer.renderNow()
        renderer.setOverlay({ selection: new Set(['n0']), dragOffsets: new Map([['n0', { dx: dx + 13.5, dy: 38.25 }]]) })
        renderer.renderNow()
        comparePaint()
      }
      const release = renderer.retainGesturePresentation()
      renderer.setOverlay({ selection: new Set(['n0']) })
      renderer.renderNow()
      comparePaint()
      release()
      renderer.renderNow()
      const scene = renderer.getScene()
      renderer.setScene({ ...scene, nodes: scene.nodes.map((node) => node.id === 'n0' ? { ...node, x: node.x + 0.005 } : node) })
      renderer.renderNow()
      comparePaint()
      renderer.setViewport({ x: 0, y: 0, scale: 1 })
      return differences
    }, scale)
    expect(differences).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
  }

  const unselected = await page.evaluate(() => {
    const r = window.__dinksterTest!.renderer!, vp = r.getViewport()
    const n = r.getScene().nodes.find((node) => node.id === 'n1')!
    const c = document.querySelector('canvas.graph-canvas')!.getBoundingClientRect()
    return { x: c.left + (n.x + n.layout.width / 2) * vp.scale + vp.x, y: c.top + (n.y + 12) * vp.scale + vp.y }
  })
  await arm('pointerdown')
  await page.mouse.click(unselected.x, unselected.y, { button: 'right' })
  await check()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.previewSelectionExecutionScopes(
    window.__dinksterTest!.app.activeTab()!, ['n1'])?.upTo)).toEqual({ kind: 'partial', targets: [{ instancePath: [], node: 'n1' }] })
  await expect(page.getByTestId('context-menu')).toBeVisible()
  await page.locator('[data-item-id="core.node.mode"]').hover()
  await expect(page.getByTestId('context-submenu')).toBeVisible()
  await page.screenshot({ path: info.outputPath('unselected-context-menu.png') })
})

test('numeric increments paint without synchronous whole-workflow comparison', async ({ page }, info) => {
  await mockProjectPacks(page)
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'numeric-counting', schemaWire: 2 },
    nodes: { 'demo.numeric': { displayName: 'Numeric node', unavailableReason: 'Comparison fixture', body: [
      { kind: 'input', id: 'scale', required: true, type: { kind: 'concrete', types: ['FLOAT'] },
        widget: { type: 'FLOAT', default: 1, step: 0.01 } },
    ] } },
  } }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const counts = window.canvasWorkCounts = { calls: 0 } as Window['canvasWorkCounts']
    const compile = app.compileTab.bind(app)
    app.compileTab = (...args) => { counts.calls++; return compile(...args) }
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'numeric-counting', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nodes: {
        n0: { id: 'n0', type: 'demo.numeric', values: { scale: 1 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 160, y: 180 } } } } } },
    }, 'Numeric counting')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    window.addEventListener('pointerup', () => {
      if (counts.armed !== 'pointerup') return
      counts.calls = 0; counts.armed = undefined
      requestAnimationFrame(() => { counts.nextFrame = counts.calls })
    }, { capture: true })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.previewComparisonCompile(window.__dinksterTest!.app.activeTab()!) !== undefined)).toBe(true)
  expect(await page.evaluate(() => window.canvasWorkCounts.calls)).toBe(0)
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!, viewport = renderer.getViewport()
    const node = renderer.getScene().nodes[0]!
    const row = node.layout.rows.find((row) => row.kind === 'widget')!
    const rect = document.querySelector('canvas.graph-canvas')!.getBoundingClientRect()
    return { x: rect.left + (node.x + node.layout.width - (row.inset ?? 0) - 8) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y }
  })
  for (const expected of [1.01, 1.02, 1.03]) {
    await page.evaluate(() => { window.canvasWorkCounts.nextFrame = undefined; window.canvasWorkCounts.armed = 'pointerup' })
    await page.mouse.click(point.x, point.y)
    await expect.poll(() => page.evaluate(() => window.canvasWorkCounts.nextFrame)).toBe(0)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n0!.values.scale)).toBeCloseTo(expected)
  }
  await page.screenshot({ path: info.outputPath('numeric-increments.png') })
  for (const expected of [1.02, 1.01, 1]) {
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n0!.values.scale)).toBeCloseTo(expected)
  }
})
