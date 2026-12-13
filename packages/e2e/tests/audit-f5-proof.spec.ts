import { expect, mockProjectPacks, nativeTest as test, type Page } from './fixtures.js'

const catalog = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { version: 'audit-f5-proof', schemaWire: 2 },
  packs: {},
  nodes: {},
}

async function prepare(page: Page): Promise<void> {
  await page.route(/\/api\/.*/, (route) => { throw new Error(`unexpected unmocked API request: ${route.request().url()}`) })
  await page.route('/api/account', (route) => route.fulfill({ json: { available: false, canStartSignIn: false, signInUnavailableReason: 'account-unavailable', signedIn: false, profile: null, signIn: { state: 'idle' } } }))
  await mockProjectPacks(page)
  await page.route('/api/library?scope=local&label=blueprint&project=default&limit=200', (route) => {
    expect(route.request().method()).toBe('GET')
    return route.fulfill({ json: { records: [], cursor: null } })
  })
  await page.route('/api/library?scope=local&label=workflow&project=default&limit=24', (route) => {
    expect(route.request().method()).toBe('GET')
    return route.fulfill({ json: { records: [], cursor: null } })
  })
  await page.route('/api/models/settings?project=default', (route) => {
    expect(route.request().method()).toBe('GET')
    return route.fulfill({ json: {
      settings: { version: 1, downloadLocation: null, locations: [] },
      locations: [], revision: 'audit-f5-proof', project: 'default', changesAllowed: true,
      restartRequired: false, pendingRemovals: [],
    } })
  })
  await page.route('/api/models/downloads?scope=local', (route) => {
    expect(route.request().method()).toBe('GET')
    return route.fulfill({ json: { instance: 'audit-f5-proof', jobs: [] } })
  })
  await page.route('/api/settings', (route) => route.fulfill({ json: { categories: { granted: [], available: [] }, settings: {} } }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: catalog }))
  await page.route('/api/nodes/provisional?project=default', (route) => route.fulfill({ status: 404 }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'proof' }, devices: [] } }))
  await page.route('/api/diagnostics', (route) => route.fulfill({ json: {} }))
  await page.route('/api/composition', (route) => route.fulfill({ json: { packs: {} } }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mounts: [] } }))
  await page.route('/api/assets/catalog?*', (route) => route.fulfill({ json: { assets: [] } }))
  await page.route('/api/principals', (route) => route.fulfill({ json: [] }))
  await page.route('/api/mounts/locations', (route) => route.fulfill({ json: { version: 1, downloadLocation: null, locations: [] } }))
  await page.route('/api/docs?kind=guide&limit=1', (route) => route.fulfill({ json: { docs: [] } }))
  await page.goto('/')
  await expect(page.getByTestId('settings-button')).toBeVisible()
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab !== undefined && 'status' in tab.store
  })
}

test('settings keep keyboard and focus behavior while extension policy prevents changes', async ({ page }) => {
  await prepare(page)
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)

  await page.getByTestId('settings-button').click()
  await page.getByRole('region', { name: 'Settings', exact: true }).getByRole('link', { name: 'Canvas', exact: true }).click()
  const setting = page.locator('[data-setting-id]', { hasText: 'Show dot grid' }).getByRole('switch')
  await expect(setting).toBeChecked()
  await page.keyboard.press('Tab')
  await setting.focus()
  await expect(setting).toBeFocused()
  await expect(setting).toHaveCSS('outline-style', 'solid')
  await setting.press('Enter')
  await expect(setting).toHaveAttribute('aria-checked', 'false')
  await setting.press('Space')
  await expect(setting).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Close Settings', exact: true }).click()

  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    ;(app.extensions as any).policy = { deny: ['proof.blocked'] }
    app.extensions.register({
      id: 'proof.blocked', displayName: 'Blocked proof pack',
      contributions: [{ id: 'proof.blocked.setting', category: 'setting', label: 'Blocked setting' }],
    }, (api) => api.setting('proof.blocked.setting', {
      id: 'proof.blocked.setting', name: 'Blocked setting', type: 'boolean', defaultValue: false,
    }))
  })
  await page.getByTestId('extensions-toggle').click()
  const pack = page.locator('[data-pack="proof.blocked"]')
  await expect(pack).toContainText('Turned off for this installation')
  await expect(pack.getByRole('switch')).toHaveCount(0)

  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
})
