import { expect, test, waitForWorkspaceReady, type Page } from './fixtures.js'

type Edge = 'left' | 'right' | 'top' | 'bottom'

async function openFixture(page: Page, tall = false): Promise<number> {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const revision = await page.evaluate(async (tall) => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([{
      type: 'OutlineEdgeE2E', displayName: 'Outline Edge E2E', category: 'test', source: 'v3', isOutputNode: false,
      body: tall ? Array.from({ length: 36 }, (_, index) => ({
        kind: 'input' as const,
        id: `value_${index}`,
        type: { kind: 'concrete' as const, name: 'FLOAT' },
        optional: false,
        widget: { widgetType: 'FLOAT' as const, options: { min: 0, max: 1 }, default: index / 36 },
      })) : [],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'outline-edge-e2e', root: 'root',
      graphs: { root: {
        id: 'root', name: 'Root',
        nodes: { edge: { id: 'edge', type: 'OutlineEdgeE2E', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
      } },
      view: { graphs: { root: { nodes: { edge: { position: { x: 100, y: 100 } } } } } },
    }, 'Outline Edge E2E')
    return test.app.activeTab()!.store.revision
  }, tall)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id),
  )).toEqual(['edge'])
  return revision
}

async function selectNode(page: Page): Promise<void> {
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'edge')!
    const viewport = renderer.getViewport()
    const rect = canvas.getBoundingClientRect()
    return {
      x: rect.left + viewport.x + (node.x + node.layout.width / 2) * viewport.scale,
      y: rect.top + viewport.y + (node.y + node.layout.headerHeight / 2) * viewport.scale,
    }
  })
  await page.mouse.click(point.x, point.y)
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().selection?.has('edge'))).toBe(true)
}

async function putNodeAtEdge(page: Page, edge: Edge, scale: number): Promise<number> {
  return page.evaluate(({ edge, scale }) => {
    const test = window.__dinksterTest!
    const renderer = test.renderer!
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'edge')!
    const centeredX = (canvas.clientWidth - node.layout.width * scale) / 2 - node.x * scale
    const centeredY = (canvas.clientHeight - node.layout.height * scale) / 2 - node.y * scale
    renderer.setViewport({
      x: edge === 'left'
        ? -node.x * scale
        : edge === 'right'
          ? canvas.clientWidth - (node.x + node.layout.width) * scale
          : centeredX,
      y: edge === 'top'
        ? -node.y * scale
        : edge === 'bottom'
          ? canvas.clientHeight - (node.y + node.layout.height) * scale
          : centeredY,
      scale,
    })
    return test.app.activeTab()!.store.revision
  }, { edge, scale })
}

async function putNodeUnderOverlay(page: Page, edge: 'top' | 'bottom', selector: string): Promise<void> {
  await page.evaluate(({ edge, selector }) => {
    const renderer = window.__dinksterTest!.renderer!
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const overlay = document.querySelector<HTMLElement>(selector)!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'edge')!
    const canvasRect = canvas.getBoundingClientRect()
    const overlayRect = overlay.getBoundingClientRect()
    const nodeCenterX = overlayRect.left + overlayRect.width / 2 - canvasRect.left
    renderer.setViewport({
      x: nodeCenterX - node.x - node.layout.width / 2,
      y: edge === 'top' ? -node.y : canvas.clientHeight - node.y - node.layout.height,
      scale: 1,
    })
  }, { edge, selector })
}

async function selectionBorderSlices(page: Page, edge: Edge): Promise<{ inside: number; outside: number }> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  return page.evaluate((edge) => {
    const renderer = window.__dinksterTest!.renderer!
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const ctx = canvas.getContext('2d')!
    // Compare selected and unselected paint at the same geometry. Suppress
    // glyphs in both raster targets so only the border can satisfy a slice.
    const restore = [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype].map((prototype) => {
      const fillText = prototype.fillText
      prototype.fillText = () => {}
      return () => { prototype.fillText = fillText }
    })
    const paint = renderer as unknown as {
      invalidate(): void
      renderNow(): void
      setOverlay(overlay: ReturnType<typeof renderer.getOverlay>): void
    }
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'edge')!
    const viewport = renderer.getViewport()
    // Retained graph tiles use device density, not the rounded backing-size ratio.
    const density = window.devicePixelRatio
    const x = Math.round(viewport.x * density) / density + node.x * viewport.scale
    const y = Math.round(viewport.y * density) / density + node.y * viewport.scale
    const width = node.layout.width * viewport.scale
    const height = node.layout.height * viewport.scale
    const vertical = edge === 'left' || edge === 'right'
    const boundary = (edge === 'left' ? x : edge === 'right' ? x + width : edge === 'top' ? y : y + height) * density
    const band = 7 * density
    const leading = edge === 'left' || edge === 'top'
    const overlay = renderer.getOverlay()
    try {
      paint.setOverlay({ ...overlay, selection: new Set([...overlay.selection ?? []].filter((id) => id !== 'edge')) })
      paint.invalidate()
      paint.renderNow()
      const unselected = ctx.getImageData(0, 0, canvas.width, canvas.height)
      paint.setOverlay(overlay)
      paint.invalidate()
      paint.renderNow()
      const selected = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const coverage = (outside: boolean): number => {
        // Pixels intersecting the box boundary can antialias on either side.
        const positive = outside ? !leading : leading
        const crossStart = Math.max(0, Math.ceil(positive ? boundary : boundary - band))
        const crossEnd = Math.min(vertical ? canvas.width : canvas.height, Math.floor(positive ? boundary + band : boundary))
        const alongStart = Math.max(0, Math.ceil((vertical ? y + 7 : x + 7) * density))
        const alongEnd = Math.min(vertical ? canvas.height : canvas.width, Math.floor((vertical ? y + height - 7 : x + width - 7) * density))
        const interior = Math.max(0, Math.min((vertical ? canvas.width : canvas.height) - 1,
          leading ? Math.ceil(boundary + band) : Math.floor(boundary - band)))
        let covered = 0
        for (let slice = 0; slice < 5; slice++) {
          const start = alongStart + Math.floor((alongEnd - alongStart) * slice / 5)
          const end = alongStart + Math.floor((alongEnd - alongStart) * (slice + 1) / 5)
          let changed = false
          for (let along = start; along < end && !changed; along++) {
            for (let cross = crossStart; cross < crossEnd; cross++) {
              const offset = ((vertical ? along : cross) * canvas.width + (vertical ? cross : along)) * 4
              const interiorOffset = ((vertical ? along : interior) * canvas.width + (vertical ? interior : along)) * 4
              // A one-step channel change is edge antialiasing, not selection paint.
              // The inside must also brighten the fill; header tint alone is not a border.
              if ([0, 1, 2].some((channel) =>
                selected.data[offset + channel]! - unselected.data[offset + channel]! > 1 &&
                (outside || selected.data[offset + channel]! - selected.data[interiorOffset + channel]! > 1))) {
                changed = true
                break
              }
            }
          }
          if (changed) covered++
        }
        return covered
      }
      return { inside: coverage(false), outside: coverage(true) }
    } finally {
      paint.setOverlay(overlay)
      for (const reset of restore) reset()
      paint.invalidate()
      paint.renderNow()
    }
  }, edge)
}

test('selected border stays inside every node edge across viewport positions, DPR and zoom', async ({ browser }) => {
  for (const deviceScaleFactor of [1, 1.25, 1.5, 2]) {
    const context = await browser.newContext({ deviceScaleFactor, viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const revision = await openFixture(page)
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(deviceScaleFactor)
    await putNodeAtEdge(page, 'left', 0.75)
    expect(await selectionBorderSlices(page, 'left')).toEqual({ inside: 0, outside: 0 })
    await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
    await selectNode(page)

    // A missing selection outline must fail, not pass every absence check.
    await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'edge')!
      renderer.setViewport({ x: 20 - node.x, y: 100 - node.y, scale: 1 })
    })
    for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
      expect(await selectionBorderSlices(page, edge)).toEqual({ inside: 5, outside: 0 })
    }

    for (const scale of [0.75, 1.75]) {
      for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
        expect(await putNodeAtEdge(page, edge, scale)).toBe(revision)
        for (const side of ['left', 'right', 'top', 'bottom'] as const) {
          expect(await selectionBorderSlices(page, side), `DPR ${deviceScaleFactor}, zoom ${scale}, viewport ${edge}, border ${side}`)
            .toEqual({ inside: 5, outside: 0 })
        }
        expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
      }
    }

    const chrome = await page.evaluate(() => {
      const rect = (selector: string) => {
        const value = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect()
        return { left: value.left, right: value.right, top: value.top, bottom: value.bottom }
      }
      return {
        canvas: rect('[data-testid=graph-canvas]'),
        leftRail: rect('.left-sidebar'),
        rightRail: rect('.rail'),
        tabs: rect('.tab-strip'),
        status: rect('[data-testid=status-bar]'),
      }
    })
    expect(chrome.leftRail.right).toBeLessThanOrEqual(chrome.canvas.left)
    expect(chrome.rightRail.left).toBeGreaterThanOrEqual(chrome.canvas.right)
    expect(chrome.tabs.bottom).toBeLessThanOrEqual(chrome.canvas.top)
    expect(chrome.status.top).toBeGreaterThanOrEqual(chrome.canvas.bottom)

    await putNodeUnderOverlay(page, 'top', '.workflow-queue-control')
    expect(await selectionBorderSlices(page, 'top')).toEqual({ inside: 5, outside: 0 })
    expect(await page.locator('.workflow-queue-control').evaluate((control) => {
      const rect = control.getBoundingClientRect()
      return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest('.workflow-queue-control') === control
    })).toBe(true)
    await putNodeUnderOverlay(page, 'bottom', '[data-testid=minimap]')
    expect(await selectionBorderSlices(page, 'bottom')).toEqual({ inside: 5, outside: 0 })
    expect(await page.locator('[data-testid=minimap]').evaluate((minimap) => {
      const rect = minimap.getBoundingClientRect()
      return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === minimap
    })).toBe(true)
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)

    await context.close()
  }
})
