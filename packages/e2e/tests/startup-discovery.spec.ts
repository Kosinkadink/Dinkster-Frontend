import { waitForWorkspaceReady } from './fixtures.js'
/**
 * Clean-startup composition proof: a fresh load of the app against an
 * origin that fronts a NATIVE engine selects the native protocol for the
 * same-origin default backend - no manual add, no protocol picker, no
 * stored state. This is the "just works" path that discovery.spec (client
 * unit tests) and the app default-option tests prove separately; here the
 * full composition runs in the real browser: AppState native default ->
 * native client fetch, without a stock ComfyUI discovery fallback.
 */
import { expect, test } from '../visual.js'

const nativeFrontend = process.env['DINKSTER_E2E_NATIVE_FRONTEND']
if (!nativeFrontend) throw new Error('DINKSTER_E2E_NATIVE_FRONTEND must identify the native-only frontend')
test.use({ baseURL: nativeFrontend })

const NATIVE_TABLE = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { version: 'e2e', schemaWire: 2 },
  packs: { demo: { displayName: 'Demo Pack' } },
  nodes: {
    'demo.node': { schemaVersion: 2, displayName: 'Demo Node', pack: 'demo', signature: 's', body: [] },
  },
}

test('a failed Home probe cannot open an unrelated standalone editor', async ({ page }) => {
  let unavailable = true
  await page.route('/supervisor/status', (route) => route.fulfill({ status: unavailable ? 503 : 404 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: NATIVE_TABLE }))
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('Dinkster could not start')
  await expect(page.getByTestId('graph-canvas')).toHaveCount(0)
  unavailable = false
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
})

test('slow font startup shows the boot message before the native shell', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const load = document.fonts.load.bind(document.fonts)
    const startupReady = new Promise<void>((resolve) => { Reflect.set(window, 'releaseStartupFonts', resolve) })
    document.fonts.load = async (...args) => {
      const fonts = await load(...args)
      await startupReady
      return fonts
    }
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/*', (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: NATIVE_TABLE }))
  let statusReads = 0
  let state = 'ready'
  await page.route('/supervisor/status', (route) => route.fulfill({ json: {
    protocol: 1, state, ...(statusReads++ > 0 ? { role: 'home' } : {}),
  } }))
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.locator('.boot-indicator img:visible')).toHaveCount(1)
    await expect(page.locator('.boot-indicator img:visible')).toHaveAttribute('alt', 'Dinkster')
    await page.locator('.boot-indicator img:visible').evaluate((img) => (img as HTMLImageElement).decode())
    await expect(page.locator('.boot-indicator-waiting')).toBeHidden()
    const wordmarkPosition = await page.locator('.boot-indicator-name').boundingBox()
    await expect(page.locator('.boot-indicator-waiting [role=status]')).toHaveText('Loading...')
    await expect(page.locator('.boot-indicator-waiting')).toBeVisible()
    expect(await page.locator('.boot-indicator-name').boundingBox()).toEqual(wordmarkPosition)
    await page.screenshot({ path: testInfo.outputPath('native-font-startup.png') })
    statusReads = 0
    state = 'starting'
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('.boot-indicator img:visible')).toHaveCount(1)
    await expect(page.locator('.boot-indicator img:visible')).toHaveAttribute('alt', 'Dinkster')
    await expect(page.locator('.boot-indicator-waiting [role=status]')).toHaveText('Starting Dinkster...')
    expect(await page.locator('.boot-indicator-name').boundingBox()).toEqual(wordmarkPosition)
    state = 'ready'
    await expect(page.locator('.boot-indicator-waiting [role=status]')).toHaveText('Loading...')
    expect(await page.locator('.boot-indicator-name').boundingBox()).toEqual(wordmarkPosition)
  } finally {
    await page.evaluate(() => Reflect.get(window, 'releaseStartupFonts')())
  }
  await waitForWorkspaceReady(page, 1)
  await expect(page.locator('.boot-indicator')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('native-startup-ready.png') })
})

test('same-origin native mode keeps submenu choices stable when execution scopes arrive', async ({ page }, testInfo) => {
  // The menu uses the mocked catalog, not the hosted engine's event stream.
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', (route) =>
    route.fulfill({ status: 404, contentType: 'text/plain', body: 'no supervisor' }),
  )
  await page.route('/api/nodes*', (route) => route.fulfill({ json: NATIVE_TABLE }))
  await page.route('/system_stats', (route) =>
    route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }),
  )
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol ?? 'pending'))
    .toBe('dinkster')
  await expect.poll(() => page.evaluate(() => {
    const backend = window.__dinksterTest?.app.backends.get()[0]
    return backend?.connection.status.get() === 'connected' && backend.registry.get()?.schemas.has('demo.node')
  })).toBe(true)

  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const result = tab.store.dispatch({
      command: 'node.add',
      params: { graphId: tab.store.doc.root, type: 'demo.node', values: {}, position: { x: 80, y: 120 } },
    })
    if (!result.ok) throw new Error(`node.add refused: ${JSON.stringify(result.diagnostics)}`)
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)

  await expect.poll(() => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const node = window.__dinksterTest!.renderer!.getScene().nodes[0]!
    return app.compilePreviews.previewSelectionExecutionScopes(tab, [node.id])?.upTo !== undefined
  })).toBe(true)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const preview = app.compilePreviews.previewSelectionExecutionScopes.bind(app.compilePreviews)
    app.compilePreviews.previewSelectionExecutionScopes = () => undefined
    Reflect.set(window, 'releaseMenuScopes', () => {
      app.compilePreviews.previewSelectionExecutionScopes = preview
      app.compilePreviews.selectionScopesChanged.update((value) => value + 1)
    })
  })
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes[0]
    if (!node) throw new Error('native menu smoke requires one scene node')
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y,
    }
  })
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect(page.getByTestId('context-menu')).toBeVisible()
  await page.locator('[data-item-id="core.node.mode"]').hover()
  await expect(page.getByTestId('context-submenu')).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'releaseMenuScopes')())
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })
  await expect(page.locator('[role="menu"]')).toHaveCount(1)
  await expect(page.getByTestId('context-submenu')).toHaveAttribute('role', 'group')
  await page.screenshot({ path: testInfo.outputPath('native-menu-scopes-arrived.png') })
  await page.locator('[data-item-id="core.node.mode.muted"]').click()
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.graphs[doc.root]!.nodes)[0]?.mode
  })).toBe('muted')
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.graphs[doc.root]!.nodes)[0]?.mode
  })).toBeUndefined()
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect(page.locator('[data-item-id="core.node.queueSelection"]')).toBeVisible()
})
