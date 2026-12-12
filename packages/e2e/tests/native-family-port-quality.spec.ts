import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

const NATIVE_BACKEND = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'

async function openBlank(page: Page, lineage: string): Promise<void> {
  await page.evaluate(async (lineage) => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage, root: 'g0',
      graphs: {
        g0: {
          id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        },
      },
      view: { graphs: { g0: { nodes: {} } } },
    }, lineage)
  }, lineage)
  await expect.poll(() => page.evaluate((lineage) => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab !== undefined && 'status' in tab.store && tab.store.doc.lineage === lineage
  }, lineage)).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
}

async function placeFromPalette(
  page: Page,
  type: string,
  point: { x: number; y: number },
): Promise<string> {
  const before = await page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.keys(doc.graphs[doc.root]!.nodes)
  })
  await page.mouse.dblclick(point.x, point.y)
  await page.getByTestId('palette-search').fill(type)
  const option = page.locator(`[data-key="entry:${type}"]`)
  await expect(option).toBeVisible()
  await option.click()
  await page.mouse.click(point.x, point.y)
  return expect.poll(() => page.evaluate((oldIds) => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.keys(doc.graphs[doc.root]!.nodes).find((id) => !oldIds.includes(id))
  }, before)).not.toBeUndefined().then(() => page.evaluate((oldIds) => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.keys(doc.graphs[doc.root]!.nodes).find((id) => !oldIds.includes(id))!
  }, before))
}

async function pinPoint(
  page: Page,
  nodeId: string,
  direction: 'in' | 'out',
  portId: string,
): Promise<{ x: number; y: number }> {
  await expect.poll(() => page.evaluate(({ nodeId, direction, portId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === nodeId)
    return node?.layout.pins.some((candidate) =>
      candidate.direction === direction && candidate.portId === portId) ?? false
  }, { nodeId, direction, portId })).toBe(true)
  return page.evaluate(({ nodeId, direction, portId }) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === nodeId)
    const pin = node?.layout.pins.find((candidate) =>
      candidate.direction === direction && candidate.portId === portId)
    if (!node || !pin) throw new Error(`missing ${direction} pin ${nodeId}:${portId}`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x: rect.left + (node.x + (direction === 'in' ? 0 : node.layout.width)) * viewport.scale + viewport.x,
      y: rect.top + (node.y + pin.y) * viewport.scale + viewport.y,
    }
  }, { nodeId, direction, portId })
}

async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
}

test.beforeEach(async ({ page, request }) => {
  test.skip(process.env['DINKSTER_NATIVE_BACKEND'] === undefined,
    'set DINKSTER_NATIVE_BACKEND so the Vite same-origin proxy targets the native backend')
  const direct = await fetch(`${NATIVE_BACKEND}/api/nodes`, { signal: AbortSignal.timeout(3000) })
  test.skip(!direct.ok, `native backend is unavailable at ${NATIVE_BACKEND}`)
  const sameOrigin = await request.get('/api/nodes')
  expect(sameOrigin.ok()).toBe(true)

  await page.goto('/')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected')
  await waitForWorkspaceReady(page)
})

test('Math Expression keeps named inputs ordered through growth and compaction', async ({ page }, testInfo) => {
  await openBlank(page, 'math-family-link-drop')
  const sourceId = await placeFromPalette(page, 'dinkster.utilities.primitive_float', { x: 300, y: 300 })
  const source = await pinPoint(page, sourceId, 'out', 'FLOAT')
  await drag(page, source, { x: 800, y: 500 })
  await expect(page.getByTestId('node-palette')).toBeVisible()
  await page.getByTestId('palette-search').fill('dinkster.utilities.math_expression')
  await page.locator('[data-key="entry:dinkster.utilities.math_expression"]').click()
  await page.mouse.click(800, 500)

  const mathId = await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.graphs.g0!.nodes).find((node) => node.type === 'dinkster.utilities.math_expression')?.id
  })).not.toBeUndefined().then(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.graphs.g0!.nodes).find((node) => node.type === 'dinkster.utilities.math_expression')!.id
  }))

  const state = await page.evaluate((mathId) => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    const graph = doc.graphs.g0!
    return {
      members: graph.nodes[mathId]!.dynamic?.values?.members,
      targets: Object.values(graph.links).map((link) => 'node' in link.to ? link.to.port : undefined),
    }
  }, mathId)
  expect(state).toEqual({ members: ['a'], targets: ['values.a'] })

  const next = await pinPoint(page, mathId, 'in', 'values.b')
  await drag(page, await pinPoint(page, sourceId, 'out', 'FLOAT'), next)
  await expect.poll(() => page.evaluate((mathId) => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    const graph = doc.graphs.g0!
    return {
      members: graph.nodes[mathId]!.dynamic?.values?.members,
      targets: Object.values(graph.links).map((link) => 'node' in link.to ? link.to.port : undefined).sort(),
    }
  }, mathId)).toEqual({ members: ['a', 'b'], targets: ['values.a', 'values.b'] })

  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument(structuredClone(app.activeTab()!.store.doc), 'Reloaded Math family')
  })
  await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  await pinPoint(page, mathId, 'in', 'values.a')
  const reloaded = await page.evaluate((mathId) => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === mathId)!
    return {
      members: doc.graphs.g0!.nodes[mathId]!.dynamic?.values?.members,
      inputs: node.layout.pins.filter((pin) => pin.direction === 'in')
        .map((pin) => ({ port: pin.portId, ghost: pin.ghost ?? false })),
      valueWidgets: node.layout.rows.filter((row) =>
        row.kind === 'widget' && row.inputId?.startsWith('values.') === true,
      ).map((row) => row.inputId!),
      portRows: node.layout.rows.filter((row) => row.kind === 'ports').map((row) => ({
        input: row.input?.portId,
        output: row.output?.portId,
      })),
    }
  }, mathId)
  expect(reloaded.members).toEqual(['a', 'b'])
  expect(reloaded.inputs).toEqual(expect.arrayContaining([
    { port: 'values.a', ghost: false },
    { port: 'values.b', ghost: false },
    { port: 'values.c', ghost: true },
  ]))
  expect(reloaded.valueWidgets).toEqual([])
  expect(reloaded.portRows).toEqual([
    { input: 'values.a', output: undefined },
    { input: 'values.b', output: undefined },
    { input: 'values.c', output: undefined },
    { input: undefined, output: 'FLOAT' },
    { input: undefined, output: 'INT' },
    { input: undefined, output: 'BOOL' },
  ])

  const preserved = await page.evaluate(async (mathId) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const graph = tab.store.doc.graphs.g0!
    const aLink = Object.entries(graph.links).find(([, link]) => 'node' in link.to && link.to.port === 'values.a')!
    const bLink = Object.entries(graph.links).find(([, link]) => 'node' in link.to && link.to.port === 'values.b')!
    const value = await app.dispatchTo(tab, {
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: mathId, inputId: 'values.b', value: 2.5 },
    })
    const disconnect = await app.dispatchTo(tab, {
      command: 'link.disconnect', params: { graphId: 'g0', linkId: aLink[0] },
    })
    if (!value.ok || !disconnect.ok) throw new Error('Math Expression compaction setup failed')
    return { bLinkId: bLink[0] }
  }, mathId)

  const header = await page.evaluate((mathId) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === mathId)!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y,
    }
  }, mathId)
  await page.mouse.click(header.x, header.y, { button: 'right' })
  await page.locator('[data-testid=context-menu-item][data-item-id="core.node.compactDynamic"]').click()

  const compactedState = async () => page.evaluate((mathId) => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const graph = tab.store.doc.graphs.g0!
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === mathId)!
    return {
      members: graph.nodes[mathId]!.dynamic?.values?.members,
      value: graph.nodes[mathId]!.values['values.b'],
      links: Object.entries(graph.links).map(([id, link]) => ({
        id,
        target: 'node' in link.to ? link.to.port : undefined,
      })),
      inputs: node.layout.pins
        .filter((pin) => pin.direction === 'in' && pin.portId.startsWith('values.'))
        .map((pin) => ({ port: pin.portId, ghost: pin.ghost ?? false })),
    }
  }, mathId)
  await expect.poll(compactedState).toEqual({
    members: ['b'],
    value: 2.5,
    links: [{ id: preserved.bLinkId, target: 'values.b' }],
    inputs: [
      { port: 'values.a', ghost: true },
      { port: 'values.b', ghost: false },
    ],
  })
  const minimapToggle = page.getByTestId('minimap-toggle')
  if (await minimapToggle.getAttribute('aria-pressed') === 'true') await minimapToggle.click()
  const screenshot = testInfo.outputPath('math-expression-ordered-after-compaction.png')
  await page.screenshot({ path: screenshot })
  await testInfo.attach('math-expression-ordered-after-compaction', {
    path: screenshot, contentType: 'image/png',
  })

  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await expect.poll(() => page.evaluate((mathId) =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[mathId]!.dynamic?.values?.members,
  mathId)).toEqual(['a', 'b'])
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.redo())).toBe(true)
  await expect.poll(compactedState).toEqual({
    members: ['b'],
    value: 2.5,
    links: [{ id: preserved.bLinkId, target: 'values.b' }],
    inputs: [
      { port: 'values.a', ghost: true },
      { port: 'values.b', ghost: false },
    ],
  })
})
