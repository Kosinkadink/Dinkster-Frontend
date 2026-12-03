import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chooseLibrarySource, expect, selectProductOption, nativeTest as test, type Page } from './fixtures.js'

const MOCK = 'http://templates.test'
const proofDir = process.env['DINKSTER_TEMPLATE_PROOF_DIR']
if (proofDir !== undefined) mkdirSync(proofDir, { recursive: true })
const TEMPLATE_DOC = {
  format: 'dinkster-workflow', formatVersion: 1, lineage: 'template-lineage', root: 'g0',
  graphs: { g0: { id: 'g0', name: 'Template', nodes: {
    expectedA: { id: 'expectedA', type: 'demo.node', values: {} },
    expectedB: { id: 'expectedB', type: 'demo.node', values: {} },
  }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
  view: { graphs: { g0: { nodes: {
    expectedA: { position: { x: 0, y: 0 } }, expectedB: { position: { x: 200, y: 0 } },
  } } } },
}

async function openTemplatesPanel(page: Page): Promise<void> {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/diagnostics', (route) => route.fulfill({ json: {} }))
  await page.route('/api/settings', (route) => route.fulfill({ json: {
    features: { templates: { enabled: false } }, categories: { granted: [], available: [] }, settings: {},
  } }))
  await page.routeWebSocket('**/api/events*', () => {})
  await page.route(`${MOCK}/api/settings`, (route) => route.fulfill({ json: {
    features: { templates: { enabled: true } },
    categories: { granted: [], available: [] }, settings: {},
  } }))
  await page.route(`${MOCK}/api/mounts`, (route) => route.fulfill({ json: { mounts: [] } }))
  await page.route(`${MOCK}/api/nodes*`, (route) => void route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 },
    packs: { demo: { displayName: 'Demo Pack', assets: [{ id: 'model', name: 'Demo Model', digest: 'blake3:x', kind: 'model/checkpoint', size: 1024 }] } },
    nodes: { 'demo.node': { displayName: 'Demo Node', pack: 'demo', signature: 's', body: [] } },
  } }))
  await page.route(`${MOCK}/api/templates*`, (route) => {
    const q = new URL(route.request().url()).searchParams.get('q')?.toLowerCase() ?? ''
    const rows = [
      { pack: 'demo', id: 'starter', name: 'Stable Diffusion 1.5', description: 'Two expected nodes', tags: ['image', 'sd15'], assets: ['model'], digest: 'sha256:a' },
      { pack: 'demo', id: 'audio', name: 'Audio Flow', digest: 'sha256:b' },
    ].filter((row) => JSON.stringify(row).toLowerCase().includes(q))
    void route.fulfill({ json: { templates: rows } })
  })
  await page.route(`${MOCK}/api/assets/guess`, async (route) => {
    const request = route.request().postDataJSON() as { names: string[] }
    await route.fulfill({
      json: { matches: request.names.map((query) => ({ query, candidates: [] })) },
    })
  })
  await page.route(`${MOCK}/api/packs/demo/templates/starter`, (route) => void route.fulfill({ json: TEMPLATE_DOC }))

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app !== undefined)).toBe(true)
  await page.getByTestId('status-connection').click()
  await page.getByRole('button', { name: 'Add backend', exact: true }).click()
  await page.getByTestId('backend-url-input').fill(MOCK)
  await page.getByTestId('backend-add').click()
  await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
  const library = page.getByTestId('library-overlay')
  if (!await library.isVisible()) await page.getByTestId('library-toggle').click()
  await expect(library).toBeVisible()
  await chooseLibrarySource(page, 'templates')
  await expect(library.getByTestId('collection-entry')).toHaveCount(2)
}

test('searches templates and opens the body as a new document', async ({ page }) => {
  await openTemplatesPanel(page)
  const library = page.getByTestId('library-overlay')
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  const starter = library.getByRole('option', { name: /Stable Diffusion 1.5/ })
  await expect(starter).not.toHaveAttribute('title')
  await expect(starter).toContainText('From Demo Pack')
  await library.getByTestId('collection-search').fill('SD 1.5')
  const search = library.getByTestId('collection-search')
  const clearSearch = library.getByRole('button', { name: 'Clear search templates', exact: true })
  await expect(clearSearch).toBeVisible()
  await expect(search).toHaveAttribute('type', 'search')
  await expect(search).toHaveAttribute('role', 'combobox')
  await expect(clearSearch).toHaveCount(1)
  await search.focus()
  await page.keyboard.press('Tab')
  await expect(clearSearch).toBeFocused()
  await page.keyboard.press('Space')
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await expect(clearSearch).toHaveCount(0)
  await search.fill('SD 1.5')
  await search.press('Escape')
  await expect(search).toHaveValue('')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
  await search.fill('SD 1.5')
  await expect(library.getByTestId('collection-entry')).toHaveCount(1)
  if (proofDir !== undefined) {
    await page.getByTestId('library-overlay').screenshot({
      path: join(proofDir, 'library-template-search-sd15.png'),
      animations: 'disabled',
    })
  }
  await library.getByTestId('collection-entry').click()
  const rail = library.getByTestId('library-detail-rail')
  await expect(rail).toContainText('Two expected nodes')
  await expect(rail).toContainText('Demo Model')
  await rail.getByTestId('library-detail-action').filter({ hasText: 'Open template' }).click()
  await expect(page.getByTestId('library-overlay')).not.toBeVisible()
  expect(await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes))).toEqual(['expectedA', 'expectedB'])
})
