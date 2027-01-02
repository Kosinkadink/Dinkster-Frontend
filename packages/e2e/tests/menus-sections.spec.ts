/**
 * editing implementation extensibility suite: typed context menus (registry-driven, core and
 * extensions share one surface) and collapsible schema sections. Section
 * schemas don't exist in the live backend yet, so those specs register a
 * synthetic schema through the SAME public extension API (registerSchemas)
 * and open a matching workflow document.
 */
import { expect, appViewTest as test, nativeAppViewTest as documentTest, waitForWorkspaceReady, type Page } from './fixtures.js'

const xy = (p: { x: number; y: number }): [number, number] => [p.x, p.y]

async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

/** Page coordinates of a node's header center (assumes identity viewport). */
async function headerPoint(page: Page, nodeId: string): Promise<{ x: number; y: number }> {
  await page.waitForFunction((nodeId) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === nodeId),
  nodeId, { timeout: 5000 })
  return page.evaluate((nodeId) => {
    const r = window.__dinksterTest!.renderer!
    const vp = r.getViewport()
    const node = r.getScene().nodes.find((n) => n.id === nodeId)
    if (!node) throw new Error(`no scene node '${nodeId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * vp.scale + vp.x,
      y: rect.top + (node.y + node.layout.headerHeight / 2) * vp.scale + vp.y,
    }
  }, nodeId)
}

/** Page coordinates of a node's section strip center. */
async function sectionPoint(page: Page, nodeId: string, sectionId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ nodeId, sectionId }) => {
      const r = window.__dinksterTest!.renderer!
      const vp = r.getViewport()
      const node = r.getScene().nodes.find((n) => n.id === nodeId)
      if (!node) throw new Error(`no scene node '${nodeId}'`)
      const row = node.layout.rows.find((row) => row.kind === 'section' && row.sectionId === sectionId)
      if (!row) throw new Error(`no section row '${sectionId}' on '${nodeId}'`)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return {
        x: rect.left + (node.x + node.layout.width / 2) * vp.scale + vp.x,
        y: rect.top + (node.y + row.y + row.height / 2) * vp.scale + vp.y,
      }
    },
    { nodeId, sectionId },
  )
}

const activeDoc = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
const revision = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)

const menu = (page: Page) => page.getByTestId('context-menu')
const menuItem = (page: Page, id: string) => page.locator(`[data-item-id="${id}"]`)
const openSubmenu = async (page: Page, id: string) => {
  await menuItem(page, id).hover()
  await expect(page.getByTestId('context-submenu').last()).toBeVisible()
}

test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.annotations.some((annotation) => annotation.type === 'mock-name-dispatch')) {
    await page.route(/\/api\//, (route) => route.fulfill({ status: 503, json: {} }))
    await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'name-fixture', schemaWire: 2 }, nodes: {},
    } }))
    await page.routeWebSocket('**/api/events?*', () => {})
    await page.goto('/')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined)).toBe(true)
    await waitForWorkspaceReady(page)
    return
  }
  if (testInfo.annotations.some((annotation) => annotation.type === 'mock-legacy-discovery')) {
    await page.route('/system_stats', (route) =>
      route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }),
    )
    await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  }
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => {
    const backend = window.__dinksterTest!.app.backends.get()[0]!
    return backend.schemaState.get().status === 'ready' && backend.workerCatalog.get().status === 'ready'
  })).toBe(true)
  await identityViewport(page)
})

// ---------------------------------------------------------------------------
// Context menus
// ---------------------------------------------------------------------------

documentTest('canvas name prompts await acceptance and keep refused or newer drafts', {
  annotation: { type: 'mock-name-dispatch' },
}, async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'NameTest', displayName: 'Original name', category: 'test', source: 'v3', isOutputNode: false, body: [],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'name-dispatch', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n0: { id: 'n0', type: 'NameTest', values: {} }, n1: { id: 'n1', type: 'NameTest', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 120, y: 120 } }, n1: { position: { x: 450, y: 120 } } } } } },
    }, 'Name dispatch')
  })
  await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'n0'))).toBe(true)
  await identityViewport(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    const dispatch = app.dispatchTo.bind(app)
    ;(window as any).__namePending = []
    app.dispatchTo = (tab: any, invocation: any) => new Promise((resolve) => {
      ;(window as any).__namePending.push((accepted: boolean) => resolve(accepted ? dispatch(tab, invocation) : {
        ok: false, diagnostics: [{ severity: 'error', origin: 'command', code: 'command.rejected', message: 'Name change refused for test' }],
      }))
    })
  })
  const input = page.getByTestId('node-prompt-input')
  const prompt = page.getByTestId('node-prompt')
  const open = async (id = 'n0') => {
    await page.mouse.click(...xy(await headerPoint(page, id)), { button: 'right' })
    await menuItem(page, 'core.node.rename').click()
    await expect(input).toBeVisible()
  }
  const settle = (index: number, accepted: boolean) => page.evaluate(({ index, accepted }) => {
    ;(window as any).__namePending[index](accepted)
  }, { index, accepted })
  await open()
  await page.screenshot({ path: testInfo.outputPath('name-default.png') })
  await input.fill('  Primary Loader  ')
  await input.press('Enter')
  await expect(prompt).toHaveAttribute('aria-busy', 'true')
  await expect(input).toHaveAttribute('readonly', '')
  await input.press('Enter')
  expect(await page.evaluate(() => (window as any).__namePending.length)).toBe(1)
  expect((await activeDoc(page)).graphs.g0!.nodes.n0).not.toHaveProperty('title')
  await page.screenshot({ path: testInfo.outputPath('name-pending.png') })
  await settle(0, false)
  await expect(input).toHaveValue('  Primary Loader  ')
  await expect(prompt.getByRole('alert')).toHaveText('Name change refused for test')
  await expect(input).not.toHaveAttribute('readonly')
  await page.screenshot({ path: testInfo.outputPath('name-refused.png') })
  await input.press('Enter')
  await settle(1, true)
  await expect(prompt).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.n0).toMatchObject({ title: 'Primary Loader' })
  await page.screenshot({ path: testInfo.outputPath('name-accepted.png') })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  expect((await activeDoc(page)).graphs.g0!.nodes.n0).not.toHaveProperty('title')
  await open()
  await input.fill('Old draft')
  await input.press('Enter')
  await input.press('Escape')
  await expect(prompt).toHaveCount(0)
  await open('n1')
  await input.fill('New draft')
  await input.press('Enter')
  await settle(2, true)
  await expect(prompt).toHaveAttribute('aria-busy', 'true')
  await expect(input).toHaveValue('New draft')
  await settle(3, false)
  await expect(prompt.getByRole('alert')).toHaveText('Name change refused for test')
  expect((await activeDoc(page)).graphs.g0!.nodes.n0).toMatchObject({ title: 'Old draft' })
  expect((await activeDoc(page)).graphs.g0!.nodes.n1).not.toHaveProperty('title')
  await input.press('Enter')
  await input.press('Tab')
  await expect(prompt).toHaveCount(0)
  await settle(4, true)
  expect((await activeDoc(page)).graphs.g0!.nodes.n1).toMatchObject({ title: 'New draft' })
})

test('right-click on a node opens the menu; mode item commits and undoes', async ({ page }) => {
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await openSubmenu(page, 'core.node.mode')
  // Current mode is checked.
  await expect(menuItem(page, 'core.node.mode.active')).toHaveAttribute('data-checked', '')

  await menuItem(page, 'core.node.mode.muted').click()
  await expect(menu(page)).not.toBeVisible()
  const doc = await activeDoc(page)
  expect((doc.graphs['g0']!.nodes['n0'] as { mode?: string }).mode).toBe('muted')

  await page.keyboard.press('Control+z')
  const undone = await activeDoc(page)
  expect((undone.graphs['g0']!.nodes['n0'] as { mode?: string }).mode).toBeUndefined()
})

test('rename a node with instant original-name provenance, equal-name clear, and reset', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  const point = await headerPoint(page, 'n0')
  const original = await page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'n0')!.layout as any).title as string,
  )

  await page.mouse.click(...xy(point), { button: 'right' })
  await menuItem(page, 'core.node.rename').click()
  const input = page.getByTestId('node-prompt-input')
  await expect(input).toBeVisible()
  await input.fill('Primary Loader')
  await input.press('Enter')
  expect(((await activeDoc(page)).graphs.g0!.nodes.n0! as any).title).toBe('Primary Loader')
  expect(await page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'n0')!.layout as any).titleRenamed as boolean,
  )).toBe(true)

  await page.mouse.move(point.x, point.y)
  await expect(page.getByTestId('app-tooltip')).toContainText(`Renamed from ${original}`, { timeout: 250 })

  await page.mouse.click(...xy(point), { button: 'right' })
  await expect(menuItem(page, 'core.node.resetName')).toBeVisible()
  await menuItem(page, 'core.node.rename').click()
  await input.fill(original)
  await input.press('Enter')
  expect(((await activeDoc(page)).graphs.g0!.nodes.n0! as any).title).toBeUndefined()

  await page.mouse.click(...xy(point), { button: 'right' })
  await expect(menuItem(page, 'core.node.resetName')).toHaveCount(0)
  await menuItem(page, 'core.node.rename').click()
  await input.fill('Primary Loader')
  await input.press('Enter')
  await page.mouse.click(...xy(point), { button: 'right' })
  await menuItem(page, 'core.node.resetName').click()
  expect(((await activeDoc(page)).graphs.g0!.nodes.n0! as any).title).toBeUndefined()
})

test('a canvas press or a tab switch closes the node name prompt without renaming', async ({ page }) => {
  const input = page.getByTestId('node-prompt-input')
  const open = async () => {
    await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
    await menuItem(page, 'core.node.rename').click()
    await expect(input).toBeVisible()
    await expect(menu(page)).toBeHidden()
    await input.fill('Cancelled name')
  }
  // The prompt does not consume the press: it closes and the press still selects n1.
  await open()
  await page.mouse.click(...xy(await headerPoint(page, 'n1')))
  await expect(input).toHaveCount(0)
  expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual(['n1'])

  // A tab switch that does not move focus still closes it.
  await open()
  const tabs = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return { basic: app.activeTabId.get(), other: app.tabs.get().find((tab) => tab.id !== app.activeTabId.get())!.id }
  })
  await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), tabs.other)
  await expect(input).toHaveCount(0)
  await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), tabs.basic)
  await expect(input).toHaveCount(0)
  expect((await activeDoc(page)).graphs.g0!.nodes.n0).not.toHaveProperty('title')
})

test('menu delete removes the node + links in ONE undo step', async ({ page }) => {
  // Startup replacements are separate from the delete being measured.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  const before = await revision(page)
  await menuItem(page, 'core.node.delete').click()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })

  expect(await revision(page)).toBe(before + 1)
  const after = await activeDoc(page)
  expect(after.graphs['g0']!.nodes['n0']).toBeUndefined()
  expect(Object.keys(after.graphs['g0']!.links)).toHaveLength(0)

  await page.keyboard.press('Control+z')
  const restored = await activeDoc(page)
  expect(restored.graphs['g0']!.nodes['n0']).toBeDefined()
  expect(restored.graphs['g0']!.links['l2']).toBeDefined()
})

documentTest('right-click empty canvas offers Add Node, which opens the palette there', async ({ page }) => {
  await page.mouse.click(700, 750, { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await menuItem(page, 'core.canvas.addNode').click()
  await expect(page.getByTestId('node-palette')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('right-click a link offers Delete Link', async ({ page }) => {
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return ['n0', 'n1'].every((id) => {
      const node = scene.nodes.find((node) => node.id === id)
      return node !== undefined && !node.unrecognized && !node.schemaPending
    }) && scene.links.some((link) => link.id === 'l2')
  })).toBe(true)
  const mid = await page.evaluate(() => {
    const r = window.__dinksterTest!.renderer!
    const vp = r.getViewport()
    const link = r.getScene().links[0]!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + ((link.x1 + link.x2) / 2) * vp.scale + vp.x,
      y: rect.top + ((link.y1 + link.y2) / 2) * vp.scale + vp.y,
    }
  })
  await page.mouse.click(mid.x, mid.y, { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await menuItem(page, 'core.link.delete').click()
  const doc = await activeDoc(page)
  expect(Object.keys(doc.graphs['g0']!.links)).toHaveLength(0)
})

test('Escape and outside click dismiss the menu without acting', async ({ page }) => {
  expect(await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const document = structuredClone(app.activeTab()!.store.doc)
    document.graphs.g0!.nodes.n0!.type = 'dinkster.image.empty_image'
    document.graphs.g0!.nodes.n1!.type = 'dinkster.utilities.preview'
    document.graphs.g0!.links.l2!.to = { node: 'n1', port: 'input' }
    return app.openDocument(document, 'Basic')
  })).toEqual([])
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu(page)).not.toBeVisible()

  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await page.mouse.click(700, 750)
  await expect(menu(page)).not.toBeVisible()
  // Nothing was committed by opening/dismissing menus.
  expect(await revision(page)).toBe(0)
})

test('keyboard: arrows enter and leave cascading panels, Enter invokes the active leaf', {
  annotation: { type: 'mock-legacy-discovery' },
}, async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await expect(menu(page)).toBeVisible()
  // Availability can make the preceding run action disabled, so point at
  // Mode before proving keyboard traversal inside and back out of its tier.
  await menuItem(page, 'core.node.mode').hover()
  await expect(menuItem(page, 'core.node.mode')).toHaveAttribute('data-active', '')
  const composite = page.locator('.context-menu-cascade')
  await expect(page.locator('[role="menu"]')).toHaveCount(1)
  await page.keyboard.press('ArrowRight')
  const submenu = page.getByTestId('context-submenu')
  await expect(submenu).toBeVisible()
  await expect(submenu).toHaveAttribute('role', 'group')
  await expect(menuItem(page, 'core.node.mode')).toHaveAttribute('aria-expanded', 'true')
  await expect(menuItem(page, 'core.node.mode')).toHaveAttribute('aria-controls', await submenu.getAttribute('id') ?? '')
  await expect(composite).toHaveAttribute('aria-activedescendant', await menuItem(page, 'core.node.mode.active').getAttribute('id') ?? '')
  await page.keyboard.press('ArrowDown')
  await expect(menuItem(page, 'core.node.mode.muted')).toHaveAttribute('data-active', '')
  const activeId = await composite.getAttribute('aria-activedescendant')
  expect(activeId).toBe(await menuItem(page, 'core.node.mode.muted').getAttribute('id'))
  expect(await page.locator(`#${activeId}`).count()).toBe(1)
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('context-submenu')).toHaveCount(0)
  await expect(menuItem(page, 'core.node.mode')).toHaveAttribute('aria-expanded', 'false')
  await expect(menuItem(page, 'core.node.mode')).not.toHaveAttribute('aria-controls', /.+/)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(menu(page)).not.toBeVisible()
  const doc = await activeDoc(page)
  expect((doc.graphs['g0']!.nodes['n0'] as { mode?: string }).mode).toBe('muted')
})

test('multi-selection: right-click a selected node acts on the whole selection', async ({ page }) => {
  await page.mouse.click(...xy(await headerPoint(page, 'n0')))
  await page.keyboard.down('Shift')
  await page.mouse.click(...xy(await headerPoint(page, 'n1')))
  await page.keyboard.up('Shift')
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '2')

  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await expect(menuItem(page, 'core.node.delete')).toContainText('Delete 2 nodes')
  await openSubmenu(page, 'core.node.mode')
  await menuItem(page, 'core.node.mode.bypassed').click()
  const doc = await activeDoc(page)
  expect((doc.graphs['g0']!.nodes['n0'] as { mode?: string }).mode).toBe('bypassed')
  expect((doc.graphs['g0']!.nodes['n1'] as { mode?: string }).mode).toBe('bypassed')
})

test('node color menu tints the selected nodes and Default clears in one undo step', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await page.mouse.click(...xy(await headerPoint(page, 'n0')))
  await page.keyboard.down('Shift')
  await page.mouse.click(...xy(await headerPoint(page, 'n1')))
  await page.keyboard.up('Shift')

  const before = await revision(page)
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await openSubmenu(page, 'core.node.color')
  await expect(menuItem(page, 'core.node.color.default')).toHaveAttribute('data-checked', '')
  await menuItem(page, 'core.node.color.blue').click()
  await expect.poll(() => revision(page)).toBe(before + 1)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.id === 'n0' || node.id === 'n1')
    .map((node) => node.color))).toEqual(['#355c7d', '#355c7d'])

  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await openSubmenu(page, 'core.node.color')
  await expect(menuItem(page, 'core.node.color.blue')).toHaveAttribute('data-checked', '')
  await menuItem(page, 'core.node.color.default').click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.id === 'n0' || node.id === 'n1')
    .map((node) => node.color))).toEqual([undefined, undefined])

  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.id === 'n0' || node.id === 'n1')
    .map((node) => node.color))).toEqual(['#355c7d', '#355c7d'])
})

documentTest('row-opened submenus align their first row and move only to stay inside the canvas', {
  annotation: { type: 'mock-name-dispatch' },
}, async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'menu-alignment', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: {} } } },
    }, 'Menu alignment')
    for (const [index, name] of ['First', 'Middle', 'Last'].entries()) {
      app.menuRegistry.register({
        id: `alignment.${index}`, targets: ['canvas'], group: ['00-alignment', '50-alignment', 'zz-alignment'][index]!,
        resolve: () => [{
          id: `alignment.${index}`, label: `${name} row`,
          children: Array.from({ length: 6 }, (_, child) => ({
            id: `alignment.${index}.${child}`, label: `Action ${child + 1}`,
            action: { kind: 'host' as const, action: 'noop' },
          })),
        }],
      })
    }
  })
  const canvas = page.getByTestId('graph-canvas')
  const bounds = (await canvas.boundingBox())!
  for (const side of ['right', 'left', 'bottom'] as const) {
    for (const index of [0, 1, 2]) {
      await canvas.click({ button: 'right', position: {
        x: side === 'left' ? bounds.width - 20 : 30,
        y: side === 'bottom' ? bounds.height - 20 : 80,
      } })
      const owner = menuItem(page, `alignment.${index}`)
      await owner.hover()
      const child = page.getByTestId('context-submenu')
      await expect(child).toBeVisible()
      await expect.poll(async () => {
        const parent = (await owner.boundingBox())!
        const first = (await child.locator('.menu-item').first().boundingBox())!
        const panel = (await child.boundingBox())!
        const idealTop = parent.y - (first.y - panel.y)
        const expectedTop = Math.min(Math.max(idealTop, bounds.y + 8), bounds.y + bounds.height - 8 - panel.height)
        return [first.y - (expectedTop + first.y - panel.y), first.height - parent.height]
      }).toEqual([0, 0])
      const parent = (await owner.boundingBox())!
      const panel = (await child.boundingBox())!
      expect(panel.y).toBeGreaterThanOrEqual(bounds.y + 8)
      expect(panel.y + panel.height).toBeLessThanOrEqual(bounds.y + bounds.height - 8)
      if (side === 'left') expect(panel.x).toBeLessThan(parent.x)
      const path = testInfo.outputPath(`submenu-${side}-${index}.png`)
      await page.screenshot({ path, animations: 'disabled' })
      await testInfo.attach(`submenu-${side}-${index}`, { path, contentType: 'image/png' })
      await page.keyboard.press('Escape')
      await expect(menu(page)).not.toBeVisible()
    }
  }
})

test('oversized root and child menus stay in a short viewport, flip left, and retain scroll identity', {
  annotation: { type: 'mock-legacy-discovery' },
}, async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  const needs = page.getByRole('dialog', { name: 'Project needs', exact: true })
  if (await needs.isVisible()) await needs.getByRole('button', { name: 'Close', exact: true }).click()
  // Dismiss the seed's migration notice before it can cover short-viewport controls.
  const notice = page.getByTestId('fixes-notice')
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await page.setViewportSize({ width: 700, height: 350 })
  await page.addStyleTag({ content: '.context-menu .menu-item { padding-top: 30px; padding-bottom: 30px; }' })
  await page.getByRole('button', { name: 'Toggle right rail' }).click()
  await page.getByRole('button', { name: 'Hide minimap' }).click()
  const canvas = await page.getByTestId('graph-canvas').boundingBox()
  expect(canvas).not.toBeNull()
  await page.evaluate(({ canvasWidth, canvasHeight }) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'n0')!
    renderer.setViewport({
      x: canvasWidth / 2 - node.x - node.layout.width / 2,
      y: canvasHeight - node.y - node.layout.headerHeight / 2 - 30,
      scale: 1,
    })
  }, { canvasWidth: canvas!.width, canvasHeight: canvas!.height })
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await openSubmenu(page, 'core.node.color')
  const rootPanel = page.locator('.context-menu[data-menu-depth="0"]')
  const childPanel = page.locator('.context-menu[data-menu-depth="1"]')
  await expect(childPanel).toBeVisible()
  const [rootBox, childBox] = await Promise.all([rootPanel.boundingBox(), childPanel.boundingBox()])
  expect(rootBox).not.toBeNull()
  expect(childBox).not.toBeNull()
  expect(childBox!.x).toBeLessThan(rootBox!.x)
  expect(childBox!.x).toBeGreaterThanOrEqual(8)
  expect(childBox!.x + childBox!.width).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth - 8))
  expect(childBox!.y).toBeGreaterThanOrEqual(8)
  expect(childBox!.y + childBox!.height).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight - 8))
  expect(rootBox!.y).toBeGreaterThanOrEqual(8)
  expect(rootBox!.y + rootBox!.height).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight - 8))
  expect(await rootPanel.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  expect(await childPanel.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)

  await page.keyboard.press('ArrowRight')
  await childPanel.evaluate((element) => {
    element.dataset['identityProbe'] = 'stable'
    element.scrollTop = 80
  })
  const scrollTop = await childPanel.evaluate((element) => element.scrollTop)
  expect(scrollTop).toBeGreaterThan(0)
  await page.keyboard.press('ArrowDown')
  await expect(childPanel).toHaveAttribute('data-identity-probe', 'stable')
  expect(await childPanel.evaluate((element) => element.scrollTop)).toBe(scrollTop)
  // Hover the visible panel without Playwright scrolling an off-screen row into view.
  await childPanel.hover()
  await expect(childPanel).toHaveAttribute('data-identity-probe', 'stable')
  expect(await childPanel.evaluate((element) => element.scrollTop)).toBe(scrollTop)

  const screenshotPath = testInfo.outputPath('contained-cascading-context-menu.png')
  await page.screenshot({ path: screenshotPath, animations: 'disabled' })
  await testInfo.attach('contained-cascading-context-menu', { path: screenshotPath, contentType: 'image/png' })

  await page.setViewportSize({ width: 700, height: 700 })
  await expect.poll(async () => {
    const boxes = await Promise.all([rootPanel.boundingBox(), childPanel.boundingBox()])
    return boxes.every((box) => box !== null && box.y >= 8 && box.y + box.height <= 692)
      && boxes[0]!.height > rootBox!.height
      && boxes[1]!.height > childBox!.height
  }).toBe(true)
  await expect.poll(() => page.evaluate(() => {
    const child = document.querySelector<HTMLElement>('[data-menu-depth="1"]')!
    const owner = document.querySelector<HTMLElement>('[data-item-id="core.node.color"]')!
    const offsetParent = child.offsetParent as HTMLElement
    const offsetRect = offsetParent.getBoundingClientRect()
    const ownerTop = owner.getBoundingClientRect().top - offsetRect.top
    const inset = child.clientTop + Number.parseFloat(getComputedStyle(child).paddingTop)
    const expectedTop = Math.min(
      Math.max(ownerTop - inset, 8),
      Math.max(8, offsetParent.clientHeight - 8 - child.offsetHeight),
    ) + offsetRect.top
    return Math.abs(child.getBoundingClientRect().top - expectedTop)
  })).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')
  await expect(menu(page)).not.toBeVisible()
})

documentTest('a node menu taller than 400 px shows every row when the window has room', {
  annotation: { type: 'mock-name-dispatch' },
}, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'TallMenu', displayName: 'Tall menu', category: 'test', source: 'v3', isOutputNode: false,
      emitsPreviews: true, hasDocs: true, body: [],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'tall-menu', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n0: { id: 'n0', type: 'TallMenu', title: 'Renamed', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 200, y: 60 }, size: { width: 300, height: 120 } } } } } },
    }, 'Tall menu')
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'n0'))).toBe(true)
  await identityViewport(page)
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  const rootPanel = page.locator('.context-menu[data-menu-depth="0"]')
  await expect(rootPanel).toBeVisible()
  const { scrollHeight, clientHeight } = await rootPanel.evaluate((element) => ({
    scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
  }))
  expect(scrollHeight).toBeGreaterThan(400)
  expect(clientHeight).toBe(scrollHeight)
})

// ---------------------------------------------------------------------------
// Sections (synthetic schema registered through the public extension API)
// ---------------------------------------------------------------------------

async function openSectionedWorkflow(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([
      {
        type: 'SectionedTest',
        displayName: 'Sectioned Test',
        category: 'test',
        source: 'v3',
        isOutputNode: false,
        body: [
          { kind: 'input', id: 'a', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
          {
            kind: 'section',
            id: 'adv',
            displayName: 'Advanced',
            rows: [
              {
                kind: 'input',
                id: 'w',
                type: { kind: 'concrete', name: 'INT' },
                optional: false,
                widget: { widgetType: 'INT', options: {}, default: 20 },
              },
              { kind: 'input', id: 'b', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
            ],
          },
          { kind: 'output', id: 'x', type: { kind: 'concrete', name: 'IMAGE' } },
        ],
      },
      {
        type: 'ProducerTest',
        displayName: 'Producer Test',
        category: 'test',
        source: 'v3',
        isOutputNode: false,
        body: [{ kind: 'output', id: 'out0', type: { kind: 'concrete', name: 'IMAGE' } }],
      },
    ])
    await app.openDocument(
      {
        format: 'dinkster-workflow',
        formatVersion: 1,
        lineage: 'lineage-sections',
        root: 'g0',
        graphs: {
          g0: {
            id: 'g0',
            name: 'root',
            nodes: {
              p0: { id: 'p0', type: 'ProducerTest', values: {} },
              s0: { id: 's0', type: 'SectionedTest', values: { w: 3 } },
            },
            links: {
              l1: { id: 'l1', from: { node: 'p0', port: 'out0' }, to: { node: 's0', port: 'b' } },
            },
            nets: {},
            reroutes: {},
            nextOrdinal: 100,
          },
        },
        view: {
          graphs: {
            g0: {
              nodes: {
                p0: { position: { x: 60, y: 120 } },
                s0: { position: { x: 420, y: 120 } },
              },
            },
          },
        },
      },
      'Sections',
    )
  })
  await expect(page.getByTestId('tab-bar').locator('.tab', { hasText: 'Sections' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    const scene = window.__dinksterTest!.renderer!.getScene()
    const node = scene.nodes.find((candidate) => candidate.id === 's0')
    return {
      activeTitle: tab?.title,
      graphId: scene.graphId,
      widgetReady: node?.layout.rows.some((row) => row.kind === 'widget' && row.inputId === 'w') ?? false,
    }
  })).toEqual({ activeTitle: 'Sections', graphId: 'g0', widgetReady: true })
  await identityViewport(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getViewport()))
    .toEqual({ x: 0, y: 0, scale: 1 })
}

const sectionState = (page: Page, nodeId: string) =>
  page.evaluate((nodeId) => {
    const r = window.__dinksterTest!.renderer!
    const node = r.getScene().nodes.find((n) => n.id === nodeId)!
    return {
      rowKinds: node.layout.rows.map((row) => row.kind),
      height: node.layout.height,
      pinIds: node.layout.pins.map((p) => `${p.direction}:${p.portId}`).sort(),
      viewSections: window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs['g0']!.nodes[nodeId]!.sections,
    }
  }, nodeId)

documentTest('clicking the section strip collapses; height shrinks; undo re-expands', async ({ page }) => {
  await openSectionedWorkflow(page)

  const open = await sectionState(page, 's0')
  expect(open.rowKinds).toEqual(['ports', 'section', 'widget', 'ports'])
  expect(open.viewSections).toBeUndefined()

  await page.mouse.click(...xy(await sectionPoint(page, 's0', 'adv')))
  await expect.poll(async () => (await sectionState(page, 's0')).rowKinds).toEqual(['ports', 'section'])
  const closed = await sectionState(page, 's0')
  expect(closed.viewSections).toEqual({ adv: { collapsed: true } })
  expect(closed.rowKinds).toEqual(['ports', 'section'])
  expect(closed.height).toBeLessThan(open.height)
  // The connected hidden port keeps its pin; the unconnected widget loses it.
  expect(closed.pinIds).toContain('in:b')
  expect(closed.pinIds).not.toContain('in:w')

  // Clicking the strip again expands (an override flip, still one command).
  await page.mouse.click(...xy(await sectionPoint(page, 's0', 'adv')))
  await expect.poll(async () => (await sectionState(page, 's0')).rowKinds).toEqual(['ports', 'section', 'widget', 'ports'])

  // Both toggles undo cleanly.
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await sectionState(page, 's0')).rowKinds).toEqual(['ports', 'section'])
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await sectionState(page, 's0')).viewSections).toBeUndefined()
})

documentTest('two section clicks before the first commit expand again and undo separately', async ({ page }) => {
  await openSectionedWorkflow(page)
  const point = xy(await sectionPoint(page, 's0', 'adv'))
  const release = await page.evaluateHandle(() => {
    const app = window.__dinksterTest!.app as unknown as {
      prepareEditInBackground(tab: unknown, invocation: { command: string }, ...rest: unknown[]): Promise<unknown>
    }
    const prepare = app.prepareEditInBackground.bind(app)
    let resume!: () => void
    const held = new Promise<void>(resolve => { resume = resolve })
    app.prepareEditInBackground = async (...args) => {
      if (args[1].command === 'view.setSectionCollapsed') await held
      return prepare(...args)
    }
    return resume
  })
  await page.mouse.click(...point)
  await page.mouse.click(...point)
  expect((await sectionState(page, 's0')).viewSections).toBeUndefined()
  await release.evaluate(resume => resume())
  await expect.poll(async () => (await sectionState(page, 's0')).viewSections).toEqual({ adv: { collapsed: false } })
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await sectionState(page, 's0')).rowKinds).toEqual(['ports', 'section'])
})

documentTest('noodle into a collapsed section stays anchored on the header row', async ({ page }) => {
  await openSectionedWorkflow(page)
  await page.mouse.click(...xy(await sectionPoint(page, 's0', 'adv')))
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 's0')?.layout.boxes?.some((box) => box.id === 'adv' && box.closed) ?? false)).toBe(true)

  const anchored = await page.evaluate(() => {
    const r = window.__dinksterTest!.renderer!
    const scene = r.getScene()
    const node = scene.nodes.find((n) => n.id === 's0')!
    const closedBox = node.layout.boxes!.find((box) => box.id === 'adv' && box.closed)!
    const link = scene.links.find((l) => l.to.kind === 'port' && l.to.node === 's0')!
    return { linkY: link.y2, headerCenter: node.y + closedBox.y + closedBox.height / 2 }
  })
  expect(anchored.linkY).toBe(anchored.headerCenter)
})

documentTest('right-click on the section strip offers Collapse/Expand', async ({ page }) => {
  await openSectionedWorkflow(page)
  await page.mouse.click(...xy(await sectionPoint(page, 's0', 'adv')), { button: 'right' })
  await expect(menuItem(page, 'core.section.toggle')).toContainText('Collapse section')
  await menuItem(page, 'core.section.toggle').click()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  expect((await sectionState(page, 's0')).viewSections).toEqual({ adv: { collapsed: true } })
  await expect.poll(async () => (await sectionState(page, 's0')).rowKinds).toEqual(['ports', 'section'])

  await page.mouse.click(...xy(await sectionPoint(page, 's0', 'adv')), { button: 'right' })
  await expect(menuItem(page, 'core.section.toggle')).toContainText('Expand section')
  await page.keyboard.press('Escape')
})

// ---------------------------------------------------------------------------
// Modified indicators + reset to defaults (fixture: w default 20, stored 3)
// ---------------------------------------------------------------------------

/** Page coordinates of a widget row's center. */
async function widgetPoint(page: Page, nodeId: string, inputId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ nodeId, inputId }) => {
      const r = window.__dinksterTest!.renderer!
      const vp = r.getViewport()
      const node = r.getScene().nodes.find((n) => n.id === nodeId)
      if (!node) throw new Error(`no scene node '${nodeId}'`)
      const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === inputId)
      if (!row) throw new Error(`no widget row '${inputId}' on '${nodeId}'`)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return {
        x: rect.left + (node.x + node.layout.width / 2) * vp.scale + vp.x,
        y: rect.top + (node.y + row.y + row.height / 2) * vp.scale + vp.y,
      }
    },
    { nodeId, inputId },
  )
}

const sectionRow = (page: Page, nodeId: string, sectionId: string) =>
  page.evaluate(
    ({ nodeId, sectionId }) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((n) => n.id === nodeId)!
      return node.layout.rows.find((row) => row.kind === 'section' && row.sectionId === sectionId) as {
        collapsed: boolean
        hiddenModified?: number
      }
    },
    { nodeId, sectionId },
  )

documentTest('widget context menu resets to the LIVE schema default; undo restores', async ({ page }) => {
  await openSectionedWorkflow(page)
  await page.mouse.click(...xy(await widgetPoint(page, 's0', 'w')), { button: 'right' })
  await expect(menuItem(page, 'core.widget.reset')).toContainText('Reset to default')
  await menuItem(page, 'core.widget.reset').click()

  let doc = await activeDoc(page)
  expect(doc.graphs['g0']!.nodes['s0']!.values['w']).toBe(20) // written EXPLICITLY

  await page.keyboard.press('Control+z')
  doc = await activeDoc(page)
  expect(doc.graphs['g0']!.nodes['s0']!.values['w']).toBe(3)

  // At the default there is nothing to reset, so the item is absent.
  await page.keyboard.press('Control+y')
  await page.mouse.click(...xy(await widgetPoint(page, 's0', 'w')), { button: 'right' })
  await expect(menuItem(page, 'core.widget.reset')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

documentTest('collapsed section carries hiddenModified; section reset clears it in ONE undo step', async ({ page }) => {
  await openSectionedWorkflow(page)
  // Collapse: the off-default w (3 vs 20) is now hidden -> indicator count 1.
  await page.mouse.click(...xy(await sectionPoint(page, 's0', 'adv')))
  await expect.poll(() => sectionRow(page, 's0', 'adv')).toMatchObject({ collapsed: true, hiddenModified: 1 })

  await page.mouse.click(...xy(await sectionPoint(page, 's0', 'adv')), { button: 'right' })
  await menuItem(page, 'core.section.reset').click()
  await expect.poll(() => sectionRow(page, 's0', 'adv')).not.toHaveProperty('hiddenModified')
  const doc = await activeDoc(page)
  expect(doc.graphs['g0']!.nodes['s0']!.values['w']).toBe(20)

  await page.keyboard.press('Control+z')
  await expect.poll(() => sectionRow(page, 's0', 'adv')).toMatchObject({ hiddenModified: 1 })
})

documentTest('node reset covers all widgets; hidden on nodes without resettable widgets', async ({ page }) => {
  await openSectionedWorkflow(page)
  await page.mouse.click(...xy(await headerPoint(page, 's0')), { button: 'right' })
  await expect(menuItem(page, 'core.node.reset')).toContainText('Reset all widgets to defaults')
  await menuItem(page, 'core.node.reset').click()
  const doc = await activeDoc(page)
  expect(doc.graphs['g0']!.nodes['s0']!.values['w']).toBe(20)

  // p0 has no widgets at all: the contribution hides, no reset item appears.
  await page.mouse.click(...xy(await headerPoint(page, 'p0')), { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await expect(menuItem(page, 'core.node.reset')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('switching tabs dismisses a stale menu', async ({ page }) => {
  await page.mouse.click(...xy(await headerPoint(page, 'n0')), { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await page.getByTestId('tab-bar').locator('.tab', { hasText: 'Subgraph' }).click()
  await expect(menu(page)).not.toBeVisible()
})
