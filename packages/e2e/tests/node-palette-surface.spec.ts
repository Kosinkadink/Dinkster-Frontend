import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, mockProjectPacks, nativeTest as test, setShellRegion, settleWorkflow, waitForWorkspaceReady, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_PALETTE_PROOF_DIR']
if (proofDir !== undefined) mkdirSync(proofDir, { recursive: true })

const schemas = [
  {
    type: 'PaletteRichPreview',
    displayName: 'Palette schema preview with a deliberately long descriptive title',
    category: 'Image/Loaders',
    description: 'Loads a source image and exposes required, optional, and output interface details without mutating the document.',
    source: 'v3',
    pack: 'palette-proof-pack',
    isOutputNode: false,
    body: [
      { kind: 'input', id: 'model', displayName: 'Model', type: { kind: 'concrete', name: 'MODEL' }, optional: false },
      { kind: 'input', id: 'image', displayName: 'Optional source image', type: { kind: 'concrete', name: 'IMAGE' }, optional: true },
      { kind: 'output', id: 'image', displayName: 'Image', type: { kind: 'concrete', name: 'IMAGE' } },
    ],
  },
  {
    type: 'PaletteLatentSampler',
    displayName: 'Palette latent sampler',
    category: 'Latent/Sampling',
    description: 'A deterministic palette fixture with latent and model inputs.',
    source: 'v3',
    pack: 'palette-proof-pack',
    isOutputNode: false,
    body: [
      { kind: 'input', id: 'model', type: { kind: 'concrete', name: 'MODEL' }, optional: false },
      { kind: 'input', id: 'latent', type: { kind: 'concrete', name: 'LATENT' }, optional: false },
      { kind: 'output', id: 'latent', type: { kind: 'concrete', name: 'LATENT' } },
    ],
  },
  {
    type: 'PaletteImageConsumer',
    displayName: 'Palette image consumer',
    category: 'Type filters',
    description: 'Consumes an IMAGE without producing one.',
    source: 'v3',
    pack: 'palette-proof-pack',
    isOutputNode: false,
    body: [
      { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
      { kind: 'output', id: 'latent', type: { kind: 'concrete', name: 'LATENT' } },
    ],
  },
  {
    type: 'PaletteImageProducer',
    displayName: 'Palette image producer',
    category: 'Type filters',
    description: 'Produces an IMAGE without consuming one.',
    source: 'v3',
    pack: 'palette-proof-pack',
    isOutputNode: false,
    body: [
      { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
    ],
  },
  ...Array.from({ length: 28 }, (_, index) => ({
    type: `PaletteTransform${String(index).padStart(2, '0')}`,
    displayName: `Palette transform ${String(index + 1).padStart(2, '0')} with a long searchable name`,
    category: index % 2 === 0 ? 'Image/Transforms/Color' : 'Image/Transforms/Geometry',
    description: `Deterministic result ${index + 1} exercises long descriptions, keyboard scrolling, and edge containment.`,
    source: 'v3',
    pack: 'palette-proof-pack',
    isOutputNode: false,
    body: [
      { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: index % 3 === 0 },
      { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
    ],
  })),
]

async function capture(page: Page, name: string): Promise<void> {
  if (proofDir === undefined) return
  await page.screenshot({ path: join(proofDir, `${name}.png`), animations: 'disabled' })
}

async function installPaletteFixture(page: Page): Promise<void> {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404, body: 'isolated palette proof' }))
  await page.route('/api/library?*', (route) => route.fulfill({ json: { records: [], cursor: null } }))
  await page.route('https://registry.dinkster.org/static/schemas/index.json', (route) => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: { schemaVersion: 1, items: [] },
  }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'palette-proof', schemaWire: 2 },
    nodes: {},
  } }))
  await mockProjectPacks(page, ['palette-proof-pack'])
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app !== undefined)).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined)).toBe(true)
  await waitForWorkspaceReady(page)
  await page.evaluate(async (fixtureSchemas) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas(fixtureSchemas)
    const diagnostics = (await app.openDocument({
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: 'node-palette-surface-proof',
      root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } },
      view: { graphs: { g0: { nodes: {} } } },
    }, 'Node palette surface proof'))
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
  }, schemas)
  await waitForWorkspaceReady(page)
}

async function openPalette(page: Page): Promise<void> {
  const canvas = page.getByTestId('graph-canvas')
  const box = (await canvas.boundingBox())!
  // Locator actionability waits for closing panels to stop covering the canvas.
  await canvas.dblclick({ position: { x: Math.max(1, box.width - 12), y: Math.max(1, box.height - 12) } })
  await expect(page.getByTestId('node-palette')).toBeVisible()
}

test.beforeEach(async ({ page }) => installPaletteFixture(page))

test('a dropped union wire keeps both type colors and its accessible name', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'MediaSource', displayName: 'Media source', category: 'Media', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'media', type: { kind: 'union', names: ['VIDEO', 'IMAGE'] } }] }])
    await app.dispatchTo(app.activeTab()!, { command: 'node.add', params: {
      graphId: 'g0', type: 'MediaSource', position: { x: 80, y: 80 }, values: {},
    } })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  const start = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes[0]!
    const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width, y: rect.top + node.y + node.layout.pins[0]!.y }
  })
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 180, start.y + 120, { steps: 5 })
  await page.mouse.up()
  const chip = page.getByRole('group', { name: 'Input: video or image (VIDEO | IMAGE)', exact: true })
  const dot = chip.locator('.dinkster-search-chip-dot')
  await expect(dot).toHaveAttribute('aria-hidden', 'true')
  for (const theme of ['dark', 'light']) {
    await page.evaluate((theme) => { document.documentElement.dataset.theme = theme }, theme)
    const colors = theme === 'dark' ? ['hsl(195 45% 62%)', '#64B5F6'] : ['hsl(195 45% 36%)', '#4F8EC1']
    await expect.poll(() => dot.locator('path').evaluateAll(paths => paths.map(path => path.getAttribute('fill')))).toEqual(colors)
    if (proofDir) await chip.screenshot({ path: join(proofDir, `search-${theme}.png`) })
  }
  await chip.getByRole('button', { name: 'Remove connection constraint' }).click()
  await expect(chip).toHaveCount(0)
})

test('model defaults fill untouched fields once and preserve a searched preset', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const model = { kind: 'concrete', name: 'MODEL' } as const
    const base = { category: 'Sampling', source: 'v3', isOutputNode: false } as const
    app.registerSchemas([{
      ...base, type: 'ProfileSampler', displayName: 'Sampler',
      body: [
        { kind: 'input', id: 'model', type: model, optional: false },
        ...['steps', 'cfg'].map(id => ({ kind: 'input' as const, id, optional: false,
          type: { kind: 'concrete' as const, name: 'FLOAT' },
          widget: { widgetType: 'FLOAT', default: id === 'steps' ? 20 : 8, options: { step: 0.1 } } })),
      ],
      modelProfiles: [
        { family: 'Flux', input: 'model', sourceTypes: ['Flux'], filenames: [], defaults: { steps: 20, cfg: 1 } },
        { family: 'SD3', input: 'model', sourceTypes: ['SD3'], filenames: [], defaults: { steps: 28, cfg: 4.5 } },
      ],
      presets: [{ from: 'QuickSample', name: 'Quick sample' }, { from: 'FineSample', name: 'Fine sample', searchable: false }],
      replacements: [{ from: 'QuickSample', preset: { name: 'Quick sample' }, sourceBody: [],
        cases: [{ to: 'ProfileSampler', inputs: { steps: { kind: 'constant', value: 20 } } }] },
      { from: 'FineSample', preset: { name: 'Fine sample', searchable: false }, sourceBody: [],
        cases: [{ to: 'ProfileSampler', inputs: { cfg: { kind: 'constant', value: 3 } } }] }],
    }, ...['Flux', 'SD3'].map(type => ({ ...base, type, displayName: type,
      body: [{ kind: 'output' as const, id: 'model', type: model }] }))])
  })
  await openPalette(page)
  await page.getByTestId('palette-search').fill('Fine sample')
  await expect(page.locator('[data-key="entry:preset:ProfileSampler/FineSample"]')).toHaveCount(0)
  await page.getByTestId('palette-search').fill('Quick sample')
  await expect(page.locator('[data-key="entry:preset:ProfileSampler/QuickSample"]')).toBeVisible()
  await page.getByTestId('palette-search').press('Enter')
  await page.getByTestId('graph-canvas').click({ position: { x: 640, y: 220 } })
  const values = () => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)
    .find(node => node.type === 'ProfileSampler')?.values)
  await expect.poll(values).toEqual({ steps: 20, cfg: 8 })
  const connect = (family: string) => page.evaluate(type => {
    const store = window.__dinksterTest!.app.activeTab()!.store
    const graphId = 'g0'
    const nodes = Object.values(store.doc.graphs.g0!.nodes)
    if (!nodes.some(node => node.type === type)) store.dispatch({ command: 'node.add', params: {
      graphId, type, position: { x: 120, y: type === 'Flux' ? 320 : 130 },
    } })
    const source = Object.values(store.doc.graphs.g0!.nodes).find(node => node.type === type)!.id
    const target = nodes.find(node => node.type === 'ProfileSampler')!.id
    const result = store.dispatch({ command: 'link.connect', params: {
      graphId, from: { node: source, port: 'model' }, to: { node: target, port: 'model' },
    } })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
  }, family)
  await connect('SD3')
  await expect.poll(values).toEqual({ steps: 20, cfg: 4.5 })
  await connect('Flux')
  const offer = page.getByTestId('model-profile-offer')
  const toggle = offer.getByRole('button', { name: 'Flux defaults' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await settleWorkflow(page)
  await capture(page, 'profile-label')
  await offer.getByRole('button', { name: 'Close' }).click()
  await expect(offer).toBeHidden()
  expect(await values()).toEqual({ steps: 20, cfg: 4.5 })
  await connect('SD3')
  await connect('Flux')
  await toggle.click()
  await expect(offer).toContainText('cfg')
  await capture(page, 'profile-offer')
  await offer.getByRole('button', { name: 'Use defaults' }).click()
  await expect.poll(values).toEqual({ steps: 20, cfg: 1 })
  await expect(offer).toBeHidden()
  await settleWorkflow(page)
  await capture(page, 'profile-settled')
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find(item => item.node.type === 'ProfileSampler')!
    const view = renderer.getViewport()
    return { x: view.x + (node.x + 30) * view.scale, y: view.y + (node.y + 12) * view.scale }
  })
  await page.getByTestId('graph-canvas').click({ position: point, button: 'right' })
  await page.locator('[data-item-id="core.node.presets"]').hover()
  const fine = page.locator('[data-item-id="core.node.preset.FineSample"]')
  await expect(fine).toBeVisible()
  await capture(page, 'profile-menu')
  await fine.click()
  await expect.poll(values).toEqual({ steps: 20, cfg: 3 })
  await connect('SD3')
  await expect(offer).toBeHidden()
  expect(await values()).toEqual({ steps: 20, cfg: 3 })
})

test('previews and places a preset as one configured operation', async ({ page }) => {
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'PresetTarget', displayName: 'Full operation', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'choice', id: 'layout', required: true, default: 'full', shared: [], options: [
      { key: 'full', rows: [] },
      { key: 'model_only', rows: [{ kind: 'input', id: 'strength', optional: false,
        type: { kind: 'concrete', name: 'FLOAT' }, widget: { widgetType: 'number', default: 1, options: {} } }] },
    ] }],
    presets: [{ from: 'OldModelOnly', name: 'Model only preset', searchTerms: ['single model'] }],
    replacements: [{ from: 'OldModelOnly', preset: { name: 'Model only preset' },
      sourceBody: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['FLOAT'] },
        default: -0.75, widget: { type: 'number', options: {} } }],
      cases: [{ to: 'PresetTarget', inputs: { 'layout.strength': { kind: 'copy', input: 'amount' } },
        slotVariants: { layout: 'model_only' } }],
    }],
  }]))
  const canvas = page.getByTestId('graph-canvas')
  const box = (await canvas.boundingBox())!
  await canvas.dblclick({ position: { x: box.width - 60, y: 100 } })
  await page.getByTestId('palette-search').fill('single model')
  await expect(page.locator('[data-key="entry:preset:PresetTarget/OldModelOnly"]')).toBeVisible()
  await expect(page.getByTestId('search-node-preview')).toHaveAttribute('aria-label', /Model only preset/)
  await expect(page.getByTestId('search-node-preview')).toHaveAttribute('data-preview-ready', 'PresetTarget')
  await page.getByTestId('palette-search').press('Enter')
  await canvas.click({ position: { x: 400, y: 170 } })
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.graphs[doc.root]!.nodes)
  })).toMatchObject([{
    type: 'PresetTarget', title: 'Model only preset',
    values: { 'layout.strength': -0.75 }, dynamic: { layout: { selected: 'model_only' } },
  }])
  expect(await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs))).toEqual(['g0'])
})

test('places a node in a fresh workflow before its first scene is ready', async ({ page }) => {
  let release!: () => void
  const sceneReady = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/workflow-scenes-worker-entry.ts*', async (route) => {
    await sceneReady
    await route.continue()
  })
  try {
    await installPaletteFixture(page)
    await openPalette(page)
    const search = page.getByTestId('palette-search')
    await search.fill('Palette image producer')
    await search.press('Enter')
    await page.getByTestId('graph-canvas').click({ position: { x: 450, y: 300 } })
    await expect.poll(() => page.evaluate(() => {
      const doc = window.__dinksterTest!.app.activeTab()!.store.doc
      return Object.values(doc.graphs[doc.root]!.nodes).map((node) => node.type)
    })).toEqual(['PaletteImageProducer'])
  } finally {
    release()
  }
  await expect(page.getByText('1 node, 1 selected', { exact: true })).toBeVisible()
})

test('new file nodes choose the first compatible file in the placement undo step and allow empty catalogs', async ({ page }) => {
  let empty = false
  const chosen = { digest: `blake3:${'b'.repeat(64)}`, name: 'z-newest.png', size: 27,
    mediaType: 'image/png', virtualPath: 'mounts/input/z-newest.png' }
  await page.route('**/api/mounts', (route) => route.fulfill({ json: {
    mountChangesAllowed: false, mounts: [{ id: 'input', mode: 'read', state: 'ready', kind: 'media/image' }],
  } }))
  await page.route('**/api/mounts/entries?*', (route) => route.fulfill({ json: { entries: empty ? [] : [
    { ...chosen, name: 'unsupported.tiff', mediaType: 'image/tiff' }, chosen,
    { ...chosen, name: 'a-older.png', virtualPath: 'mounts/input/a-older.png', digest: `blake3:${'c'.repeat(64)}` },
  ] } }))
  await installPaletteFixture(page)
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'PaletteFile', displayName: 'Palette file', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
      widget: { widgetType: 'ASSET', default: null, options: { accept: ['image/png'] }, kind: 'media/image' } },
    { kind: 'choice', id: 'to', required: true, default: 'size', shared: [], options: [
      { key: 'size', rows: [{ kind: 'input', id: 'width', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', default: 512, options: {} } }] },
    ] }],
  }]))
  const values = () => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)
    .map((node) => node.values))
  const place = async () => {
    await openPalette(page)
    await page.getByTestId('palette-search').fill('Palette file')
    await page.getByTestId('palette-search').press('Enter')
    await expect(page.getByTestId('node-palette')).not.toBeVisible()
    await page.getByTestId('graph-canvas').click({ position: { x: 450, y: 300 } })
  }
  await place()
  await expect.poll(values).toEqual([{ image: chosen }])
  await page.keyboard.press('Control+z')
  await expect.poll(values).toEqual([])
  empty = true
  await place()
  await expect.poll(values).toEqual([{ image: null }])
})

test('paste, palette placement and double click use the innermost frame body', async ({ page, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'PlacementAmount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', default: 7, options: {} } }],
    }])
    const result = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'pointer-placement', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Workflow', nextOrdinal: 10, nodes: {
          first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
          copy: { id: 'copy', type: 'PlacementAmount', values: { amount: 7 } },
        }, links: {}, nets: {}, reroutes: {} },
        body: { id: 'body', name: 'Body', nextOrdinal: 20, nodes: {
          inner: { id: 'inner', type: '#leaf', values: {} },
        }, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
        leaf: { id: 'leaf', name: 'Leaf', nextOrdinal: 30, nodes: {}, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
        container: { id: 'container', name: 'Other ancestor', nextOrdinal: 1, nodes: {
          use: { id: 'use', type: '#body', values: {} },
        }, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
        unrelated: { id: 'unrelated', name: 'Unrelated', nextOrdinal: 0, nodes: {}, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
      },
      view: { graphs: {
        root: { nodes: {
          first: { position: { x: 50, y: 100 }, frame: { open: true, width: 650, height: 650 } },
          second: { position: { x: 1050, y: 100 }, frame: { open: true, width: 450, height: 650 } },
          copy: { position: { x: 50, y: 820 } },
        } },
        body: { nodes: { inner: { position: { x: 40, y: 60 }, frame: { open: true, width: 350, height: 280 } } } },
      } },
    }, 'Pointer placement')
    if (result.length > 0) throw new Error(JSON.stringify(result))
  })
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.nodeId === 'inner').length)).toBe(2)
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.8 })
  })
  await expect.poll(() => page.evaluate(() => ['first', 'second', 'copy'].every((id) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id)))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['copy']))
  await page.keyboard.press('Control+c')
  const documentState = () => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return { view: doc.view, graphs: Object.fromEntries(Object.entries(doc.graphs).map(([id, graph]) => {
      // Undo preserves both local and shared ID allocation high-water marks.
      const { actorCursors: _, nextOrdinal: __, ...content } = graph
      return [id, content]
    })) }
  })
  const original = await documentState()
  const sceneState = () => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes
      .map((node) => ({
        id: node.id,
        x: node.x,
        y: node.y,
        width: node.layout.width,
        height: node.layout.height,
        offsetX: node.frame?.offsetX,
        offsetY: node.frame?.offsetY,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)))
  const originalScene = await sceneState()
  for (const action of ['paste', 'palette', 'double-click'] as const) {
    for (const surface of ['body', 'bar', 'wall', 'bottom', 'nested-body', 'nested-bar', 'nested-wall', 'nested-bottom', 'canvas', 'crowded-wall']) {
      if (action === 'double-click' && surface !== 'body' && surface !== 'nested-body') continue
      if (surface === 'crowded-wall') {
        await page.evaluate(async () => {
          const app = window.__dinksterTest!.app
          const result = await app.dispatchEditTo(app.activeTab()!, { command: 'node.move', params: { graphId: 'root', positions: { second: { x: 850, y: 100 } } } })
          if (!result.ok) throw new Error(JSON.stringify(result))
        })
        await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'second')?.x)).toBe(850)
      }
      const target = await page.evaluate((surface) => {
        const scene = window.__dinksterTest!.renderer!.getScene()
        const outer = scene.nodes.find((node) => node.id === 'first')!
        const nested = surface.startsWith('nested-')
        const frame = nested ? scene.nodes.find((node) => node.source?.frameId === 'first' && node.frame !== undefined)! : outer
        const part = surface.replace('nested-', '').replace('crowded-', '')
        const point = part === 'canvas' ? { x: 750, y: 810 }
          : part === 'bar' ? { x: frame.x + frame.layout.width / 2, y: frame.y + frame.layout.headerHeight / 2 }
          : part === 'wall' ? { x: frame.x + (nested ? 1 : frame.layout.width - 1), y: frame.y + frame.layout.height - 90 }
          : part === 'bottom' ? { x: frame.x + frame.layout.width / 2, y: frame.y + frame.layout.height - 1 }
          : { x: frame.x + frame.layout.width - 145, y: frame.y + frame.layout.height - 90 }
        const graphId = part === 'body' ? (nested ? 'leaf' : 'body') : nested ? 'body' : 'root'
        const owner = graphId === 'leaf' ? frame : graphId === 'body' ? outer : undefined
        return { point, graphId, part, nested, frame: { x: frame.x, y: frame.y, width: frame.layout.width, height: frame.layout.height },
          obstacleRight: scene.nodes.find((node) => node.id === 'second')!.x + scene.nodes.find((node) => node.id === 'second')!.layout.width,
          offset: { x: owner?.frame?.offsetX ?? 0, y: owner?.frame?.offsetY ?? 0 } }
      }, surface)
      const box = (await page.getByTestId('graph-canvas').boundingBox())!
      if (action !== 'paste') {
        const palette = page.getByTestId('node-palette')
        const checkDefinition = async (id: string, name: string, available: boolean) => {
          await page.getByTestId('palette-search').fill(name)
          const entry = palette.locator(`[data-key="entry:#${id}"]`)
          await expect(entry).toHaveCount(available ? 1 : 0)
          if (available) await expect(entry.and(palette.getByRole('option', { name: `${name} Workflow`, exact: true }))).toBeVisible()
        }
        if (action === 'double-click') {
          await page.mouse.dblclick(box.x + target.point.x * 0.8, box.y + target.point.y * 0.8)
          await expect(palette).toBeVisible()
        } else {
          await openPalette(page)
        }
        await checkDefinition('body', 'Body', action === 'palette')
        await checkDefinition('container', 'Other ancestor', action === 'palette')
        await checkDefinition('leaf', 'Leaf', action === 'palette' || !target.nested)
        if (action === 'double-click') {
          await checkDefinition('unrelated', 'Unrelated', true)
          await page.screenshot({ path: testInfo.outputPath(`${action}-${surface}-search.png`), animations: 'disabled' })
        }
        await page.getByTestId('palette-search').fill('Amount')
        await page.getByTestId('palette-search').press('Enter')
        await expect(page.getByTestId('node-palette')).not.toBeVisible()
      }
      await page.mouse.move(box.x + target.point.x * 0.8, box.y + target.point.y * 0.8)
      if (action === 'paste') await page.keyboard.press('Control+v')
      else await page.mouse.click(box.x + target.point.x * 0.8, box.y + target.point.y * 0.8)
      await expect.poll(() => page.evaluate((graphId) => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs[graphId]!.nodes)
        .filter((node) => node.type === 'PlacementAmount').length, target.graphId)).toBe(target.graphId === 'root' ? 2 : 1)
      await expect.poll(() => page.evaluate((graphId) => {
        const bridge = window.__dinksterTest!
        const node = Object.values(bridge.app.activeTab()!.store.doc.graphs[graphId]!.nodes)
          .find((node) => node.type === 'PlacementAmount' && node.id !== 'copy')!
        const scene = bridge.renderer!.getScene()
        return scene.nodes.filter((item) => (item.source?.nodeId ?? item.id) === node.id && (item.source?.graphId ?? scene.graphId) === graphId).length
      }, target.graphId)).toBe(target.graphId === 'root' ? 1 : 2)
      const placed = await page.evaluate(({ graphId }) => {
        const bridge = window.__dinksterTest!
        const tab = bridge.app.activeTab()!
        const node = Object.values(tab.store.doc.graphs[graphId]!.nodes).find((node) => node.type === 'PlacementAmount' && node.id !== 'copy')!
        const scene = bridge.renderer!.getScene()
        return {
          position: tab.store.doc.view.graphs[graphId]!.nodes[node.id]!.position,
          drawings: scene.nodes.filter((item) => (item.source?.nodeId ?? item.id) === node.id && (item.source?.graphId ?? scene.graphId) === graphId).map((item) => ({ id: item.id, x: item.x, y: item.y, width: item.layout.width, height: item.layout.height, header: item.layout.headerHeight })),
          selected: [...bridge.controller!.getSelection()],
          counts: Object.fromEntries(Object.entries(tab.store.doc.graphs).map(([id, graph]) => [id, Object.keys(graph.nodes).length])),
        }
      }, target)
      expect(placed.counts).toEqual({ root: target.graphId === 'root' ? 4 : 3, body: target.graphId === 'body' ? 2 : 1, leaf: target.graphId === 'leaf' ? 1 : 0,
        container: 1, unrelated: 0 })
      expect(placed.drawings).toHaveLength(target.graphId === 'root' ? 1 : 2)
      expect(placed.selected).toHaveLength(1)
      const selected = placed.drawings.find((node) => placed.selected.includes(node.id))!
      expect(selected).toBeDefined()
      if (target.part === 'bar') {
        expect(selected.y + selected.height).toBeCloseTo(target.frame.y - 20, 3)
      } else if (target.part === 'wall') {
        if (target.nested) expect(selected.x + selected.width).toBeCloseTo(target.frame.x - 20, 3)
        else if (surface === 'crowded-wall') expect(selected.x).toBeCloseTo(target.obstacleRight + 20, 3)
        else expect(selected.x).toBeCloseTo(target.frame.x + target.frame.width + 20, 3)
      } else if (target.part === 'bottom') {
        expect(selected.y).toBeCloseTo(target.frame.y + target.frame.height + 20, 3)
      } else if (action !== 'paste') {
        expect(selected.x + selected.width / 2).toBeCloseTo(target.point.x, 0)
        expect(selected.y + selected.header / 2).toBeCloseTo(target.point.y, 0)
      } else {
        expect(placed.position!.x).toBeCloseTo(target.point.x - target.offset.x, 3)
        expect(placed.position!.y).toBeCloseTo(target.point.y - target.offset.y, 3)
      }
      await expect.poll(() => page.evaluate(() => {
        const renderer = window.__dinksterTest!.renderer!
        return renderer.getScene().nodes.every((node) => renderer.nodePresentationForPaint(node.id).opacity === 1)
      })).toBe(true)
      await page.screenshot({ path: testInfo.outputPath(`${action}-${surface}.png`), animations: 'disabled' })
      await page.keyboard.press('Control+z')
      if (surface === 'crowded-wall') await page.keyboard.press('Control+z')
      await expect.poll(documentState).toEqual(original)
      // Wait for the asynchronous scene worker to apply the undone frame bounds
      // before the next iteration reads target geometry from renderer.getScene().
      await expect.poll(sceneState).toEqual(originalScene)
    }
  }
})

test('canvas search opens at the pointer with the global search surface and an app-wide backdrop', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.getByTestId('topbar-search').click()
  await page.getByTestId('universal-search-input').fill('Palette image')
  const globalWidth = (await page.getByTestId('universal-search').boundingBox())!.width
  await capture(page, 'global-search-reference')
  await page.keyboard.press('Escape')

  const canvas = page.getByTestId('graph-canvas')
  const box = (await canvas.boundingBox())!
  const point = { x: box.x + 400, y: box.y + 160 }
  await page.mouse.dblclick(point.x, point.y)
  const palette = page.getByTestId('node-palette')
  const input = page.getByTestId('palette-search')
  await expect(input).toBeFocused()
  const opening = (await palette.boundingBox())!
  expect(opening.width).toBe(globalWidth)
  expect(opening.y).toBe(point.y)
  expect(opening.x + opening.width / 2).toBe(point.x)
  await capture(page, 'canvas-search-double-click')
  await input.fill('Palette image consumer')
  await expect(palette.getByRole('option').first()).toContainText('Palette image consumer')
  expect((await palette.boundingBox())!.y).toBe(opening.y)
  await capture(page, 'canvas-search-typed')

  const backdrop = page.getByTestId('palette-backdrop')
  expect(await backdrop.boundingBox()).toEqual({ x: 0, y: 0, width: 1600, height: 950 })
  // The first click outside the canvas dismisses search, not the control behind it.
  await page.getByTestId('topbar-search').click({ force: true })
  await expect(palette).toHaveCount(0)
  await expect(page.getByTestId('universal-search')).toHaveCount(0)
  await expect(canvas).toBeFocused()
  await canvas.press('Shift+F10')
  const addNode = page.getByRole('menuitem', { name: 'Add node...', exact: true })
  await expect(addNode).toBeVisible()
  await addNode.focus()
  await page.keyboard.press('Enter')
  await expect(palette).toBeVisible()
  await expect(input).toBeFocused()
  expect((await palette.boundingBox())!.width).toBe(globalWidth)
  await capture(page, 'canvas-search-keyboard-context-menu')
})

test('palette insertion awaits acceptance without stealing newer selection or navigation', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.route('**/api/library?*', (route) => route.fulfill({ json: { records: [] } }))
  await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    const dispatch = app.dispatchEditTo.bind(app)
    app.dispatchEditTo = (tab: any, invocation: any) => {
      if (invocation.command !== 'node.add') return dispatch(tab, invocation)
      return new Promise((resolve) => {
        ;(window as any).__completePalette = (accepted: boolean) => resolve(accepted
          ? dispatch(tab, invocation)
          : { ok: false, diagnostics: [{ severity: 'error', origin: 'command', code: 'command.rejected', message: 'Palette insertion refused for test' }] })
      })
    }
  })
  const state = () => page.evaluate(() => ({
    nodes: Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes),
    selection: [...window.__dinksterTest!.controller!.getSelection()],
  }))
  const insert = async () => {
    await openPalette(page)
    await page.getByTestId('palette-search').fill('Palette image producer')
    await expect(page.locator('canvas.palette-node-preview')).toHaveAttribute('data-preview-ready', 'PaletteImageProducer')
    await capture(page, 'app-node-search-typed')
    await page.getByTestId('palette-search').press('Enter')
    const canvas = page.getByTestId('graph-canvas')
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + 250, box.y + 200)
    await expect(canvas).toHaveAttribute('data-placement-ghost', 'visible')
    await page.mouse.click(box.x + 250, box.y + 200)
    await expect(canvas).not.toHaveAttribute('data-placement-ghost', 'visible')
  }
  await page.screenshot({ path: testInfo.outputPath('palette-default.png') })
  await insert()
  expect(await state()).toEqual({ nodes: [], selection: [] })
  await page.screenshot({ path: testInfo.outputPath('palette-pending.png') })
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 100))
  await page.evaluate(() => (window as any).__completePalette(false))
  const refusal = page.locator('.dinkster-toast-message').filter({ hasText: 'That change cannot be made here.' })
  await expect(refusal).toBeVisible()
  expect(await state()).toEqual({ nodes: [], selection: [] })
  await page.clock.runFor(300)
  await page.screenshot({ path: testInfo.outputPath('palette-refused.png'), animations: 'disabled' })
  await refusal.getByRole('button', { name: 'Dismiss notification' }).click()
  await page.clock.resume()

  const firstId = await page.evaluate(() => (window.__dinksterTest!.app.activeTab()!.store as any).predictedNodeId('g0'))
  expect(firstId).toBeTruthy()
  await insert()
  await page.evaluate(() => (window as any).__completePalette(true))
  await expect.poll(state).toEqual({ nodes: [firstId], selection: [firstId] })
  await page.screenshot({ path: testInfo.outputPath('palette-accepted.png') })
  const secondId = await page.evaluate(() => (window.__dinksterTest!.app.activeTab()!.store as any).predictedNodeId('g0'))
  await insert()
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection([]))
  await page.evaluate(() => (window as any).__completePalette(true))
  await expect.poll(state).toEqual({ nodes: [firstId, secondId], selection: [] })

  await insert()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as any
    const original = app.activeTab()!
    await app.createWorkflow()
    app.activeTabId.set(original.id)
  })
  await page.evaluate(() => (window as any).__completePalette(false))
  await expect(refusal).toHaveCount(0)
  expect(await state()).toEqual({ nodes: [firstId, secondId], selection: [] })
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  await expect.poll(state).toEqual({ nodes: [firstId], selection: [] })

  const thirdId = await page.evaluate(() => (window.__dinksterTest!.app.activeTab()!.store as any).predictedNodeId('g0'))
  await insert()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as any
    const original = app.activeTab()!
    await app.createWorkflow()
    app.activeTabId.set(original.id)
  })
  await page.evaluate(() => (window as any).__completePalette(true))
  await expect.poll(state).toEqual({ nodes: [firstId, thirdId], selection: [] })
})

test('semantic result ownership, filters, focus, and placement stay mutation free until activation', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'PalettePositionSingle', displayName: 'Palette position single', category: 'Type filters', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }],
  }]))
  const canvas = page.getByTestId('graph-canvas')
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  await openPalette(page)

  const palette = page.getByRole('dialog', { name: 'Add a node', exact: true })
  const input = page.getByTestId('palette-search')
  const listbox = palette.getByRole('listbox', { name: 'Add a node' })
  await expect(input).toBeFocused()
  const openingTop = (await palette.boundingBox())!.y
  const openingFieldTop = (await input.boundingBox())!.y
  await input.fill('Palette in:IMAGE')
  await expect(listbox.getByRole('group', { name: 'Nodes 31', exact: true })).toBeVisible()
  const fullBounds = (await palette.boundingBox())!
  expect(fullBounds.y).toBe(openingTop)
  expect((await input.boundingBox())!.y).toBe(openingFieldTop)
  await capture(page, 'app-low-canvas-31-results')
  await input.fill('Palette position single')
  await expect(listbox.getByRole('option')).toHaveCount(1)
  const shortBounds = (await palette.boundingBox())!
  expect(shortBounds.y).toBe(fullBounds.y)
  expect((await input.boundingBox())!.y).toBe(openingFieldTop)
  expect(shortBounds.height).toBeLessThan(fullBounds.height)
  await capture(page, 'app-low-canvas-one-result')
  await input.fill('')
  await expect(listbox.getByRole('group', { name: /^Nodes \d+$/ })).toBeVisible()
  await expect(listbox.locator('[data-key^="category:"]')).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await capture(page, '01-after-zero-query-edge-1600x950')

  await input.fill('Palette schema preview')
  await expect(listbox.locator('[data-key="entry:PaletteRichPreview"]')).toBeVisible()
  await expect(page.getByTestId('search-preview')).toContainText(schemas[0]!.displayName)
  await expect(page.getByTestId('search-preview')).toContainText(schemas[0]!.description)
  await expect(page.locator('canvas.palette-node-preview')).toHaveAttribute('data-preview-ready', 'PaletteRichPreview')
  const activeId = await input.getAttribute('aria-activedescendant')
  expect(activeId).not.toBeNull()
  await expect(page.locator(`#${activeId}`)).toHaveAttribute('role', 'option')
  await capture(page, '02-after-long-schema-preview-1600x950')

  await input.fill('no node can match this query')
  await expect(palette.locator('.dinkster-search-empty')).toContainText('No matching nodes')
  expect(await listbox.ariaSnapshot()).not.toContain('No matching nodes')
  await expect(input).not.toHaveAttribute('aria-activedescendant')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await capture(page, '03-after-no-matches-1600x950')

  await input.fill('')
  await palette.getByRole('button', { name: 'Category', exact: true }).click()
  await palette.getByRole('menuitemradio', { name: 'Image (29)', exact: true }).click()
  await expect(palette.getByRole('button', { name: 'Remove category: Image' })).toBeVisible()
  await input.fill('Palette transform')
  const inputFilter = palette.getByRole('button', { name: 'Inputs', exact: true })
  await inputFilter.click()
  const filterMenu = palette.getByRole('menu')
  await expect(filterMenu.getByRole('menuitemcheckbox', { name: 'Input: IMAGE', exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await capture(page, '04-after-category-type-filter-1600x950')
  await page.keyboard.press('Escape')
  await expect(filterMenu).toHaveCount(0)
  await expect(palette).toBeVisible()
  await expect(inputFilter).toBeFocused()

  await palette.getByRole('button', { name: 'Remove category: Image' }).click()
  await input.fill('Palette image')
  await inputFilter.click()
  const takesField = palette.getByRole('textbox', { name: 'Filter input types', exact: true })
  await expect(takesField).toHaveAttribute('placeholder', 'Find a type')
  // Alignment describes the settled menu, not its arrival scale and offset.
  await palette.locator('.dinkster-menu-popover').evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
  const takesBox = (await palette.locator('.dinkster-menu-popover').boundingBox())!
  const takesAnchor = (await inputFilter.boundingBox())!
  expect(takesBox.x + takesBox.width).toBeCloseTo(takesAnchor.x + takesAnchor.width, 1)
  await capture(page, 'app-takes-menu')
  await takesField.fill('image')
  await expect(filterMenu.locator('[data-active]')).toHaveAccessibleName('Input: IMAGE')
  await capture(page, 'app-typed-takes')
  await takesField.press('Enter')
  await expect(input).toBeFocused()
  await expect(listbox.locator('[data-key="entry:PaletteImageConsumer"]')).toBeVisible()
  await expect(listbox.locator('[data-key="entry:PaletteImageProducer"]')).toHaveCount(0)
  await palette.getByRole('button', { name: 'Outputs', exact: true }).click()
  const givesField = palette.getByRole('textbox', { name: 'Filter output types', exact: true })
  await capture(page, 'app-gives-menu')
  await givesField.fill('latent')
  await expect(filterMenu.locator('[data-active]')).toHaveAccessibleName('Output: LATENT')
  await capture(page, 'app-typed-gives')
  await givesField.press('Enter')
  await expect(input).toBeFocused()
  await expect(palette.locator('.dinkster-search-chip')).toHaveText(['IMAGE', 'LATENT'])
  await expect(listbox.getByRole('option')).toHaveCount(1)
  await capture(page, 'app-menu-picked-requirements')
  await palette.getByRole('button', { name: 'Remove Output: LATENT', exact: true }).click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Palette image')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await input.fill('Palette transform')
  await input.focus()

  for (let index = 0; index < 24; index += 1) await input.press('ArrowDown')
  const tailId = await input.getAttribute('aria-activedescendant')
  expect(tailId).not.toBeNull()
  const activeTail = page.locator(`#${tailId}`)
  await expect(activeTail).toContainText('Palette transform 25')
  await expect(activeTail).toBeInViewport()
  const [activeTailBox, groupHeaderBox, resultListboxBox] = await Promise.all([
    activeTail.boundingBox(),
    listbox.locator('.dinkster-search-group-heading').boundingBox(),
    listbox.boundingBox(),
  ])
  expect(activeTailBox).not.toBeNull()
  expect(groupHeaderBox).not.toBeNull()
  expect(resultListboxBox).not.toBeNull()
  expect(activeTailBox!.y).toBeGreaterThanOrEqual(groupHeaderBox!.y + groupHeaderBox!.height)
  expect(activeTailBox!.y + activeTailBox!.height).toBeLessThanOrEqual(resultListboxBox!.y + resultListboxBox!.height)
  await expect(input).toBeFocused()
  await capture(page, '05-after-keyboard-tail-1600x950')

  const paletteBox = (await palette.boundingBox())!
  const canvasBox = (await canvas.boundingBox())!
  expect(paletteBox.x).toBeGreaterThanOrEqual(canvasBox.x)
  expect(paletteBox.y).toBeGreaterThanOrEqual(canvasBox.y)
  expect(paletteBox.x + paletteBox.width).toBeLessThanOrEqual(canvasBox.x + canvasBox.width)
  expect(paletteBox.y + paletteBox.height).toBeLessThanOrEqual(canvasBox.y + canvasBox.height)

  await input.press('Enter')
  await expect(palette).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await page.mouse.move(canvasBox.x + 20, canvasBox.y + 400)
  await expect(canvas).toHaveAttribute('data-placement-ghost', 'visible')
  await page.keyboard.press('Escape')
  await expect(canvas).not.toHaveAttribute('data-placement-ghost', 'visible')

  await canvas.click({ button: 'right', position: { x: 200, y: 180 } })
  await page.getByRole('menuitem', { name: 'Add node...', exact: true }).click()
  await expect(palette).toBeVisible()
  await expect(input).toBeFocused()
  await palette.getByRole('tab', { name: 'Blueprints', exact: true }).focus()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('node-palette')).toHaveCount(0)
  await expect(canvas).toBeFocused()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
})

test('result hierarchy, preview, scrolling, and popovers remain contained at desktop and narrow sizes', async ({ page }) => {
  for (const viewport of [
    { name: '06-after-populated-edge-1366x768', width: 1366, height: 768 },
    { name: '07-after-populated-edge-360x640', width: 360, height: 640 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    if (viewport.width === 360) {
      await setShellRegion(page, 'right', false)
    }
    await openPalette(page)
    const palette = page.getByTestId('node-palette')
    const input = page.getByTestId('palette-search')
    await input.fill('Palette transform')
    for (let index = 0; index < 26; index += 1) await input.press('ArrowDown')
    const activeId = await input.getAttribute('aria-activedescendant')
    expect(activeId).not.toBeNull()
    const active = page.locator(`#${activeId}`)
    await expect(active).toBeInViewport()
    const title = active.locator('.dinkster-search-row-title')
    expect(await title.evaluate((element) => {
      const context = document.createElement('canvas').getContext('2d')!
      context.font = getComputedStyle(element).font
      return element.getBoundingClientRect().width - context.measureText('Palette').width
    })).toBeGreaterThanOrEqual(0)
    const activeBox = (await active.boundingBox())!
    const resultBox = (await palette.getByRole('listbox', { name: 'Add a node' }).boundingBox())!
    expect(activeBox.y).toBeGreaterThanOrEqual(resultBox.y)
    expect(activeBox.y + activeBox.height).toBeLessThanOrEqual(resultBox.y + resultBox.height)

    const outputFilter = palette.getByRole('button', { name: 'Outputs', exact: true })
    await outputFilter.click()
    const filterMenu = palette.locator('.dinkster-menu-popover')
    await expect(filterMenu).toBeVisible()
    await filterMenu.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
    const paletteBox = (await palette.boundingBox())!
    const filterBox = (await filterMenu.boundingBox())!
    expect(filterBox.x).toBeGreaterThanOrEqual(0)
    expect(filterBox.y).toBeGreaterThanOrEqual(paletteBox.y)
    expect(filterBox.x + filterBox.width).toBeLessThanOrEqual(paletteBox.x + paletteBox.width)
    expect(filterBox.y + filterBox.height).toBeLessThanOrEqual(paletteBox.y + paletteBox.height)
    if (viewport.width === 360) {
      await page.setViewportSize({ width: 240, height: viewport.height })
      await expect(filterMenu).toHaveCount(0)
      await outputFilter.click()
      await expect.poll(async () => (await filterMenu.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0)
      expect((await filterMenu.boundingBox())!.x + (await filterMenu.boundingBox())!.width).toBeLessThanOrEqual(240)
      await page.setViewportSize({ width: 600, height: viewport.height })
      await expect(filterMenu).toHaveCount(0)
      await outputFilter.click()
      await expect.poll(async () => (await filterMenu.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(filterBox.width)
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await expect(filterMenu).toHaveCount(0)
      await outputFilter.click()
      await expect.poll(async () => (await filterMenu.boundingBox())?.width ?? 0).toBe(filterBox.width)
    }
    await page.keyboard.press('Escape')
    await expect(outputFilter).toBeFocused()
    await expect(palette).toBeVisible()

    if (viewport.width === 360) {
      await expect(page.getByTestId('search-preview')).toBeHidden()
      const tabs = await palette.getByRole('tab').all()
      const tabBoxes = await Promise.all(tabs.map((tab) => tab.boundingBox()))
      expect(new Set(tabBoxes.map((box) => box!.y)).size).toBe(1)
      expect((await outputFilter.boundingBox())!.y).toBeGreaterThanOrEqual(tabBoxes[0]!.y + tabBoxes[0]!.height)
      const titleBox = (await title.boundingBox())!
      const categoryBox = (await active.locator('.dinkster-search-row-end').boundingBox())!
      expect(titleBox.width).toBeGreaterThan(categoryBox.width)
      await page.setViewportSize({ width: 240, height: viewport.height })
      await expect.poll(() => palette.getByRole('tab').evaluateAll((elements) =>
        elements.length > 0 && elements.every((element) => element.getBoundingClientRect().height > 0) &&
        new Set(elements.map((element) => element.getBoundingClientRect().y)).size === 1)).toBe(true)
      await expect(async () => {
        await palette.getByRole('tab').last().scrollIntoViewIfNeeded()
        await expect(palette.getByRole('tab').last()).toBeInViewport()
      }).toPass()
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await outputFilter.focus()
      await page.keyboard.press('Tab')
      await expect(palette.getByRole('button', { name: 'Category', exact: true })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(input).toBeFocused()
      await expect(input).toHaveAttribute('aria-controls', await palette.getByRole('listbox').getAttribute('id') as string)
    }

    const box = (await palette.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
    await capture(page, viewport.name)
    await input.press('Escape')
  }
})

test('a dropped wire keeps compatible results and atomic insertion while its chip can cancel only the constraint', async ({ page }) => {
  const canvas = page.getByTestId('graph-canvas')
  const sourceId = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const outcome = await app.dispatchTo(tab, { command: 'node.add', params: {
      graphId: 'g0', type: 'PaletteImageProducer', position: { x: 80, y: 80 }, values: {},
    } })
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    return Object.keys(tab.store.doc.graphs.g0!.nodes)[0]!
  })
  await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id), sourceId)).toBe(true)
  const dropWire = async () => {
    const start = await page.evaluate((id) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((node) => node.id === id)!
      const pin = node.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'image')!
      const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
      return { x: rect.left + node.x + node.layout.width, y: rect.top + node.y + pin.y }
    }, sourceId)
    const box = (await canvas.boundingBox())!
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + 30, start.y + 30)
    await page.mouse.move(box.x + box.width - 30, box.y + box.height - 30)
    await page.mouse.up()
    await expect(page.getByTestId('node-palette')).toHaveAttribute('data-link-drop', 'in')
  }
  const input = page.getByTestId('palette-search')
  const palette = page.getByTestId('node-palette')
  const nodes = () => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes))
  await dropWire()
  await input.fill('Palette image')
  await expect(palette.locator('[data-key="entry:PaletteImageConsumer"]')).toBeVisible()
  await expect(palette.locator('[data-key="entry:PaletteImageProducer"]')).toHaveCount(0)
  await expect(palette.getByRole('group', { name: 'Input: image (IMAGE)', exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink !== undefined)).toBe(true)
  await capture(page, 'app-wire-compatible')
  await palette.getByRole('button', { name: 'Remove connection constraint' }).click()
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)).toBeUndefined()
  await expect(palette).not.toHaveAttribute('data-link-drop')
  await expect(input).toHaveValue('Palette image')
  await expect(palette.locator('[data-key="entry:PaletteImageProducer"]')).toBeVisible()
  expect(await nodes()).toEqual([sourceId])
  await input.press('Escape')

  await dropWire()
  await input.fill('Palette image consumer')
  await input.press('Enter')
  await expect(palette).toHaveCount(0)
  expect(await nodes()).toEqual([sourceId])
  await expect(canvas).toHaveAttribute('data-placement-ghost', 'visible')
  await canvas.click({ position: { x: 600, y: 400 } })
  await expect.poll(nodes).toHaveLength(2)
  const added = (await nodes()).find((id) => id !== sourceId)!
  expect(await page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links))).toEqual([
    expect.objectContaining({ from: { node: sourceId, port: 'image' }, to: { node: added, port: 'image' } }),
  ])
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  await expect.poll(nodes).toEqual([sourceId])
  expect(await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links))).toEqual([])
})

test('type-menu selections require every input and output type and agree with typed filters', async ({ page }) => {
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'PaletteBothDirections', displayName: 'Palette both directions', category: 'Types', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
      { kind: 'input', id: 'model', type: { kind: 'concrete', name: 'MODEL' }, optional: false },
      { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
      { kind: 'output', id: 'latent', type: { kind: 'concrete', name: 'LATENT' } },
    ],
  }]))
  await openPalette(page)
  const palette = page.getByTestId('node-palette')
  const field = page.getByTestId('palette-search')
  await field.fill('Palette')
  const choose = async (direction: string, type: string) => {
    await palette.getByRole('button', { name: direction, exact: true }).click()
    const filter = palette.getByRole('textbox', { name: direction === 'Inputs' ? 'Filter input types' : 'Filter output types', exact: true })
    await expect(filter).toBeFocused()
    await expect(filter).toHaveValue('')
    await expect(filter).toHaveAttribute('placeholder', 'Find a type')
    await filter.fill(type.toLowerCase())
    await expect(palette.getByRole('menuitemcheckbox', { name: `${direction === 'Inputs' ? 'Input:' : 'Output:'} ${type}`, exact: true })).toBeVisible()
    await filter.press('Enter')
    await expect(palette.getByRole('menu')).toHaveCount(0)
    await expect(field).toHaveValue('Palette')
    await expect(field).toBeFocused()
  }
  await choose('Inputs', 'IMAGE')
  await choose('Inputs', 'MODEL')
  await expect(palette.getByRole('option')).toHaveCount(2)
  await expect(palette.locator('[data-key="entry:PaletteRichPreview"]')).toBeVisible()
  await expect(palette.locator('[data-key="entry:PaletteBothDirections"]')).toBeVisible()
  await choose('Outputs', 'IMAGE')
  await choose('Outputs', 'LATENT')
  await expect(palette.getByRole('option')).toHaveCount(1)
  await expect(palette.getByRole('option')).toHaveAttribute('data-key', 'entry:PaletteBothDirections')
  await capture(page, 'app-all-type-filters')
  for (const name of ['Input: IMAGE', 'Input: MODEL', 'Output: IMAGE', 'Output: LATENT']) {
    await palette.getByRole('button', { name: `Remove ${name}`, exact: true }).click()
  }
  await field.fill('Palette in:IMAGE in:MODEL out:IMAGE out:LATENT')
  await expect(palette.getByRole('option')).toHaveCount(1)
  await expect(palette.getByRole('option')).toHaveAttribute('data-key', 'entry:PaletteBothDirections')
  for (const name of ['Input: IMAGE', 'Input: MODEL', 'Output: IMAGE']) {
    await palette.getByRole('button', { name: `Remove ${name}`, exact: true }).click()
  }
  await field.fill('Palette image consumer in:asset<image>')
  await expect(palette.getByRole('option')).toHaveCount(1)
  await expect(palette.getByRole('option')).toHaveAttribute('data-key', 'entry:PaletteImageConsumer')
  await field.fill('Palette image consumer in:asset<latent>')
  await expect(palette.getByRole('option')).toHaveCount(0)
})

test('a dropped list wire offers either-value inputs, excludes scalar-only inputs and connects in one undo step', async ({ page }) => {
  const sourceId = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([
      { type: 'PaletteListProducer', displayName: 'Palette list producer', category: 'Lists', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'images', type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } }] },
      { type: 'PaletteEitherConsumer', displayName: 'Palette either consumer', category: 'Lists', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, acceptsList: true, optional: false }] },
      { type: 'PaletteWrongListConsumer', displayName: 'Palette wrong list consumer', category: 'Lists', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'mask', type: { kind: 'concrete', name: 'MASK' }, acceptsList: true, optional: false }] },
    ])
    const result = await app.dispatchTo(app.activeTab()!, { command: 'node.add', params: {
      graphId: 'g0', type: 'PaletteListProducer', position: { x: 80, y: 80 }, values: {},
    } })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    return Object.keys(app.activeTab()!.store.doc.graphs.g0!.nodes)[0]!
  })
  await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id), sourceId)).toBe(true)
  const start = await page.evaluate((id) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === id)!
    const pin = node.layout.pins.find((pin) => pin.direction === 'out')!
    const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width, y: rect.top + node.y + pin.y }
  }, sourceId)
  const canvas = (await page.getByTestId('graph-canvas').boundingBox())!
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 30, start.y + 30)
  await page.mouse.move(canvas.x + canvas.width - 30, canvas.y + canvas.height - 30)
  await page.mouse.up()
  const palette = page.getByTestId('node-palette')
  await expect(palette).toHaveAttribute('data-link-drop', 'in')
  await page.getByTestId('palette-search').fill('Palette')
  const either = palette.locator('[data-key="entry:PaletteEitherConsumer"]')
  await expect(either).toBeVisible()
  await expect(palette.locator('[data-key="entry:PaletteImageConsumer"]')).toHaveCount(0)
  await expect(palette.locator('[data-key="entry:PaletteWrongListConsumer"]')).toHaveCount(0)
  await expect(palette.getByRole('group', { name: 'Input: list of images, count unknown (list<IMAGE>)', exact: true })).toHaveText('list of images, count unknown')
  await expect(palette.locator('.dinkster-search-chip .dinkster-search-chip-dot')).toHaveAttribute('data-shape', 'diamond')
  await capture(page, 'app-list-wire')
  await either.click()
  await expect(palette).toHaveCount(0)
  const graph = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
  expect(Object.keys((await graph()).nodes)).toEqual([sourceId])
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-placement-ghost', 'visible')
  await page.mouse.click(canvas.x + 600, canvas.y + 400)
  await expect.poll(async () => Object.keys((await graph()).nodes)).toHaveLength(2)
  const added = Object.keys((await graph()).nodes).find((id) => id !== sourceId)!
  expect(Object.values((await graph()).links)).toEqual([
    expect.objectContaining({ from: { node: sourceId, port: 'images' }, to: { node: added, port: 'image' } }),
  ])
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  expect(Object.keys((await graph()).nodes)).toEqual([sourceId])
  expect(Object.keys((await graph()).links)).toEqual([])
  await openPalette(page)
  await page.getByTestId('palette-search').fill('Palette')
  await palette.getByRole('button', { name: 'Inputs', exact: true }).click()
  const listType = palette.getByRole('menuitemcheckbox', { name: 'Input: IMAGE list', exact: true })
  await expect(listType).toBeVisible()
  await expect(palette.getByRole('menuitemcheckbox', { name: 'Input: IMAGE', exact: true }).locator('.dinkster-search-chip-dot')).toHaveAttribute('data-shape', 'circle')
  const filter = palette.getByRole('textbox', { name: 'Filter input types', exact: true })
  await filter.fill('image list')
  await expect(listType.locator('.dinkster-search-chip-dot')).toHaveCSS('width', '13.75px')
  await capture(page, 'app-typed-list-menu')
  await filter.press('Enter')
  await expect(either).toBeVisible()
  await expect(palette.locator('[data-key="entry:PaletteImageConsumer"]')).toHaveCount(0)
  await expect(palette.locator('[data-key="entry:PaletteWrongListConsumer"]')).toHaveCount(0)
})

test('Insert node opens both port constraints and splices a compatible choice in one undo step', async ({ page }) => {
  await page.evaluate(async () => {
    const diagnostics = await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'palette-splice', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        source: { id: 'source', type: 'PaletteImageProducer', values: {} },
        sink: { id: 'sink', type: 'PaletteImageConsumer', values: {} },
      }, links: { original: { id: 'original', from: { node: 'source', port: 'image' }, to: { node: 'sink', port: 'image' } } },
      nets: {}, reroutes: {}, nextOrdinal: 0 } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 40, y: 100 } }, sink: { position: { x: 700, y: 100 } },
      } } } },
    }, 'Palette splice')
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.some((link) => link.id === 'original'))).toBe(true)
  const midpoint = await page.evaluate(() => {
    const link = window.__dinksterTest!.renderer!.getScene().links.find((link) => link.id === 'original')!
    const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: rect.left + (link.x1 + link.x2) / 2, y: rect.top + (link.y1 + link.y2) / 2 }
  })
  await page.mouse.dblclick(midpoint.x, midpoint.y)
  await page.getByTestId('link-double-click-menu').getByRole('button', { name: 'Insert node...' }).click()
  const palette = page.getByTestId('node-palette')
  await expect(palette.getByRole('group', { name: 'Input: image (IMAGE)', exact: true })).toBeVisible()
  await expect(palette.getByRole('group', { name: 'Output: image (IMAGE)', exact: true })).toBeVisible()
  await page.getByTestId('palette-search').fill('Palette image')
  await expect(palette.locator('[data-key="entry:PaletteImageProducer"]')).toHaveCount(0)
  await expect(palette.locator('[data-key="entry:PaletteImageConsumer"]')).toHaveCount(0)
  await page.getByTestId('palette-search').fill('Palette transform 01')
  await expect(palette.getByRole('option').first()).toHaveAttribute('data-key', 'entry:PaletteTransform00')
  await capture(page, 'app-splice-compatible')
  await page.getByTestId('palette-search').press('Enter')
  await expect(palette).toHaveCount(0)
  const graph = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
  await expect.poll(async () => Object.keys((await graph()).nodes)).toHaveLength(3)
  const added = Object.keys((await graph()).nodes).find((id) => id !== 'source' && id !== 'sink')!
  expect(Object.values((await graph()).links)).toEqual(expect.arrayContaining([
    expect.objectContaining({ from: { node: 'source', port: 'image' }, to: { node: added, port: 'image' } }),
    expect.objectContaining({ from: { node: added, port: 'image' }, to: { node: 'sink', port: 'image' } }),
  ]))
  expect(Object.keys((await graph()).links)).toHaveLength(2)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  expect(Object.keys((await graph()).nodes)).toEqual(['source', 'sink'])
  expect(Object.keys((await graph()).links)).toEqual(['original'])
})

test('type menus reveal keyboard choices without scrolling their host and keep a stationary anchor open', async ({ page }) => {
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'PaletteTypeChoices', displayName: 'Palette type choices', category: 'Types', source: 'v3', isOutputNode: false,
    body: Array.from({ length: 24 }, (_, index) => ({
      kind: 'output' as const, id: `value${index}`, type: { kind: 'concrete' as const, name: `TYPE_${String(index).padStart(2, '0')}` },
    })),
  }]))
  await setShellRegion(page, 'right', false)
  for (const width of [240, 360, 600]) {
    await page.setViewportSize({ width, height: 640 })
    await openPalette(page)
    const palette = page.getByTestId('node-palette')
    const search = page.getByTestId('palette-search')
    await search.fill('Palette transform')
    const trigger = palette.getByRole('button', { name: 'Outputs', exact: true })
    const menu = palette.locator('.dinkster-menu-popover')
    const filter = palette.getByRole('textbox', { name: 'Filter output types', exact: true })
    const scroll = () => palette.evaluate((element) => {
      const nodes = [element, ...Array.from(element.querySelectorAll('.dinkster-search-panel, .dinkster-search-list'))]
      return nodes.map((node) => [node.scrollLeft, node.scrollTop])
    })
    for (const key of ['ArrowDown', 'ArrowUp']) {
      await trigger.focus()
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const before = await scroll()
      await trigger.press(key)
      const items = menu.getByRole('menuitemcheckbox')
      await expect(filter).toBeFocused()
      await expect(items.first()).toHaveAttribute('data-active', '')
      await expect(menu).toBeVisible()
      await menu.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
      await expect(items.first()).toBeInViewport()
      expect(await scroll()).toEqual(before)
      const bounds = (await menu.boundingBox())!
      expect(bounds.x).toBeGreaterThanOrEqual(8)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8)
      expect(bounds.y).toBeGreaterThanOrEqual(8)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(632)
      await capture(page, `app-menu-${width}-${key}`)
      if (width === 600) {
        await filter.fill('TYPE_')
        await filter.press('Home')
        expect(await filter.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(0)
        await filter.press('End')
        expect(await filter.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(5)
        await filter.press('ArrowUp')
        await expect(items.last()).toHaveAttribute('data-active', '')
        await expect(items.last()).toBeInViewport({ ratio: 1 })
        expect(await menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
        await filter.press('ArrowUp')
        await expect(items.nth(await items.count() - 2)).toHaveAttribute('data-active', '')
        await expect(filter).toBeFocused()
      }
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await expect(trigger).toBeFocused()
    }
    await trigger.press('ArrowDown')
    await expect(menu).toBeVisible()
    await palette.getByRole('listbox').evaluate((element) => { element.scrollTop = element.scrollTop > 0 ? 0 : 40 })
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await search.press('Escape')
    await expect(palette).toHaveCount(0)
  }
})
