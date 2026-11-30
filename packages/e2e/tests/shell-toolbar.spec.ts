import { expect, nativeTest, test } from './fixtures.js'
import components from '../../../branding/tokens/dinkster-components.json' with { type: 'json' }

test('the frozen line stays centred, inside the canvas and clear of its controls when the toolbar wraps', async ({ page }) => {
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  await page.routeWebSocket('/ws*', () => {})
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled()
  await page.getByTestId('library-toggle').click()
  await expect(page.getByTestId('dock-zone-right')).toBeVisible()
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as NonNullable<typeof window.__dinksterTest>['app'] & {
      store: { restoreCompleted(state: unknown): void }
      semanticHashOfTab(tab: unknown): string
    }
    const tab = app.activeTab()!
    const connection = app.backendForTab(tab).id
    const ref = { connection, prompt: 'shell-layout-completed' }
    app.store.restoreCompleted({
      ref,
      artifact: {
        snapshot: structuredClone(tab.store.doc), revision: 0,
        semanticHash: app.semanticHashOfTab(tab), scope: { kind: 'full' },
        connection, schemaHash: 'shell-layout-fixture', prompt: {},
        provenance: { toSource: {}, fromSource: {} }, diagnostics: [],
      },
      nodes: {}, outputs: {}, artifacts: [],
      jobRef: 'shell-layout-job', sourceDocument: tab.id, queuedAt: 1, endedAt: 2,
    })
    void app.openExecutionView(ref)
  })
  const frozen = page.getByTestId('frozen-banner')
  await expect(frozen).toBeVisible()
  for (const width of [1440, 1100, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(async () => {
      const line = (await frozen.boundingBox())!
      const controls = await Promise.all((await page.locator('.canvas-stage-toolbar button').all()).map(async (control) => (await control.boundingBox())!))
      return controls.every((box) => box.x + box.width <= line.x || box.x >= line.x + line.width ||
        box.y + box.height <= line.y || box.y >= line.y + line.height)
    }).toBe(true)
    const stage = (await page.locator('.canvas-stage').boundingBox())!
    const line = (await frozen.boundingBox())!
    expect(Math.abs(line.x + line.width / 2 - (stage.x + stage.width / 2))).toBeLessThanOrEqual(1)
    expect(line.x).toBeGreaterThanOrEqual(stage.x)
    expect(line.x + line.width).toBeLessThanOrEqual(stage.x + stage.width)
  }
})

test('narrow shell preserves canvas space and keeps search clear of layout controls', async ({ page }) => {
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  await page.routeWebSocket('/ws*', () => {})
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled()
  await page.getByTestId('library-toggle').click()
  const dock = page.getByTestId('dock-panel')
  const rail = page.getByTestId('dock-zone-right')
  const canvas = page.locator('.canvas-pane')
  await expect(dock).toBeVisible()
  await expect(rail).toBeVisible()
  const searchTrigger = page.getByTestId('topbar-search')
  const shortcut = searchTrigger.locator('kbd')
  await expect(shortcut).toBeVisible()
  const expandedSearch = (await searchTrigger.boundingBox())!
  const expandedControls = (await page.locator('.dinkster-window-toolbar-actions').boundingBox())!
  const expandedShortcut = (await shortcut.boundingBox())!
  expect(expandedSearch.x + expandedSearch.width).toBeLessThanOrEqual(expandedControls.x)
  expect(expandedShortcut.x + expandedShortcut.width).toBeLessThanOrEqual(expandedSearch.x + expandedSearch.width)
  await page.setViewportSize({ width: 900, height: 700 })
  await expect(rail).toBeHidden()
  await expect(dock).toBeVisible()
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThanOrEqual(320)
  const search = (await page.getByTestId('topbar-search').boundingBox())!
  const controls = (await page.locator('.dinkster-window-toolbar-actions').boundingBox())!
  expect(search.x + search.width).toBeLessThanOrEqual(controls.x)
  await expect(shortcut).toBeHidden()
  await expect(searchTrigger).toHaveAccessibleName('Search Dinkster')
  await expect(searchTrigger.locator('svg')).toBeVisible()

  await page.getByTestId('rail-toggle').click()
  await expect(rail).toBeVisible()
  await expect(dock).toBeHidden()
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThanOrEqual(320)
  await page.getByTestId('library-toggle').click()
  await expect(dock).toBeVisible()
  await expect(rail).toBeHidden()

  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.settings.set('shell.layout.left.width', 640)
    app.settings.set('shell.layout.right.width', 560)
  })
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(320)
  await page.getByTestId('rail-toggle').click()
  await expect(rail).toBeVisible()
  await expect(dock).toBeHidden()
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(320)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(async () => (await page.locator('.rail').boundingBox())!.width).toBe(560)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.settings.set('shell.layout.left.width', 380)
    app.settings.set('shell.layout.right.width', 300)
  })
  await page.getByTestId('library-toggle').click()
  await expect(dock).toBeVisible()
  await expect(rail).toBeVisible()
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThanOrEqual(320)
  await page.setViewportSize({ width: 1072, height: 700 })
  await expect(rail).toBeVisible()
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(320)
  await page.setViewportSize({ width: 1071, height: 700 })
  await expect(rail).toBeHidden()
  await expect(dock).toBeVisible()
  // One pixel below the full row: the bar pads 12px each side.
  const narrowWidth = components.layout.toolbarFullRowWidth + 23
  await page.setViewportSize({ width: narrowWidth, height: 800 })
  for (const id of ['left-panel-toggle', 'bottom-panel-toggle', 'rail-toggle']) await expect(page.getByTestId(id)).toHaveCount(0)
  await page.getByRole('button', { name: 'Customize layout' }).click()
  const layout = page.getByRole('menu', { name: 'Customize layout' })
  // Right panel carries the right panel's attention count when the engine reports problems.
  await expect(layout.getByRole('menuitemcheckbox')).toHaveText(['Left panel', 'Bottom panel', /^Right panel\d*$/, 'Left bar', 'Status bar'])
  await layout.getByRole('menuitemcheckbox', { name: 'Right panel' }).click()
  await expect(rail).toBeVisible()
  await expect(dock).toBeVisible()
  await expect(page.getByTestId('tab-bar')).toBeVisible()
  await expect(page.getByTestId('status-bar')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(narrowWidth)
})

test('toolbar activity counts all workflows and excludes terminal history', async ({ page }) => {
  const reconciled = new Set<string>()
  let completed = false
  let waiting = true
  await page.routeWebSocket('**/api/events?*', () => {})
  // Synthetic store entries need matching server records when schema refresh reconciles them.
  await page.route('/api/jobs/*/toolbar-*', (route) => {
    const jobId = new URL(route.request().url()).pathname.split('/').at(-1)!
    reconciled.add(jobId)
    return route.fulfill({ json: {
      jobId, state: jobId === 'toolbar-waiting' ? waiting ? 'queued' : 'cancelled' : completed ? 'completed' : 'running',
      nodeStates: {}, outputs: {}, artifacts: [],
    } })
  })
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled()
  const activity = page.locator('.dinkster-window-toolbar-actions .dinkster-run-activity')
  await expect(activity).toHaveCount(0)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    for (const [index, prompt] of ['toolbar-running-current', 'toolbar-running-other', 'toolbar-waiting'].entries()) {
      const artifact = {
        snapshot: structuredClone(tab.store.doc), revision: 0,
        semanticHash: 'toolbar-activity', scope: { kind: 'full' },
        connection: app.backendForTab(tab).id, schemaHash: 'toolbar-activity', prompt: {},
        provenance: { toSource: {}, fromSource: {} }, diagnostics: [],
      }
      if (index > 0) artifact.snapshot.lineage = 'toolbar-other-workflow'
      const ref = { connection: artifact.connection, prompt }
      app.store.register(ref, artifact, index + 1)
      if (index < 2) app.store.apply({ kind: 'started', execution: ref, timestamp: index + 10 })
    }
  })
  await expect(activity).toHaveAccessibleName('2 running, 1 queued')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.connection.status.get())).toBe('connected')
  await page.evaluate(() => {
    const backend = window.__dinksterTest!.app.backends.get()[0]!
    backend.registry.set({ ...backend.registry.get()! } as unknown as Parameters<typeof backend.registry.set>[0])
  })
  await expect.poll(() => reconciled.size).toBe(3)
  await expect(activity).toHaveAccessibleName('2 running, 1 queued')
  await expect(activity.locator('.dinkster-run-activity-running')).toHaveText('2')
  await expect(activity.locator('.dinkster-run-activity-waiting')).toHaveText('1')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    // The panel switches leave or return once the toolbar observes its new width.
    await expect(page.getByTestId('rail-toggle')).toHaveCount(width === 390 ? 0 : 1)
    for (const control of await page.locator('.dinkster-window-toolbar-host button:visible, .dinkster-window-toolbar-host .dinkster-run-activity').all()) {
      const bounds = (await control.boundingBox())!
      expect(bounds.x).toBeGreaterThanOrEqual(12)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 12)
    }
    await page.locator('.dinkster-window-toolbar-host').screenshot({ path: `test-results/captures/app-toolbar-activity-${width}.png` })
  }
  completed = true
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    for (const execution of app.store.executions.get().values()) {
      if (execution.ref.prompt.startsWith('toolbar-running-')) {
        app.store.apply({ kind: 'completed', execution: execution.ref, timestamp: 20 })
      }
    }
  })
  await expect(activity).toHaveAccessibleName('0 running, 1 queued')
  waiting = false
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const execution = [...app.store.executions.get().values()].find((entry) => entry.ref.prompt === 'toolbar-waiting')!
    app.store.apply({ kind: 'cancelled', execution: execution.ref, timestamp: 21 })
  })
  await expect(activity).toHaveCount(0)
})

nativeTest('editor bar holds the project menu and the left bar holds the account', async ({ page }) => {
  const project = (id: string, name: string) => ({ id, name, created: '2026-01-01T00:00:00Z', revision: 1, deleted: false })
  const opened: string[] = []
  await page.exposeFunction('recordOpen', (url: string) => { opened.push(url) })
  await page.addInitScript(() => {
    window.open = ((url: string) => {
      void (window as unknown as { recordOpen(value: string): void }).recordOpen(String(url))
      return null
    }) as typeof window.open
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/projects/default', (route) => route.fulfill({ json: { project: project('default', 'Film grain tests') } }))
  await page.route(/\/api\/projects\?/, (route) => route.fulfill({ json: {
    items: [project('default', 'Film grain tests'), project('p-teapot', 'Teapot product shots'), project('p-valley', 'Valley matte paintings')],
    cursor: null,
  } }))
  await page.route('/api/account', (route) => route.fulfill({ json: {
    available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: true,
    profile: { displayName: 'Alex Rivers', email: 'alex@example.test' }, signIn: { state: 'idle' },
  } }))
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled()
  const bar = page.locator('.dinkster-window-toolbar-host')
  const brand = bar.locator('.dinkster-window-toolbar-brand')
  const trigger = brand.getByRole('button', { name: 'Film grain tests', exact: true })
  await expect(trigger).toBeVisible()
  await expect(bar.getByRole('button', { name: /^Account menu/ })).toHaveCount(0)

  // The account is the left bar's last control before Settings.
  const rail = page.getByRole('navigation', { name: 'Primary navigation' })
  const account = rail.getByRole('button', { name: 'Account menu: Alex Rivers', exact: true })
  const accountBox = (await account.boundingBox())!
  const settingsBox = (await page.getByTestId('settings-button').boundingBox())!
  expect(accountBox.y + accountBox.height).toBeLessThanOrEqual(settingsBox.y)
  // The logo is centred over the left bar; the project starts where the panels start.
  const railBox = (await rail.boundingBox())!
  const logoBox = (await page.getByTestId('dinkster-menu-button').boundingBox())!
  expect(logoBox.x + logoBox.width / 2).toBeCloseTo(railBox.x + railBox.width / 2, 0)
  expect((await trigger.boundingBox())!.x).toBeCloseTo(railBox.x + railBox.width, 0)
  // Desktop marks the bar as macOS: the logo moves to the top of the left bar.
  await bar.evaluate((node) => { (node as HTMLElement).dataset['platform'] = 'darwin' })
  await expect(rail.getByTestId('dinkster-menu-button')).toBeVisible()
  await expect(brand.getByTestId('dinkster-menu-button')).toHaveCount(0)

  await trigger.click()
  const menu = page.getByRole('menu', { name: 'Projects', exact: true })
  await menu.getByRole('menuitem', { name: 'Teapot product shots', exact: true }).hover()
  await menu.getByRole('menuitem', { name: 'Open in a new window: Teapot product shots' }).click()
  await expect.poll(() => opened.at(-1)).toContain('dinksterProject=p-teapot')
  await trigger.click()
  await menu.getByRole('menuitem', { name: 'New project', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'New project name' })).toBeFocused()
  await page.keyboard.press('Escape')

  // With the left bar hidden, the Dinkster menu carries the account.
  await page.getByRole('button', { name: 'Customize layout' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Left bar' }).click()
  await expect(rail).toBeHidden()
  // With the left bar hidden, the macOS logo returns to the bar after the window buttons.
  await expect(brand.getByTestId('dinkster-menu-button')).toBeVisible()
  await page.getByTestId('dinkster-menu-button').click()
  // One account row heads the menu and opens the left bar button's account menu.
  // The window, not the shared 400 px menu cap, bounds this menu, so Settings needs no scroll.
  const appMenu = page.getByTestId('context-menu')
  await expect(appMenu.locator('[data-item-id="settings.open"]')).toBeVisible()
  expect(await appMenu.evaluate((node) => node.scrollHeight <= node.clientHeight)).toBe(true)
  const accountRow = appMenu.locator('[data-item-id="account"]')
  await expect(accountRow).toHaveText(/Alex Rivers/)
  await accountRow.click()
  const submenu = page.getByTestId('context-submenu')
  await expect(submenu.locator('[data-item-id="account.identity"]')).toContainText('Alex Rivers')
  await expect(submenu.locator('[data-item-id="account.signOut"]')).toBeVisible()
})

nativeTest('a machine sign-in shows its code only on request and ends when the dialog closes', async ({ page, context }, testInfo) => {
  const signedOut = { available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: false, profile: null }
  let signIn: Record<string, unknown> = { state: 'idle' }
  const opened: string[] = []
  const calls: string[] = []
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.exposeFunction('recordOpen', (url: string) => { opened.push(url) })
  await page.addInitScript(() => {
    localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'dinkster.theme': 'dark' } }))
    window.open = ((url: string) => {
      void (window as unknown as { recordOpen(value: string): void }).recordOpen(String(url))
      return null
    }) as typeof window.open
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/account', (route) => route.fulfill({ json: { ...signedOut, signIn } }))
  await page.route('/api/account/sign-in', (route) => {
    calls.push(route.request().method())
    if (route.request().method() === 'DELETE') {
      signIn = { state: 'idle' }
      return route.fulfill({ json: { ...signedOut, signIn } })
    }
    signIn = { state: 'pending', machineSignIn: true, computerName: 'studio-pc' }
    return route.fulfill({ status: 202, json: { ...signedOut, signIn, authorizationUrl: 'http://127.0.0.1:43123/start' } })
  })
  let releaseCode!: () => void
  const codeReleased = new Promise<void>((resolve) => { releaseCode = resolve })
  await page.route('/api/account/sign-in/code', async (route) => {
    calls.push('CODE')
    if (calls.filter((call) => call === 'CODE').length === 1)
      return route.fulfill({ status: 503, json: { error: 'Identity service answered 502' } })
    await codeReleased
    return route.fulfill({ json: { code: 'KQ7M-2XPD' } })
  })
  await page.goto('/')
  const rail = page.getByRole('navigation', { name: 'Primary navigation' })
  await expect(rail.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await page.evaluate(() => navigator.clipboard.writeText('unchanged'))
  const dialog = page.getByRole('dialog', { name: 'Sign in', exact: true })
  const start = async () => {
    await rail.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(dialog).toContainText('Finish signing in on the Dinkster page that opened in your browser.')
  }

  await start()
  await expect(dialog).toContainText('Signing in trusts this computer, studio-pc, with the secrets in your account.')
  await expect(dialog.getByRole('button', { name: 'The page asks for a code', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Open the page again', exact: true })).toBeVisible()
  await page.waitForTimeout(2500)
  expect(calls).toEqual(['POST'])
  expect(opened).toEqual(['http://127.0.0.1:43123/start'])
  await page.screenshot({ path: testInfo.outputPath('machine-sign-in-waiting.png'), animations: 'disabled' })

  const askForCode = dialog.getByRole('button', { name: 'The page asks for a code', exact: true })
  const codeFailure = dialog.locator('.dinkster-panel').first().locator('.dinkster-field-error')
  await askForCode.click()
  await expect(codeFailure).toHaveText('Could not get the code.')
  await expect(codeFailure.locator('svg')).toHaveCount(1)
  await expect(dialog).not.toContainText('Identity service')
  await expect(dialog.locator('.dinkster-panel')).toHaveCount(2)
  await page.screenshot({ path: testInfo.outputPath('machine-sign-in-code-failed.png'), animations: 'disabled' })
  await askForCode.click()
  await expect(codeFailure).toHaveCount(0)
  await expect.poll(() => calls).toEqual(['POST', 'CODE', 'CODE'])
  releaseCode()
  await expect(dialog.locator('output')).toHaveText('KQ7M-2XPD')
  await expect(dialog).toContainText('Type this code on the Dinkster page that opened in your browser.')
  await expect(askForCode).toHaveCount(0)
  expect(calls).toEqual(['POST', 'CODE', 'CODE'])
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('unchanged')
  await page.screenshot({ path: testInfo.outputPath('machine-sign-in-code.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('KQ7M-2XPD')
  await dialog.getByRole('button', { name: 'Open the page again', exact: true }).click()
  await expect.poll(() => opened).toEqual(['http://127.0.0.1:43123/start', 'http://127.0.0.1:43123/start'])

  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => calls).toEqual(['POST', 'CODE', 'CODE', 'DELETE'])
  await start()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => calls).toEqual(['POST', 'CODE', 'CODE', 'DELETE', 'POST', 'DELETE'])

  for (const [error, text, picture] of [
    ['account-sign-in-expired', 'Sign-in was not finished in time.', 'machine-sign-in-expired.png'],
    ['account-sign-in-denied', 'Sign-in was not allowed in the browser.', 'machine-sign-in-denied.png'],
  ] as const) {
    await start()
    signIn = { state: 'failed', error }
    await expect(dialog).toContainText(text)
    await expect(dialog.locator('footer').getByRole('button')).toHaveText(['Cancel', 'Sign in again'])
    await page.screenshot({ path: testInfo.outputPath(picture), animations: 'disabled' })
    await dialog.getByRole('button', { name: 'Sign in again', exact: true }).click()
    await expect(dialog).toContainText('Finish signing in on the Dinkster page that opened in your browser.')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
})
