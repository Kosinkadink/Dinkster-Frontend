/**
 * Shell layout (promises.md "Shell layout"): three tabbed dock zones with
 * host-owned chrome, all toggleable, drag-resizable, and persisted
 * per-browser via settings. Wide regions share flex space with the canvas;
 * narrow side sheets preserve tabs and status. The thin status bar is not
 * the bottom panel and never toggles with it.
 */
import { expect, nativeTest as test, setShellRegion, waitForWorkspaceReady, type Locator } from './fixtures.js'

async function expectTabInView(tablist: Locator, tab: Locator): Promise<void> {
  const strip = (await tablist.boundingBox())!
  const box = (await tab.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(strip.x - 1)
  expect(box.x + box.width).toBeLessThanOrEqual(strip.x + strip.width + 1)
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
})

test('phone side sheets keep their content and controls inside both edges', async ({ page }) => {
  const mount = 'photography-studio-numbered-render-library'
  await page.route('**/api/mounts', (route) => route.fulfill({ json: { mountChangesAllowed: false, outputMount: 'output', mounts: [
    { id: 'output', mode: 'readwrite', state: 'ready', entryCount: 0 },
    { id: mount, mode: 'read', state: 'ready', entryCount: 0 },
  ] } }))
  await page.route(/\/api\/mounts\/(?:[^/]+\/)?entries\?/, (route) => route.fulfill({ json: { entries: [] } }))
  await page.reload()
  await expect(page.getByTestId('queue-button')).toBeEnabled()
  await setShellRegion(page, 'right', false)
  for (const width of [390, 520, 521, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    for (const [toggle, body] of [
      ['assets-toggle', 'assets-overlay'],
      ['library-toggle', 'library-overlay'],
      ['backends-sidebar-toggle', 'backends-panel'],
      ['storage-sidebar-toggle', 'storage-panel'],
      ['extensions-toggle', 'extensions-panel'],
    ] as const) {
      await page.getByTestId(toggle).click()
      const panel = page.getByTestId(body)
      await expect(panel).toBeVisible()
      if (body === 'assets-overlay') {
        await panel.getByRole('button', { name: 'Place', exact: true }).click()
        await page.getByRole('menuitemradio', { name: mount, exact: true }).click()
        await expect(panel.locator('.asset-place [data-open]')).toHaveText(mount)
      }
      const dock = page.getByTestId('dock-panel')
      await expect.poll(async () => {
        const sheet = (await dock.boundingBox())!
        const content = (await panel.boundingBox())!
        return content.x >= sheet.x - 1 && content.x + content.width <= sheet.x + sheet.width + 1
      }).toBe(true)
      if (body === 'assets-overlay' || body === 'library-overlay') {
        const sheet = (await dock.boundingBox())!
        await expect(panel.getByTestId('collection-search')).toBeVisible()
        const search = (await panel.getByTestId('collection-search').boundingBox())!
        expect(search.x).toBeGreaterThan(sheet.x)
        expect(search.x + search.width).toBeLessThan(sheet.x + sheet.width)
        const collection = panel.locator('.collection-panel')
        if (body === 'assets-overlay') {
          const source = panel.locator('.asset-place')
          const views = panel.getByRole('radiogroup', { name: 'File view', exact: true })
          for (const view of ['Grid', 'List']) {
            await views.getByText(view, { exact: true }).click()
            await expect(views.getByRole('radio', { name: view, exact: true })).toBeChecked()
            const choice = (await source.boundingBox())!
            const slot = (await panel.locator('.asset-control-row').boundingBox())!
            expect(choice.x).toBeGreaterThan(sheet.x)
            expect(choice.x + choice.width).toBeLessThan(sheet.x + sheet.width)
            expect(choice.x + choice.width).toBeLessThanOrEqual(slot.x + slot.width)
            expect(await collection.evaluate((element) => element.scrollLeft)).toBe(0)
          }
        }
        expect(await collection.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0)
      }
      await page.getByTestId('dock-zone-left').getByTestId('dock-zone-close').click()
      await expect(dock).not.toBeVisible()
    }
    await setShellRegion(page, 'right', true)
    const rail = page.getByRole('complementary', { name: 'Inspector panels' })
    const zone = page.getByTestId('dock-zone-right')
    await expect.poll(async () => {
      const sheet = (await rail.boundingBox())!
      const content = (await zone.boundingBox())!
      return content.x >= sheet.x - 1 && content.x + content.width <= sheet.x + sheet.width + 1
    }).toBe(true)
    await zone.getByTestId('dock-zone-close').click()
    await expect(rail).not.toBeVisible()
  }
})

test('bottom zone repairs its rendered active tab across when flips and runtime registration', async ({ page }) => {
  await page.getByTestId('bottom-panel-toggle').click()
  const zone = page.getByTestId('dock-zone-bottom')
  await expect(zone.getByRole('tablist', { name: 'Bottom panels' })).toBeVisible()

  await page.evaluate(() => {
    const bridge = window as unknown as {
      __dinksterTest: { app: {
        panels: {
          changed: { get(): number; set(value: number): void }
          register(descriptor: unknown): () => void
        }
      } }
      __dockConditionalVisible?: boolean
    }
    bridge.__dockConditionalVisible = true
    const panels = bridge.__dinksterTest.app.panels
    const descriptor = {
      id: 'runtime-bottom',
      title: 'Runtime bottom',
      placement: 'bottom',
      allowedPlacements: ['bottom'],
      order: 25,
      toggleTestId: 'runtime-bottom-toggle',
      when: () => bridge.__dockConditionalVisible === true,
      component: () => {
        const body = document.createElement('div')
        body.dataset['testid'] = 'runtime-bottom-body'
        body.textContent = 'Runtime bottom body'
        return body
      },
    }
    const unregister = panels.register(descriptor)
    ;(window as unknown as { __unregisterRuntimeBottom?: () => void }).__unregisterRuntimeBottom = unregister
  })

  const runtime = zone.getByRole('tab', { name: 'Runtime bottom' })
  await runtime.click()
  const logs = zone.getByRole('tab', { name: 'Log' })
  await expect(runtime).toHaveAttribute('aria-selected', 'true')
  await expect(runtime).toHaveAttribute('tabindex', '0')
  await expect(logs).toHaveAttribute('tabindex', '-1')
  await expect(page.getByTestId('runtime-bottom-body')).toBeVisible()

  await page.evaluate(() => {
    const bridge = window as unknown as {
      __dinksterTest: { app: { panels: { changed: { get(): number; set(value: number): void } } } }
      __dockConditionalVisible?: boolean
    }
    bridge.__dockConditionalVisible = false
    const changed = bridge.__dinksterTest.app.panels.changed
    changed.set(changed.get() + 1)
  })
  await expect(runtime).toHaveCount(0)
  await expect(logs).toHaveAttribute('aria-selected', 'true')
  expect(await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      dock: { effective(): { zones: { bottom: { sections: readonly { activeTab?: string; tabs: readonly string[] }[] } } } }
    }
    return app.dock.effective().zones.bottom.sections[0]
  })).toMatchObject({ activeTab: 'runtime-bottom', tabs: expect.arrayContaining(['runtime-bottom']) })

  await page.evaluate(() => {
    const bridge = window as unknown as {
      __dinksterTest: { app: { panels: { changed: { get(): number; set(value: number): void } } } }
      __dockConditionalVisible?: boolean
    }
    bridge.__dockConditionalVisible = true
    const changed = bridge.__dinksterTest.app.panels.changed
    changed.set(changed.get() + 1)
  })
  await expect(runtime).toHaveAttribute('aria-selected', 'true')

  await page.evaluate(() => (window as unknown as { __unregisterRuntimeBottom: () => void }).__unregisterRuntimeBottom())
  await expect(runtime).toHaveCount(0)
  await expect(logs).toHaveAttribute('aria-selected', 'true')
})

test('a zone with no renderable tabs hides without losing its saved open state', async ({ page }) => {
  await page.evaluate(() => {
    const bridge = window as unknown as {
      __dinksterTest: { app: {
        panels: {
          changed: { get(): number; set(value: number): void }
          register(descriptor: unknown): () => void
          setPlacement(id: string, placement: string): boolean
        }
      } }
      __dockSoleVisible?: boolean
    }
    bridge.__dockSoleVisible = true
    const panels = bridge.__dinksterTest.app.panels
    panels.setPlacement('logs', 'floating')
    panels.register({
      id: 'runtime-bottom-only',
      title: 'Runtime bottom only',
      placement: 'bottom',
      allowedPlacements: ['bottom'],
      order: 25,
      toggleTestId: 'runtime-bottom-only-toggle',
      when: () => bridge.__dockSoleVisible === true,
      component: () => {
        const body = document.createElement('div')
        body.textContent = 'Runtime bottom only body'
        return body
      },
    })
  })

  const regionToggle = page.getByTestId('bottom-panel-toggle')
  await regionToggle.click()
  await expect(page.getByTestId('bottom-panel')).toBeVisible()
  await expect(regionToggle).toHaveAttribute('aria-pressed', 'true')
  await expect(regionToggle).toBeEnabled()

  await page.evaluate(() => {
    const bridge = window as unknown as {
      __dinksterTest: { app: { panels: { changed: { get(): number; set(value: number): void } } } }
      __dockSoleVisible?: boolean
    }
    bridge.__dockSoleVisible = false
    const changed = bridge.__dinksterTest.app.panels.changed
    changed.set(changed.get() + 1)
  })

  await expect(page.getByTestId('bottom-panel')).toHaveCount(0)
  await expect(regionToggle).toHaveAttribute('aria-pressed', 'false')
  await expect(regionToggle).toBeDisabled()
  expect(await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      dock: { effective(): { zones: { bottom: { open: boolean } } } }
    }
    return app.dock.effective().zones.bottom.open
  })).toBe(true)

  await page.evaluate(() => {
    const bridge = window as unknown as {
      __dinksterTest: { app: { panels: { changed: { get(): number; set(value: number): void } } } }
      __dockSoleVisible?: boolean
    }
    bridge.__dockSoleVisible = true
    const changed = bridge.__dinksterTest.app.panels.changed
    changed.set(changed.get() + 1)
  })
  await expect(page.getByTestId('bottom-panel')).toBeVisible()
  await expect(regionToggle).toHaveAttribute('aria-pressed', 'true')
  await expect(regionToggle).toBeEnabled()
})

test('left bar uses square icon-only actions and each toggle activates or closes its panel', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      dock: { dock(id: string, zone: 'left'): boolean; setOpen(zone: 'left', open: boolean): void }
    }
    app.dock.dock('extensions', 'left')
    app.dock.setOpen('left', false)
  })
  await expect(page.locator('.left-sidebar').getByRole('button', { name: 'Extensions', exact: true })).toBeVisible()
  // The bar's buttons, their selected fill and the logo above them are centred
  // between the window's edge and whatever the row shows next.
  const expectCentredInStrip = async () => {
    const stripEnd = await page.locator('.body').evaluate((body) => Math.min(...Array.from(body.children)
      .filter((child) => !child.matches('.left-sidebar') && child.getClientRects().length > 0)
      .map((child) => child.getBoundingClientRect().left)))
    const centres = [page.getByTestId('dinkster-menu-button'), ...await page.locator('.left-sidebar > button, .left-sidebar .sidebar-toggle-group > button').all()]
    for (const item of centres) {
      const box = (await item.boundingBox())!
      expect(box.x + box.width / 2).toBeCloseTo(stripEnd / 2, 0)
    }
  }
  for (const width of [1440, 900, 769, 768, 480]) {
    await page.setViewportSize({ width, height: 800 })
    await expectCentredInStrip()
    for (const button of await page.locator('.left-sidebar > button, .left-sidebar .sidebar-toggle-group > button').all()) {
      await expect(button).not.toHaveAccessibleName('')
      await expect(button).toHaveText('')
      const item = (await button.boundingBox())!
      const icon = (await button.locator('svg').boundingBox())!
      expect(item.width).toBe(40)
      expect(item.height).toBe(40)
      expect(icon.width).toBe(20)
      expect(icon.height).toBe(20)
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })

  // Nothing docked by default.
  await expect(page.getByTestId('dock-panel')).not.toBeVisible()

  // Library opens in the dock.
  await page.getByTestId('library-toggle').click()
  const dock = page.getByTestId('dock-panel')
  const zone = page.getByTestId('dock-zone-left')
  await expect(dock).toHaveAttribute('data-active-panel', 'library')
  await expect(page.getByTestId('library-overlay')).toBeVisible()
  await expect(zone.getByRole('heading', { name: 'Library', exact: true })).toBeVisible()
  await expect(zone.getByRole('tablist')).not.toBeVisible()
  await expect(zone.getByTestId('dock-zone-overflow-button')).toHaveCount(0)
  await expectCentredInStrip()
  await page.setViewportSize({ width: 480, height: 800 })
  await expectCentredInStrip()
  await page.setViewportSize({ width: 1440, height: 900 })

  // The left bar switches the active panel while its inactive body stays mounted.
  await page.getByTestId('backends-sidebar-toggle').click()
  await expect(dock).toHaveAttribute('data-active-panel', 'backends')
  await expect(page.getByTestId('backends-panel')).toBeVisible()
  await expect(page.getByTestId('library-overlay')).not.toBeVisible()
  await expect(zone.getByRole('heading', { name: 'Machines', exact: true })).toBeVisible()
  await expect(page.getByTestId('library-overlay')).toHaveCount(1)

  // Status opens Backends idempotently; its sidebar toggle closes the zone.
  await page.getByTestId('status-connection').click()
  await expect(dock).toBeVisible()
  await expect(dock).toHaveAttribute('data-active-panel', 'backends')
  await expect(page.getByTestId('backends-panel')).toBeVisible()
  await page.getByTestId('backends-sidebar-toggle').click()
  await expect(dock).not.toBeVisible()

  // Re-open and close via the zone header X.
  await page.getByTestId('library-toggle').click()
  await expect(page.getByTestId('library-overlay')).toBeVisible()
  await zone.getByTestId('dock-zone-close').click()
  await expect(dock).not.toBeVisible()
  await expect(page.getByTestId('library-toggle')).toBeFocused()
})

test('a dock tab floats its panel through the right-click context menu, not a chrome button', async ({ page }) => {
  await page.getByTestId('library-toggle').click()
  const zone = page.getByTestId('dock-zone-left')
  const tab = zone.getByRole('heading', { name: 'Library', exact: true })
  await expect(tab).toBeVisible()

  // No literal Float or pop-out button remains anywhere in the zone chrome.
  await expect(zone.locator('[data-testid^="panel-float-"]')).toHaveCount(0)
  await expect(zone.locator('[data-testid^="panel-popout-"]')).toHaveCount(0)

  // Trailing header actions are not tabs: right-clicking them must not open
  // the placement menu.
  const menuProbe = page.getByTestId('context-menu')
  await zone.getByTestId('dock-zone-close').click({ button: 'right' })
  await expect(menuProbe).toHaveCount(0)

  // Right-clicking the tab opens the styled menu with the placement moves.
  await tab.click({ button: 'right' })
  const menu = page.getByTestId('context-menu')
  await expect(menu).toBeVisible()
  await expect(menu.locator('[data-item-id="panel.float"]')).toContainText('Float')
  await expect(menu.locator('[data-item-id="panel.openWindow"]')).toHaveCount(0)

  // Invoking Float moves the panel to a floating overlay, as the button did.
  await menu.locator('[data-item-id="panel.float"]').click()
  await expect(menu).not.toBeVisible()
  const floating = page.locator('[data-testid="floating-panel"][data-panel="library"]')
  await expect(floating).toBeVisible()
  await expect(zone.getByRole('heading', { name: 'Library', exact: true })).toHaveCount(0)

  // The floating chrome keeps Dock as a visible button but carries no
  // move-to-new-window button; the header context menu owns both moves.
  await expect(floating.getByRole('button', { name: 'Dock' })).toBeVisible()
  await expect(floating.getByRole('button', { name: /to a new window/ })).toHaveCount(0)
  await floating.locator('.floating-panel-header').click({ button: 'right' })
  const floatingMenu = page.getByTestId('context-menu')
  await expect(floatingMenu).toBeVisible()
  await expect(floatingMenu.locator('[data-item-id="panel.dock"]')).toContainText('Dock')
  await expect(floatingMenu.locator('[data-item-id="panel.openWindow"]')).toHaveCount(0)

  // Invoking Dock from the menu returns the panel to its zone.
  await floatingMenu.locator('[data-item-id="panel.dock"]').click()
  await expect(floatingMenu).not.toBeVisible()
  await expect(floating).toHaveCount(0)
  await expect(zone.getByRole('heading', { name: 'Library', exact: true })).toBeVisible()
})

test('the floating header menu opens at the pointer and is keyboard reachable', async ({ page }) => {
  await page.getByTestId('library-toggle').click()
  const zone = page.getByTestId('dock-zone-left')
  await zone.getByRole('heading', { name: 'Library', exact: true }).click({ button: 'right' })
  await page.getByTestId('context-menu').locator('[data-item-id="panel.float"]').click()
  const floating = page.locator('[data-testid="floating-panel"][data-panel="library"]')
  await expect(floating).toBeVisible()

  // Pointer path: the menu opens at the viewport point of the right-click,
  // not displaced into the panel's own coordinate space.
  const header = floating.locator('.floating-panel-header')
  const box = (await header.boundingBox())!
  const offset = { x: 40, y: Math.min(12, box.height / 2) }
  await header.click({ button: 'right', position: offset })
  const menu = page.getByTestId('context-menu')
  await expect(menu).toBeVisible()
  const menuBox = (await menu.boundingBox())!
  expect(Math.abs(menuBox.x - (box.x + offset.x))).toBeLessThan(24)
  expect(Math.abs(menuBox.y - (box.y + offset.y))).toBeLessThan(24)
  // While the menu is open the panel raises above sibling floating panels
  // (z-index 81 over the shared 80) so the menu is never painted over.
  expect(await floating.evaluate((el) => getComputedStyle(el).zIndex)).toBe('81')
  await page.keyboard.press('Escape')
  await expect(menu).not.toBeVisible()
  expect(await floating.evaluate((el) => getComputedStyle(el).zIndex)).toBe('80')

  // Keyboard path: Shift+F10 on the focused Dock button opens the menu
  // anchored to the header; Escape returns focus to the Dock button.
  const dock = floating.getByRole('button', { name: 'Dock' })
  await dock.focus()
  await page.keyboard.press('Shift+F10')
  await expect(menu).toBeVisible()
  await expect(menu.locator('[data-item-id="panel.dock"]')).toContainText('Dock')
  await expect(menu.locator('[data-item-id="panel.openWindow"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(menu).not.toBeVisible()
  await expect(dock).toBeFocused()
})

test('the dock tab context menu is keyboard reachable and floats the panel', async ({ page }) => {
  await page.getByTestId('library-toggle').click()
  const zone = page.getByTestId('dock-zone-left')
  const tab = zone.getByRole('heading', { name: 'Library', exact: true })
  await tab.focus()
  await page.keyboard.press('Shift+F10')
  const menu = page.getByTestId('context-menu')
  await expect(menu).toBeVisible()

  // Escape dismisses and returns focus to the tab.
  await page.keyboard.press('Escape')
  await expect(menu).not.toBeVisible()
  await expect(tab).toBeFocused()

  // Reopen and invoke the first item (Float) with Enter.
  await page.keyboard.press('Shift+F10')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-testid="floating-panel"][data-panel="library"]')).toBeVisible()
})

test('a panel floated and docked back finishes loading and keeps reacting', async ({ page }) => {
  // The Assets panel only browses on a native Dinkster backend, so mock the
  // backend surface plus deterministic mount discovery, then reload so the
  // app detects the mocked protocol.
  await page.route('/supervisor/status', (route) => void route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => void route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => void route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'shell-dock-e2e', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('**/api/mounts', (route) => void route.fulfill({ json: { mountChangesAllowed: false, mounts: [
    { id: 'alpha', mode: 'read', state: 'ready' },
  ] } }))
  await page.route('**/api/mounts/*/entries?*', (route) => void route.fulfill({ json: { entries: [
    { virtualPath: 'images/amber.png', name: 'amber.png', digest: 'blake3:amber', size: 10, mediaType: 'image/png', kind: 'media/image' },
  ] } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.protocol ?? 'pending')).toBe('dinkster')
  await page.getByTestId('assets-toggle').click()
  const zone = page.getByTestId('dock-zone-left')
  await expect(zone.getByTestId('assets-overlay').getByTestId('collection-search')).toBeVisible()

  // Float the panel, then dock it back through the context menus.
  await zone.getByRole('heading', { name: 'Assets', exact: true }).click({ button: 'right' })
  await page.getByTestId('context-menu').locator('[data-item-id="panel.float"]').click()
  const floating = page.locator('[data-testid="floating-panel"][data-panel="assets"]')
  await expect(floating).toBeVisible()
  await floating.locator('.floating-panel-header').click({ button: 'right' })
  await page.getByTestId('context-menu').locator('[data-item-id="panel.dock"]').click()
  await expect(floating).toHaveCount(0)

  // The redocked body must finish source discovery again instead of
  // sticking on the bootstrap state forever (#188).
  const docked = zone.getByTestId('assets-overlay')
  const search = docked.getByTestId('collection-search')
  await expect(search).toBeVisible()
  await expect(docked.getByText('Loading asset sources')).toHaveCount(0)

  // Zone membership changes after the return must not freeze the body:
  // another panel joins the zone, and the redocked search still reacts.
  await page.getByTestId('library-toggle').click()
  await page.getByTestId('assets-toggle').click()
  await search.fill('amber')
  await expect(docked.getByRole('button', { name: 'Clear search assets', exact: true })).toBeVisible()
  await expect(docked.getByRole('option', { name: /amber\.png/ })).toBeVisible()
})

test('a floating when-gated panel hides while disabled and returns when re-enabled', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    ;(window as any).__floatingPanelVisible = false
    app.panels.register({
      id: 'conditional-test', title: 'Conditional panel', placement: 'rail',
      allowedPlacements: ['dock', 'rail', 'bottom', 'floating', 'window'], order: 50,
      when: () => (window as any).__floatingPanelVisible,
      component: () => document.createElement('div'),
    })
  })
  const setGate = (value: boolean) => page.evaluate((enabled) => {
    ;(window as any).__floatingPanelVisible = enabled
    const changed = window.__dinksterTest!.app.panels.changed
    changed.set(changed.get() + 1)
  }, value)

  await setGate(true)
  const zone = page.getByTestId('dock-zone-right')
  const tab = zone.locator('[role="tab"][data-tab-id="conditional-test"]')
  await expect(tab).toBeVisible()
  await tab.click({ button: 'right' })
  await page.getByTestId('context-menu').locator('[data-item-id="panel.float"]').click()
  const floating = page.locator('[data-testid="floating-panel"][data-panel="conditional-test"]')
  await expect(floating).toBeVisible()

  // Disabling the feature hides the floating overlay without dropping the
  // placement override; re-enabling brings the same floating panel back.
  await setGate(false)
  await expect(floating).toHaveCount(0)
  await setGate(true)
  await expect(floating).toBeVisible()
})

test('logs shrink the canvas in the toggleable bottom panel; the status bar stays put', async ({ page }) => {
  await expect(page.getByTestId('bottom-panel')).not.toBeVisible()
  await expect(page.getByTestId('status-bar')).toBeVisible()
  const canvas = page.getByTestId('graph-canvas')
  const before = (await canvas.boundingBox())!

  await page.getByTestId('bottom-panel-toggle').click()
  const zone = page.getByTestId('dock-zone-bottom')
  await expect(page.getByTestId('bottom-panel')).toHaveAttribute('data-active-panel', 'logs')
  await expect(page.getByTestId('logs-panel')).toBeVisible()
  await expect(zone.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true')
  // Opening the bottom panel never opens the left dock.
  await expect(page.getByTestId('dock-panel')).not.toBeVisible()

  // The status bar is a separate always-on strip below the bottom panel.
  await expect(page.getByTestId('status-bar')).toBeVisible()
  const panel = (await page.getByTestId('bottom-panel').boundingBox())!
  const status = (await page.getByTestId('status-bar').boundingBox())!
  expect(panel.y + panel.height).toBeLessThanOrEqual(status.y + 1)
  const after = (await canvas.boundingBox())!
  expect(after.height).toBeLessThan(before.height - 100)
  expect(after.y + after.height).toBeLessThanOrEqual(panel.y + 1)

  // Close via the header X; the status bar survives.
  await zone.getByTestId('dock-zone-close').click()
  await expect(page.getByTestId('bottom-panel')).not.toBeVisible()
  await expect(page.getByTestId('status-bar')).toBeVisible()
  await expect(page.getByTestId('bottom-panel-toggle')).toBeFocused()
})

test('the dock shrinks the canvas and stays independent of bottom panel and rail toggles', async ({ page }) => {
  const canvas = page.getByTestId('graph-canvas')
  const before = (await canvas.boundingBox())!
  await page.getByTestId('library-toggle').click()
  await expect(page.getByTestId('library-overlay')).toBeVisible()
  const after = (await canvas.boundingBox())!
  expect(after.x).toBeGreaterThan(before.x + 200)
  expect(after.width).toBeLessThan(before.width - 200)
  const dock = (await page.getByTestId('dock-panel').boundingBox())!
  expect(dock.x + dock.width).toBeLessThanOrEqual(after.x + 1)

  await page.getByTestId('bottom-panel-toggle').click()
  await expect(page.getByTestId('dock-panel')).toBeVisible()
  await expect(page.getByTestId('bottom-panel')).toBeVisible()
  await expect(page.getByTestId('dock-zone-right')).toBeVisible()

  // Closing the rail leaves dock and bottom open.
  await page.getByTestId('rail-toggle').click()
  await expect(page.getByTestId('dock-zone-right')).not.toBeVisible()
  await expect(page.getByTestId('dock-panel')).toBeVisible()
  await expect(page.getByTestId('bottom-panel')).toBeVisible()
  await page.getByTestId('rail-toggle').click()
  await expect(page.getByTestId('dock-zone-right')).toBeVisible()
})

test('narrow side surfaces preserve tabs and status without document overflow', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 })
  const tabs = page.getByTestId('tab-bar')
  const status = page.getByTestId('status-bar')

  await page.getByTestId('library-toggle').click()
  const dock = page.getByTestId('dock-panel')
  await expect(dock).toBeVisible()
  await expect(tabs).toBeVisible()
  await expect(status).toBeVisible()
  await expect(page.getByTestId('graph-canvas')).toBeHidden()

  const dockBox = (await dock.boundingBox())!
  const tabsBox = (await tabs.boundingBox())!
  expect(dockBox.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height - 1)
  expect(dockBox.x + dockBox.width).toBeLessThanOrEqual(480)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(480)

  const inspector = page.getByRole('complementary', { name: 'Inspector panels' })
  await expect(inspector).toBeVisible()
  const inspectorBox = (await inspector.boundingBox())!
  expect(inspectorBox.y).toBeGreaterThanOrEqual(dockBox.y + dockBox.height - 1)
  expect(inspectorBox.x + inspectorBox.width).toBeLessThanOrEqual(480)

  await setShellRegion(page, 'right', false)
  await expect(inspector).toBeHidden()
  await expect(dock).toBeVisible()
  const expandedDockBox = (await dock.boundingBox())!
  expect(expandedDockBox.height).toBeGreaterThan(dockBox.height)
})

test('dock is drag-resizable within bounds via the grab rail', async ({ page }) => {
  await page.getByTestId('library-toggle').click()
  const dock = page.getByTestId('dock-panel')
  const before = (await dock.boundingBox())!

  const rail = (await page.getByTestId('dock-resize').boundingBox())!
  await page.mouse.move(rail.x + rail.width / 2, rail.y + 200)
  await page.mouse.down()
  await page.mouse.move(rail.x + rail.width / 2 + 150, rail.y + 200)
  await page.mouse.up()

  const wider = (await dock.boundingBox())!
  expect(wider.width).toBeGreaterThan(before.width + 100)

  // A small overshoot clamps at minimum without arming a close.
  await page.mouse.move(wider.x + wider.width, rail.y + 200)
  await page.mouse.down()
  await page.mouse.move(wider.x + 260, rail.y + 200)
  await page.mouse.up()
  const clamped = (await dock.boundingBox())!
  expect(clamped.width).toBe(280)
})

test('rail and bottom panel are drag-resizable within bounds', async ({ page }) => {
  // Rail: drag its left-edge handle leftward to widen.
  const rail = page.getByTestId('dock-zone-right')
  const railBefore = (await rail.boundingBox())!
  const railHandle = (await page.getByTestId('rail-resize').boundingBox())!
  await page.mouse.move(railHandle.x + railHandle.width / 2, railHandle.y + 200)
  await page.mouse.down()
  await page.mouse.move(railHandle.x + railHandle.width / 2 - 150, railHandle.y + 200)
  await page.mouse.up()
  const railAfter = (await rail.boundingBox())!
  expect(railAfter.width).toBeGreaterThan(railBefore.width + 100)

  // Bottom: grow, then overshoot the minimum by a small amount.
  await page.getByTestId('bottom-panel-toggle').click()
  const panel = page.getByTestId('bottom-panel')
  const panelBefore = (await panel.boundingBox())!
  const topHandle = (await page.getByTestId('bottom-resize').boundingBox())!
  await page.mouse.move(topHandle.x + 300, topHandle.y + topHandle.height / 2)
  await page.mouse.down()
  await page.mouse.move(topHandle.x + 300, topHandle.y + topHandle.height / 2 - 120)
  await page.mouse.up()
  const grown = (await panel.boundingBox())!
  expect(grown.height).toBeGreaterThan(panelBefore.height + 80)

  const grownHandle = (await page.getByTestId('bottom-resize').boundingBox())!
  await page.mouse.move(grownHandle.x + 300, grownHandle.y + grownHandle.height / 2)
  await page.mouse.down()
  await page.mouse.move(grownHandle.x + 300, grown.y + grown.height - 100)
  await page.mouse.up()
  const clamped = (await panel.boundingBox())!
  expect(clamped.height).toBe(120)
})

test('layout persists across reload: open panels, rail state, and sizes', async ({ page }) => {
  await page.getByTestId('library-toggle').click()
  await page.getByTestId('bottom-panel-toggle').click()
  await page.getByTestId('rail-toggle').click() // close the rail

  // Resize the dock so a persisted width is observable.
  const handle = (await page.getByTestId('dock-resize').boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 200)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + 150, handle.y + 200)
  await page.mouse.up()
  const dockWidth = (await page.getByTestId('dock-panel').boundingBox())!.width

  await page.reload()
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await expect(page.getByTestId('dock-panel')).toHaveAttribute('data-active-panel', 'library')
  await expect(page.getByTestId('bottom-panel')).toHaveAttribute('data-active-panel', 'logs')
  await expect(page.getByTestId('dock-zone-right')).not.toBeVisible()
  const restored = (await page.getByTestId('dock-panel').boundingBox())!.width
  expect(Math.abs(restored - dockWidth)).toBeLessThanOrEqual(2)

  // And the toggles restore the defaults for the next test's fresh context.
  await page.getByTestId('rail-toggle').click()
  await expect(page.getByTestId('dock-zone-right')).toBeVisible()
})

test('Ctrl+O opens the library dock', async ({ page }) => {
  await page.keyboard.press('Control+o')
  await expect(page.getByTestId('dock-panel')).toHaveAttribute('data-active-panel', 'library')
  await expect(page.getByTestId('library-overlay')).toBeVisible()
})

test('layout menu opens and closes like every menu and holds the bar switches and Reset layout', async ({ page }) => {
  const trigger = page.getByRole('button', { name: 'Customize layout' })
  const menu = page.getByRole('menu', { name: 'Customize layout' })
  expect(await trigger.evaluate((element) => getComputedStyle(element).userSelect)).toBe('none')
  await trigger.click()
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitemcheckbox')).toHaveText(['Left bar', 'Status bar'])
  await expect(menu.getByRole('menuitem')).toHaveText(['Reset layout'])
  await expect(page.getByTestId('rail-toggle')).toBeVisible()
  await trigger.click()
  await expect(menu).toBeHidden()
  await trigger.click()
  await page.getByTestId('status-bar').click({ position: { x: 1, y: 1 } })
  await expect(menu).toBeHidden()
  await trigger.click()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await menu.getByRole('menuitemcheckbox', { name: 'Left bar' }).click()
  await expect(menu).toBeHidden()
  await expect(page.locator('.left-sidebar')).toBeHidden()
})

test('layout menu switches persist and Reset layout restores the bars and regions', async ({ page }) => {
  await waitForWorkspaceReady(page)
  const trigger = page.getByRole('button', { name: 'Customize layout' })
  const item = (name: string) => page.getByRole('menu', { name: 'Customize layout' }).getByRole('menuitemcheckbox', { name })
  await page.getByTestId('rail-toggle').click()
  await expect(page.getByTestId('dock-zone-right')).not.toBeVisible()
  await page.getByTestId('status-bar').evaluate((element) => { element.dataset['mountedMarker'] = 'same-status-bar' })
  const statusContent = await page.getByTestId('status-bar').textContent()
  await trigger.click()
  await expect(item('Status bar')).toHaveAttribute('aria-checked', 'true')
  await item('Status bar').click()
  await expect(page.getByTestId('status-bar')).toBeHidden()
  await expect(page.getByTestId('status-bar')).toHaveAttribute('data-mounted-marker', 'same-status-bar')
  expect(await page.getByTestId('status-bar').textContent()).toBe(statusContent)
  await trigger.click()
  await item('Left bar').click()
  await expect(page.locator('.left-sidebar')).toBeHidden()

  await page.reload()
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await waitForWorkspaceReady(page)
  await expect(page.getByTestId('status-bar')).toBeHidden()
  await expect(page.locator('.left-sidebar')).toBeHidden()
  await trigger.click()
  await expect(item('Status bar')).toHaveAttribute('aria-checked', 'false')
  await expect(item('Left bar')).toHaveAttribute('aria-checked', 'false')
  await page.getByRole('menu', { name: 'Customize layout' }).getByRole('menuitem', { name: 'Reset layout' }).click()
  await expect(page.getByTestId('status-bar')).toBeVisible()
  await expect(page.locator('.left-sidebar')).toBeVisible()
  await expect(page.getByTestId('dock-zone-right')).toBeVisible()

  await page.getByTestId('dinkster-menu-button').click()
  await page.locator('[data-item-id="appMenu.view"]').hover()
  await page.locator('[data-item-id="layout.customize"]').click()
  await expect(item('Left bar')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu', { name: 'Customize layout' })).toBeHidden()
  await expect(page.getByTestId('dinkster-menu-button')).toBeFocused()
  await page.getByTestId('topbar-search').click()
  await page.getByTestId('universal-search-input').fill('> Customize layout')
  await page.getByTestId('universal-search-input').press('Enter')
  await expect(item('Left bar')).toBeFocused()
  await item('Status bar').focus()
  await page.evaluate(() => (window.__dinksterTest!.app.commands.get('layout.customize') as unknown as { run(): void }).run())
  await expect(item('Left bar')).toBeFocused()
  await page.mouse.click(700, 500)
  await expect(page.getByRole('menu', { name: 'Customize layout' })).toBeHidden()
})

test('right-zone tab strip keeps every tab in a row that scrolls sideways, with an all-tabs menu', async ({ page }) => {
  await page.evaluate(() => {
    for (let index = 0; index < 3; index += 1) {
      window.__dinksterTest!.app.panels.register({
        id: `overflow-proof-${index}`, title: `Panel ${index}`,
        placement: 'rail', allowedPlacements: ['rail'], order: 100 + index,
        when: () => true,
        component: () => document.createElement('div'),
      })
    }
  })
  // Drag the rail to its minimum width so the tabs plus the zone
  // actions compete for horizontal space.
  const separator = page.getByTestId('rail-resize')
  const handle = (await separator.boundingBox())!
  const minimum = (await separator.getAttribute('aria-valuemin'))!
  const travel = Number(await separator.getAttribute('aria-valuenow')) - Number(minimum)
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 200)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + travel, handle.y + 200)
  await page.mouse.up()
  await expect(separator).toHaveAttribute('aria-valuenow', minimum)

  // Like the canvas tab row, the strip scrolls instead of dropping tabs.
  const zone = page.getByTestId('dock-zone-right')
  const tablist = zone.getByRole('tablist', { name: 'Inspector panels' })
  expect(await tablist.evaluate((element) => getComputedStyle(element).overflowX)).toBe('auto')
  const tabs = zone.locator('[role="tab"]')
  expect(await tabs.count()).toBeGreaterThanOrEqual(3)
  for (const tab of await tabs.all()) {
    await expect(tab).toBeVisible()
    const label = tab.locator('.tab-title')
    await expect(label).toHaveAttribute('data-tooltip-label', (await label.locator('.tab-title-text').textContent())!)
  }
  await expect(zone.getByTestId('dock-zone-close')).toBeVisible()
  const scroll = () => tablist.evaluate((element) => ({
    left: element.scrollLeft, max: element.scrollWidth - element.clientWidth,
  }))
  expect((await scroll()).max).toBeGreaterThan(0)
  const strip = (await tablist.boundingBox())!
  expect((await tabs.last().boundingBox())!.x).toBeGreaterThan(strip.x + strip.width - 1)

  // The wheel scrolls the row sideways and back.
  await page.mouse.move(strip.x + strip.width / 2, strip.y + strip.height / 2)
  await page.mouse.wheel(0, 2000)
  await expect.poll(async () => (await scroll()).left).toBe((await scroll()).max)
  await expectTabInView(tablist, tabs.last())
  await page.mouse.wheel(0, -2000)
  await expect.poll(async () => (await scroll()).left).toBe(0)

  // The thin bar sits over the row's bottom edge, clear of the selected
  // tab's underline, and dragging its thumb scrolls the row.
  const tabBar = tablist.locator('xpath=following-sibling::*[contains(@class, "dinkster-scrollbar")][@data-axis="x"]')
  const thumb = tabBar.locator('.dinkster-scrollbar-thumb')
  await expect(thumb).toBeVisible()
  const thumbBox = (await thumb.boundingBox())!
  const selectedBox = (await zone.locator('[role="tab"][aria-selected="true"]').boundingBox())!
  expect(thumbBox.y + 1).toBeGreaterThanOrEqual(selectedBox.y + selectedBox.height + 3)
  await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(thumbBox.x + thumbBox.width / 2 + 400, thumbBox.y + thumbBox.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await scroll()).left).toBe((await scroll()).max)
  await page.mouse.move(strip.x + strip.width / 2, strip.y + strip.height / 2)
  await page.mouse.wheel(0, -2000)
  await expect.poll(async () => (await scroll()).left).toBe(0)

  // The all-tabs menu lists every tab, in strip order.
  await zone.getByTestId('dock-zone-overflow-button').click()
  const menu = zone.getByTestId('dock-zone-overflow-menu')
  await expect(menu).toBeVisible()
  const items = menu.getByRole('menuitemradio')
  expect(await items.count()).toBe(await tabs.count())
  // Read both live badges in one task so a diagnostic update cannot split the comparison.
  const labels = await zone.evaluate((element) => ({
    menu: Array.from(element.querySelectorAll('[data-testid="dock-zone-overflow-menu"] [role="menuitemradio"]'), (item) => item.textContent),
    tabs: Array.from(element.querySelectorAll('[role="tab"]'), (tab) => tab.textContent),
  }))
  expect(labels.menu).toEqual(labels.tabs)

  // Choosing a tab that is out of view selects it and scrolls it into view.
  const title = (await tabs.last().locator('.tab-title-text').textContent())!
  await menu.getByRole('menuitemradio').filter({ has: page.getByText(title, { exact: true }) }).click()
  await expect(menu).not.toBeVisible()
  const activeTab = zone.locator('[role="tab"][aria-selected="true"]')
  await expect(activeTab.locator('.tab-title-text')).toHaveText(title)
  await expect.poll(async () => (await scroll()).left).toBeGreaterThan(0)
  await expectTabInView(tablist, activeTab)

  // Reopening: the active tab's menu item is visibly checked, not merely
  // announced - its background differs from unchecked siblings.
  const overflowButton = zone.getByTestId('dock-zone-overflow-button')
  await overflowButton.click()
  const checked = menu.locator('[role="menuitemradio"][aria-checked="true"]')
  await expect(checked.locator('strong')).toHaveText(title)
  const background = (element: Element) => getComputedStyle(element).backgroundColor
  expect(await checked.evaluate(background))
    .not.toBe(await menu.locator('[role="menuitemradio"][aria-checked="false"]').first().evaluate(background))

  // The trigger's tooltip must not sit over the open menu: the label is
  // suppressed while open, so hovering the trigger shows no tooltip.
  await expect(overflowButton).not.toHaveAttribute('data-tooltip-label')
  await overflowButton.hover()
  await expect(page.getByTestId('app-tooltip')).toBeHidden()

  // Escape closes the menu and returns focus to the trigger; a pointer press
  // outside closes it too.
  await page.keyboard.press('Escape')
  await expect(menu).not.toBeVisible()
  await expect(overflowButton).toBeFocused()
  await expect(overflowButton).toHaveAttribute('data-tooltip-label', 'All tabs')
  await overflowButton.click()
  await expect(menu).toBeVisible()
  const canvas = (await page.getByTestId('graph-canvas').boundingBox())!
  await page.mouse.move(canvas.x + 40, canvas.y + 40)
  await page.mouse.down()
  await page.mouse.up()
  await expect(menu).not.toBeVisible()

  // Keyboard-resizing the rail to its maximum clears the clip while the menu
  // is open; no pointer press is involved, so the resize alone must both hide
  // the chrome and drop the open state. Reclipping to the minimum must not
  // resurrect the menu without a fresh activation.
  await overflowButton.click()
  await expect(menu).toBeVisible()
  const body = zone.locator('[role="tabpanel"]:not([hidden])')
  const clippedBodyTop = (await body.boundingBox())!.y
  await page.getByTestId('rail-resize').focus()
  await page.keyboard.press('End')
  await expect(overflowButton).not.toBeVisible()
  await expect(menu).not.toBeVisible()
  // The panel body stays put whether tabs are cut or not.
  await expect(tabBar).toBeHidden()
  expect((await body.boundingBox())!.y).toBe(clippedBodyTop)
  await page.keyboard.press('Home')
  await expect(overflowButton).toBeVisible()
  await expect(menu).not.toBeVisible()
  // The recreated overflow must retain live action refs, not just look closed.
  const outOfView = await tablist.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return Array.from(element.querySelectorAll('[role="tab"]'))
      .find((tab) => tab.getBoundingClientRect().left < bounds.left - 1 || tab.getBoundingClientRect().right > bounds.right + 1)
      ?.querySelector('.tab-title-text')?.textContent
  })
  expect(outOfView).toBeTruthy()
  await overflowButton.click()
  await menu.getByRole('menuitemradio').filter({ has: page.getByText(outOfView!, { exact: true }) }).click()
  await expect(activeTab.locator('.tab-title-text')).toHaveText(outOfView!)
  await expect(menu).not.toBeVisible()
  await expectTabInView(tablist, activeTab)
})

test('Back returns the left panel to Backends after Storage opens from a backend card', async ({ page }) => {
  await expect(page.getByTestId('navigation-back')).toBeDisabled()
  await expect(page.getByTestId('navigation-forward')).toBeDisabled()
  await page.getByTestId('backends-sidebar-toggle').click()
  await page.getByTestId('backends-panel').getByRole('button', { name: 'Storage' }).first().click()
  await expect(page.getByTestId('storage-panel')).toBeVisible()
  await expect(page.getByTestId('navigation-back')).toHaveAccessibleName('Back to Machines')
  await expect(page.getByTestId('navigation-forward')).toBeDisabled()

  await page.getByTestId('navigation-back').click()
  await expect(page.getByTestId('backends-panel')).toBeVisible()
  await expect(page.getByTestId('storage-panel')).not.toBeVisible()
  await expect(page.getByTestId('navigation-forward')).toHaveAccessibleName('Forward to Storage')

  await page.getByTestId('navigation-forward').click()
  await expect(page.getByTestId('storage-panel')).toBeVisible()
})
