/** Library collections stay separate from execution history in Runs. */
import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test.beforeEach(async ({ page }) => { await mockProjectPacks(page) })

test('Library keeps the pack empty state and does not duplicate Runs history', async ({ page }) => {
  await page.route('/api/nodes*', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), packs: {} } })
  })
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await waitForWorkspaceReady(page)
  const library = page.getByTestId('library-overlay')
  await page.getByTestId('library-toggle').click()
  await expect(library).toBeVisible()
  await expect(library.getByTestId('collection-source').first()).toHaveAttribute('aria-pressed', 'true')
  const emptyPacks = library.getByTestId('collection-empty')
  await expect(emptyPacks).toContainText('No packs available')
  await expect(library.locator('[data-testid=collection-source][data-source=history]')).toHaveCount(0)
  await expect(library.locator('[data-testid=collection-source][data-source=runs]')).toHaveCount(0)
  await page.getByTestId('library-toggle').click()
  await expect(library).not.toBeVisible()
})

test('Library refresh keeps the reader away from an offscreen selected row', async ({ page }) => {
  const backend = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'
  const prefix = `reader-${crypto.randomUUID()}`
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const document = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  const upload = await page.request.post(`${backend}/api/assets`, { data: JSON.stringify(document) })
  expect(upload.status()).toBe(201)
  const { digest } = await upload.json() as { digest: string }
  const record = { scope: 'local', project: 'default', digest, mediaType: 'application/x-dinkster-workflow+json', labels: ['workflow'] }
  for (let i = 0; i < 30; i++) {
    const added = await page.request.post(`${backend}/api/library`, { data: { ...record, name: `${prefix}-${i}` } })
    expect(added.status()).toBe(201)
  }
  await page.getByTestId('library-toggle').click()
  const library = page.getByTestId('library-overlay')
  await library.locator('.dinkster-segment').filter({ hasText: /^Workflows$/ }).click()
  const search = library.getByTestId('collection-search')
  await search.fill(prefix)
  const entries = library.getByTestId('collection-entry')
  await expect(entries).toHaveCount(24)
  await library.getByTestId('collection-more').click()
  await expect(entries).toHaveCount(30)
  await entries.first().focus()
  await page.keyboard.press('ArrowDown')
  const selected = library.locator('[data-entry][aria-selected="true"]')
  await expect(selected).toHaveCount(1)
  const selectedId = await selected.getAttribute('data-entry')
  const viewport = library.getByTestId('collection-items')
  const top = await viewport.evaluate(async el => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2)
    return el.scrollTop
  })
  expect(top).toBeGreaterThan(0)
  const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/library'
    && new URL(response.url()).searchParams.get('q') === prefix)
  const added = await page.request.post(`${backend}/api/library`, { data: { ...record, name: 'Unrelated publication' } })
  expect(added.status()).toBe(201)
  await refresh
  await expect(search).toHaveAttribute('aria-busy', 'false')
  await expect(entries).toHaveCount(30)
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(top)
  await expect(search).toHaveValue(prefix)
  await expect(selected).toHaveAttribute('data-entry', selectedId!)
  await expect(selected).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => library.locator('[data-entry]:focus').getAttribute('data-entry')).not.toBe(selectedId)
  const focusedVisible = await library.locator('[data-entry]:focus').evaluate(el => {
    const row = el.getBoundingClientRect()
    const viewport = el.closest('.collection-items')!.getBoundingClientRect()
    return row.top >= viewport.top && row.bottom <= viewport.bottom
  })
  expect(focusedVisible).toBe(true)
})
