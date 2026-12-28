import { expect, test, type Page } from '../visual.js'
interface DesktopInfo {
  appVersion: string
  automaticInstall?: boolean
  automaticChecks?: boolean
  automaticDownload?: boolean
  update: { state: string; version?: string; detail: string; offerSha256?: string; checkedAt?: string; lastCheckError?: string; downloadedBytes?: number; totalBytes?: number; releaseNotes?: string }
  tools?: { ownership: 'owned' | 'external'; state: string; runningVersion: string; version?: string; offerSha256?: string; detail?: string; lastRestartError?: string; restartBlockedReason?: string }
}

declare global {
  interface Window { updateTest: { publish(patch: Partial<DesktopInfo>): void; calls: string[] } }
}

async function emptyHome(page: Page) {
  let plans = 0
  const project = { id: 'default', name: 'Portable sketchbook', created: '2026-01-01T00:00:00Z', revision: 1, deleted: false }
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/supervisor/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/supervisor/status') return route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 0 } })
    if (path === '/supervisor/installations') return route.fulfill({ json: { installations: [] } })
    if (path === '/supervisor/folders/places') return route.fulfill({ json: { places: [] } })
    if (path.endsWith('/installation')) return route.fulfill({ json: { project, preferredEnvironmentId: null, root: null } })
    if (path === '/supervisor/setup') {
      plans++
      return route.fulfill({ json: { plan: {
        id: 'explicit', root: '/installs/stable', channel: 'stable', variant: 'linux-cpu',
        buildLabel: 'CPU only', buildReason: 'Works on this computer', engineRelease: '1.0', baseId: 'base',
        detectedCards: [], choices: [], gpus: [], graphicsVendor: null,
        downloadBytes: null, runtimeDownloadBytes: null, freeBytes: 182e9, refusal: null,
      }, activeJob: null } })
    }
    return route.fulfill({ json: { activeJob: null } })
  })
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/principals') return route.fulfill({ json: [{ principalId: 'alice', kind: 'person', categories: {}, self: true }] })
    if (path === '/api/projects') return route.fulfill({ json: { items: [project], cursor: null } })
    if (path === '/api/projects/default') return route.fulfill({ json: { project } })
    if (path === '/api/library') return route.fulfill({ json: { records: [], cursor: null } })
    return route.fulfill({ status: 503, json: { error: 'engine-not-ready', state: 'stopped' } })
  })
  return () => plans
}

test('an existing empty project opens without setup and still permits explicitly requested setup', async ({ page }, testInfo) => {
  const plans = await emptyHome(page)
  await page.goto('/?dinksterProject=default')
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  await expect(page.getByTestId('setup-form')).toHaveCount(0)
  expect(plans()).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('project-without-setup-dark.png') })
  await page.evaluate(() => Reflect.get(window.__dinksterTest!.app, 'nodeCatalogSetupRequested').set(true))
  await expect(page.getByTestId('setup-form')).toBeVisible()
  await expect(page.getByTestId('setup-form').getByRole('button', { name: 'Set up', exact: true })).toBeEnabled()
  expect(plans()).toBe(1)
  await page.screenshot({ path: testInfo.outputPath('explicit-project-setup-dark.png') })
})

test('returning from Updates retries confirmation for the retained project', async ({ page }) => {
  await emptyHome(page)
  const root = '/installs/main'
  await page.route('**/supervisor/status', route => route.fulfill({ json: {
    protocol: 1, role: 'home', state: 'ready', open: { root, engine: 'main' }, installations: 1,
  } }))
  await page.addInitScript(() => {
    const context = { id: 'primary', kind: 'primary' }
    const calls: string[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    Reflect.set(window, 'updateTest', { calls, publish: () => release() })
    Reflect.set(window, 'dinksterDesktop', {
      locale: async () => 'en', windowContext: async () => context, windowLayout: async () => ({ windows: [context] }),
      onWindowLayout: () => () => {}, takeDeepLinks: async () => [], onDeepLinkPending: () => () => {},
      connectionCredentials: async () => ({ custody: false, profiles: [] }),
      info: async () => ({ appVersion: '1.1.0', update: { state: 'health-required', healthAttempt: 'pending' } }),
      reportUpdateHealth: async ({ projectId, attempt }: { projectId: string; attempt: string }) => {
        calls.push('validating')
        await gate
        if (new URLSearchParams(location.search).get('dinksterProject') !== projectId) {
          calls.push('refused')
          throw new Error('The project is no longer current')
        }
        calls.push(`${projectId}:${attempt}`)
      },
    })
  })
  const calls = () => page.evaluate(() => window.updateTest.calls)
  await page.goto('/?dinksterProject=default')
  await expect.poll(calls).toEqual(['validating'])
  await page.getByTestId('app-shell-editor').getByTestId('updates-navigation').click()
  await expect(page).toHaveURL(/updates/)
  await page.evaluate(() => window.updateTest.publish({}))
  await expect.poll(calls).toEqual(['validating', 'refused'])
  await page.getByTestId('projects-page').getByRole('button', { name: 'Portable sketchbook', exact: true }).click()
  await expect.poll(calls).toEqual(['validating', 'refused', 'validating', 'default:pending'])
})

test('toolbar and Settings share Updates with metadata-only checks and separate download consent', async ({ page }, testInfo) => {
  await emptyHome(page)
  await page.route('**/supervisor/installations', route => route.fulfill({ json: { installations: [
    { root: '/installs/main', installationId: 'main', name: 'Main' },
    { root: '/installs/previous', installationId: 'main', name: 'Previous release' },
    { root: '/installs/experimental', installationId: 'experimental', name: 'Experimental' },
  ] } }))
  await page.addInitScript(() => {
    let current: DesktopInfo = { appVersion: '1.0.0', automaticChecks: true, automaticDownload: true, automaticInstall: false,
      update: { state: 'available', version: '1.1.0', detail: '', offerSha256: 'app-offer', checkedAt: '2026-12-27T08:00:00Z', totalBytes: 248000000, releaseNotes: 'Improves restart recovery.' },
      tools: { ownership: 'owned', state: 'available', runningVersion: '2.0.0', version: '2.1.0', offerSha256: 'manager-offer', detail: 'Adds support for restarting after an update without losing the open project.' } }
    const calls: string[] = []
    const listeners = new Set<(value: DesktopInfo) => void>()
    const publish = (patch: Partial<DesktopInfo>) => { current = { ...current, ...patch }; for (const listener of listeners) listener(current) }
    const context = { id: 'primary', kind: 'primary' as const }
    Reflect.set(window, 'dinksterDesktop', {
      locale: async () => 'en', info: async () => current,
      windowContext: async () => context, windowLayout: async () => ({ windows: [context] }),
      onWindowLayout: () => () => {}, takeDeepLinks: async () => [], onDeepLinkPending: () => () => {},
      connectionCredentials: async () => ({ custody: false, profiles: [] }),
      onInfo: (listener: (value: DesktopInfo) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
      checkForUpdates: async () => { calls.push('desktop-check') },
      downloadUpdate: async (offer: string) => { calls.push(`download:${offer}`); publish({ update: { ...current.update, state: 'downloading', downloadedBytes: 62000000 } }) },
      installUpdate: async () => { calls.push('desktop-install') },
      setAutomaticInstall: async (enabled: boolean) => { calls.push(`automatic:${enabled}`); publish({ automaticInstall: enabled }) },
      setAutomaticChecks: async (enabled: boolean) => { calls.push(`checks:${enabled}`); publish({ automaticChecks: enabled }) },
      setAutomaticDownload: async (enabled: boolean) => { calls.push(`auto-download:${enabled}`); publish({ automaticDownload: enabled }) },
      checkForToolsUpdates: async () => {
        calls.push('tools-check')
        if (current.update.lastCheckError) throw new Error('private diagnostic')
      },
      downloadAndRestartToolsUpdate: async (offer: string) => {
        calls.push(`tools-install:${offer}`)
        publish({ tools: { ...current.tools!, state: 'blocked', lastRestartError: 'private diagnostic' } })
        throw new Error('private diagnostic')
      },
      onUpdateRestart: () => () => {}, replyUpdateRestart: async () => {},
    })
    Reflect.set(window, 'updateTest', { calls, publish })
  })
  await page.goto('/?dinksterProject=default')
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  await page.getByTestId('app-shell').getByTestId('updates-navigation').click()
  await expect(page.getByTestId('projects-page').getByRole('heading', { name: 'Updates', exact: true })).toBeVisible()
  await page.getByTestId('projects-page').getByRole('button', { name: 'Portable sketchbook', exact: true }).click()
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  const viewport = page.viewportSize()!
  await page.setViewportSize({ width: 390, height: 900 })
  await expect(page.getByTestId('app-shell').getByTestId('updates-navigation')).toHaveCount(0)
  await page.getByTestId('dinkster-menu-button').click()
  await page.screenshot({ path: testInfo.outputPath('updates-menu-narrow-dark.png') })
  await page.locator('[data-item-id="updates"]').click()
  await expect(page.getByTestId('projects-page').getByRole('heading', { name: 'Updates', exact: true })).toBeVisible()
  await page.setViewportSize(viewport)
  await page.getByTestId('projects-page').getByRole('button', { name: 'Portable sketchbook', exact: true }).click()
  await page.getByTestId('app-shell-editor').getByTestId('settings-button').click()
  await page.getByRole('button', { name: 'Open Updates', exact: true }).click()
  const hub = page.getByTestId('projects-page')
  await expect(hub.getByRole('heading', { name: 'Updates', exact: true })).toBeVisible()
  await expect(hub.getByTestId('updates-navigation')).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/updates/)
  await hub.getByText('Update preferences', { exact: true }).click()
  const toggle = hub.getByRole('switch', { name: 'Install ready app updates on next startup', exact: true })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(hub.getByRole('switch', { name: 'Check automatically every 30 minutes', exact: true })).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: testInfo.outputPath('updates-default-dark.png') })
  expect(await page.evaluate(() => window.updateTest.calls)).toEqual([])
  await hub.getByRole('button', { name: 'Check for updates', exact: true }).click()
  await expect(hub.getByRole('status').filter({ hasText: 'App and manager check complete' })).toBeVisible()
  expect(await page.evaluate(() => window.updateTest.calls)).toEqual(['desktop-check', 'tools-check'])
  await hub.getByRole('button', { name: 'Download', exact: true }).click()
  await expect(hub.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0.25')
  await page.screenshot({ path: testInfo.outputPath('updates-downloading-dark.png') })
  await page.evaluate(() => window.updateTest.publish({ update: { state: 'ready', version: '1.1.0', detail: '', checkedAt: '2026-12-27T08:00:00Z' }, tools: { ownership: 'owned', state: 'bundled', runningVersion: '2.0.0', version: '2.1.0' } }))
  await expect(hub.getByText('Includes installation manager 2.1.0. No separate download is needed.', { exact: true })).toBeVisible()
  await expect(hub.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('updates-ready-bundled-dark.png') })
  await hub.getByRole('button', { name: 'Later', exact: true }).click()
  await expect(hub.getByRole('status').filter({ hasText: 'Update saved for later' })).toBeVisible()
  await expect(hub.getByRole('button', { name: 'Restart to update', exact: true })).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await hub.getByRole('switch', { name: 'Check automatically every 30 minutes', exact: true }).click()
  await expect(hub.getByRole('switch', { name: 'Check automatically every 30 minutes', exact: true })).toHaveAttribute('aria-checked', 'false')
  await hub.getByRole('switch', { name: 'Download desktop app updates automatically', exact: true }).click()
  await expect(hub.getByRole('switch', { name: 'Download desktop app updates automatically', exact: true })).toHaveAttribute('aria-checked', 'false')
  await page.evaluate(() => window.updateTest.publish({ tools: { ownership: 'owned', state: 'available', runningVersion: '2.0.0', version: '2.2.0', offerSha256: 'independent-offer', detail: 'Adds safe restart recovery.' } }))
  await hub.getByRole('button', { name: 'Review', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Update installation manager', exact: true })
  await expect(review).toContainText('Adds safe restart recovery.')
  await expect(review).toContainText('Shared by Main and Experimental.')
  await expect(review).toContainText('engines and node packs stay unchanged')
  await page.screenshot({ path: testInfo.outputPath('updates-manager-review-dark.png') })
  await review.getByRole('button', { name: 'Download and restart', exact: true }).click()
  await expect(hub.getByRole('alert')).toContainText('Manager restart paused.')
  await expect(hub.getByRole('button', { name: 'Review', exact: true })).toBeEnabled()
  await expect(hub).not.toContainText('private diagnostic')
  expect(await page.evaluate(() => window.updateTest.calls)).toEqual(['desktop-check', 'tools-check', 'download:app-offer', 'automatic:true', 'checks:false', 'auto-download:false', 'tools-install:independent-offer'])
  await page.screenshot({ path: testInfo.outputPath('updates-manager-blocked-dark.png') })
  await page.evaluate(() => window.updateTest.publish({ update: { state: 'ready', version: '1.1.0', detail: '', checkedAt: '2026-12-27T08:00:00Z', lastCheckError: 'private diagnostic' } }))
  await expect(hub.getByRole('alert')).toContainText('Showing saved results')
  await hub.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(hub.getByRole('button', { name: 'Check for updates', exact: true })).toBeEnabled()
  await expect(hub.getByRole('alert')).toHaveCount(1)
  await expect(hub).not.toContainText('private diagnostic')
  await page.setViewportSize({ width: 600, height: 800 })
  await page.screenshot({ path: testInfo.outputPath('updates-offline-narrow-dark.png') })
  await page.evaluate(() => window.updateTest.publish({ tools: { ownership: 'external', state: 'adopted', runningVersion: '', restartBlockedReason: 'Started outside Desktop' } }))
  await hub.getByRole('button', { name: 'Check for updates', exact: true }).click()
  expect(await page.evaluate(() => window.updateTest.calls.slice(-1))).toEqual(['desktop-check'])
  await expect(hub).toContainText('The manager was started outside Desktop')
  await expect(hub.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('updates-manager-external-dark.png') })
  await page.evaluate(() => window.updateTest.publish({ update: { state: 'current', detail: '' }, tools: { ownership: 'owned', state: 'idle', runningVersion: '2.0.0', restartBlockedReason: 'Development build' } }))
  await expect(hub).toContainText('Manager updates require an installed copy')
  await page.screenshot({ path: testInfo.outputPath('updates-manager-development-dark.png') })
  await hub.getByTestId('projects-place-projects').click()
  await expect(page).not.toHaveURL(/updates/)
  await hub.getByTestId('updates-navigation').click()
  await expect(hub.getByRole('heading', { name: 'Updates', exact: true })).toBeVisible()
  await page.reload()
  await expect(hub.getByRole('heading', { name: 'Updates', exact: true })).toBeVisible()
})

test('browser Updates keeps Desktop actions on the host and shares the Settings destination', async ({ page }, testInfo) => {
  await emptyHome(page)
  await page.goto('/')
  const hub = page.getByTestId('projects-page')
  await hub.getByTestId('updates-navigation').click()
  await expect(hub).toContainText('on the host that started Dinkster')
  await expect(hub.getByRole('switch')).toHaveCount(0)
  await expect(hub.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0)
  await expect(hub.getByRole('button', { name: 'Restart to update', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('updates-browser-dark.png') })
  await hub.getByTestId('settings-button').click()
  await page.getByRole('button', { name: 'Open Updates', exact: true }).click()
  await expect(hub.getByRole('heading', { name: 'Updates', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await hub.getByTestId('projects-place-installations').click()
  await expect(page).toHaveURL(/installations/)
  await page.reload()
  await expect(hub.getByTestId('projects-place-installations')).toHaveAttribute('aria-pressed', 'true')
  await hub.getByTestId('updates-navigation').click()
  await page.goBack()
  await expect(hub.getByTestId('projects-place-installations')).toHaveAttribute('aria-pressed', 'true')
})
