import { expect, nativeTest as test, mockProjectPacks, setShellRegion, waitForWorkspaceReady, type Page } from './fixtures.js'
import { auditLayout } from './ui-audit.js'
import { evidencePath } from './evidence-output.js'

const BACKENDS_SURFACE = '.product-tabpanel:has(> [data-testid="backends-panel"])'

test.use({ hasTouch: true, deviceScaleFactor: 2 })

test('saving an access token retries unloaded nodes without another action', async ({ page }) => {
  await installRoutes(page)
  await mockProjectPacks(page)
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.addInitScript(() => {
    localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'dinkster.theme': 'dark' } }))
    localStorage.setItem('dinkster.connectionProfiles', JSON.stringify({ v: 1, profiles: [
      { id: 'cp-token', name: 'Studio', url: 'http://studio.test:9000', createdAt: 1 },
    ] }))
  })
  let accepted = false
  let nodeReads = 0
  await page.exposeFunction('saveStudioToken', async (token: string) => { accepted = token === 'correct-token' })
  await page.route('http://studio.test:9000/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/nodes') nodeReads++
    if (!accepted) return route.fulfill({ status: 401, json: { error: 'unauthorized' } })
    if (path === '/api/nodes') return route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'token-regression', schemaWire: 2 }, nodes: {},
    } })
    if (path === '/supervisor/status') return route.fulfill({ status: 404, json: {} })
    return route.fulfill({ json: {} })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const desktopWindow = window as Window & { dinksterDesktop?: unknown }
    desktopWindow.dinksterDesktop = {
      locale: async () => 'en', info: async () => ({}),
      connectionCredentials: async () => ({ custody: true, profiles: ['cp-token'] }),
      setConnectionCredential: async (_id: string, _url: string | undefined, secret: string | null) => {
        await (window as unknown as { saveStudioToken(token: string | null): Promise<void> }).saveStudioToken(secret)
      },
    }
  })
  await page.getByTestId('backends-sidebar-toggle').click()
  await setShellRegion(page, 'right', false)
  const studio = page.getByTestId('backend-row').filter({ hasText: 'Studio' })
  await studio.locator('button[aria-controls]').click()
  await studio.getByTestId('profile-connect').click()
  await expect(studio.getByRole('alert')).toContainText('refused access')
  const edit = async (token: string) => {
    await studio.getByRole('button', { name: 'Actions for Studio' }).click()
    await page.getByRole('menuitem', { name: 'Change access token' }).click()
    await studio.getByTestId('profile-token-editor-input').fill(token)
    await studio.getByTestId('profile-token-save').click()
    await expect(studio.getByTestId('profile-token-editor-input')).toHaveCount(0)
  }
  let readsBeforeSave = nodeReads
  await edit('still-wrong')
  await expect.poll(() => nodeReads).toBeGreaterThan(readsBeforeSave)
  await expect(studio.getByRole('alert')).toContainText('refused access')
  await edit('correct-token')
  await expect(studio.locator('button[aria-controls]')).toContainText('0 node types')
  await expect(studio.getByRole('alert')).toHaveCount(0)
  readsBeforeSave = nodeReads
  await edit('replacement-token')
  await expect(studio.locator('button[aria-controls]')).toContainText('0 node types')
  expect(nodeReads).toBe(readsBeforeSave)
})

test('saved retries reuse a backend synchronized from another window without claiming it connected', async ({ page, context }) => {
  const other = await context.newPage()
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  let heldProbes = 0
  let released = false
  let allowConnection = false
  const url = 'http://studio.test:9000'
  const nodes = { schemaVersion: 1, epoch: 1, dinkster: { version: 'retry-fixture', schemaWire: 2 }, nodes: {} }
  for (const window of [page, other]) {
    await installRoutes(window)
    await mockProjectPacks(window)
    await window.routeWebSocket('**/api/events?*', (socket) => {
      if (!allowConnection) socket.close({ code: 1011, reason: 'Engine not ready' })
    })
    await window.route(`${url}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname
      if (window === page && !released && (path === '/api/nodes' || path === '/supervisor/status')) {
        heldProbes++
        await pending
      }
      if (path === '/api/nodes') return route.fulfill({ json: nodes })
      if (path === '/api/history') return route.fulfill({ json: { records: [] } })
      if (path === '/api/sessions') return route.fulfill({ json: { sessions: [] } })
      return route.fulfill({ status: 404, json: {} })
    })
  }
  await page.addInitScript(() => {
    localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'dinkster.theme': 'dark' } }))
    localStorage.setItem('dinkster.connectionProfiles', JSON.stringify({ v: 1, profiles: [
      { id: 'cp-studio', name: 'Studio', url: 'http://studio.test:9000/', createdAt: 1 },
    ] }))
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await other.goto('/')
  await waitForWorkspaceReady(other)
  for (const window of [page, other]) {
    if (!await window.getByTestId('backends-panel').isVisible()) await window.getByTestId('backends-sidebar-toggle').click()
    await window.getByTestId('backend-row').filter({ hasText: 'Studio' }).locator('button[aria-controls]').click()
  }
  const studio = page.getByTestId('backend-row').filter({ hasText: 'Studio' })
  await studio.getByTestId('profile-connect').click()
  await expect.poll(() => heldProbes).toBe(2)
  await other.getByTestId('backend-row').filter({ hasText: 'Studio' }).getByTestId('profile-connect').click()
  await expect.poll(() => page.evaluate((url) => window.__dinksterTest!.app.backends.get().filter((backend) => backend.baseUrl === url).length, url)).toBe(1)
  released = true
  release()
  await expect(studio.getByTestId('profile-connect')).toBeEnabled()
  await expect(studio).toHaveAttribute('data-status', 'reconnecting')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await studio.scrollIntoViewIfNeeded()
    await page.screenshot({ path: evidencePath('issue-1753', `synchronized-retry-${width}.png`), animations: 'disabled' })
  }
  await expect(studio.getByRole('alert')).toHaveCount(0)
  await expect(studio).not.toContainText('already in the list')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((problem) => problem.code === 'backend.duplicate').length)).toBe(0)
  allowConnection = true
  await expect(studio).toHaveAttribute('data-status', 'connected')
  await expect(studio).toContainText('0 node types')
  await expect(page.getByTestId('backend-row').filter({ hasText: 'Studio' })).toHaveCount(1)
  await page.screenshot({ path: evidencePath('issue-1753', 'connected-390.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 1440, height: 900 })
  const panel = page.getByTestId('backends-panel')
  await panel.getByRole('button', { name: 'Add machine', exact: true }).click()
  await panel.getByTestId('backend-url-input').fill(`${url}/`)
  await panel.getByTestId('backend-add').click()
  await expect(panel.locator('#backend-add-error')).toHaveText('This is the same machine as Studio.')
  await page.screenshot({ path: evidencePath('issue-1753', 'genuine-add-duplicate-1440.png'), animations: 'disabled' })
})

test('retry feedback replaces the warning and failed attempts stay out of Problems', async ({ page }) => {
  await installRoutes(page)
  await mockProjectPacks(page)
  await page.route('**/api/history**', (route) => route.fulfill({ json: { records: [] } }))
  await page.route('**/api/sessions**', (route) => route.fulfill({ json: { sessions: [] } }))
  await page.addInitScript(() => {
    localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'dinkster.theme': 'dark' } }))
    localStorage.setItem('dinkster.connectionProfiles', JSON.stringify({ v: 1, profiles: [
      { id: 'cp-studio', name: 'Studio', url: 'http://studio.test:9000', createdAt: 1 },
    ] }))
  })
  let answer: 'unanswered' | 'server' | 'engine' = 'unanswered'
  await page.route(/^http:\/\/(studio|added|corrected|garage)\.test:9000\//, async (route) => {
    if (answer === 'unanswered' || new URL(route.request().url()).hostname === 'garage.test') return route.abort('connectionrefused')
    if (answer === 'server') return route.fulfill({ status: 500, json: {} })
    if (new URL(route.request().url()).pathname === '/api/nodes') {
      return route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'retry-fixture', schemaWire: 2 }, nodes: {} } })
    }
    if (new URL(route.request().url()).pathname === '/api/projects/default') return route.fulfill({ json: { project: {
      id: 'default', name: 'Default', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    } } })
    if (new URL(route.request().url()).pathname === '/api/projects/default/needs') return route.fulfill({ json: { packs: [], installed: [], extra: [], unknown: [] } })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    const add = app.addBackendByUrl.bind(app)
    app.addBackendByUrl = (url: string, options: Record<string, unknown> | undefined) => add(url, { ...options, start: false })
    app.problems.report(Symbol('unrelated'), [{ severity: 'error', origin: 'runtime', code: 'unrelated.failure', message: 'An unrelated problem remains.' }])
  })
  await page.getByTestId('backends-sidebar-toggle').click()
  await setShellRegion(page, 'right', false)
  const panel = page.getByTestId('backends-panel')
  await panel.getByTestId('backend-row').filter({ hasText: 'Local' }).locator('button[aria-controls]').click()
  const studio = panel.getByTestId('backend-row').filter({ hasText: 'Studio' })
  const capture = async (state: string) => {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await (await panel.locator('#backend-add-error').count() ? panel.locator('#backend-add-error') : studio.locator('.backend-row-actions')).scrollIntoViewIfNeeded()
      await page.screenshot({ path: evidencePath('issue-1745', `${state}-${width}.png`), animations: 'disabled' })
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await studio.locator('button[aria-controls]').click()
  await expect(studio.getByRole('status')).toContainText('Engine not connected')
  await capture('before-attempt')
  await studio.getByTestId('profile-connect').click()
  await expect(studio.getByRole('alert')).toHaveCount(1)
  await expect(studio.getByRole('alert')).toContainText('Nothing answered at Studio.')
  await expect(studio).not.toContainText('Engine not connected')
  await expect(studio.getByRole('button', { name: 'Dismiss error' })).toHaveCount(0)
  await capture('unanswered')
  answer = 'server'
  await studio.getByTestId('profile-connect').click()
  await expect(studio.getByRole('alert')).toContainText('The server at Studio reported an error.')
  await expect(studio.getByRole('alert').getByTestId('profile-connect')).toBeVisible()
  await capture('server')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((entry) => entry.code.startsWith('backend.')).map((entry) => entry.code))).toEqual([])
  await setShellRegion(page, 'right', false)
  await page.evaluate(() => {
    window.__dinksterTest!.app.addBackend('http://studio.test:9000', 'Studio', false, 'dinkster', false)
  })
  await panel.getByRole('button', { name: 'Add machine', exact: true }).click()
  await panel.getByTestId('backend-url-input').fill('http://studio.test:9000')
  await panel.getByTestId('backend-add').click()
  await expect(panel.locator('#backend-add-error')).toHaveText('This is the same machine as Studio.')
  await capture('duplicate-add')
  answer = 'server'
  await panel.getByTestId('backend-url-input').fill('http://added.test:9000')
  await panel.getByTestId('backend-add').click()
  await expect(panel.locator('#backend-add-error')).toContainText('The server at this address reported an error.')
  await capture('before-cancel')
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((entry) => entry.code.startsWith('backend.')).map((entry) => entry.code))).toEqual([])
  await capture('after-cancel')
  await panel.getByRole('button', { name: 'Add machine', exact: true }).click()
  await panel.getByTestId('backend-url-input').fill('http://added.test:9000')
  await panel.getByTestId('backend-add').click()
  await expect(panel.locator('#backend-add-error')).toBeVisible()
  answer = 'engine'
  await panel.getByTestId('backend-url-input').fill('http://corrected.test:9000')
  await panel.getByTestId('backend-add').click()
  await expect(panel.getByTestId('backend-url-input')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((entry) => entry.code.startsWith('backend.')).map((entry) => entry.code))).toEqual([])
  await capture('after-corrected-add')
  await page.route('**/api/history*', (route) => route.fulfill({ json: { records: [] } }))
  await page.route('**/api/sessions*', (route) => route.fulfill({ json: { sessions: [] } }))
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find((entry) => entry.label === 'Studio')!
    ;(backend.connection.status as any).set('connected')
  })
  await expect(studio.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((entry) => entry.code.startsWith('backend.')).length)).toBe(0)
  await expect(page.getByTestId('status-problems')).toContainText('1')
  await page.evaluate(async () => {
    const path = '/src/connection-profiles.ts'
    const { createConnectionProfile } = await import(/* @vite-ignore */ path)
    createConnectionProfile('Garage', 'http://garage.test:9000')
    window.dispatchEvent(new Event('connection-profiles-changed'))
  })
  const garage = panel.getByTestId('backend-row').filter({ hasText: 'Garage' })
  await garage.locator('button[aria-controls]').click()
  await garage.getByTestId('profile-connect').click()
  await expect(garage.getByRole('alert')).toContainText('Nothing answered at Garage.')
  await expect(page.getByTestId('status-problems')).toContainText('1')
  await garage.getByRole('button', { name: 'Actions for Garage' }).click()
  await page.getByRole('menuitem', { name: 'Remove machine', exact: true }).click()
  await garage.getByRole('button', { name: 'Remove machine', exact: true }).click()
  await expect(garage).toHaveCount(0)
  await expect(page.getByTestId('status-problems')).toContainText('1')
})

const runtimeSettings = {
  categories: {
    granted: ['memory-budgets', 'dtype-policy', 'jobs', 'logging'],
    available: ['memory-budgets', 'dtype-policy', 'worker-comfy-args', 'jobs', 'logging', 'future-category'],
  },
  settings: {
    'memory-budgets': { value: { 'cuda:0': '12G', ram: '40G' }, source: 'environment', mutability: 'on-worker-restart', writable: true, persistence: { available: true, persisted: true } },
    'dtype-policy': { value: { diffusion: 'auto', textEncoder: 'float16', vae: 'float32' }, source: 'runtime', mutability: 'on-worker-restart', writable: true, persistence: { available: true, persisted: true } },
    'worker-comfy-args': { value: ['--preview-method', 'latent2rgb'], source: 'command-line', mutability: 'on-worker-restart', writable: false, persistence: { available: false, persisted: false } },
    jobs: { value: { maxRunningJobs: 2 }, source: 'default', mutability: 'live', writable: true, persistence: { available: true, persisted: true } },
    logging: { value: { level: 'info', overrides: { 'dinkster.engine.composition.with.a.very.long.logger.name': 'debug' } }, source: 'config', mutability: 'live', writable: false, persistence: { available: true, persisted: true } },
    'future-category': { value: { provider: 'server-owned', nested: { text: 'A long additive value remains visible without requiring a frontend-specific editor.' } }, source: 'server', mutability: 'live', writable: true, persistence: { available: true, persisted: true } },
  },
}

async function installRoutes(page: Page): Promise<void> {
  await page.route('**/api/**', (route) => route.fulfill({ json: {} }))
  await page.route('/supervisor/status', (route) => route.fulfill({ json: {
    protocol: 1,
    state: 'ready',
    detail: 'Engine healthy',
    progress: { done: 3, total: 8, phase: 'Composing custom node packs' },
  } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 4,
    dinkster: { version: 'issue-37-proof', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route(/\/api\/settings(?:\/[^?]+)?(?:\?.*)?$/, async (route) => {
    if (route.request().method() === 'PUT') {
      const category = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!)
      const value = route.request().postDataJSON() as unknown
      return route.fulfill({ json: { ...runtimeSettings.settings[category as keyof typeof runtimeSettings.settings], value, source: 'runtime' } })
    }
    return route.fulfill({ json: runtimeSettings })
  })
}

async function openFixture(page: Page): Promise<void> {
  await installRoutes(page)
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    const local = app.backends.get()[0]!
    ;(local.connection.status as any).set('connected')
    local.schemaState.set({ status: 'ready' })
    local.supervisor.set({ protocol: 1, state: 'ready', detail: 'Engine healthy', progress: { done: 3, total: 8, phase: 'Composing custom node packs' } })

    const reconnecting = app.addBackend('http://render-farm.example.test:9000/a/very/long/backend/path', 'Render farm with a long descriptive backend name', false, 'dinkster')!
    ;(reconnecting.connection.status as any).set('reconnecting')
    reconnecting.schemaState.set({ status: 'error', message: 'Schema wire 99 is not supported by this frontend build.' })
    reconnecting.supervisor.set({ protocol: 1, state: 'failed', detail: 'Worker exited while loading a custom pack.', engine: { exitCode: 2 } })

    const stopped = app.addBackend('/maintenance', 'Maintenance backend', false, 'dinkster')!
    ;(stopped.connection.status as any).set('disconnected')
    stopped.schemaState.set({ status: 'idle' })
    stopped.supervisor.set({ protocol: 1, state: 'stopped', detail: 'Stopped by operator.' })
  })
  await page.getByTestId('backends-sidebar-toggle').click()
  await expect(page.getByTestId('backends-panel')).toBeVisible()
}

test('backend and runtime management remains truthful and usable across wide, narrow, and zoomed layouts', async ({ page }) => {
  await openFixture(page)
  const panel = page.getByTestId('backends-panel')
  const surface = page.locator(BACKENDS_SURFACE)
  await expect(page.getByTestId('backend-row')).toHaveCount(3)
  await expect(panel.getByTestId('backend-url-input')).toBeHidden()
  await page.evaluate(async () => {
    const path = '/src/connection-profiles.ts'
    const { createConnectionProfile } = await import(/* @vite-ignore */ path)
    if (!createConnectionProfile('Saved studio', 'https://render-studio.example.test:8443/team/production')) throw new Error('Profile was not saved')
    window.dispatchEvent(new Event('connection-profiles-changed'))
  })
  const saved = panel.getByTestId('backend-row').filter({ hasText: 'Saved studio' })
  await saved.locator('button[aria-controls]').click()
  await expect(saved.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  const farm = page.getByTestId('backend-row').filter({ hasText: 'Render farm with a long descriptive backend name' })
  const maintenance = page.getByTestId('backend-row').filter({ hasText: 'Maintenance backend' })
  await expect(farm.locator('button[aria-controls]')).toContainText('Engine failed')
  await expect(maintenance.locator('button[aria-controls]')).toContainText('No engine is running')
  await farm.locator('button[aria-controls]').click()
  await expect(farm.locator('button[aria-controls]')).toHaveAttribute('aria-expanded', 'true')
  await page.evaluate(() => {
    const local = (window.__dinksterTest!.app as any).backends.get()[0]!
    local.supervisor.set({ ...local.supervisor.get()!, detail: 'Backend health refreshed' })
  })
  await expect(farm.locator('button[aria-controls]')).toHaveAttribute('aria-expanded', 'true')
  await expect(saved.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  await expect(farm.getByRole('status')).toContainText('Engine not connected')
  await expect(farm.getByRole('button', { name: 'Restart engine', exact: true })).toBeVisible()
  await expect(page.locator('.dinkster-facts code').filter({ hasText: '/a/very/long/backend/path' })).toBeVisible()
  await expect(panel.getByTestId('model-settings')).toHaveCount(0)
  await expect(panel.getByTestId('output-mount-settings')).toHaveCount(0)
  expect(await auditLayout(page, BACKENDS_SURFACE)).toEqual([])
  await saved.scrollIntoViewIfNeeded()
  await page.screenshot({ path: evidencePath('issue-37', 'after-backends-wide.png'), fullPage: true })

  const local = page.getByTestId('backend-row').filter({ hasText: 'Local' })
  await local.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('region', { name: 'Settings', exact: true }).getByRole('region', { name: 'Local runtime settings', exact: true })
  await expect(settings.getByText('Diffusion model precision', { exact: true })).toBeVisible()
  await expect(settings.locator('[data-setting-id="worker-comfy-args"] output')).toHaveText('2 items')
  await expect(settings.locator('[data-setting-id="logging.level"] output')).toHaveText('Info')
  await expect(settings.locator('[data-setting-id="memory-budgets"]')).toHaveCount(0)
  const jobs = settings.locator('[data-setting-id="jobs"]')
  const jobsInput = jobs.getByRole('spinbutton', { name: 'Maximum running jobs' })
  await page.route('/api/settings/jobs', (route) => route.request().postDataJSON().maxRunningJobs === 4
    ? route.fulfill({ status: 400, json: { error: 'invalid-settings', category: 'jobs', message: 'Only three jobs are allowed' } })
    : route.fulfill({ json: { ...runtimeSettings.settings.jobs, value: route.request().postDataJSON(), source: 'runtime' } }))
  await jobsInput.fill('4')
  await jobsInput.press('Enter')
  await expect(jobsInput).toHaveValue('2')
  await expect(jobs.getByRole('alert')).toHaveText('Settings could not be saved.')
  await settings.screenshot({ path: evidencePath('issue-1345', 'engine-refused-wide.png') })
  await jobsInput.fill('3')
  await jobsInput.press('Enter')
  await expect(jobsInput).toHaveValue('3')
  await expect(jobs.getByRole('alert')).toHaveCount(0)
  await expect(settings.getByRole('button', { name: /^(Apply|Reset)$/ })).toHaveCount(0)
  await expect(settings.locator('[data-setting-id="future-category"]')).toHaveCount(0)
  expect(await auditLayout(page, '.dinkster-settings')).toEqual([])
  await settings.screenshot({ path: evidencePath('issue-1345', 'engine-wide.png') })
  await page.getByRole('button', { name: 'Close Settings', exact: true }).click()

  await page.setViewportSize({ width: 390, height: 844 })
  await setShellRegion(page, 'right', false)
  await surface.evaluate((element) => { element.scrollTop = 0 })
  await expect(panel).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const savedAddress = saved.locator('.dinkster-facts code')
  await expect(savedAddress).toHaveText('https://render-studio.example.test:8443/team/production')
  await saved.scrollIntoViewIfNeeded()
  expect(await savedAddress.evaluate((address) => {
    const walker = document.createTreeWalker(address, NodeFilter.SHOW_TEXT)
    const lines = new Set<number>()
    const authorityStart = 'https://'.length
    const authorityEnd = authorityStart + 'render-studio.example.test:8443'.length
    let offset = 0
    let node: Node | null
    while ((node = walker.nextNode())) {
      for (let index = 0; index < node.textContent!.length; index++, offset++) {
        if (offset < authorityStart || offset >= authorityEnd) continue
        const range = document.createRange()
        range.setStart(node, index); range.setEnd(node, index + 1)
        lines.add(range.getBoundingClientRect().top)
      }
    }
    return lines.size
  })).toBe(1)
  const restartBounds = await farm.getByRole('button', { name: 'Restart engine', exact: true }).boundingBox()
  const storageBounds = await farm.getByRole('button', { name: 'Storage', exact: true }).boundingBox()
  expect(storageBounds!.x).toBe(restartBounds!.x)
  expect(await auditLayout(page, BACKENDS_SURFACE)).toEqual([])
  await page.screenshot({ path: evidencePath('issue-37', 'after-backends-narrow.png') })

  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await panel.evaluate((element) => getComputedStyle(element).animationDuration)).toBe('0s')
  const serverToggle = local.locator('button[aria-controls]')
  await serverToggle.scrollIntoViewIfNeeded()
  const serverToggleBox = await serverToggle.boundingBox()
  expect(serverToggleBox).not.toBeNull()
  await page.touchscreen.tap(serverToggleBox!.x + serverToggleBox!.width / 2, serverToggleBox!.y + serverToggleBox!.height / 2)
  await expect(serverToggle).toHaveAttribute('aria-expanded', 'false')

  // Model the CSS viewport and pixel density of 200% zoom on a 720px display.
  // CSS zoom alone leaves window.innerWidth and media queries unchanged.
  await page.setViewportSize({ width: 360, height: 360 })
  expect(await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }))).toEqual({ width: 360, height: 360, scale: 2 })
  await surface.evaluate((element) => { element.scrollTop = 0 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  expect(await auditLayout(page, BACKENDS_SURFACE)).toEqual([])
  await panel.getByRole('button', { name: 'Add machine', exact: true }).tap()
  await page.getByTestId('backend-url-input').focus()
  await expect(page.getByTestId('backend-url-input')).toBeFocused()
  await page.getByTestId('backend-url-input').fill('http://touch.example.test:7777')
  await expect(page.getByTestId('backend-url-input')).toHaveCSS('border-top-width', '1px')
  await expect(page.getByTestId('backend-url-input')).toHaveCSS('outline-width', '0px')
  expect(await auditLayout(page, BACKENDS_SURFACE)).toEqual([])
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  const add = page.getByTestId('backend-add')
  const box = await add.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.height).toBeGreaterThanOrEqual(44)
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused()
  await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toHaveCSS('outline-width', '1px')
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(add).toBeFocused()
  await expect(add).toHaveCSS('outline-width', '1px')
  await page.screenshot({ path: evidencePath('issue-37', 'after-backends-200-percent.png') })
  await surface.evaluate((element) => { element.scrollTop = 0 })
  await page.screenshot({ path: evidencePath('issue-37', 'after-backends-200-percent-top.png') })
})

test('engine settings hide unnamed values and empty locked sections without dimming readable rows', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    for (const backend of app.backends.get().slice(1)) app.removeBackend(backend.id, false)
  })
  for (const emptyLocked of [false, true]) {
    await page.route(/\/api\/settings(?:\?.*)?$/, (route) => route.fulfill({ json: emptyLocked ? {
      categories: { granted: ['jobs'], available: ['jobs', 'future-category', 'missing-category'] },
      settings: { jobs: runtimeSettings.settings.jobs, 'future-category': runtimeSettings.settings['future-category'] },
    } : runtimeSettings }))
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const local = page.getByTestId('backend-row').filter({ hasText: 'Local' })
      await local.getByRole('button', { name: 'Settings', exact: true }).click()
      const settings = page.getByRole('region', { name: 'Settings', exact: true })
      const engine = settings.getByRole('region', { name: 'Local runtime settings', exact: true })
      await expect(engine.locator('[data-setting-id="jobs"]')).toBeVisible()
      await settings.getByRole('link', { name: 'This engine', exact: true }).evaluate((link) => link.scrollIntoView({ block: 'nearest', inline: 'center' }))
      await expect(engine).not.toContainText('future-category')
      await expect(engine).not.toContainText('server-owned')
      const notice = engine.getByText('This engine does not allow changing these settings from here.', { exact: true })
      if (emptyLocked) {
        await expect(notice).toHaveCount(0)
        await expect(engine.locator('.dinkster-settings-section')).toHaveCount(1)
      } else {
        await expect(notice).toBeVisible()
        const locked = engine.locator('.dinkster-settings-section').filter({ hasText: 'This engine does not allow changing these settings from here.' })
        await expect(locked.locator('input, button, [aria-disabled="true"]')).toHaveCount(0)
        await expect(locked.locator('[data-setting-id="logging.level"] output')).toHaveText('Info')
        expect(await locked.locator('[data-setting-id="logging.level"]').evaluate((row) => {
          const label = row.querySelector('label')!
          const output = row.querySelector('output')!
          return { opacity: getComputedStyle(row).opacity, sameColor: getComputedStyle(label).color === getComputedStyle(output).color }
        })).toEqual({ opacity: '1', sameColor: true })
      }
      expect(await auditLayout(page, '.dinkster-settings-main')).toEqual([])
      await page.screenshot({ path: evidencePath('issue-1766', `${emptyLocked ? 'empty-locked' : 'unknown-present'}-${width}.png`), animations: 'disabled' })
      await page.getByRole('button', { name: 'Close Settings', exact: true }).click()
    }
  }
})

test('engine list editing keeps refused drafts and only Cancel discards changes', async ({ page }) => {
  await openFixture(page)
  const response = structuredClone(runtimeSettings)
  response.categories.granted.push('worker-comfy-args')
  response.settings['worker-comfy-args'].writable = true
  response.settings.logging.writable = true
  let refused = false
  await page.route('/api/settings', (route) => route.fulfill({ json: response }))
  await page.route('/api/settings/worker-comfy-args', (route) => {
    if (!refused) {
      refused = true
      return route.fulfill({ status: 400, json: { error: 'invalid-settings', category: 'worker-comfy-args', message: 'Preview method refused' } })
    }
    response.settings['worker-comfy-args'].value = route.request().postDataJSON()
    return route.fulfill({ json: response.settings['worker-comfy-args'] })
  })
  for (const side of ['right', 'bottom'] as const) await setShellRegion(page, side, false)
  await page.getByTestId('backend-row').filter({ hasText: 'Local' }).getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('region', { name: 'Local runtime settings', exact: true })
  const row = settings.locator('[data-setting-id="worker-comfy-args"]')
  await expect(row.getByRole('button', { name: 'Edit Worker arguments', exact: true })).toBeVisible()
  await page.screenshot({ path: evidencePath('issue-1759', 'text-action-wide.png') })
  await row.getByRole('button', { name: 'Edit Worker arguments', exact: true }).click()
  const argument = row.getByRole('textbox', { name: 'Worker argument 2', exact: true })
  await argument.fill('auto')
  await row.getByRole('button', { name: 'Cancel', exact: true }).click()
  await row.getByRole('button', { name: 'Edit Worker arguments', exact: true }).click()
  await expect(argument).toHaveValue('latent2rgb')
  await argument.fill('auto')
  await row.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(row.getByRole('alert')).toHaveText('Settings could not be saved.')
  await expect(argument).toHaveValue('auto')
  await settings.screenshot({ path: evidencePath('issue-1345', 'engine-list-refused-wide.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await row.scrollIntoViewIfNeeded()
  expect(await auditLayout(page, '.dinkster-settings-main')).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: evidencePath('issue-1345', 'engine-list-refused-narrow.png') })
  await row.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(argument).toHaveCount(0)
  await row.getByRole('button', { name: 'Edit Worker arguments', exact: true }).click()
  await expect(argument).toHaveValue('auto')
  await row.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.route('/api/settings/logging', (route) => {
    response.settings.logging.value = route.request().postDataJSON()
    return route.fulfill({ json: response.settings.logging })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  const level = settings.getByRole('combobox', { name: 'Default log level', exact: true })
  await level.click()
  await page.getByRole('option', { name: 'Warning', exact: true }).click()
  await expect(level).toHaveText('Warning')
  const loggers = settings.locator('[data-setting-id="logging.overrides"]')
  await loggers.getByRole('button', { name: 'Edit Logger overrides', exact: true }).click()
  await loggers.getByRole('textbox', { name: 'Logger name', exact: true }).fill('dinkster.preview')
  await settings.screenshot({ path: evidencePath('issue-1345', 'engine-logger-edit-wide.png') })
  await loggers.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(loggers.getByRole('textbox')).toHaveCount(0)
  expect(response.settings.logging.value).toEqual({ level: 'warning', overrides: { 'dinkster.preview': 'debug' } })
})

test('mounted agent permission chrome relabels without refetching or changing authority', async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await openFixture(page)
  let principalRequests = 0
  let permissionUpdates = 0
  await page.route('http://permissions.example.test:9000/api/principals', (route) => {
    principalRequests += 1
    return route.fulfill({ json: [{
      principalId: 'raw.agent-one',
      kind: 'automation-agent',
      categories: { edit: true, execute: false, future: true },
    }] })
  })
  await page.route('http://permissions.example.test:9000/api/principals/*/permissions', (route) => {
    permissionUpdates += 1
    expect(route.request().postDataJSON()).toEqual({ execute: true })
    return route.fulfill({ json: { edit: true, execute: true, future: true } })
  })
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    const backend = app.addBackend('http://permissions.example.test:9000', 'Raw permissions backend', false, 'dinkster')!
    ;(backend.connection.status as any).set('connected')
    backend.schemaState.set({ status: 'ready' })
  })

  const backend = page.getByTestId('backend-row').filter({ hasText: 'Raw permissions backend' })
  await backend.locator('button[aria-controls]').click()
  await backend.getByRole('button', { name: 'Settings', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Settings', exact: true }).getByTestId('agent-permissions').filter({ has: page.getByText('raw.agent-one', { exact: true }) })
  const row = panel.getByTestId('agent-permissions-row')
  const edit = row.locator('[data-category="edit"]')
  const execute = row.locator('[data-category="execute"]')
  const future = row.locator('[data-category="future"]')
  await expect(panel).toBeVisible()
  await expect.poll(() => principalRequests).toBe(1)
  await panel.evaluate((element) => { element.dataset['localeIdentity'] = 'panel' })
  await row.evaluate((element) => { element.dataset['localeIdentity'] = 'row' })
  await edit.evaluate((element) => { element.dataset['localeIdentity'] = 'edit' })
  await execute.focus()
  await execute.scrollIntoViewIfNeeded()
  await page.screenshot({ path: evidencePath('issue-457', 'agent-permissions-i18n-en.png'), fullPage: true })

  const localeModule = await (await request.get('/src/locale.ts')).text()
  const i18nModule = localeModule.match(/import \{[^}]*\bregisterCatalog\b[^}]*\} from "([^"]+)"/)?.[1]
  expect(i18nModule).toBeDefined()
  await page.evaluate(async ({ i18nModule }) => {
    const { registerCatalog, setLocale } = await import(i18nModule)
    registerCatalog('de-DE', {
      'agentPermissions.aria.category': '[{category} FUR {principal}]',
      'agentPermissions.aria.panel': '[BERECHTIGUNGEN FUR {backend}]',
      'agentPermissions.category.edit': '[DOKUMENTE BEARBEITEN]',
      'agentPermissions.category.execute': '[AUFTRAGE AUSFUHREN]',
      'agentPermissions.title': '[AGENTENBERECHTIGUNGEN MIT LANGEM TITEL]',
      'automation-agent': '[NICHT UBERSETZEN]',
      'future': '[NICHT UBERSETZEN]',
      'Raw permissions backend': '[NICHT UBERSETZEN]',
      'raw.agent-one': '[NICHT UBERSETZEN]',
    })
    setLocale('de-DE')
  }, { i18nModule: new URL(i18nModule!, page.url()).href })

  await expect(page.locator('[data-locale-identity="panel"]')).toHaveCount(1)
  await expect(page.locator('[data-locale-identity="row"]')).toHaveCount(1)
  await expect(page.locator('[data-locale-identity="edit"]')).toHaveCount(1)
  await expect(panel).toHaveAttribute('aria-label', '[BERECHTIGUNGEN FUR Raw permissions backend]')
  await expect(panel.getByRole('heading')).toHaveText('[AGENTENBERECHTIGUNGEN MIT LANGEM TITEL]')
  await expect(edit.locator('xpath=..')).toContainText('[DOKUMENTE BEARBEITEN]')
  await expect(execute).toHaveAttribute('aria-label', '[[AUFTRAGE AUSFUHREN] FUR raw.agent-one]')
  await expect(future.locator('xpath=..')).toContainText('future')
  await expect(row).toContainText('raw.agent-one')
  await expect(row).toContainText('automation-agent')
  await expect(execute).toHaveAttribute('aria-checked', 'false')
  await expect(execute).toBeFocused()
  expect(principalRequests).toBe(1)
  expect(permissionUpdates).toBe(0)
  expect(await auditLayout(page, '.dinkster-settings')).toEqual([])

  await execute.click()
  await expect.poll(() => permissionUpdates).toBe(1)
  await expect(row.locator('[data-category="execute"]')).toHaveAttribute('aria-checked', 'true')
  expect(principalRequests).toBe(1)
  await page.screenshot({ path: evidencePath('issue-1759', 'agent-permissions-localized-wide.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await execute.scrollIntoViewIfNeeded()
  await expect(execute).toBeInViewport()
  await page.screenshot({ path: evidencePath('issue-1759', 'agent-permissions-localized-narrow.png') })
})
