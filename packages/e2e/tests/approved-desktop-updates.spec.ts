import { expect, test, type Page } from '../visual.js'
interface DesktopInfo {
  appVersion: string
  automaticInstall?: boolean
  update: { state: string; version?: string; detail: string }
  tools?: { state: string; runningVersion: string; version?: string }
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

test('Desktop and Stable Home tools keep separate explicit actions and Desktop-only startup opt-in', async ({ page }, testInfo) => {
  await emptyHome(page)
  await page.addInitScript(() => {
    let current: DesktopInfo = { appVersion: '1.0.0', update: { state: 'ready', version: '1.1.0', detail: '' }, tools: { state: 'idle', runningVersion: '2.0.0' } }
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
      installUpdate: async () => { calls.push('desktop-install') },
      setAutomaticInstall: async (enabled: boolean) => { calls.push(`automatic:${enabled}`); publish({ automaticInstall: enabled }) },
      checkForToolsUpdates: async () => { calls.push('tools-check'); publish({ tools: { state: 'checking', runningVersion: '2.0.0' } }) },
      installToolsUpdate: async () => { calls.push('tools-install'); publish({ tools: { state: 'blocked', runningVersion: '2.0.0', version: '2.1.0' } }) },
      onUpdateRestart: () => () => {}, replyUpdateRestart: async () => {},
    })
    Reflect.set(window, 'updateTest', { calls, publish })
  })
  await page.goto('/?dinksterProject=default')
  await page.getByTestId('settings-button').click()
  const section = page.getByRole('region', { name: 'Desktop updates', exact: true })
  await expect(section).toBeVisible()
  const toggle = section.getByRole('switch', { name: 'Install queued Desktop updates on startup', exact: true })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  const tools = section.locator('.dinkster-setting-row').filter({ hasText: 'Shared Home tools (Stable)' })
  await expect(tools).toContainText('Running version 2.0.0')
  await expect(tools.getByRole('button', { name: 'Restart to update', exact: true })).toHaveCount(0)
  await section.screenshot({ path: testInfo.outputPath('updates-default-off-dark.png') })
  await section.getByRole('button', { name: 'Later', exact: true }).click()
  await expect(section).toContainText('Version 1.1.0 is ready.')
  await expect(section.getByRole('button', { name: 'Restart to update', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => window.updateTest.calls)).toEqual([])
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await tools.getByRole('button', { name: 'Check for updates', exact: true }).click()
  await expect(tools).toContainText('Checking for Home tools updates...')
  await expect(toggle).toBeDisabled()
  await page.evaluate(() => window.updateTest.publish({ tools: { state: 'ready', runningVersion: '2.0.0', version: '2.1.0' } }))
  await expect(tools.getByRole('button', { name: 'Restart to update', exact: true })).toBeEnabled()
  await expect(tools).toContainText('Offered version 2.1.0')
  expect(await page.evaluate(() => window.updateTest.calls)).toEqual(['automatic:true', 'tools-check'])
  await section.screenshot({ path: testInfo.outputPath('updates-tools-ready-dark.png') })
  await tools.getByRole('button', { name: 'Restart to update', exact: true }).click()
  await expect(tools).toContainText('Home tools restart paused.')
  await expect(page.getByTestId('app-shell')).toBeVisible()
  await section.screenshot({ path: testInfo.outputPath('updates-tools-blocked-dark.png') })
  expect(await page.evaluate(() => window.updateTest.calls)).toEqual(['automatic:true', 'tools-check', 'tools-install'])
  await page.evaluate(() => window.updateTest.publish({ tools: { state: 'failed', runningVersion: '2.0.0', version: '2.1.0' } }))
  await expect(section.getByRole('alert')).toContainText('Home tools could not update.')
  await page.setViewportSize({ width: 800, height: 800 })
  await section.screenshot({ path: testInfo.outputPath('updates-tools-failed-dark.png') })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(await page.evaluate(() => window.updateTest.calls)).toEqual(['automatic:true', 'tools-check', 'tools-install', 'automatic:false'])
  await page.evaluate(() => window.updateTest.publish({ tools: { state: 'adopted', runningVersion: '' } }))
  await expect(tools).toContainText('Home was started outside Desktop')
  await expect(tools).not.toContainText('Running version')
  await expect(tools.getByRole('button', { name: 'Check for updates' })).toBeDisabled()
  await section.screenshot({ path: testInfo.outputPath('updates-tools-adopted-dark.png') })
})
