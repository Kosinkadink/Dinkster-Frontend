import { readFileSync } from 'node:fs'
import { boundaryItems, type Boundary } from '@dinkster/core'
import { expect, nativeTest, openRailPanel, test, waitForWorkspaceReady, subgraphMarkPoint, type Page } from './fixtures.js'

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
// Import results stay independent of the current backend catalog; see the
// fixture's _provenance for the graph and diagnostic goldens.
const nativeCatalog = readJson('./fixtures/native-catalog.json')
const templates = [
  'image_netayume_lumina_t2i.json',
  'image_flux2_klein_image_edit_4b_distilled.json',
  'video_wan_vace_flf2v.json',
]

const subgraphChildren = (doc: any): Record<string, string[]> => Object.fromEntries(Object.entries(doc.graphs).map(([id, graph]: [string, any]) => [
  id,
  Object.values(graph.nodes).map((node: any) => node.type as string).filter((type) => type.startsWith('#')).map((type) => type.slice(1)),
]))

async function enterInstance(page: Page, id: string): Promise<void> {
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate((id) => {
    const { app, renderer } = window.__dinksterTest!
    return renderer!.getScene().graphId === app.activeTab()!.graphStack.get().at(-1) &&
      renderer!.getScene().nodes.some((node) => node.id === id)
  }, id)).toBe(true)
  await page.evaluate((id) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === id)!
    renderer.setViewport({ x: 300 - node.x, y: 200 - node.y, scale: 1 })
  }, id)
  const point = await subgraphMarkPoint(page, id)
  await page.mouse.dblclick(point.x, point.y)
}

async function expectSchemasReady(page: Page): Promise<void> {
  const response = await page.request.get('/api/nodes')
  expect(response.ok()).toBe(true)
  const catalog = await response.json()
  const schemaCount = Object.keys(catalog.nodes).length
  expect(schemaCount).toBeGreaterThan(0)
  await waitForWorkspaceReady(page, schemaCount)
}

nativeTest('does not paint migrating legacy nodes as missing but keeps unavailable nodes marked', async ({ page }) => {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'import-replacement-test', schemaWire: 2 }, packs: {},
    nodes: { CurrentImage: { displayName: 'Empty image', body: [
      { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
    ], replacements: [{ from: 'EmptyImage', cases: [{ to: 'CurrentImage', outputs: { image: 'image' } }] }] } },
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.has('CurrentImage') ?? false)).toBe(true)
  await waitForWorkspaceReady(page)
  const paintedMissing = await page.evaluate(async () => {
    const { app } = window.__dinksterTest!
    const renderer = window.__dinksterTest!.renderer!
    const missing = new Set<string>()
    const setScene = Reflect.get(renderer!, 'setScene').bind(renderer)
    Reflect.set(renderer!, 'setScene', (scene: ReturnType<typeof renderer.getScene>, ...rest: unknown[]) => {
      for (const node of scene.nodes) if (node.unrecognized) missing.add(node.id)
      return setScene(scene, ...rest)
    })
    try {
      const failures = await app.openDocument({ nodes: [
        ...Array.from({ length: 51 }, (_, i) => ({ id: i + 1, type: 'EmptyImage', pos: [i * 300, 100],
          outputs: [{ name: 'image', type: 'IMAGE' }] })),
        { id: 52, type: 'UnavailableImage', pos: [0, 500] },
      ], links: [] }, 'Imported images')
      if (failures.length) throw new Error(`Import failed: ${JSON.stringify(failures)}`)
      await new Promise<void>((resolve, reject) => {
        const deadline = performance.now() + 15_000
        const check = () => {
          if (renderer!.getScene().nodes.some((node) => node.node.type === 'CurrentImage')) resolve()
          else if (performance.now() >= deadline) reject(new Error('Imported images did not draw'))
          else requestAnimationFrame(check)
        }
        requestAnimationFrame(check)
      })
      return [...missing]
    } finally { Reflect.set(renderer!, 'setScene', setScene) }
  })
  expect(paintedMissing).toEqual(['n52'])
  const document = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  await page.evaluate(async (document) => { await window.__dinksterTest!.app.openDocument(document, 'Reopened images') }, document)
  await expect.poll(() => page.evaluate(() => {
    const { app, renderer } = window.__dinksterTest!
    return { recognized: renderer!.getScene().nodes.filter((node) => node.node.type === 'CurrentImage' && !node.unrecognized).length,
      missing: renderer!.getScene().nodes.filter((node) => node.unrecognized).map((node) => node.id),
      problems: app.problems.get().filter((problem) => problem.code === 'schema.unresolvedType').map((problem) => problem.data?.['nodeType']) }
  })).toEqual({ recognized: 51, missing: ['n52'], problems: ['UnavailableImage'] })
})

nativeTest('retains unattached typed boundary slots without phantom destinations', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 1400 })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'unbound-scene-test', schemaWire: 2 }, packs: {},
    nodes: { Relay: { displayName: 'Relay', category: 'test', body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, default: 7 },
      { kind: 'output', id: 'result', type: { kind: 'concrete', types: ['INT'] } },
    ] } },
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.has('Relay') ?? false)).toBe(true)
  const failures = await page.evaluate(async () => (await window.__dinksterTest!.app.openDocument({
    nodes: [{ id: 10, type: 'unbound-body', pos: [100, 100],
      inputs: [{ name: 'unused' }, { name: 'value', widget: { name: 'value' } }],
      outputs: [{ name: 'unused' }, { name: 'result' }], widgets_values: [19] }], links: [],
    definitions: { subgraphs: [{ id: 'unbound-body', name: 'Unattached slots', version: 1,
      inputs: [{ id: 'unused-in', name: 'unused input', type: 'FLOAT', linkIds: [] }, { id: 'in', name: 'value', type: 'INT', linkIds: [1] }],
      outputs: [{ id: 'unused-out', name: 'unused output', type: 'FLOAT', linkIds: [] }, { id: 'out', name: 'result', type: 'INT', linkIds: [2] }],
      nodes: [{ id: 1, type: 'Relay', pos: [420, 180], inputs: [{ name: 'value', widget: { name: 'value' }, link: 1 }], outputs: [{ name: 'result' }], widgets_values: [7] }],
      links: [[1, -10, 1, 1, 0, 'INT'], [2, 1, 0, -20, 1, 'INT']],
    }] },
  }, 'Unattached slots')))
  expect(failures).toEqual([])
  const before = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  await enterInstance(page, 'n10')
  await openRailPanel(page, 'Boundary')
  const panel = page.getByTestId('boundary-panel')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.boundary-tree [data-entry-id]').filter({ hasText: 'Nothing inside' })).toHaveCount(2)
  const rows = panel.locator('.boundary-tree [data-entry-id]')
  await expect(rows).toHaveCount(4)
  for (const [index, attached] of [[0, false], [1, true], [2, false], [3, true]] as const) {
    await rows.nth(index).click()
    await expect(panel.getByTestId('boundary-show-on-canvas')).toHaveCount(attached ? 1 : 0)
    if (attached) await expect(panel.getByTestId('boundary-show-on-canvas')).toBeEnabled()
  }
  await expect(panel).not.toContainText('undefined')
  await page.screenshot({ path: testInfo.outputPath('unattached-boundary.png'), animations: 'disabled' })
  const after = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  expect(after).toEqual(before)
  await page.evaluate(async (document) => {
    const app = window.__dinksterTest!.app
    const failures = (await app.openDocument(document, 'Reopened unattached slots'))
    if (failures.length) throw new Error(JSON.stringify(failures))
  }, after)
  await enterInstance(page, 'n10')
  await expect(panel.locator('.boundary-tree [data-entry-id]').filter({ hasText: 'Nothing inside' })).toHaveCount(2)
  expect(errors).toEqual([])
})

nativeTest('draws, rebinds, and extracts an imported input boundary with mixed direct and reroute fanout', async ({ page }, testInfo) => {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'junction-scene-test', schemaWire: 2 }, packs: {},
    nodes: { Relay: { displayName: 'Relay', category: 'test', body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['INT'] }, default: 7 },
      { kind: 'output', id: 'result', type: { kind: 'concrete', types: ['INT'] } },
    ] } },
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.has('Relay') ?? false)).toBe(true)
  const failures = await page.evaluate(async () => (await window.__dinksterTest!.app.openDocument({
    nodes: [{ id: 10, type: 'junction-body', pos: [100, 100],
      inputs: [{ name: 'value', widget: { name: 'value' } }], outputs: [{ name: 'result' }], widgets_values: [19] }], links: [],
    definitions: { subgraphs: [{ id: 'junction-body', name: 'Junction fanout', version: 1,
      inputs: [{ id: 'in', name: 'value', type: 'INT', linkIds: [1, 6] }],
      outputs: [{ id: 'out', name: 'result', type: 'INT', linkIds: [5] }],
      nodes: [
        { id: 1, type: 'Relay', pos: [420, 80], inputs: [{ name: 'value', widget: { name: 'value' }, link: 3 }], outputs: [{ name: 'result' }], widgets_values: [7] },
        { id: 2, type: 'Relay', pos: [420, 320], inputs: [{ name: 'value', widget: { name: 'value' }, link: 4 }], outputs: [{ name: 'result' }], widgets_values: [11] },
        { id: 3, type: 'Reroute', pos: [170, 180], inputs: [{ name: '', link: 1 }], outputs: [{ name: '' }] },
        { id: 4, type: 'Reroute', pos: [310, 180], inputs: [{ name: '', link: 2 }], outputs: [{ name: '' }] },
        { id: 5, type: 'Relay', pos: [700, 460], inputs: [{ name: 'value', link: 6 }], outputs: [{ name: 'result' }], widgets_values: [13] },
      ],
      links: [[1, -10, 0, 3, 0, 'INT'], [2, 3, 0, 4, 0, 'INT'], [3, 4, 0, 1, 0, 'INT'],
        [4, 3, 0, 2, 0, 'INT'], [5, 2, 0, -20, 0, 'INT'], [6, -10, 0, 5, 0, 'INT']],
    }] },
  }, 'Junction fanout')))
  expect(failures).toEqual([])
  const before = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  await enterInstance(page, 'n10')
  await expect(page.getByTestId('graph-breadcrumb').locator('.crumb-level')).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().reroutes.length)).toBe(2)
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene(140))
  await page.getByTestId('graph-canvas').screenshot({ path: testInfo.outputPath('junction-boundary.png') })
  const scene = await page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return { links: scene.links.map(({ id, from, to }) => ({ id, from, to })),
      reroutes: scene.reroutes.map(({ id, x, y }) => ({ id, x, y })) }
  })
  expect(scene.links.find((link) => link.id === 'boundary:inputs:in')?.to).toEqual({ kind: 'reroute', reroute: 'r3' })
  expect(scene.links.find((link) => link.id === 'boundary:inputs:in:1')?.to).toEqual({ kind: 'port', node: 'n5', port: 'value' })
  expect(scene.links.filter((link) => link.from.kind === 'reroute')).toHaveLength(3)
  expect(scene.reroutes).toEqual([{ id: 'r3', x: 170, y: 180 }, { id: 'r4', x: 310, y: 180 }])
  const after = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  expect(after).toEqual(before)
  const rebound = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const rebind = (node: string) => app.dispatchTo(tab, { command: 'boundary.setBinding', params: {
      graphId: 'junction-body', side: 'inputs', itemId: 'in', node, port: 'value', viaReroute: 'r3',
    } })
    const outcome = await rebind('n2')
    const binding = tab.store.doc.graphs['junction-body']!.boundary!.body.flatMap((entry) => entry.kind === 'input' ? [entry] : [])[0]!.binds
    const restore = await rebind('n1')
    const revision = tab.store.revision
    const unchanged = await rebind('n1')
    return { ok: outcome.ok && restore.ok && unchanged.ok, binding,
      unchangedRevision: tab.store.revision === revision, exported: app.exportDocument(tab.id) }
  })
  expect(rebound.ok).toBe(true)
  expect(rebound.binding).toEqual({ kind: 'port', node: 'n2', port: 'value', viaReroute: 'r3' })
  expect(rebound.unchangedRevision).toBe(true)
  expect(rebound.exported).toEqual(before)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links
    .find((link) => link.id === 'boundary:inputs:in')?.to)).toEqual({ kind: 'reroute', reroute: 'r3' })
  await page.getByTestId('graph-canvas').screenshot({ path: testInfo.outputPath('junction-rebound.png') })
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+a')
  const graphCount = await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).length)
  await page.keyboard.press('Control+Shift+E')
  await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).length)).toBe(graphCount + 1)
  const extracted = await page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    const body = doc.graphs['junction-body']!
    const occurrence = Object.values(body.nodes)[0]!
    const nested = doc.graphs[occurrence.type.slice(1)]!
    return { occurrence: occurrence.id, boundary: nested.boundary, reroutes: Object.keys(nested.reroutes), links: Object.keys(nested.links) }
  })
  expect(extracted.reroutes).toHaveLength(2)
  expect(extracted.links).toHaveLength(3)
  expect(boundaryItems(extracted.boundary as Boundary | undefined, 'inputs')[0]!.binds).toMatchObject({ viaReroute: extracted.reroutes[0] })
  expect(boundaryItems(extracted.boundary as Boundary | undefined, 'inputs')[0]).toMatchObject({ alsoBinds: [{ kind: 'port' }] })
  await enterInstance(page, extracted.occurrence)
  await expect(page.getByTestId('graph-breadcrumb').locator('.crumb-level')).toHaveCount(3)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().reroutes.length)).toBe(2)
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene(140))
  await page.getByTestId('graph-canvas').screenshot({ path: testInfo.outputPath('junction-extracted.png') })
  await page.getByTestId('graph-breadcrumb').getByRole('button').nth(1).click()
  await expect(page.getByTestId('graph-breadcrumb').locator('.crumb-level')).toHaveCount(2)
  await expect.poll(() => page.evaluate((id) => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return scene.graphId === 'junction-body' && scene.nodes.some((node) => node.id === id)
  }, extracted.occurrence)).toBe(true)
  const flattenPoint = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes[0]!
    renderer.setViewport({ x: 300 - node.x, y: 200 - node.y, scale: 1 })
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + 300 + node.layout.width / 2, y: canvas.top + 200 + node.layout.headerHeight / 2 }
  })
  await page.mouse.click(flattenPoint.x, flattenPoint.y)
  await page.keyboard.press('Control+Shift+F')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(3)
  const flattened = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const doc = app.activeTab()!.store.doc
    const body = doc.graphs['junction-body']!
    return { nodes: Object.values(body.nodes).map((node) => ({ type: node.type, value: node.values.value })),
      reroutes: Object.keys(body.reroutes), links: Object.values(body.links), boundary: body.boundary }
  })
  expect(flattened.nodes).toEqual([7, 11, 13].map((value) => ({ type: 'Relay', value })))
  expect(flattened.reroutes).toHaveLength(2)
  expect(flattened.links).toHaveLength(3)
  expect(boundaryItems(flattened.boundary as Boundary | undefined, 'inputs')[0]!.binds).toMatchObject({ viaReroute: flattened.reroutes[0] })
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene(140))
  await page.getByTestId('graph-canvas').screenshot({ path: testInfo.outputPath('junction-flattened.png') })
  const exported = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  const reopened = await page.evaluate(async (doc) => {
    const app = window.__dinksterTest!.app
    const failures = (await app.openDocument(doc, 'Extracted fanout'))
    return { failures, exported: app.exportDocument(app.activeTab()!.id) }
  }, exported)
  expect(reopened.failures).toEqual([])
  expect(reopened.exported).toEqual(exported)
})

for (const name of templates) nativeTest(`imports and drills into official nested subgraphs: ${name}`, async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  // Local asset inventory must not rewrite or interrupt structural navigation.
  await page.route('/api/assets/guess', (route) => route.fulfill({
    status: 503, body: 'Asset lookup unavailable in structural navigation fixture',
  }))
  await page.goto('/')
  await expectSchemasReady(page)
  const workflow = readJson(`../../core/fixtures/workflows/official-subgraphs/${name}`)
  const result = await page.evaluate(async ({ workflow, name }) => {
    const app = window.__dinksterTest!.app
    const failures = (await app.openDocument(workflow, name))
    const tab = app.activeTab()!
    const doc = tab.store.doc
    const root = doc.graphs[doc.root]!
    const outer = Object.values(root.nodes).find((node) => node.type.startsWith('#') &&
      Object.values(doc.graphs[node.type.slice(1)]!.nodes).some((child) => child.type.startsWith('#')))
    const inner = outer && Object.values(doc.graphs[outer.type.slice(1)]!.nodes).find((node) => node.type.startsWith('#'))
    return {
      failures,
      doc: JSON.parse(JSON.stringify(doc)),
      outer: outer?.id,
      inner: inner?.id,
      problems: app.problems.get().map(({ code, message, severity }) => ({ code, message, severity })),
    }
  }, { workflow, name })
  expect(result.failures).toEqual([])
  expect(result.doc.format).toBe('dinkster-workflow')
  expect(result.outer).toBeDefined()
  expect(result.inner).toBeDefined()
  const expected = nativeCatalog.importSubgraphs[name]
  expect(Object.keys(result.doc.graphs)).toEqual(expected.graphIds)
  expect(subgraphChildren(result.doc)).toEqual(expected.subgraphChildren)
  const counts = Object.fromEntries(Object.keys(expected.problemCounts).map((code) => [
    code,
    result.problems.filter((problem: any) => problem.code === code).length,
  ]))
  expect(counts).toEqual(expected.problemCounts)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBeGreaterThan(0)
  await page.screenshot({ path: testInfo.outputPath('imported.png') })
  await enterInstance(page, result.outer!)
  await expect(page.getByTestId('graph-breadcrumb').locator('.crumb-level')).toHaveCount(2)
  await enterInstance(page, result.inner!)
  await expect(page.getByTestId('graph-breadcrumb').locator('.crumb-level')).toHaveCount(3)
  await expect.poll(() => page.evaluate(() => {
    const { app, renderer } = window.__dinksterTest!
    return renderer!.getScene().graphId === app.activeTab()!.graphStack.get().at(-1)
  })).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBeGreaterThan(0)
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene(140))
  await page.screenshot({ path: testInfo.outputPath('nested.png') })
  const reopened = await page.evaluate(async (doc) => {
    const app = window.__dinksterTest!.app
    const failures = (await app.openDocument(doc, 'Reopened nested workflow'))
    return { failures, doc: JSON.parse(JSON.stringify(app.activeTab()!.store.doc)) }
  }, result.doc)
  expect(reopened.failures).toEqual([])
  expect(reopened.doc.graphs).toEqual(result.doc.graphs)
  expect(errors).toEqual([])
})

nativeTest.describe('native structural output boundaries', () => {
  nativeTest.beforeEach(async ({ page }) => {
    await page.route(/\/api\//, (route) =>
      route.fulfill({ status: 503, body: 'Frontend contract fixture' }),
    )
    await page.route('/supervisor/status', (route) =>
      route.fulfill({ status: 503 }),
    )
    await page.route('/api/nodes*', (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: { version: 'boundary-contract-fixture', schemaWire: 2 },
          nodes: {
            TextIdentity: {
              body: [
                {
                  kind: 'input',
                  id: 'value',
                  type: { kind: 'concrete', types: ['STRING'] },
                  default: '',
                },
                {
                  kind: 'output',
                  id: 'value',
                  type: { kind: 'concrete', types: ['STRING'] },
                  knownValue: { input: 'value' },
                },
              ],
            },
            CLIPTextEncode: {
              outputNode: true,
              body: [
                {
                  kind: 'input',
                  id: 'text',
                  type: { kind: 'concrete', types: ['STRING'] },
                },
                {
                  kind: 'input',
                  id: 'clip',
                  type: { kind: 'concrete', types: ['CLIP'] },
                  required: false,
                },
                {
                  kind: 'output',
                  id: 'CONDITIONING',
                  type: { kind: 'concrete', types: ['CONDITIONING'] },
                },
              ],
            },
          },
        },
      }),
    )
    await page.routeWebSocket('**/api/events?*', () => {})
    await page.goto('/')
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__dinksterTest?.app.backends
              .get()[0]
              ?.registry.get()
              ?.schemas.has('CLIPTextEncode') ?? false,
        ),
      )
      .toBe(true)
  })

  nativeTest(
    'preserves distinct primitive output values through save, reopen, and native submission',
    async ({ page }, testInfo) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const result = await page.evaluate(async () => {
        const app = window.__dinksterTest!.app
        const failures = (await app.openDocument(
          {
            nodes: [
              ...[1, 2].map((id) => ({
                id,
                type: 'primitive-subgraph',
                pos: [100, id * 250],
                widgets_values: [`Prompt ${id}`],
                properties: { proxyWidgets: [['1', 'value']] },
                inputs: [],
                outputs: [{ name: 'text' }],
              })),
              ...[3, 4].map((id) => ({
                id,
                type: 'CLIPTextEncode',
                pos: [550, (id - 2) * 250],
                inputs: [
                  { name: 'clip' },
                  { name: 'text', widget: { name: 'text' } },
                ],
                outputs: [{ name: 'CONDITIONING' }],
                widgets_values: [''],
              })),
            ],
            links: [
              [1, 1, 0, 3, 1, 'STRING'],
              [2, 2, 0, 4, 1, 'STRING'],
            ],
            definitions: {
              subgraphs: [
                {
                  id: 'primitive-subgraph',
                  name: 'Text',
                  inputs: [],
                  outputs: [
                    { id: 'text', name: 'text', type: 'STRING', linkIds: [1] },
                  ],
                  nodes: [
                    {
                      id: 1,
                      type: 'PrimitiveNode',
                      pos: [0, 0],
                      outputs: [{ name: 'STRING', type: 'STRING' }],
                      widgets_values: ['Default'],
                    },
                  ],
                  links: [
                    {
                      id: 1,
                      origin_id: 1,
                      origin_slot: 0,
                      target_id: -20,
                      target_slot: 0,
                      type: 'STRING',
                    },
                  ],
                },
              ],
            },
          },
          'Primitive output occurrences',
        ))
        const exported = app.exportDocument(app.activeTab()!.id)!
        const reopened = (await app.openDocument(
          exported,
          'Reopened primitive output occurrences',
        ))
        return {
          failures,
          reopened,
          exported,
          saved: app.exportDocument(app.activeTab()!.id),
          problems: app.problems
            .get()
            .map(({ code, severity }) => ({ code, severity })),
        }
      })
      expect(result.failures).toEqual([])
      expect(result.reopened).toEqual([])
      expect(result.saved).toEqual(result.exported)
      expect(
        result.problems.filter((problem) => problem.severity === 'error'),
      ).toEqual([])
      await expect
        .poll(() =>
          page.evaluate(() =>
            window
              .__dinksterTest!.renderer!.getScene()
              .nodes.map((node) => node.id)
              .sort(),
          ),
        )
        .toEqual(['n1', 'n2', 'n3', 'n4'])
      await page.evaluate(() =>
        window.__dinksterTest!.renderer!.fitToScene(260),
      )
      await page.screenshot({
        path: testInfo.outputPath('primitive-output-occurrences.png'),
        animations: 'disabled',
      })
      let submitted: { graph: { nodes: Record<string, unknown> } } | undefined
      await page.route('/api/jobs', (route) => {
        submitted = route.request().postDataJSON()
        return route.fulfill({
          status: 202,
          json: { jobRef: 'primitive-output-contract' },
        })
      })
      await page.evaluate(async () => {
        const app = window.__dinksterTest!.app
        await app.queue(app.activeTab()!)
      })
      expect(submitted?.graph.nodes).toEqual({
        n3: { nodeType: 'CLIPTextEncode', inputs: { text: 'Prompt 1' } },
        n4: { nodeType: 'CLIPTextEncode', inputs: { text: 'Prompt 2' } },
      })
      expect(errors).toEqual([])
    },
  )

  nativeTest(
    'reports an unrepresentable structural boundary without opening a lossy document',
    async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const result = await page.evaluate(async () => {
        const app = window.__dinksterTest!.app
        const before = app.activeTab()!
        const document = app.exportDocument(before.id)
        const failures = (await app.openDocument(
          {
            nodes: [
              {
                id: 1,
                type: 'ambiguous-output',
                inputs: [],
                outputs: [{ name: 'text' }],
              },
            ],
            links: [],
            definitions: {
              subgraphs: [
                {
                  id: 'ambiguous-output',
                  inputs: [],
                  outputs: [
                    {
                      id: 'text',
                      name: 'text',
                      type: 'STRING',
                      linkIds: [1, 2],
                    },
                  ],
                  nodes: [1, 2].map((id) => ({
                    id,
                    type: 'PrimitiveNode',
                    outputs: [{ name: 'STRING', type: 'STRING' }],
                    widgets_values: [`Driver ${id}`],
                  })),
                  links: [1, 2].map((id) => ({
                    id,
                    origin_id: id,
                    origin_slot: 0,
                    target_id: -20,
                    target_slot: 0,
                    type: 'STRING',
                  })),
                },
              ],
            },
          },
          'Ambiguous output boundary',
        ))
        return {
          failures: failures.map((failure: any) => ({
            code: failure.code,
            severity: failure.severity,
          })),
          activeTabUnchanged: app.activeTab()!.id === before.id,
          documentUnchanged:
            JSON.stringify(app.exportDocument(before.id)) ===
            JSON.stringify(document),
        }
      })
      expect(result.failures).toContainEqual({
        code: 'import.subgraphs.boundaryUnsupported',
        severity: 'error',
      })
      expect(result.activeTabUnchanged).toBe(true)
      expect(result.documentUnchanged).toBe(true)
      await openRailPanel(page, 'Problems')
      const actions = page.getByTestId('problems-panel').locator('[data-group="actions"]')
      await expect(actions.getByTestId('problem-box-line')).toContainText('The workflow document Ambiguous output boundary could not be opened.')
      await actions.locator('summary').filter({ hasText: 'Details' }).click()
      await expect(actions.locator('code:visible')).toContainText('multiple drivers for an output boundary')
      expect(errors).toEqual([])
    },
  )
})
