import { expect, nativeTest as test, mockProjectPacks, openRailPanel, waitForWorkspaceReady } from './fixtures.js'
import { evidencePath } from './evidence-output.js'

test('matched import notes reach Problems while silent conversions and unknown nodes keep their behavior', async ({ page }) => {
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 503 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  const field = { kind: 'input', id: 'width', type: { kind: 'concrete', types: ['INT'] }, default: 9,
    widget: { type: 'NUMBER', min: 0, max: 100 } }
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'import-notes-fixture', schemaWire: 2 },
    nodes: { Resize: { displayName: 'Resize', body: [field], replacements: [{
      from: 'SavedResize', sourceBody: [field], cases: [
        { when: { kind: 'valueEquals', input: 'width', value: 0 }, to: 'Resize',
          warning: 'A side was 0 with keep proportions off. The original node errored or returned an empty mask; Resize works that side out from the other one.',
          inputs: { width: { kind: 'copy', input: 'width' } } },
        { when: { kind: 'valueEquals', input: 'width', value: 9 }, to: 'Resize',
          inputs: { width: { kind: 'copy', input: 'width' } } },
        { to: 'Resize',
          warning: 'The source and converted node handle a wired zero differently.',
          inputs: { width: { kind: 'copy', input: 'width' } } },
      ],
    }] } },
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({ nodes: [
      { id: 1, type: 'SavedResize', title: 'Zero side', pos: [80, 100], widgets_values: [0] },
      { id: 2, type: 'SavedResize', title: 'General note', pos: [80, 300], widgets_values: [1] },
      { id: 3, type: 'SavedResize', title: 'Ordinary size', pos: [380, 100], widgets_values: [9] },
      { id: 4, type: 'UnknownSource', title: 'Unknown source', pos: [380, 300], widgets_values: [17] },
      { id: 5, type: 'SavedResize', title: 'Another zero side', pos: [80, 500], widgets_values: [0] },
    ], links: [] }, 'Import notes')
  })
  await expect.poll(() => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)
    .map(({ type }) => type))).toEqual(['Resize', 'Resize', 'Resize', 'UnknownSource', 'Resize'])
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  await expect(panel.getByRole('group', { name: 'Zero side', exact: true })).toContainText('A side was 0 with keep proportions off.')
  await expect(panel.getByRole('group', { name: 'Another zero side', exact: true })).toContainText('A side was 0 with keep proportions off.')
  await expect(panel.getByRole('group', { name: 'General note', exact: true })).toContainText('The source and converted node handle a wired zero differently.')
  await expect(panel.getByRole('group', { name: 'Ordinary size', exact: true })).toHaveCount(0)
  await expect(panel.getByRole('group', { name: 'Unknown source', exact: true })).toBeVisible()
  await page.screenshot({ path: evidencePath('import-notes', 'problems.png'), animations: 'disabled' })
  await panel.getByRole('group', { name: 'Zero side', exact: true }).click()
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
  expect(await page.evaluate(() => (window.__dinksterTest!.app as any).canvasBridge.get().selectedNodes())).toEqual(['n1'])
})
