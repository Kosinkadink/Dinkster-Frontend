import { readFileSync } from 'node:fs'
import { expect, nativeAppViewTest as test } from './fixtures.js'
import { pseudoCatalog } from './pseudo-catalog.js'
import { auditLayout } from './ui-audit.js'
import { evidencePath } from './evidence-output.js'

const english = JSON.parse(readFileSync(
  new URL('../../app/src/locales/en.json', import.meta.url),
  'utf8',
)) as Record<string, string>
const pseudo = pseudoCatalog(english)

test.use({ locale: 'en-XA' })

test('runs mounted host surfaces through the complete pseudo catalog', async ({ page, request }) => {
  let schemaRequests = 0
  let diagnosticRequests = 0
  await page.addInitScript(() => {
    const NativeResizeObserver = window.ResizeObserver
    // Isolate CanvasHost's reactive bounds from the palette's own size observer.
    window.ResizeObserver = class extends NativeResizeObserver {
      override observe(target: Element, options?: ResizeObserverOptions): void {
        if (target instanceof HTMLElement && target.dataset['testid'] === 'node-palette') return
        super.observe(target, options)
      }
    }
  })
  await page.route('/api/nodes*', (route) => {
    schemaRequests += 1
    return route.fulfill({ json: {
      schemaVersion: 1,
      epoch: 1,
      dinkster: { version: 'full-pseudo-locale-e2e', schemaWire: 2 },
      nodes: {},
    } })
  })
  await page.route('/api/diagnostics*', (route) => {
    diagnosticRequests += 1
    return route.fulfill({ json: { diagnostics: [] } })
  })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.waitForFunction(() => window.__dinksterTest?.app !== undefined)
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Blank workflow', exact: true }).click()
  await expect(page.getByRole('tab', { name: /^Untitled/ })).toHaveCount(2)
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  await expect(page.getByTestId('app-view-empty')).toBeVisible()
  const appWorkflowTitle = (await page.getByRole('tab', { name: /^Untitled/, selected: true }).getAttribute('aria-label'))!
  await page.getByTestId('rail-toggle').click()
  await page.getByTestId('settings-button').click()
  await page.getByRole('button', { name: 'Open as tab', exact: true }).click()

  const dialog = page.locator('.dinkster-settings')
  const search = dialog.getByRole('combobox', { name: 'Search settings', exact: true })
  await search.fill('canvas.grid.visible')
  await search.focus()
  await dialog.evaluate((element) => { element.dataset['localeIdentity'] = 'settings-page' })
  await search.evaluate((element) => { element.dataset['localeIdentity'] = 'settings-search' })
  const stateBeforeLocale = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.tabs.get()[0]!
    return {
      document: JSON.stringify(tab.store.doc),
      revision: tab.store.revision,
      storage: localStorage.getItem('dinkster.settings'),
      title: tab.title,
    }
  })
  const backendStatusBeforeLocale = await page.getByTestId('status-connection').getAttribute('data-state')
  expect(backendStatusBeforeLocale).not.toBeNull()
  const requestsBeforeLocale = { schemas: schemaRequests, diagnostics: diagnosticRequests }

  const localeSource = await (await request.get('/src/locale.ts')).text()
  const i18nModule = localeSource.match(/import \{[^}]*\bregisterCatalog\b[^}]*\} from "([^"]+)"/)?.[1]
  expect(i18nModule).toBeDefined()
  const unresolved = await page.evaluate(async ({ catalog, i18nUrl, localeUrl }) => {
    const { registerCatalog, setLocale, t } = await import(i18nUrl)
    const { bindLocale } = await import(localeUrl)
    // Start the mounted transition before the automatic locale selects this catalog.
    setLocale('en')
    registerCatalog('en-XA', catalog)
    bindLocale({
      get: () => 'en-XA',
      changed: { subscribe: () => () => {} },
    }, document.documentElement, navigator.language)
    return Object.keys(catalog).filter((key) => !t(key).startsWith('[!! '))
  }, {
    catalog: pseudo,
    i18nUrl: new URL(i18nModule!, page.url()).href,
    localeUrl: new URL('/src/locale.ts', page.url()).href,
  })

  expect(unresolved).toEqual([])
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA')
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
  await expect(dialog).toHaveAttribute('data-locale-identity', 'settings-page')
  const retainedSearch = dialog.locator('[data-locale-identity="settings-search"]')
  await expect(retainedSearch).toBeFocused()
  await expect(retainedSearch).toHaveValue('canvas.grid.visible')
  await expect(retainedSearch).toHaveAttribute('placeholder', pseudo['settingsDialog.search.placeholder']!)
  await expect(dialog.getByRole('heading', { level: 1 })).toHaveText(pseudo['settingsDialog.search.regionAria']!)
  await expect(dialog.locator('.dinkster-search-row-title')).toContainText(pseudo['settings.canvas.grid.visible']!)
  await expect(dialog.getByRole('switch', { name: pseudo['settings.canvas.grid.visible']!, exact: true })).toBeVisible()
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', backendStatusBeforeLocale!)
  await expect(page.getByTestId('status-connection')).toHaveAccessibleName(pseudo['shell.status.backendConnection']!
    .replace('{backend}', pseudo['shell.status.local']!)
    .replace('{connection}', pseudo[`shell.status.connection.${backendStatusBeforeLocale}`]!))
  expect({ schemas: schemaRequests, diagnostics: diagnosticRequests }).toEqual(requestsBeforeLocale)
  expect(await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.tabs.get()[0]!
    return {
      document: JSON.stringify(tab.store.doc),
      revision: tab.store.revision,
      storage: localStorage.getItem('dinkster.settings'),
      title: tab.title,
    }
  })).toEqual(stateBeforeLocale)
  expect(await auditLayout(page, '.dinkster-settings-main')).toEqual([])
  await page.screenshot({ path: evidencePath('issue-457', 'full-pseudo-locale-wide.png'), fullPage: true })

  await page.getByRole('button', { name: pseudo['shell.workflowTabs.close']!.replace('{title}', pseudo['shell.panel.settings.title']!), exact: true }).click()
  await page.getByRole('tab', { name: appWorkflowTitle, exact: true }).click()
  await expect(page.getByTestId('app-view-arrange-toggle')).toContainText(pseudo['appView.arrange']!)
  await expect(page.getByTestId('app-view-empty')).toContainText(pseudo['appView.empty']!)
  await expect(page.getByTestId('library-toggle')).toHaveAccessibleName(pseudo['shell.panel.accessibleName']!
    .replace('{label}', pseudo['shell.panel.library.title']!)
    .replace('{name}', pseudo['shell.panel.library.ariaLabel']!))
  await expect(page.getByTestId('backends-sidebar-toggle')).toHaveAttribute('aria-label', pseudo['shell.panel.backends.title']!)
  await expect(page.getByTestId('left-panel-toggle')).toHaveAttribute('aria-label', pseudo['shell.toggle.leftPanel']!)

  await page.getByTestId('dinkster-menu-button').click()
  await expect(page.locator('[data-item-id="appMenu.file"]')).toContainText(pseudo['appMenu.file']!)
  await page.locator('[data-item-id="appMenu.file"]').hover()
  await expect(page.locator('[data-item-id="workflow.open"]')).toContainText(pseudo['command.workflow.open']!)
  await page.getByTestId('dinkster-menu-button').click()
  await page.getByTestId('views-switcher').click()
  await page.getByRole('menuitemradio', { name: pseudo['canvas.viewControls.active.graph']!, exact: true }).click()
  const canvas = page.getByTestId('graph-canvas')
  const box = (await canvas.boundingBox())!
  await canvas.dispatchEvent('dblclick', {
    bubbles: true,
    button: 0,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  })
  const palette = page.getByTestId('node-palette')
  await expect(palette).toBeVisible()
  await expect(page.getByTestId('palette-search')).toHaveAttribute('placeholder', pseudo['palette.search.addNodePlaceholder']!)
  await expect(palette.getByRole('tab', { name: pseudo['palette.kind.nodes']!, exact: true })).toBeVisible()
  await expect(palette.getByRole('group', { name: pseudo['palette.category.navigation']!, exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('palette-search')).toBeFocused()
  await expect.poll(() => palette.evaluate((root) => {
    const button = root.querySelector('[data-recovery]:not([data-message-measuring]) button')
    if (!button) return false
    const icon = button.querySelector('svg')!.getBoundingClientRect()
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(walker.currentNode)
      const firstLine = range.getClientRects()[0]!
      return icon.top >= firstLine.top && icon.bottom <= firstLine.bottom
    }
    return false
  })).toBe(true)
  const tabs = palette.getByRole('tablist')
  await expect(tabs).toHaveCSS('overflow-x', 'auto')
  expect(await tabs.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect.poll(() => palette.evaluate((root) => {
    const elements = [root, ...Array.from(root.querySelectorAll<HTMLElement>('button, input, select, textarea'))]
    return elements.filter((element) => {
      if (element.closest('[role="tablist"]') !== null) return false
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      return style.visibility !== 'hidden' && box.width > 0 && box.height > 0
        && (box.left < 0 || box.right > window.innerWidth || box.top < 0 || box.bottom > window.innerHeight)
    }).map((element) => element.outerHTML)
  })).toEqual([])
  const preview = page.getByTestId('search-preview')
  await expect(preview).toBeHidden()
  expect(await preview.evaluate((element) => {
    const active = document.activeElement
    return active !== null && element.contains(active)
  })).toBe(false)
  expect(await palette.evaluate((root) => [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))]
    .filter((element) => {
      if (element.matches('[role="tablist"]')) return false
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden') return false
      if (style.clipPath !== 'none' && element.clientWidth <= 1 && element.clientHeight <= 1) return false
      const before = element.scrollLeft
      element.scrollLeft = element.scrollWidth
      const moved = element.scrollLeft !== before
      element.scrollLeft = before
      return moved
    }).map((element) => element.className))).toEqual([])
  expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth)).toBe(true)
  for (const tab of await tabs.getByRole('tab').all()) {
    await tab.scrollIntoViewIfNeeded()
    expect(await tab.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const row = element.parentElement!.getBoundingClientRect()
      return Math.round(box.left) >= Math.round(row.left) && Math.round(box.right) <= Math.round(row.right)
    })).toBe(true)
  }
  const keyboardErrors: string[] = []
  page.on('pageerror', (error) => keyboardErrors.push(error.message))
  await page.getByTestId('palette-search').press('Tab')
  await expect(tabs.getByRole('tab').first()).toBeFocused()
  for (let index = 1; index < await tabs.getByRole('tab').count(); index += 1) {
    await page.keyboard.press('ArrowRight')
    await expect(tabs.getByRole('tab').nth(index)).toBeFocused()
    await expect(tabs.getByRole('tab').nth(index)).toBeInViewport()
  }
  await page.screenshot({ path: evidencePath('issue-457', 'full-pseudo-locale-keyboard.png'), fullPage: true })
  await page.keyboard.press('ArrowRight')
  await expect(tabs.getByRole('tab').first()).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(tabs.getByRole('tab').last()).toBeFocused()
  // A background workflow rename refreshes entries while the palette owns focus.
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const other = app.tabs.get().find(tab => tab.id !== app.activeTab()!.id)!
    await app.renameTab(other.id, 'Reference')
    return app.tabs.get().find(tab => tab.id === other.id)?.title
  })).toBe('Reference')
  await expect(tabs.getByRole('tab').last()).toBeFocused()
  await page.keyboard.press('Home')
  await expect(tabs.getByRole('tab').first()).toBeFocused()
  await page.keyboard.press('End')
  await expect(tabs.getByRole('tab').last()).toBeFocused()
  await page.getByTestId('palette-search').focus()
  await expect(page.getByTestId('palette-search')).toBeFocused()
  await page.screenshot({ path: evidencePath('issue-457', 'full-pseudo-locale-constrained.png'), fullPage: true })
  expect(keyboardErrors).toEqual([])
})
