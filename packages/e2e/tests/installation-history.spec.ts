import { expect, test, waitForProductFonts } from '../visual.js'

test('installation history expands independently of review and restore', async ({ page }, testInfo) => {
  const root = '/installs/Main'
  const history = ['0.0.24', '0.0.25', '0.0.25'].map((version, index) => ({
    id: index + 1, generation: index + 1, reason: index ? 'update' : 'setup',
    timestamp: `2026-12-${20 + index}T12:34:00Z`,
    snapshot: { engine: { version }, metadata: {
      'installed-wheels.json': JSON.stringify({ wheels: [{ filename: 'dinkster_frontend-0.1.2-py3-none-any.whl' }] }),
      'dinkster.lock': JSON.stringify({ packs: [{ pack: 'dinkster-video', version: `1.0.${index}` }] }),
    } },
  }))
  const writes: string[] = []
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.route('**/supervisor/**', route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') writes.push(path)
    if (path === '/supervisor/status') return route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 1 } })
    if (path === '/supervisor/installations') return route.fulfill({ json: { installations: [{ root, name: 'Main' }] } })
    if (path.endsWith('/facts')) return route.fulfill({ json: { root, environmentId: root, host: { kind: 'local' }, current: 3,
      build: { version: '0.0.25', source: 'published', channel: 'stable', variant: 'linux-cpu', label: 'CPU only' }, engines: [] } })
    if (path.endsWith('/history')) return route.fulfill({ json: { current: 3, history } })
    if (path.endsWith('/space')) return route.fulfill({ json: { space: { allocatedBytes: 42424242 } } })
    if (path.endsWith('/usage')) return route.fulfill({ json: { projects: 2 } })
    if (path.endsWith('/sandbox/readiness')) return route.fulfill({ json: { sandboxPacks: false, available: true } })
    if (path.endsWith('/packs')) return route.fulfill({ json: { available: true, packs: [] } })
    if (path.endsWith('/update')) return route.fulfill({ json: { activeJob: null, plan: {
      id: 'main', root, version: '0.0.26', sourceChannel: 'stable', channel: 'stable', stale: false, refusal: null,
      components: [{ kind: 'engine', name: 'dinkster', current: { version: '0.0.25' }, target: { version: '0.0.26' }, changed: true }],
    } } })
    return route.fulfill({ json: { activeJob: null } })
  })
  await page.route('**/api/**', route => route.fulfill({ json: new URL(route.request().url()).pathname === '/api/principals'
    ? [{ principalId: 'local', kind: 'person', categories: {}, self: true }] : { items: [], records: [], cursor: null } }))
  await page.goto('/')
  await page.getByTestId('projects-place-installations').click()
  const list = page.getByRole('list', { name: 'History' })
  const event = list.getByRole('button', { name: /Updated software/ })
  await expect(event).toContainText('1.0.1 \u2192 1.0.2')
  const localTime = await page.evaluate(() => new Date('2026-12-22T12:34:00Z').toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }))
  await expect(event.locator('time')).toHaveText(localTime)
  await event.click()
  await expect(list.getByRole('table')).toContainText('0.1.2')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const review = page.getByRole('button', { name: '1 update available' })
  for (const width of [1440, 900, 390]) {
    await page.setViewportSize({ width, height: 900 })
    if (!await event.isVisible()) await page.locator('[data-project-selection]').first().click()
    await list.scrollIntoViewIfNeeded()
    await expect(review).toBeInViewport({ ratio: 1 })
    await waitForProductFonts(page)
    await page.screenshot({ path: testInfo.outputPath(`history-${width}.png`) })
  }
  await review.click()
  await expect(page.getByRole('dialog')).toContainText('0.0.26')
  expect(writes).toEqual([])
})
