import { expect, nativeTest as test, setShellRegion, waitForWorkspaceReady, type Locator } from './fixtures.js'

test('mobile dock contents fit their sheets without changing desktop size preferences', async ({ page }, testInfo) => {
  const location = { id: 'Models', path: '/models', mode: 'read', visibility: 'always-on' }
  await page.routeWebSocket('**/api/events*', () => {})
  await page.route('/api/**', (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, packs: {}, nodes: {},
  } }))
  await page.route('/api/models/settings*', (route) => route.fulfill({ json: {
    settings: { version: 1, locations: [location], downloadLocation: null },
    locations: [{ ...location, mounts: ['models'], enabled: true, active: true }],
    revision: 'test', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
  } }))
  await page.route('/api/mounts', (route) => route.fulfill({ json: {
    mounts: [{ id: 'models', path: '/models', mode: 'read', state: 'ready' }],
  } }))
  await page.route('/api/mounts/models/entries*', (route) => route.fulfill({ json: {
    entries: ['a', 'b', 'c'].map((digest, index) => ({
      digest: `blake3:${digest.repeat(64)}`, name: 'landscape.safetensors', size: 1024 * (index + 1),
      mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: `models/${index}/landscape.safetensors`,
    })),
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page, 0)
  const preferences = () => page.evaluate(() => ({
    left: window.__dinksterTest!.app.settings.get<number>('shell.layout.left.width'),
    right: window.__dinksterTest!.app.settings.get<number>('shell.layout.right.width'),
  }))
  expect(await preferences()).toEqual({ left: 380, right: 300 })
  await page.getByTestId('library-toggle').click()
  await page.getByRole('radiogroup', { name: 'Library collection' }).getByText('Models', { exact: true }).click()
  const dock = page.getByTestId('dock-panel')
  const rail = page.getByRole('complementary', { name: 'Inspector panels' })
  const refresh = dock.getByRole('button', { name: 'Refresh', exact: true })
  await expect(refresh).toBeVisible()
  const fits = async (surface: Locator): Promise<void> => {
    await expect.poll(async () => surface.evaluate((element) => {
      const outer = element.getBoundingClientRect()
      const inner = element.querySelector(':scope > .dock-zone')!.getBoundingClientRect()
      return inner.left >= outer.left - 1 && inner.right <= outer.right + 1 &&
        outer.left >= 0 && outer.right <= window.innerWidth
    })).toBe(true)
  }
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await page.getByRole('radiogroup', { name: 'Library collection' }).getByText('Models', { exact: true }).click()
    await expect(refresh).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`dock-${width}.png`) })
    await testInfo.attach(`bounds-${width}`, { contentType: 'application/json', body: JSON.stringify(await dock.evaluate((element) => ({
      outer: element.getBoundingClientRect().toJSON(), inner: element.querySelector(':scope > .dock-zone')!.getBoundingClientRect().toJSON(),
    }))) })
    await fits(dock)
    await fits(rail)
    const box = (await refresh.boundingBox())!
    const edge = (await dock.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width)
    await expect(dock.getByText('3 versions', { exact: true })).toBeVisible()
    const total = (await dock.getByText('3 versions', { exact: true }).boundingBox())!
    expect(total.x + total.width).toBeLessThanOrEqual(edge.x + edge.width)
    await setShellRegion(page, 'right', false)
    await dock.getByRole('button').filter({ hasText: '3 versions' }).click()
    await dock.locator('.dinkster-models .dinkster-row-details .dinkster-row-main').first().click()
    const copy = dock.getByRole('button', { name: 'Copy name', exact: true })
    await expect(copy).toBeVisible()
    await copy.scrollIntoViewIfNeeded()
    const actions = (await copy.boundingBox())!
    expect(actions.x + actions.width).toBeLessThanOrEqual(edge.x + edge.width)
    await page.screenshot({ path: testInfo.outputPath(`facts-${width}.png`) })
    await refresh.click()
    await expect(dock.getByRole('region', { name: 'Models', exact: true })).toHaveAttribute('aria-busy', 'false')
    await setShellRegion(page, 'right', true)
    for (const side of ['left', 'right'] as const) {
      const surface = side === 'left' ? dock : rail
      await setShellRegion(page, side, false)
      await expect(surface).toBeHidden()
      await setShellRegion(page, side, true)
      await fits(surface)
    }
    expect(await preferences()).toEqual({ left: 380, right: 300 })
  }
  await page.reload()
  await waitForWorkspaceReady(page, 0)
  await fits(dock)
  await fits(rail)
  expect(await preferences()).toEqual({ left: 380, right: 300 })
})
