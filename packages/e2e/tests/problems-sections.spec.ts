import { expect, openRailPanel, test, waitForWorkspaceReady } from './fixtures.js'
import { evidencePath } from './evidence-output.js'

test.use({ seedWorkflows: false })

test('removed pack parts open with a notice for the replaced option, anchored rows for the rest, and their stored values kept', async ({ page }) => {
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/workflows/plan', (route) => route.fulfill({ json: { packs: [], assets: [], errors: [] } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'UpdatedSampler', displayName: 'Sampler', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'choice', id: 'mode', displayName: 'Mode', required: true, shared: [],
        options: [{ key: 'current', rows: [] }, { key: 'other', rows: [] }] }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'removed-pack-parts', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Updated pack', nodes: {
        option: { id: 'option', type: 'UpdatedSampler', title: 'Removed option',
          values: { 'mode.oldAmount': 31 }, dynamic: { mode: { selected: 'removed' } } },
        group: { id: 'group', type: 'UpdatedSampler', title: 'Removed group',
          values: { 'old.m3.amount': 17 }, dynamic: { old: { members: ['m3'], seq: 4 } } },
        choice: { id: 'choice', type: 'UpdatedSampler', title: 'Removed choice',
          values: { 'old.amount': 23 }, dynamic: { old: { selected: 'previous' } } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        option: { position: { x: 50, y: 80 } }, group: { position: { x: 300, y: 80 } },
        choice: { position: { x: 50, y: 300 } },
      } } } },
    }, 'After a pack update')
  })
  // The removed option is replaced and reported in the notice; the parts it cannot replace stay problems.
  const notice = page.getByTestId('fixes-notice')
  await expect(notice.locator('.dinkster-fixes-title')).toHaveText('1 thing was adjusted')
  await notice.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(notice).toContainText('Mode: removed was removed; current is used')
  await expect(notice.getByRole('button', { name: 'Open the Review upgrades setting', exact: true })).toHaveCount(0)
  await notice.locator('.dinkster-fixes-review-row').filter({ hasText: 'Removed option' }).click()
  await expect(page.getByTestId('row-focus')).toBeVisible()
  await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  await expect(notice.locator('.dinkster-fixes-review-row[aria-current="true"]')).toContainText('Removed option')
  await expect(page.getByTestId('row-focus').locator('.dinkster-canvas-field-side')).toHaveCount(0)
  await expect(page.locator('.widget-editor')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'option')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!
    return Math.abs(viewport.x + (node.x + node.layout.width / 2) * viewport.scale - canvas.clientWidth / 2)
  })).toBeLessThan(1)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'option')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.address?.port === 'mode')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    const focus = document.querySelector('.widget-row-focus .dinkster-canvas-field-row')!.getBoundingClientRect()
    return Math.abs(focus.top + focus.height / 2 - (canvas.top + viewport.y + (node.y + row.y + row.height / 2) * viewport.scale))
  })).toBeLessThan(2)
  await page.screenshot({ path: evidencePath('removed-pack-parts', 'review-field.png'), animations: 'disabled' })
  await page.keyboard.press('Shift')
  await expect(page.getByTestId('row-focus')).toHaveCount(0)
  await expect(page.locator('.widget-editor')).toHaveCount(0)
  await expect(notice.locator('.dinkster-fixes-review-row[aria-current="true"]')).toContainText('Removed option')
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  await expect(panel).not.toContainText('Upgraded on open')
  const upgrades = panel.getByTestId('problem-box-line').filter({ hasText: 'is no longer part of this node' })
  await expect(upgrades).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.option!.dynamic!.mode!.selected)).toBe('current')
  await expect(page.getByTestId('status-bar')).not.toContainText('Workflow dynamic identities are invalid')
  await page.screenshot({ path: evidencePath('removed-pack-parts', 'opened.png'), animations: 'disabled' })
  await panel.getByRole('group', { name: 'Removed group' }).click()
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
  expect(await page.evaluate(() => {
    const nodes = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes
    return { values: nodes.option!.values, group: nodes.group!.dynamic, choice: nodes.choice!.dynamic }
  })).toEqual({ values: { 'mode.oldAmount': 31 }, group: { mode: { selected: 'current' }, old: { members: ['m3'], seq: 4 } },
    choice: { mode: { selected: 'current' }, old: { selected: 'previous' } } })
})

test('Problems lists error blocks first and draws whole messages without codes', async ({ page }) => {
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/workflows/plan', (route) => route.fulfill({ json: { packs: [], assets: [], errors: [] } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'PanelSampler', displayName: 'Sampler', category: 'test', source: 'v3',
      isOutputNode: false, body: [],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'problems-sections', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root', nodes: { sampler: { id: 'sampler', type: 'PanelSampler', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
      } },
      view: { graphs: { g0: { nodes: { sampler: { position: { x: 100, y: 80 } } } } } },
    }, 'Problems')
    app.reportProblems(app.activeTab()!.id, [
      { severity: 'warning', origin: 'collab', code: 'collab.disconnected', message: 'Shared session: connection lost' },
      { severity: 'warning', origin: 'schema', code: 'schema.unresolvedType', message: 'EmptyImage: not available on backend Local' },
      { severity: 'info', origin: 'import', code: 'import.fixture', message: 'Sampler: saved seed format is upgraded' },
      { severity: 'warning', origin: 'compile', code: 'compile.input.missing', message: 'Sampler model: required input has no connection' },
      {
        severity: 'error', origin: 'runtime', code: 'runtime.failed', message: 'Sampler: model memory is exhausted',
        anchor: { occurrence: { instancePath: [], node: 'sampler' } },
      },
    ])
  })
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  const blocks = panel.locator('.dinkster-problem-block')
  // The node's own block, with its error, comes before the problems no node owns.
  await expect(blocks.first().locator('.dinkster-problem-block-heading')).toHaveText('Sampler')
  await expect(blocks.first().getByTestId('problem-box-line')).toHaveAttribute('data-kind', 'error')
  const lines = panel.getByTestId('problem-box-line')
  await expect(lines).toHaveCount(5)
  await panel.screenshot({ path: evidencePath('problems-sections', 'node-blocks.png'), animations: 'disabled' })
  await expect(panel).not.toContainText(/\[(error|warning|info)\]|(?:runtime|schema|compile|import|collab)\.|\.\.\.|\u2026/)
  for (const line of await lines.all()) {
    // A message wraps inside the panel; it is never cut.
    expect(await line.locator('.problem-box-text').evaluate((text) => text.scrollWidth <= text.clientWidth)).toBe(true)
  }
  await expect(panel.getByText('model memory is exhausted', { exact: false })).toHaveCount(1)
  await blocks.first().click()
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
})
