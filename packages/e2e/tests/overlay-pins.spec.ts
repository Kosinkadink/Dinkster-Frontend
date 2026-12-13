/**
 * execution UX implementation concurrent-execution UX: per-live-tab execution-overlay binding. A live
 * tab follows its lineage's newest run by default; pinning binds its canvas
 * overlay (progress/errors/previews/outputs) to one explicit run until the
 * user follows latest again. Pins are per tab and never cross lineages.
 * Runs against a REAL backend: every execution here is an actual prompt.
 */
import { executionDetails, expect, test, type Page } from './fixtures.js'

/** Queue the active tab and wait until the newest row reaches 'completed'. */
async function queueAndComplete(page: Page): Promise<void> {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.getByTestId('queue-button').click()
  const row = page.getByTestId('execution-row').first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await expect(row.locator('.run-row-line .execution-status')).toHaveText('Completed', { timeout: 30_000 })
}

const switchTab = (page: Page, title: string) =>
  page.getByTestId('tab-bar').locator('.tab', { hasText: title }).click()

/** The bridge's view of the pin map, as {tabId: promptId}. */
const pinsSnapshot = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...window.__dinksterTest!.app.overlayPins.get()].map(([tabId, ref]) => [tabId, ref.prompt]),
    ),
  )

/** Whether the active live tab's overlay follows the newest run or a pin. */
const overlayMode = (page: Page) =>
  page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return app.overlayPins.get().has(app.activeTab()!.id) ? 'pinned' : 'latest'
  })

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
})

test('pin holds an older run through new submissions; follow-latest releases it', async ({
  page,
}) => {
  await queueAndComplete(page)
  await queueAndComplete(page)

  const rows = page.getByTestId('execution-row')
  await expect(rows).toHaveCount(2)
  // Unpinned: the newest row is what the live tab's overlay shows.
  await expect((await executionDetails(rows.nth(0))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'false')
  await expect((await executionDetails(rows.nth(1))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => overlayMode(page)).toBe('latest')

  // Pin the OLDER run. The pin control must not open a frozen view.
  const tabCount = await page.getByTestId('tab-bar').locator('.tab').count()
  await (await executionDetails(rows.nth(1))).getByTestId('execution-pin').click()
  await expect(page.getByTestId('tab-bar').locator('.tab')).toHaveCount(tabCount)
  await expect((await executionDetails(rows.nth(1))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'true')
  await expect((await executionDetails(rows.nth(0))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => overlayMode(page)).toBe('pinned')

  // A NEW run must not steal the overlay from the pin.
  await queueAndComplete(page)
  await expect(rows).toHaveCount(3)
  await expect((await executionDetails(rows.nth(2))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'true')
  await expect((await executionDetails(rows.nth(0))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => overlayMode(page)).toBe('pinned')

  // Follow latest: the newest run overlays again.
  await (await executionDetails(rows.nth(2))).getByTestId('execution-pin').click()
  await expect.poll(() => overlayMode(page)).toBe('latest')
  await expect((await executionDetails(rows.nth(0))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'false')
  await expect((await executionDetails(rows.nth(2))).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'false')
  expect(await pinsSnapshot(page)).toEqual({})
})

test('pins are per tab, keyed to the run lineage, and survive tab switches', async ({ page }) => {
  // One run per lineage: Basic first, then Subgraph.
  await queueAndComplete(page)
  await switchTab(page, 'Subgraph')
  await queueAndComplete(page)

  const rows = page.getByTestId('execution-row')
  await expect(rows).toHaveCount(1)
  await expect(rows.first().locator('.run-row-name')).toHaveText('Subgraph')

  // The Subgraph queue cannot expose Basic controls. Switch to Basic before
  // pinning its run, then prove the pin remains isolated across tab changes.
  await switchTab(page, 'Basic')
  await expect(rows).toHaveCount(1)
  await expect(rows.first().locator('.run-row-name')).toHaveText('Basic')
  await (await executionDetails(rows.first())).getByTestId('execution-pin').click()
  await expect((await executionDetails(rows.first())).getByTestId('execution-pin')).toHaveAttribute('aria-pressed', 'true')
  const basicTabId = await page.evaluate(
    () => window.__dinksterTest!.app.tabs.get().find((t) => !t.execution && t.title === 'Basic')!.id,
  )
  expect(Object.keys(await pinsSnapshot(page))).toEqual([basicTabId])

  // The Subgraph tab still follows ITS latest, unaffected.
  await switchTab(page, 'Subgraph')
  await expect(rows.first().locator('.run-row-name')).toHaveText('Subgraph')
  await expect.poll(() => overlayMode(page)).toBe('latest')

  // Switching back to Basic finds the pin still held.
  await switchTab(page, 'Basic')
  await expect.poll(() => overlayMode(page)).toBe('pinned')

  // The explicit Open action opens the frozen view without changing the pin.
  await rows.first().locator('.execution-open').click()
  await expect(page.getByTestId('tab-bar').locator('.tab[data-frozen="true"].active')).toHaveCount(1)
  await expect(page.getByTestId('frozen-banner')).toBeVisible()
})
