import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chooseLibrarySource, expect, nativeTest as test, type Locator, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_LIBRARY_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

type TemplateMode = 'ready' | 'loading' | 'empty' | 'error'

const packs = Object.fromEntries(Array.from({ length: 32 }, (_, index) => {
  const suffix = String(index + 1).padStart(2, '0')
  const id = index === 15 ? `pack-${suffix}-${'long-identity-'.repeat(5)}tail` : `pack-${suffix}`
  return [id, {
    displayName: index === 15 ? `Fixture Pack ${suffix} with a deliberately long identity and descriptive title` : `Fixture Pack ${suffix}`,
    abbr: `P${suffix}`,
    version: `1.${index}.0`,
    source: 'registry:fixture',
    publisher: 'Dinkster visual fixture',
    artifactDigest: `blake3:${(index + 1).toString(16).padStart(64, '0')}`,
    assets: [{ id: 'model', name: `Fixture model ${suffix}`, digest: `blake3:${(index + 40).toString(16).padStart(64, '0')}`, kind: 'model/checkpoint', size: 4096 + index }],
  }]
}))

const nodes = Object.fromEntries(Object.keys(packs).map((pack, index) => [`fixture.node.${index}`, {
  displayName: `Fixture Node ${index + 1}`,
  pack,
  signature: `fixture-${index}`,
  body: [],
}]))

const templates = Array.from({ length: 32 }, (_, index) => {
  const suffix = String(index + 1).padStart(2, '0')
  return {
    pack: index === 15 ? Object.keys(packs)[15] : `pack-${suffix}`,
    id: index === 15 ? `template/${'long-identity-'.repeat(5)}tail` : `template-${suffix}`,
    name: index === 15 ? `Fixture Template ${suffix} with a deliberately long title for containment proof` : `Fixture Template ${suffix}`,
    description: index === 15 ? 'Long metadata remains readable and selectable without overlapping the action or source controls.' : `Template fixture ${suffix}`,
    tags: ['fixture', index % 2 === 0 ? 'image' : 'audio'],
    assets: ['model'],
    digest: `blake3:${(index + 80).toString(16).padStart(64, '0')}`,
  }
})

async function installFixture(page: Page): Promise<{
  setTemplateMode(mode: TemplateMode): void
  releaseTemplates(): void
  templateRequestCount(): number
}> {
  let templateMode: TemplateMode = 'ready'
  let templateRequests = 0
  let release: (() => void) | undefined

  await page.routeWebSocket('**/api/events*', () => {})
  await page.route('/api/mounts', (route) => route.fulfill({ json: { mounts: [] } }))
  await page.route('/api/assets/guess', (route) => {
    const request = route.request().postDataJSON() as { names: string[] }
    return route.fulfill({ json: {
      matches: request.names.map((query) => ({ query, candidates: [] })),
    } })
  })
  await page.route('/api/settings', (route) => route.fulfill({ json: {
    features: { templates: { enabled: true } },
    categories: { granted: [], available: [] },
    settings: {},
  } }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'fixture has no supervisor' }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('/api/history/runs*', (route) => route.fulfill({ json: { records: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'library-panel-proof', schemaWire: 2 },
    packs,
    nodes,
  } }))
  await page.route('/api/library*', (route) => route.fulfill({ json: { records: [
    {
      id: `workflow/${'long-identity-'.repeat(4)}tail`,
      scope: 'local',
      name: 'Saved workflow with exact provenance',
      digest: `blake3:${'d'.repeat(64)}`,
      mediaType: 'application/vnd.dinkster.workflow+json',
      labels: ['workflow', 'fixture'],
      created: 1_755_345_600,
      modified: 1_755_349_200,
      revision: 7,
      folder: 'proof/long/folder',
    },
  ] } }))
  await page.route('/api/templates*', async (route) => {
    templateRequests += 1
    if (templateMode === 'loading') {
      await new Promise<void>((resolve) => { release = resolve })
    }
    if (templateMode === 'error') {
      await route.fulfill({ status: 503, body: 'fixture template catalog unavailable' })
      return
    }
    const url = new URL(route.request().url())
    const query = (url.searchParams.get('q') ?? '').toLocaleLowerCase()
    const pack = url.searchParams.get('pack')
    const filtered = templateMode === 'empty'
      ? []
      : templates.filter((template) =>
          (pack === null || template.pack === pack) && JSON.stringify(template).toLocaleLowerCase().includes(query),
        )
    const secondPage = url.searchParams.get('cursor') === 'template-page-2'
    await route.fulfill({ json: {
      templates: secondPage ? filtered.slice(24) : filtered.slice(0, 24),
      ...(!secondPage && filtered.length > 24 ? { cursor: 'template-page-2' } : {}),
    } })
  })

  return {
    setTemplateMode(mode) { templateMode = mode },
    releaseTemplates() { release?.(); release = undefined },
    templateRequestCount() { return templateRequests },
  }
}

async function capture(page: Page, name: string): Promise<void> {
  if (!proofDir) return
  await page.mouse.move(1200, 400)
  await page.evaluate(() => {
    document.querySelector('.shell')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  })
  await expect(page.getByTestId('app-tooltip')).toBeHidden()
  await page.screenshot({ path: join(proofDir, `${name}.png`), animations: 'disabled', fullPage: true })
}

async function selectSource(page: Page, id: string): Promise<void> {
  await chooseLibrarySource(page, id)
}

/** Scrolls to the end of the list until it holds `count` rows. */
async function scrollToEnd(library: Locator, count: number): Promise<void> {
  await expect.poll(async () => {
    await library.getByTestId('collection-items').evaluate((element) => { element.scrollTop = element.scrollHeight })
    return library.getByTestId('collection-entry').count()
  }).toBe(count)
}

async function copyDetails(page: Page, expected: Record<string, unknown>): Promise<void> {
  await page.evaluate(() => navigator.clipboard.writeText(''))
  await page.getByTestId('library-detail-rail').getByRole('button', { name: 'Item actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Copy details', exact: true }).click()
  await expect.poll(async () => {
    const text = await page.evaluate(() => navigator.clipboard.readText())
    return text === '' ? null : JSON.parse(text)
  }).toMatchObject(expected)
}

test('Library content keeps diagnostics copyable, states, overflow, and responsive access', async ({ page }) => {
  const fixture = await installFixture(page)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto('/')
  const library = page.getByTestId('library-overlay')
  if (!await library.isVisible()) await page.getByTestId('library-toggle').click()
  await expect(library).toBeVisible()
  await page.getByTestId('dock-resize').focus()
  await page.keyboard.press('End')
  await expect(library.locator('.library-backend-context')).toContainText(/Dinkster - (connected|reconnecting)/)
  await selectSource(page, 'packs')
  await expect.poll(() => library.getByTestId('collection-entry').count()).toBeGreaterThanOrEqual(24)
  await scrollToEnd(library, 32)
  const lastPack = library.getByRole('option', { name: 'Fixture Pack 32', exact: true })
  await lastPack.scrollIntoViewIfNeeded()
  await expect(lastPack).toBeInViewport()

  const pack = library.getByRole('option', { name: /deliberately long identity/ })
  await pack.scrollIntoViewIfNeeded()
  await pack.click()
  await pack.focus()
  await expect(pack).toHaveAttribute('aria-selected', 'true')
  await pack.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await expect(library.getByTestId('library-detail-rail')).not.toContainText('registry:fixture')
  await expect(library.getByTestId('library-detail-rail')).not.toContainText(/long-identity-.*tail/)
  await copyDetails(page, {
    packId: Object.keys(packs)[15],
    source: 'registry:fixture',
    version: '1.15.0',
    artifactDigest: `blake3:${'10'.padStart(64, '0')}`,
  })
  await expect(pack).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await library.getByTestId('collection-search').focus()
  await capture(page, 'after-library-packs-selected-overflow-1600x950')

  await page.setViewportSize({ width: 1366, height: 768 })
  fixture.setTemplateMode('loading')
  await selectSource(page, 'templates')
  await expect(library.getByTestId('library-source-transition')).toContainText('Loading templates')
  await expect(library.getByRole('option', { name: /Fixture Pack 01/ })).toBeHidden()
  const transitionSearch = library.getByTestId('collection-search')
  await expect(transitionSearch).toHaveAttribute('aria-label', 'Search templates')
  const transitionDescriptionId = await transitionSearch.getAttribute('aria-describedby')
  const transitionResultsId = await transitionSearch.getAttribute('aria-controls')
  expect(transitionDescriptionId).not.toBeNull()
  expect(transitionResultsId).not.toBeNull()
  await expect(library.locator(`[id="${transitionDescriptionId}"]`)).toContainText('Loading templates')
  await expect(library.locator(`[id="${transitionDescriptionId}"]`)).not.toContainText('entry in Templates')
  await expect(library.locator(`[id="${transitionResultsId}"]`)).toHaveAttribute('aria-label', 'Templates results')
  await expect(library.locator(`[id="${transitionResultsId}"]`)).toHaveAttribute('aria-busy', 'true')
  await expect(library.locator(`[id="${transitionResultsId}"]`)).not.toContainText('Fixture Pack 01')
  await expect(library.getByTestId('collection-items')).toHaveAttribute('aria-hidden', 'true')
  await capture(page, 'after-library-source-transition-1366x768')
  fixture.setTemplateMode('ready')
  fixture.releaseTemplates()
  await expect.poll(() => library.getByTestId('collection-entry').count()).toBeGreaterThanOrEqual(24)
  await expect(transitionSearch).not.toHaveAttribute('aria-describedby', transitionDescriptionId!)
  await expect(transitionSearch).not.toHaveAttribute('aria-controls', transitionResultsId!)
  await expect(library.getByTestId('collection-items')).not.toHaveAttribute('aria-hidden', 'true')
  await scrollToEnd(library, 32)
  const template = library.getByRole('option', { name: /deliberately long title/ })
  await template.scrollIntoViewIfNeeded()
  await template.click()
  await template.focus()
  await template.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await expect(library.getByTestId('library-detail-action')).toHaveText('Open template')
  await expect(library.getByTestId('library-detail-rail')).not.toContainText('blake3:')
  await copyDetails(page, {
    id: templates[15]!.id,
    pack: Object.keys(packs)[15],
    digest: `blake3:${(95).toString(16).padStart(64, '0')}`,
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await library.getByTestId('collection-search').focus()
  await capture(page, 'after-library-templates-selected-1366x768')
  await library.getByTestId('library-detail-rail').evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(library.getByTestId('library-detail-action')).toBeInViewport()
  await library.getByTestId('library-detail-action').focus()
  await capture(page, 'after-library-templates-detail-tail-1366x768')

  await selectSource(page, 'workflows')
  const workflow = library.getByRole('option', { name: /Saved workflow with exact provenance/ })
  await expect(workflow).toBeVisible()
  await workflow.focus()
  await workflow.press('Home')
  await expect(workflow).toHaveAttribute('aria-selected', 'true')
  await expect(library.getByTestId('library-detail-rail')).not.toContainText('application/vnd.dinkster.workflow+json')
  await expect(library.getByTestId('library-detail-rail')).not.toContainText('rev 7')
  await copyDetails(page, {
    id: `workflow/${'long-identity-'.repeat(4)}tail`,
    digest: `blake3:${'d'.repeat(64)}`,
    mediaType: 'application/vnd.dinkster.workflow+json',
    revision: 7,
  })
  await capture(page, 'after-library-workflow-provenance-1366x768')

  await selectSource(page, 'templates')
  await expect.poll(() => library.getByTestId('collection-entry').count()).toBeGreaterThanOrEqual(24)

  const search = library.getByTestId('collection-search')
  await search.fill('definitely-no-template')
  await expect(library.locator('[data-collection-state="no-match"]')).toContainText('No matching templates')
  await search.focus()
  await capture(page, 'after-library-no-match-1366x768')

  fixture.setTemplateMode('loading')
  await search.fill('')
  await expect(library.locator('[data-collection-state="loading"]')).toContainText('Loading templates')
  await capture(page, 'after-library-loading-1366x768')
  fixture.setTemplateMode('ready')
  fixture.releaseTemplates()
  await expect.poll(() => library.getByTestId('collection-entry').count()).toBeGreaterThanOrEqual(24)

  fixture.setTemplateMode('error')
  await selectSource(page, 'packs')
  await selectSource(page, 'templates')
  await expect(library.locator('[data-collection-state="error"]')).toContainText('Could not load templates')
  await expect(library.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled()
  await capture(page, 'after-library-error-1366x768')

  fixture.setTemplateMode('empty')
  await library.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(library.locator('[data-collection-state="empty"]')).toContainText('No templates available')
  await capture(page, 'after-library-empty-1366x768')
  fixture.setTemplateMode('ready')

  await selectSource(page, 'packs')
  await selectSource(page, 'templates')
  await expect.poll(() => library.getByTestId('collection-entry').count()).toBeGreaterThanOrEqual(24)
  await page.setViewportSize({ width: 390, height: 844 })
  const sourceTabs = library.getByTestId('library-source-tabs')
  await expect(sourceTabs.getByRole('combobox')).toBeVisible()
  await selectSource(page, 'packs')
  await expect.poll(() => library.getByTestId('collection-entry').count()).toBeGreaterThanOrEqual(24)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await capture(page, 'after-library-connected-narrow-390x844')

  await page.setViewportSize({ width: 1366, height: 768 })
  await page.getByTestId('dock-resize').focus()
  await page.keyboard.press('Home')
  await page.evaluate(() => { document.documentElement.style.zoom = '2' })
  await expect(sourceTabs).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await capture(page, 'after-library-zoom-200-1366x768')

  await page.evaluate(() => { document.documentElement.style.zoom = '' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as { connection: { disconnect(): void } }
    app.connection.disconnect()
  })
  const libraryPanel = page.getByRole('tabpanel', { name: 'Library', exact: true })
  await expect(libraryPanel.getByRole('status')).toContainText('Engine not connected')
  await expect(libraryPanel.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled()
  await expect(library).toBeHidden()
  await expect(page.getByRole('contentinfo', { name: 'Application status' }).getByRole('button', { name: 'Local: disconnected', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await capture(page, 'after-library-disconnected-narrow-390x844')
})
