import { expect, test, type Page } from '../visual.js'
import { evidencePath } from './evidence-output.js'

interface RecoveryProject {
  id: string
  name: string
  created: string
  revision: number
  deleted: boolean
}

// Home serves these reads independently of engine readiness.
function homeLibraryRead(path: string, projects: readonly RecoveryProject[]) {
  if (path === '/api/principals') return [{ principalId: 'local', kind: 'person', categories: {}, self: true }]
  if (path === '/api/library') return { records: [], cursor: null }
  if (path === '/api/projects') return { items: projects, cursor: null }
  const project = projects.find(project => path === `/api/projects/${project.id}`)
  if (project) return { project }
  if (projects.some(project => path === `/api/projects/${project.id}/needs`)) return { packs: [], extra: [], unknown: [] }
  if (projects.some(project => path === `/api/projects/${project.id}/opened`)) return {}
  return undefined
}

async function installationIdentity(page: Page) {
  await page.route('**/supervisor/installations/facts?*', route => {
    const root = new URL(route.request().url()).searchParams.get('root')
    return route.fulfill({ json: { root, environmentId: root, host: { kind: 'local' }, current: 1, build: null, engines: [] } })
  })
}

test('explicit installation setup shows its complete form without an inner scroll box', async ({ page }, testInfo) => {
  await page.route('**/supervisor/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/supervisor/status') return route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 0 } })
    if (path === '/supervisor/installations') return route.fulfill({ json: { installations: [] } })
    if (path === '/supervisor/folders/places') return route.fulfill({ json: { places: [] } })
    if (path === '/supervisor/setup') return route.fulfill({ json: {
      plan: {
        id: 'setup', root: '/installs/nightly', channel: 'nightly', variant: 'cpu',
        buildLabel: 'CPU only', buildReason: 'Works on this computer', engineRelease: '1.0', baseId: 'base',
        detectedCards: [], choices: [], gpus: [], graphicsVendor: null,
        downloadBytes: 3.4e9, runtimeDownloadBytes: null, freeBytes: 182e9, refusal: null,
        buildDetails: { python: '3.12', pytorch: '2.9', graphicsLibrary: null, dinkster: '1.0' },
      }, activeJob: null,
    } })
    return route.fulfill({ json: { activeJob: null } })
  })
  await page.route('**/api/**', (route) => route.fulfill({ json: homeLibraryRead(new URL(route.request().url()).pathname, []) ?? { items: [], cursor: null } }))
  for (const [width, height] of [[1440, 900], [900, 700]] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    // An empty Home library offers Projects; installation setup is an explicit action.
    await expect(page.getByTestId('setup-form')).toHaveCount(0)
    await page.getByTestId('projects-place-installations').click()
    await page.getByRole('button', { name: 'Set up', exact: true }).click()
    const firstRun = page.getByTestId('setup-form')
    const start = firstRun.getByRole('button', { name: 'Set up', exact: true })
    await expect(start).toBeInViewport()
    await expect(firstRun.getByText('Details', { exact: true })).toBeInViewport()
    expect(await firstRun.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: testInfo.outputPath(`setup-complete-${width}.png`) })
  }
  await page.setViewportSize({ width: 640, height: 480 })
  await page.getByTestId('setup-form').getByText('Details', { exact: true }).click()
  await page.mouse.move(320, 240)
  await page.mouse.wheel(0, 1000)
  await expect(page.getByRole('button', { name: 'Set up', exact: true })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('setup-expanded-640.png') })
})

test('a sandbox refusal opens its installation without changing settings and hides navigation when unavailable', async ({ page }) => {
  const root = '/installs/Nightly'
  const project = { id: 'default', name: 'Bookshop diorama', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false }
  const reason = { code: 'sandbox-unavailable', detail: 'bubblewrap is missing' }
  let status: Record<string, unknown> = { protocol: 1, role: 'home', state: 'failed', open: { root, engine: 'main' }, reason }
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/supervisor/')) writes.push(request.url())
  })
  await page.route('**/supervisor/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/supervisor/status') return route.fulfill({ json: status })
    if (url.pathname === '/supervisor/projects/default/installation') return route.fulfill({ json: { root, project, preferredEnvironmentId: root } })
    if (url.pathname === '/supervisor/installations') return route.fulfill({ json: {
      installations: [{ root: '/installs/Stable' }, { root }],
    } })
    if (url.pathname.endsWith('/facts')) return route.fulfill({ json: {
      root: url.searchParams.get('root'), environmentId: url.searchParams.get('root'), host: { kind: 'local' }, current: 1,
      build: { version: '0.0.19', variant: 'linux-cpu', label: 'CPU only' }, engines: [],
    } })
    if (url.pathname.endsWith('/history')) return route.fulfill({ json: { current: null, history: [] } })
    if (url.pathname.endsWith('/space')) return route.fulfill({ json: { space: { allocatedBytes: 0, store: null } } })
    if (url.pathname.endsWith('/usage')) return route.fulfill({ json: { projects: null } })
    if (url.pathname.endsWith('/sandbox/readiness')) return route.fulfill({ json: { sandboxPacks: true, available: false, detail: reason.detail } })
    if (url.pathname.endsWith('/packs')) return route.fulfill({ json: { available: true, packs: [] } })
    return route.fulfill({ json: { activeJob: null } })
  })
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const home = homeLibraryRead(path, [project])
    if (home !== undefined) return route.fulfill({ json: home })
    if (path === '/api/nodes') return route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'navigation-test', schemaWire: 2 }, nodes: {},
    } })
    return route.fulfill({ json: {} })
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/?dinksterProject=default')
  const openReason = async () => {
    await page.getByTestId('engine-failed').click()
    return page.locator('.engine-run-reason')
  }
  let popover = await openReason()
  const action = popover.getByRole('button', { name: 'Open installation', exact: true })
  await expect(action).toBeFocused()
  await expect(popover.getByRole('button')).toHaveText(['Open installation', 'Restart engine', 'Show log'])
  await page.screenshot({ path: evidencePath('issue-1606', 'sandbox-refusal.png') })
  await action.click()
  await expect(page.getByTestId('projects-place-installations')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: 'Nightly', exact: true })).toBeVisible()
  await expect(page.getByRole('row', { name: /Nightly/ })).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: evidencePath('issue-1606', 'opened-installation.png') })
  await page.setViewportSize({ width: 600, height: 800 })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Nightly', exact: true })).toBeVisible()
  await page.screenshot({ path: evidencePath('issue-1606', 'opened-installation-narrow.png') })
  expect(writes).toEqual([])

  await page.setViewportSize({ width: 1440, height: 900 })
  status = { ...status, reason: undefined, detail: 'engine exited with code 3' }
  await page.goto('/?dinksterProject=default')
  popover = await openReason()
  await expect(popover.getByRole('button', { name: 'Open installation', exact: true })).toHaveCount(0)
  await expect(popover.getByRole('button')).toHaveText(['Restart engine', 'Show log'])

  status = { protocol: 1, state: 'ready' }
  await page.goto('/')
  await expect(page.locator('.canvas-stage').first()).toBeVisible()
  status = { protocol: 1, state: 'failed', open: { root, engine: 'main' }, reason }
  popover = await openReason()
  await expect(popover.getByRole('button', { name: 'Open installation', exact: true })).toHaveCount(0)
  await expect(popover.getByRole('button')).toHaveText(['Restart engine', 'Show log'])
})

test('project opening retains its failure, retry and log actions across engine start failures', async ({ page }) => {
  const project = { id: 'scene-outage', name: 'Mountain lanterns', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false }
  const root = '/installs/nightly'
  let failure: 'start' | 'installation' = 'start'
  await page.route('**/supervisor/status', route => route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 1 } }))
  await page.route('**/supervisor/installations', route => route.fulfill({ json: {
    installations: [{ root, frontend: { wire: 2, selected: null, available: true } }],
  } }))
  await page.route(`**/supervisor/projects/${project.id}/installation`, route => route.fulfill({ json: { root, project, preferredEnvironmentId: root } }))
  await page.route('**/supervisor/setup**', route => route.fulfill({ json: { activeJob: null } }))
  await page.route('**/supervisor/engine', route => failure === 'start'
    ? route.abort('connectionrefused')
    : route.fulfill({ status: 500, json: { error: 'engine-failed', message: 'Engine exited before becoming ready' } }))
  await page.route('**/supervisor/engine/log', route => route.fulfill({ json: { available: true, truncated: false, text: 'Engine startup: requested device is unavailable' } }))
  await installationIdentity(page)
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const home = homeLibraryRead(path, [project])
    if (home !== undefined) return route.fulfill({ json: home })
    return route.fulfill({ status: 503, json: { error: 'engine-not-ready', state: 'stopped' } })
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible()
  for (const stage of ['start', 'installation'] as const) {
    failure = stage
    await page.getByTestId('projects-open').click()
    const sentence = `Could not open ${project.name}.`
    await expect(page.locator('[role="option"][data-state="failed"]')).toContainText(sentence)
    await expect(page.getByRole('alert').filter({ hasText: project.name })).toContainText(sentence)
    await expect(page.getByTestId('projects-open')).toHaveText('Retry')
    const showLog = page.getByRole('button', { name: 'Show log', exact: true })
    if (stage === 'installation') {
      await expect(showLog).toBeVisible()
      await page.screenshot({ path: evidencePath('issue-1428', 'installation-failed.png') })
      await showLog.click()
      await expect(page.getByRole('dialog')).toContainText('Engine startup: requested device is unavailable')
    } else {
      await expect(showLog).toHaveCount(0)
      await page.screenshot({ path: evidencePath('issue-1428', `dinkster-unanswered-${stage}.png`) })
    }
  }
})

test('a Home identity refusal keeps the project closed until a successful retry', async ({ page }) => {
  const project = { id: 'scene-refused', name: 'Private sketchbook', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false }
  let refused = true
  await page.route('**/supervisor/status', route => route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 0 } }))
  await page.route('**/supervisor/installations', route => route.fulfill({ json: { installations: [] } }))
  await page.route(`**/supervisor/projects/${project.id}/installation`, route => route.fulfill({ json: { project, root: null, preferredEnvironmentId: null } }))
  await page.route('**/supervisor/setup**', route => route.fulfill({ json: { activeJob: null } }))
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/principals' && refused) return route.fulfill({ status: 403, json: { error: 'forbidden', message: 'Home identity is unavailable' } })
    const home = homeLibraryRead(path, [project])
    return home !== undefined ? route.fulfill({ json: home })
      : route.fulfill({ status: 503, json: { error: 'engine-not-ready', state: 'stopped' } })
  })
  await page.goto('/')
  await page.getByTestId('projects-open').click()
  await expect(page.getByRole('alert').filter({ hasText: `Could not open ${project.name}.` })).toBeVisible()
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-view', 'projects')
  await expect(page.getByTestId('graph-canvas')).toHaveCount(0)
  await expect(page.getByTestId('projects-open')).toHaveText('Retry')
  refused = false
  await page.getByTestId('projects-open').click()
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-view', 'editor')
  await expect(page.locator('.dinkster-project-name')).toHaveText(project.name)
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
})

test('Projects and editor discovery do not plan setup for inactive jobs', async ({ page }) => {
  const project = { id: 'default', name: 'Bookshop diorama', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false }
  let retained: null | { state: string } = null
  let planningRequests = 0
  let finishPlan!: () => void
  const planning = new Promise<void>((resolve) => { finishPlan = resolve })
  await page.route('**/supervisor/status', (route) => route.fulfill({ json: {
    protocol: 1, role: 'home', state: 'stopped', installations: 1,
  } }))
  await page.route('**/supervisor/projects/default/installation', (route) => route.fulfill({ json: { root: '/installs/bookshop', project, preferredEnvironmentId: '/installs/bookshop' } }))
  await page.route('**/supervisor/engine', (route) => route.fulfill({ json: {
    protocol: 1, role: 'home', state: 'stopped', open: { root: '/installs/bookshop', engine: 'main' },
  } }))
  await page.route('**/supervisor/installations', (route) => route.fulfill({ json: {
    installations: [{ root: '/installs/bookshop' }],
  } }))
  await page.route('**/supervisor/setup**', async (route) => {
    if (new URL(route.request().url()).pathname === '/supervisor/setup') {
      planningRequests++
      await planning
    }
    return route.fulfill({ json: { activeJob: retained } })
  })
  await installationIdentity(page)
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const home = homeLibraryRead(path, [project])
    if (home !== undefined) return route.fulfill({ json: home })
    return route.fulfill({ status: 503, json: { error: 'engine-not-ready', state: 'stopped' } })
  })
  try {
    for (const state of [null, 'completed', 'cancelled', 'failed']) {
      retained = state === null ? null : { state }
      await page.goto('/')
      await expect(page.getByRole('option', { name: /Bookshop diorama/ })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Bookshop diorama', exact: true })).toBeVisible()
      await expect(page.getByTestId('setup-form')).toBeHidden()
      await page.goto('/?dinksterProject=default')
      await expect(page.getByTestId('engine-start')).toBeVisible()
      await expect(page.getByTestId('setup-form')).toBeHidden()
      expect(planningRequests).toBe(0)
    }
  } finally {
    finishPlan()
  }
})

test('the native bridge opens Home without owning engine startup and retains its window context', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const project = {
    id: 'scene-native', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Native bookshop',
    created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    packs: { extra: [] }, environment: null, accountProject: null,
  }
  await page.addInitScript(() => {
    const context = { id: 'native-workflow', kind: 'workflow' as const, workflowId: 'detached-workflow' }
    const desktopWindow = window as Window & { dinksterDesktop?: unknown }
    desktopWindow.dinksterDesktop = {
      locale: async () => 'zh-CN',
      info: async () => ({}),
      windowContext: async () => context,
      windowLayout: async () => ({ windows: [context] }),
      onWindowLayout: () => () => undefined,
      takeDeepLinks: async () => [],
      onDeepLinkPending: () => () => undefined,
      connectionCredentials: async () => ({ custody: false, profiles: [] }),
    }
  })
  await page.route('**/supervisor/status', (route) => route.fulfill({ json: {
    protocol: 1, role: 'home', state: 'stopped', installations: 1,
    open: { root: '/installs/native', engine: 'main' },
  } }))
  await page.route('**/supervisor/installations', (route) => route.fulfill({ json: {
    installations: [{ root: '/installs/native', frontend: { wire: 2, selected: null, available: true } }],
  } }))
  await page.route(`**/supervisor/projects/${project.id}/installation`, (route) => route.fulfill({ json: {
    root: '/installs/native', project, preferredEnvironmentId: '/installs/native',
  } }))
  await page.route('**/supervisor/setup**', (route) => route.fulfill({ json: { activeJob: null } }))
  await installationIdentity(page)
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const home = homeLibraryRead(path, [project])
    if (home !== undefined) return route.fulfill({ json: home })
    return route.fulfill({ status: 503, json: { error: 'engine-not-ready', state: 'stopped' } })
  })

  await page.goto('/')
  await expect(page.getByTestId('projects-page')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  // Desktop's shared chrome installer marks the mounted toolbar after page load.
  await page.locator('.dinkster-window-toolbar-host').evaluate((bar) => { (bar as HTMLElement).dataset['platform'] = 'darwin' })
  await expect(page.locator('.left-sidebar .dinkster-brand-mark')).toBeVisible()
  await expect(page.locator('.dinkster-window-toolbar-brand .dinkster-brand-mark')).toHaveCount(0)
  const projectsLogo = page.locator('.sidebar-logo button[aria-haspopup="menu"]')
  await expect(projectsLogo).toHaveCSS('width', '40px')
  await expect(projectsLogo).toHaveCSS('height', '40px')
  await expect(projectsLogo).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
  await expect(projectsLogo.locator('.dinkster-brand-mark')).toHaveCSS('width', '22px')
  await projectsLogo.click()
  await expect(page.getByRole('menu')).toBeVisible()
  await projectsLogo.click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await projectsLogo.click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('heading', { name: project.name, exact: true }).waitFor()
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length)).toBe(0)
  await page.screenshot({ path: evidencePath('issue-1304', 'macos-projects-stopped.png') })
  await page.getByRole('option').filter({ hasText: project.name }).click()
  await page.getByTestId('projects-open').click()
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-view', 'editor')
  await expect(page.getByTestId('redock-workflow')).toBeVisible()
  await expect(page.getByTestId('app-shell-page')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await page.locator('.dinkster-window-toolbar-host').evaluate((bar) => { (bar as HTMLElement).dataset['platform'] = 'darwin' })
  await expect(page.locator('.left-sidebar .dinkster-brand-mark:visible')).toHaveCount(1)
  await expect(page.locator('.dinkster-window-toolbar-brand .dinkster-brand-mark')).toHaveCount(0)
  const editorLogo = page.locator('.sidebar-logo button')
  await expect(editorLogo).toHaveCSS('width', '40px')
  await expect(editorLogo).toHaveCSS('height', '40px')
  await expect(editorLogo).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
  await expect(editorLogo.locator('.dinkster-brand-mark:visible')).toHaveCSS('width', '22px')
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length)).toBe(0)
  await page.screenshot({ path: evidencePath('issue-1304', 'macos-editor-icon-bar.png') })
  await page.evaluate(() => window.__dinksterTest!.app.shell.activityBarVisible.set(false))
  await expect(page.locator('.dinkster-window-toolbar-brand .dinkster-brand-mark:visible')).toHaveCount(1)
  await expect(page.locator('.left-sidebar')).toBeHidden()
  await page.screenshot({ path: evidencePath('issue-1304', 'macos-editor-hidden-icon-bar.png') })
  expect(errors).toEqual([])
})

for (const initialState of ['stopped', 'starting'] as const) {
  test(`project opening keeps its authoritative name while an initially ${initialState} engine refuses execution reads`, async ({ page }) => {
    let state: string = initialState
    const root = '/installs/nightly'
    const projects = ['Bookshop diorama', 'Mountain lanterns'].map((name, index) => ({
      id: `scene-${index}`, uid: `48bb018e-5b17-4e68-bd81-c6412c4bcd7${index}`, name,
      created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
      packs: { extra: [] }, environment: null, accountProject: null,
    }))
    await page.route('**/supervisor/status', (route) => route.fulfill({ json: {
      protocol: 1, role: 'home', state, installations: 1,
      ...(state === 'stopped' ? {} : { open: { root, engine: 'main' } }),
    } }))
    await page.route('**/supervisor/installations', (route) => route.fulfill({ json: {
      installations: [{ root, frontend: { wire: 2, selected: null, available: true } }],
    } }))
    for (const project of projects) {
      await page.route(`**/supervisor/projects/${project.id}/installation`, (route) => route.fulfill({ json: { root, project, preferredEnvironmentId: root } }))
    }
    await page.route('**/supervisor/engine', (route) => {
      state = 'starting'
      return route.fulfill({ json: { protocol: 1, role: 'home', state, open: { root, engine: 'main' } } })
    })
    await page.route('**/supervisor/setup**', (route) => route.fulfill({ json: { activeJob: null } }))
    await installationIdentity(page)
    await page.route('**/api/**', (route) => {
      const path = new URL(route.request().url()).pathname
      const home = homeLibraryRead(path, projects)
      if (home !== undefined) return route.fulfill({ json: home })
      if (path === '/api/nodes' && state === 'ready') return route.fulfill({ json: {
        schemaVersion: 1, epoch: 1, dinkster: { version: 'cold-open', schemaWire: 2 }, nodes: {},
      } })
      return route.fulfill({ status: 503, json: { error: 'engine-not-ready', state } })
    })
    await page.addInitScript(() => {
      const names: string[] = []
      new MutationObserver(() => {
        if (!document.querySelector('[data-testid="app-shell-editor"] [data-testid="library-toggle"]')) return
        const name = document.querySelector('[data-testid="app-shell-editor"] .dinkster-project-name')?.textContent ?? ''
        if (names.at(-1) !== name) names.push(name)
        document.documentElement.dataset.editorProjectNames = JSON.stringify(names)
      }).observe(document, { childList: true, subtree: true })
    })

    await page.goto('/')
    await page.getByRole('option').filter({ hasText: 'Bookshop diorama' }).click()
    await page.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-view', 'editor')
    await expect(page.locator('html')).toHaveAttribute('data-editor-project-names', '["Bookshop diorama"]')
    // Project metadata stays available; engine-only reads still refuse until ready.
    expect(await page.evaluate(async () => (await fetch('/api/projects/scene-0')).json())).toEqual({ project: projects[0] })
    expect(await page.evaluate(async () => (await fetch('/api/nodes')).status)).toBe(503)
    await expect(page.getByTestId('app-shell-page')).toHaveCount(0)
    await page.screenshot({ path: evidencePath('issue-1424', 'cold-open-named.png') })

    state = 'ready'
    await expect(page.getByTestId('engine-run-control')).toHaveAttribute('data-state', 'ready', { timeout: 7000 })
    await expect(page.locator('.engine-run-starting')).toHaveCount(0)
    await expect(page.getByTestId('queue-button')).toBeVisible()
    await expect(page.locator('.dinkster-project-name')).toHaveText('Bookshop diorama')
    await page.locator('.dinkster-project-name').click()
    await page.getByRole('menuitem', { name: 'All projects', exact: true }).click()
    await page.getByRole('option').filter({ hasText: 'Mountain lanterns' }).click()
    await page.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-view', 'editor')
    await expect(page.locator('html')).toHaveAttribute('data-editor-project-names', '["Bookshop diorama","Mountain lanterns"]')
    await expect(page.locator('.dinkster-project-name')).toHaveText('Mountain lanterns')
  })
}

test('a post-ready engine death surfaces restart and returns to ready', async ({ page }) => {
  let state: 'ready' | 'failed' | 'starting' = 'ready'
  let probes = 0
  let restarts = 0
  await page.route('**/supervisor/status', (route) => {
    probes += 1
    void route.fulfill({ json: {
      protocol: 1,
      state,
      ...(state === 'failed' ? { detail: 'engine exited with code 3', engine: { exitCode: 3 } } : {}),
    } })
  })
  await page.route('**/supervisor/engine/restart', async (route) => {
    restarts += 1
    state = 'starting'
    await route.fulfill({ status: 202 })
    setTimeout(() => { state = 'ready' }, 100)
  })
  await page.route('**/supervisor/engine/log', (route) => route.fulfill({ json: {
    available: true, text: 'Earlier engine output\n'.repeat(180) + 'Final engine failure', truncated: true,
  } }))
  await page.route('**/api/**', (route) => route.fulfill({ json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'desktop-recovery-test', schemaWire: 2 },
    nodes: {},
  } }))

  await page.goto('/')
  await expect.poll(() => probes).toBeGreaterThan(0)
  const editor = page.locator('.canvas-stage').first()
  await expect(editor).toBeVisible()
  const readyBounds = await editor.boundingBox()
  state = 'failed'

  const engine = page.getByTestId('engine-run-control')
  await expect(engine).toHaveAttribute('data-state', 'failed', { timeout: 7000 })
  await expect(page.getByTestId('engine-banner')).toHaveCount(0)
  expect(await editor.boundingBox()).toEqual(readyBounds)
  const failureColors = await page.getByTestId('status-connection').evaluate((element) => ({
    words: getComputedStyle(element).color,
    dot: getComputedStyle(element.querySelector('.status-connection-dot')!).backgroundColor,
    actionWords: getComputedStyle(document.querySelector('[data-testid="engine-failed"]')!).color,
    actionFace: getComputedStyle(document.querySelector('[data-testid="engine-failed"]')!).backgroundColor,
    restart: getComputedStyle(document.querySelector('[data-testid="engine-restart"]')!).backgroundColor,
  }))
  const failureTokens = await page.getByTestId('status-connection').evaluate((element) => {
    const probe = document.createElement('span')
    element.append(probe)
    const color = (token: string) => {
      probe.style.color = `var(${token})`
      return getComputedStyle(probe).color
    }
    const tokens = {
      actionWords: color('--dinkster-action-remove-button-text'),
      actionFace: color('--dinkster-danger-button-fill'),
      restart: color('--dinkster-action-neutral-bg'),
    }
    probe.remove()
    return tokens
  })
  expect(failureColors.words).toBe('rgb(255, 116, 104)')
  expect(failureColors.dot).toBe(failureColors.words)
  expect(failureColors.actionWords).toBe(failureTokens.actionWords)
  expect(failureColors.actionFace).toBe(failureTokens.actionFace)
  expect(failureColors.restart).toBe(failureTokens.restart)
  await page.getByTestId('engine-failed').click()
  await expect(page.getByRole('dialog', { name: 'Engine failed' })).toContainText('Engine exited with code 3')
  await page.screenshot({ path: evidencePath('issue-92', 'desktop-engine-recovery.png'), fullPage: true })
  await page.getByRole('button', { name: 'Show log', exact: true }).click()
  const log = page.getByTestId('engine-log-content')
  await expect.poll(() => log.evaluate((element) => element.scrollTop > 0 && element.scrollHeight - element.scrollTop - element.clientHeight <= 1)).toBe(true)
  const dialog = page.getByRole('dialog', { name: 'Engine log', exact: true })
  const heading = dialog.getByRole('heading', { name: 'Engine log', exact: true })
  const headingBounds = await heading.boundingBox()
  await log.evaluate((element) => { element.scrollTop = 0 })
  expect(await heading.boundingBox()).toEqual(headingBounds)
  expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0)
  const dialogBounds = (await dialog.boundingBox())!
  expect(dialogBounds.width).toBe(Math.min(960, page.viewportSize()!.width - 32))
  expect(dialogBounds.x).toBeGreaterThanOrEqual(16)
  expect(dialogBounds.y).toBeGreaterThanOrEqual(16)
  expect(dialogBounds.y + dialogBounds.height).toBeLessThanOrEqual(page.viewportSize()!.height - 16)
  await page.keyboard.press('Escape')
  await page.getByTestId('engine-restart').click()
  await expect.poll(() => restarts).toBe(1)
  await expect(engine).toHaveAttribute('data-state', 'ready', { timeout: 7000 })
  await expect(page.getByTestId('queue-button')).toBeVisible()
  expect(await editor.boundingBox()).toEqual(readyBounds)
  expect(state).toBe('ready')
})

test('with no engine open the status bar and Run say so until an engine opens', async ({ page }) => {
  const project = {
    id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Bookshop diorama',
    created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    packs: { extra: [] }, environment: null, accountProject: null,
  }
  let status: Record<string, unknown> = { protocol: 1, state: 'stopped', role: 'home', installations: 1 }
  await page.route('**/supervisor/status', (route) => route.fulfill({ json: status }))
  await page.route('**/supervisor/installations', (route) => route.fulfill({ json: { installations: [{ root: '/installs/a' }] } }))
  await page.route('**/supervisor/projects/default/installation', (route) => route.fulfill({ json: { root: '/installs/a', project, preferredEnvironmentId: '/installs/a' } }))
  await page.route('**/supervisor/engine', (route) => route.fulfill({ json: status }))
  await page.route('**/supervisor/setup**', (route) => route.fulfill({ json: { activeJob: null } }))
  await installationIdentity(page)
  await page.route('**/api/**', (route) => {
    const home = homeLibraryRead(new URL(route.request().url()).pathname, [project])
    return home !== undefined ? route.fulfill({ json: home })
      : route.fulfill({ status: 503, json: { error: 'engine-not-ready', state: status.state, status: '/supervisor/status' } })
  })
  await page.addInitScript(() => {
    const firstShell = new MutationObserver(() => {
      if (!document.querySelector('[data-testid="library-toggle"]')) return
      document.documentElement.dataset.firstProjectName = document.querySelector('.dinkster-project-name')?.textContent ?? ''
      firstShell.disconnect()
    })
    firstShell.observe(document, { childList: true, subtree: true })
  })

  await page.goto('/?dinksterProject=default')
  await expect(page.locator('html')).toHaveAttribute('data-first-project-name', 'Bookshop diorama')
  await expect(page.getByTestId('library-toggle')).toBeVisible()
  const connection = page.getByTestId('status-connection')
  await expect(connection).toHaveAttribute('data-state', 'no-engine')
  await expect(connection).toHaveAttribute('aria-label', 'Local: No engine is running')
  await expect(connection).toContainText('No engine is running')
  await expect(page.getByTestId('status-bar')).not.toContainText('Loading nodes')
  await expect(page.getByTestId('engine-start')).toHaveText('Start engine')
  expect(await page.getByTestId('engine-start').evaluate((element) => ({
    face: getComputedStyle(element).backgroundColor,
    words: getComputedStyle(element).color,
  }))).toEqual({ face: 'rgb(25, 60, 56)', words: 'rgb(50, 230, 197)' })
  await expect(page.getByTestId('queue-button')).toHaveCount(0)
  await expect(page.getByTestId('workflow-queue-toggle')).toBeVisible()

  status = { protocol: 1, state: 'starting', role: 'home', installations: 1, open: { root: '/installs/a', engine: 'main' } }
  await expect(connection).not.toHaveAttribute('data-state', 'no-engine', { timeout: 7000 })
  await expect(page.getByTestId('engine-run-control')).toHaveAttribute('data-state', 'starting')
  await expect(page.getByTestId('engine-run-control')).toContainText('Starting')
  await expect(page.getByTestId('workflow-queue-toggle')).toBeVisible()
  await expect(page.locator('.dinkster-project-name')).toHaveText('Bookshop diorama')
  await expect(page.getByTestId('library-toggle')).toBeVisible()
  await expect(connection).toHaveAttribute('aria-label', 'Local: Dinkster is starting...')
  await expect(page.getByTestId('status-bar')).not.toContainText('Dinkster is starting...')
  await expect(page.getByTestId('status-bar')).not.toContainText('Loading nodes')
})

for (const [width, height] of [[900, 700], [640, 480], [641, 480]] as const) {
  test(`editor setup stays actionable above canvas controls while short windows scroll at ${width}`, async ({ page }, testInfo) => {
    let statusReads = 0
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await page.route('**/supervisor/**', (route) => {
      const path = new URL(route.request().url()).pathname
      // The standalone bootstrap does not know Home; its empty editor discovers it later.
      if (path === '/supervisor/status' && statusReads++ === 0) return route.fulfill({ status: 404 })
      if (path === '/supervisor/status' || path === '/supervisor/engine') return route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 0 } })
      if (path === '/supervisor/installations') return route.fulfill({ json: { installations: [] } })
      if (path === '/supervisor/projects/default/installation') return route.fulfill({ json: { root: '/installs/bookshop' } })
      if (path === '/supervisor/folders/places') return route.fulfill({ json: { places: [] } })
      if (path === '/supervisor/setup') return route.fulfill({ json: { plan: {
        id: 'setup', root: '/installs/nightly', channel: 'nightly', variant: 'cpu',
        buildLabel: 'CPU only', buildReason: 'Works on this computer', engineRelease: '1.0', baseId: 'base',
        detectedCards: [], choices: [], gpus: [], graphicsVendor: null,
        downloadBytes: 3.4e9, runtimeDownloadBytes: null, freeBytes: 182e9, refusal: null,
        buildDetails: { python: '3.12', pytorch: '2.9', graphicsLibrary: null, dinkster: '1.0' },
      }, activeJob: null } })
      return route.fulfill({ json: { activeJob: null } })
    })
    await page.route('**/api/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/projects/default') return route.fulfill({ json: { project: {
        id: 'default', name: 'Bookshop diorama', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
      } } })
      if (path === '/api/nodes') return route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'setup-test', schemaWire: 2 }, nodes: {} } })
      return route.fulfill({ json: { items: [], cursor: null } })
    })
    await page.routeWebSocket('**/api/events?*', () => {})
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await expect(page.getByRole('group', { name: 'Minimap and zoom', exact: true })).toBeVisible()
    const form = page.getByTestId('setup-form')
    await form.getByText('Details', { exact: true }).click()
    await page.locator('.editor-first-run-setup').evaluate((element) => { element.scrollTop = 0 })
    await page.screenshot({ path: testInfo.outputPath(`editor-setup-${width}-expanded.png`) })
    // Catalog arrival may replace the canvas; all regions must settle together.
    await expect(async () => {
      const box = await page.locator('.editor-first-run-setup').boundingBox()
      const card = await page.locator('.editor-first-run-setup .setup-host').boundingBox()
      const toolbar = await page.locator('.canvas-stage-toolbar').boundingBox()
      const controls = await page.getByRole('group', { name: 'Minimap and zoom', exact: true }).boundingBox()
      if (!box || !card || !toolbar || !controls) throw new Error('Missing editor setup scroll area or canvas controls')
      expect(box.y).toBe(card.y)
      expect(box.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height)
      expect(box.y + box.height).toBeLessThanOrEqual(controls.y)
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    }).toPass({ timeout: 5000 })
    // Deliver wheel input before reading the resulting scroll position.
    await expect.poll(async () => {
      await page.mouse.wheel(0, 1000)
      await page.evaluate(() => new Promise(requestAnimationFrame))
      return page.locator('.editor-first-run-setup').evaluate((element) => element.scrollTop)
    }).toBeGreaterThan(0)
    await form.getByRole('button', { name: 'Set up', exact: true }).evaluate((button) => button.scrollIntoView({ block: 'center' }))
    await expect(form.getByRole('button', { name: 'Set up', exact: true })).toBeInViewport()
    await form.getByRole('button', { name: 'Set up', exact: true }).click({ trial: true })
    await page.screenshot({ path: testInfo.outputPath(`editor-setup-${width}.png`) })
    await page.getByRole('button', { name: 'Run Untitled', exact: true }).click({ trial: true })
    await page.getByTestId('canvas-fit-view').click({ trial: true })
  })
}
