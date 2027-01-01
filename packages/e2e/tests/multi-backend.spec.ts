/**
 * Multi-backend execution through one shared store. The hosted harness exposes
 * the same native server through Vite and a managed Home, so these tests
 * exercise two real connections with distinct connection ids/base urls.
 *
 * Contract under test: tab targeting is per-tab view state, executions are
 * keyed by (connection, prompt), the rail groups by backend only when more
 * than one exists, and outputs always route through the execution's OWN
 * backend - including after that backend is removed.
 */
import { expect, executionDetails, productOption, test, type Page } from './fixtures.js'


const secondBackend = process.env['DINKSTER_E2E_HOME']
if (!secondBackend) throw new Error('Use the hosted backend-serial harness or set DINKSTER_E2E_HOME to the test Home')
const secondBackendLabel = new URL(secondBackend).host

async function chooseProject(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.backends.get()[1]?.workerCatalog.get().status)).toBe('ready')
  await page.getByRole('button', { name: 'Machines', pressed: true, exact: true }).click()
  await expect(page.getByTestId('backend-row').first()).toBeHidden()
  await page.getByTestId('run-machine').click()
  await page.getByText('Default (default)', { exact: true }).click({ timeout: 5000 })
}

/** Queue the active tab and wait until a new row reaches 'completed'. */
async function queueAndComplete(page: Page, expectedRows: number): Promise<void> {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.getByTestId('queue-button').click()
  const rows = page.getByTestId('execution-row')
  await expect(rows).toHaveCount(expectedRows, { timeout: 10_000 })
  await expect(rows.first().locator('.execution-status')).toHaveText('Completed', {
    timeout: 30_000,
  })
}

/** Add the second origin through the panel UI and wait for schemas. */
async function addSecondBackend(page: Page, url = secondBackend!): Promise<void> {
  await page.getByTestId('status-connection').click()
  await page.getByRole('button', { name: 'Add machine', exact: true }).click()
  await page.getByTestId('backend-url-input').fill(url)
  await page.getByTestId('backend-add').click()
  const rows = page.getByTestId('backend-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(1)).toContainText(/\d+ node types?/, { timeout: 15_000 })
  await expect(rows.nth(1)).toHaveAttribute('data-status', 'connected', { timeout: 15_000 })
}

const executionConnections = (page: Page) =>
  page.evaluate(() =>
    [...window.__dinksterTest!.app.store.executions.get().values()].map((e) => e.ref.connection),
  )

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
})

test('single backend omits targeting and execution groups but keeps its connection item', async ({ page }) => {
  await expect(page.getByTestId('tab-target')).toHaveCount(0)
  await expect(page.getByTestId('status-connection')).toContainText('Local')
  await expect(page.getByTestId('backend-group')).toHaveCount(0)
  // The panel still opens and shows the one (unremovable) default backend.
  await page.getByTestId('status-connection').click()
  await expect(page.getByTestId('backend-row')).toHaveCount(1)
  await expect(page.getByTestId('backend-remove')).toHaveCount(0)
})

test('an engine without Home admission can connect but cannot receive a project run', async ({ page }) => {
  const engine = process.env['DINKSTER_E2E_NATIVE_FRONTEND']!
  await addSecondBackend(page, engine)
  const rows = page.getByTestId('backend-row')
  await expect(rows.nth(1)).toHaveAttribute('data-status', 'connected', { timeout: 15_000 })
  // Targeting appears while the connection item keeps the active backend label.
  await expect(page.getByTestId('tab-target')).toBeVisible()
  await expect(page.getByTestId('status-connection').locator('.status-connection-name')).toHaveText('Local')
  // Duplicate registration is rejected (still 2 rows).
  await page.getByRole('button', { name: 'Add machine', exact: true }).click()
  await page.getByTestId('backend-url-input').fill(`${engine}/`)
  await page.getByTestId('backend-add').click()
  await expect(rows).toHaveCount(2)
  // Connection updates can arrive between opening the picker and choosing a machine.
  const target = page.getByTestId('tab-target')
  await target.click()
  await page.evaluate(() => window.__dinksterTest!.app.backendsTick.update(tick => tick + 1))
  await (await productOption(page, engine)).click()
  await expect(target).toHaveAttribute('data-selected-id', engine)
  const posts: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(jobs|project-runs)$/.test(request.url())) posts.push(request.url())
  })
  await page.getByTestId('queue-button').click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().map(p => p.code))).toContain('submit.destinationRequired')
  expect(posts).toEqual([])
})

test('tab targets are per tab; runs group by backend with distinct connections', async ({
  page,
}) => {
  await addSecondBackend(page)

  // Retarget the active tab; the other tab must stay on default.
  await chooseProject(page)
  const targets = await page.evaluate(() => [...window.__dinksterTest!.app.tabTargets.get().values()])
  expect(targets).toEqual([secondBackend])
  await expect(page.getByTestId('status-connection').locator('.status-connection-name')).toHaveText(secondBackendLabel)

  // Queue on the second origin, then retarget back to default and queue again.
  await queueAndComplete(page, 1)
  await page.getByTestId('run-machine').click()
  await page.getByTestId('run-machines').getByText('Local', { exact: true }).click()
  await queueAndComplete(page, 2)

  // Same server, same workflow - but two DISTINCT connection identities.
  const connections = await executionConnections(page)
  expect(new Set(connections).size).toBe(2)

  // The workflow-local rail groups its rows per backend without presenting
  // backend-wide queue depth as though it belonged to this workflow.
  const groups = page.getByTestId('backend-group')
  await expect(groups).toHaveCount(2)
  await expect(page.getByTestId('runs-panel').locator('.queue-remaining')).toHaveCount(0)
})

test('frozen views route outputs through the run backend, surviving removal', async ({ page }) => {
  const renditionUrls: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/values' && url.searchParams.has('rendition')) renditionUrls.push(url.href)
  })
  await addSecondBackend(page)
  await chooseProject(page)
  await queueAndComplete(page, 1)
  const run = await page.evaluate(() => [...window.__dinksterTest!.app.store.executions.get().values()][0]!.ref)
  expect(run.connection).toBe(secondBackend)

  // Open the frozen view of the second-origin run.
  await executionDetails(page.getByTestId('execution-row').first())
  await page.getByTestId('execution-row').first().locator('.execution-open').click()
  await expect(page.getByTestId('status-connection').locator('.status-connection-name')).toHaveText(secondBackendLabel)
  await page.getByRole('tab', { name: 'Runs', exact: true }).click()
  const image = page.getByTestId('runs-panel').locator('.output-thumbnail img').first()
  await expect.poll(() => image.evaluate((element) => ({
    width: (element as HTMLImageElement).naturalWidth, height: (element as HTMLImageElement).naturalHeight,
  })), { timeout: 15_000 }).toEqual({ width: 64, height: 64 })
  const src = await image.getAttribute('src')
  expect(src).toMatch(/^blob:/)
  expect(renditionUrls.length).toBeGreaterThan(0)

  // Removing the second origin keeps the history row and frozen image route.
  if (!await page.getByTestId('backends-panel').isVisible()) await page.getByTestId('status-connection').click()
  await page.getByTestId('backend-row').filter({ hasText: secondBackendLabel }).getByRole('button', { name: `Actions for ${secondBackendLabel}` }).click()
  await page.getByRole('menuitem', { name: 'Remove machine', exact: true }).click()
  await page.getByRole('button', { name: 'Remove machine', exact: true }).click()
  await expect(page.getByTestId('backend-row')).toHaveCount(1)
  await expect(page.getByTestId('tab-target')).toHaveCount(0) // single-backend again
  await expect(page.getByTestId('execution-row')).toHaveCount(1)
  await expect(page.getByTestId('backend-group')).toHaveText(`${secondBackend} - machine removed or disconnected`)
  await test.info().attach('Removed backend outputs', {
    body: await page.screenshot({ path: test.info().outputPath('removed-backend-outputs.png'), animations: 'disabled' }), contentType: 'image/png',
  })
  await expect(image).toHaveAttribute('src', /^blob:/)
  expect(await image.evaluate((element) => ({
    width: (element as HTMLImageElement).naturalWidth, height: (element as HTMLImageElement).naturalHeight,
  }))).toEqual({ width: 64, height: 64 })
  // Retained history also loads thumbnails for earlier jobs on each connection.
  // Select this job without filtering the origin so a reroute still fails.
  const runRenditions = renditionUrls.map(href => new URL(href))
    .filter(url => url.searchParams.get('jobId') === run.prompt)
  expect(runRenditions.length).toBeGreaterThan(0)
  for (const url of runRenditions) {
    expect(url.origin).toBe(secondBackend)
    expect(url.searchParams.get('jobId')).toBe(run.prompt)
    expect(['n0', 'n1']).toContain(url.searchParams.get('nodeId'))
  }
  // Removing the connection clears its mapping, not permission to reroute.
  const targets = await page.evaluate(() => window.__dinksterTest!.app.tabTargets.get().size)
  expect(targets).toBe(0)
})
