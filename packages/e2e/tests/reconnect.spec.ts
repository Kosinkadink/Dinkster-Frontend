/**
 * execution UX implementation reconnect + reconciliation suite, against a REAL backend:
 *
 *  - transport death -> 'reconnecting' -> 'connected', driven through the
 *    connection's own simulateConnectionLoss() (same codepath as a real drop)
 *  - a ghost execution (in-flight in the store, unknown to the server) is
 *    marked interrupted with an `execution.lost` diagnostic after reconnect
 *  - a real run whose events were missed during the gap still reaches
 *    'completed' (live resumption or history replay - both must converge)
 */
import { expect, test, type Page } from './fixtures.js'


test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected', { timeout: 15_000 })
})

const executionByPrompt = (page: Page, prompt: string) =>
  page.evaluate((prompt) => {
    const execs = window.__dinksterTest!.app.store.executions.get()
    for (const state of execs.values()) {
      if (state.ref.prompt === prompt) {
        return { status: state.status, errors: state.errors as { code?: string; severity?: string }[] }
      }
    }
    return undefined
  }, prompt)

test('recovers live events and keeps the draft when a restart invalidates the browser binding', async ({ page }) => {
  const editor = await page.evaluateHandle(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    await app.renameTab(tab.id, 'Unsaved draft')
    return app
  })
  await page.context().addCookies([{
    name: 'dinkster_account', value: 'expired-test-binding', url: page.url(), httpOnly: true, sameSite: 'Strict',
  }])
  const refused = await page.request.get('/memory/status')
  expect(refused.status()).toBe(401)
  expect(await refused.json()).toMatchObject({ error: 'account-session-ended' })
  await page.evaluate(() => window.__dinksterTest!.app.connection.simulateConnectionLoss())
  // 500ms backoff makes the intermediate state observable.
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'reconnecting')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected', { timeout: 15_000 })
  expect((await page.request.get('/memory/status')).ok()).toBe(true)
  expect(await page.evaluate(app => window.__dinksterTest!.app === app, editor)).toBe(true)
  await expect(page.getByRole('tab', { name: 'Unsaved draft, unsaved changes' })).toHaveAttribute('aria-selected', 'true')
})

test('marks a server-unknown in-flight execution lost after reconnect', async ({ page }) => {
  await page.evaluate(() => {
    const t = window.__dinksterTest!
    // A run the server has never heard of: no /history entry, not in /queue.
    t.app.store.apply({
      kind: 'started',
      execution: { connection: 'local', prompt: 'ghost-e2e-reconnect' },
      timestamp: Date.now(),
    })
    t.app.connection.simulateConnectionLoss()
  })
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected', { timeout: 15_000 })
  await expect
    .poll(async () => (await executionByPrompt(page, 'ghost-e2e-reconnect'))?.status, { timeout: 10_000 })
    .toBe('interrupted')
  const state = await executionByPrompt(page, 'ghost-e2e-reconnect')
  expect(state!.errors).toHaveLength(1)
  expect(state!.errors[0]!.code).toBe('execution.lost')
  expect(state!.errors[0]!.severity).toBe('warning')
})

test('a run queued right before a drop still converges to completed', async ({ page }) => {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  // A click starts compilation. Drop synchronously on the first in-flight state,
  // before a fast job can finish and after there is a run to reconcile.
  const dropped = await page.evaluateHandle(() => {
    const { store, connection } = window.__dinksterTest!.app
    const result = { prompt: '' }
    const stop = store.executions.subscribe(() => {
      const run = [...store.executions.get().values()].find(e => e.status === 'queued' || e.status === 'running')
      if (!run) return
      stop()
      result.prompt = run.ref.prompt
      connection.simulateConnectionLoss()
    })
    return result
  })
  await page.getByTestId('queue-button').click()
  const row = page.getByTestId('execution-row').first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  const { prompt } = await dropped.jsonValue()
  expect(prompt).not.toBe('')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected', { timeout: 15_000 })
  await expect(row.locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  expect((await executionByPrompt(page, prompt))?.status).toBe('completed')
})
