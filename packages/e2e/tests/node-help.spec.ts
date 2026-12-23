import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '../visual.js'
import { waitForWorkspaceReady } from './fixtures.js'

const proofDir = process.env['DINKSTER_NODE_HELP_PROOF_DIR']
if (proofDir !== undefined) mkdirSync(proofDir, { recursive: true })

const pageDigest = `sha256:${'1'.repeat(64)}`
const imageDigest = `sha256:${'2'.repeat(64)}`
const videoDigest = `sha256:${'3'.repeat(64)}`
const videoFixture = readFileSync(new URL('../fixtures/media-overlay/visible-2s.webm', import.meta.url))

async function addNodeAndOpenContextMenu(page: Page, type: string): Promise<void> {
  await page.evaluate(async (nodeType) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const result = await app.dispatchTo(tab, {
      command: 'node.add',
      params: { graphId: tab.store.doc.root, type: nodeType, values: {}, position: { x: 80, y: 120 } },
    })
    if (!result.ok) throw new Error(`node.add refused: ${JSON.stringify(result.diagnostics)}`)
  }, type)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)

  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes[0]!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y,
    }
  })
  await page.mouse.click(point.x, point.y, { button: 'right' })
}

async function addNodeAndOpenHelp(page: Page, type: string): Promise<void> {
  await addNodeAndOpenContextMenu(page, type)
  await page.locator('[data-item-id="core.node.help"]').click()
}

test('documented node context Help renders its immutable Markdown page', async ({ page }) => {
  await page.routeWebSocket('**/api/events*', () => {})
  await page.route('/supervisor/status', (route) =>
    route.fulfill({ status: 502, contentType: 'text/plain', body: 'no supervisor' }),
  )
  await page.route('/system_stats', (route) =>
    route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }),
  )
  await page.route('/api/nodes*', (route) => page.waitForFunction(() => {
    const backend = window.__dinksterTest?.app.backends.get()[0]
    return backend?.connection.status.get() === 'connected'
  }).then(() => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'node-help-e2e', schemaWire: 2 },
    packs: { 'demo-pack': { displayName: 'Demo Pack' } },
    nodes: {
      'demo.add': {
        schemaVersion: 2, displayName: 'Add Values', description: 'Adds two values.',
        category: 'math', pack: 'demo-pack', signature: 'help-e2e', hasDocs: true, body: [],
      },
      'demo.no_docs': {
        schemaVersion: 2, displayName: 'No Docs', description: 'Has no full help page.',
        category: 'math', pack: 'demo-pack', signature: 'no-help-e2e', body: [],
      },
    },
  } })))
  await page.route('/api/docs?*', (route) => route.fulfill({ json: {
    docs: [{
      pack: 'demo-pack', kind: 'node', id: 'demo.add', defaultLocale: 'en',
      locales: {
        en: {
          title: 'Add Values', summary: 'Adds two values and explains the result.', schemaVersion: 1,
          digest: pageDigest,
          assets: {
            'assets/equation.svg': { digest: imageDigest, mediaType: 'image/svg+xml' },
            'assets/demo.webm': { digest: videoDigest, mediaType: 'video/webm' },
          },
        },
      },
    }],
  } }))
  await page.route(`**/api/packs/demo-pack/docs/pages/${encodeURIComponent(pageDigest)}`, (route) => route.fulfill({
    contentType: 'text/markdown',
    body: '# Usage\n\nAdd the two integer inputs.\n\n![Addition diagram](assets/equation.svg)\n\n```dinkster-media\nasset = "assets/demo.webm"\nposter = "assets/equation.svg"\ncaption = "Adding two values"\n```',
  }))
  await page.route(`**/api/packs/demo-pack/docs/assets/${encodeURIComponent(imageDigest)}`, (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 90"><rect width="320" height="90" rx="12" fill="#202938"/><text x="160" y="55" text-anchor="middle" fill="#f4f7fb" font-size="28">a + b = sum</text></svg>',
  }))
  await page.route(`**/api/packs/demo-pack/docs/assets/${encodeURIComponent(videoDigest)}`, (route) => route.fulfill({
    contentType: 'video/webm', body: videoFixture,
  }))

  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size ?? 0)).toBe(2)
  await addNodeAndOpenContextMenu(page, 'demo.no_docs')
  await expect(page.locator('[data-item-id="core.node.help"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const graphId = tab.store.doc.root
    tab.store.dispatch({
      command: 'graph.deleteItems',
      params: { graphId, nodeIds: Object.keys(tab.store.doc.graphs[graphId]!.nodes), linkIds: [] },
    })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(0)
  await addNodeAndOpenHelp(page, 'demo.add')

  const panel = page.getByTestId('node-help-panel')
  await expect(panel.getByRole('heading', { name: 'Add Values' })).toBeVisible()
  await expect(panel.locator('article')).toHaveAttribute('lang', 'en')
  await expect(panel.locator('.dinkster-markdown')).toContainText('Add the two integer inputs.')
  await expect(panel.getByRole('img', { name: 'Addition diagram' })).toBeVisible()
  await panel.locator('.video-preview-picture').hover()
  await panel.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect(panel.getByRole('button', { name: 'Pause video', exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Pause video', exact: true }).click()
  await expect(panel.locator('video')).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => panel.locator('video').evaluate((video) => (video as HTMLVideoElement).readyState)).toBeGreaterThan(0)
  await expect.poll(async () => (await panel.locator('video').boundingBox())?.height ?? 0).toBeGreaterThan(150)
  await expect(panel.locator('figcaption')).toHaveText('Adding two values')
  await expect(panel.locator('script')).toHaveCount(0)

  if (proofDir !== undefined) {
    await panel.locator('video').hover()
    await panel.screenshot({ path: join(proofDir, 'node-help-panel.png'), animations: 'disabled' })
  }

  const canvas = page.getByTestId('graph-canvas')
  const bounds = (await canvas.boundingBox())!
  await page.mouse.click(bounds.x + 40, bounds.y + bounds.height - 40)
  if (proofDir !== undefined) {
    await panel.screenshot({ path: join(proofDir, 'node-help-deselected.png'), animations: 'disabled' })
  }
  await expect(panel).toContainText('Select a node to see its help.')
  await expect(panel.locator('article')).toHaveCount(0)
  if (proofDir !== undefined) {
    await panel.screenshot({ path: join(proofDir, 'node-help-idle.png'), animations: 'disabled' })
  }

  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes[0]!
    const viewport = renderer.getViewport()
    const bounds = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: bounds.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: bounds.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y }
  })
  await page.mouse.click(point.x, point.y)
  await expect(panel.getByRole('heading', { name: 'Add Values' })).toBeVisible()
  await expect(panel.locator('.dinkster-markdown')).toContainText('Add the two integer inputs.')

  await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height - 60)
  const palette = page.getByTestId('node-palette')
  await expect(palette).toBeVisible()
  await palette.locator('input[type="search"]').fill('Add Values')
  await palette.getByRole('option').first().hover()
  const help = palette.getByRole('button', { name: 'Help', exact: true })
  if (proofDir !== undefined) {
    await page.screenshot({ path: join(proofDir, 'palette-help-button.png'), animations: 'disabled' })
  }
  await help.click({ timeout: 5000 })
  await expect(palette).not.toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Add Values' })).toBeVisible()
  await expect(panel.locator('.dinkster-markdown')).toContainText('Add the two integer inputs.')
})

test('live wire-42 backend serves descriptor metadata separately from the Markdown body', async ({ page }) => {
  test.skip(process.env['DINKSTER_E2E_USE_NATIVE'] !== '1', 'requires the local Dinkster wire-42 docs backend')
  await page.goto('/')
  // Worker catalog completion invalidates menus, including an open Help entry.
  await page.waitForFunction(() => {
    const backend = window.__dinksterTest?.app.backends.get()[0]
    return backend?.schemaState.get().status === 'ready' && backend.workerCatalog.get().status !== 'loading'
  })
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => {
    const backend = window.__dinksterTest?.app.backends.get()[0]
    return {
      protocol: backend?.protocol,
      documented: (backend?.registry.get()?.schemas.get('dev.features.widget_kinds') as { hasDocs?: boolean } | undefined)?.hasDocs,
    }
  })).toEqual({ protocol: 'dinkster', documented: true })

  await addNodeAndOpenHelp(page, 'dev.features.widget_kinds')
  const panel = page.getByTestId('node-help-panel')
  await expect(panel.getByRole('heading', { name: /^(Feature: Widget Kinds|Five widget kinds)$/, level: 1 })).toHaveCount(2)
  await expect(panel).toContainText('Run the node to see all stored values as JSON in its text output.')
  await expect(panel).not.toContainText('schema_version')
  await expect(panel).not.toContainText('+++')
})
