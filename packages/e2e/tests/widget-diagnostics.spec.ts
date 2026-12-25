/**
 * Widget-value diagnostics in the Problems panel.
 *
 * Stored widget values are validated through the same WidgetKind contract
 * the editors use, so a document that ARRIVES broken (hand-edited JSON, an
 * older frontend, a schema whose bounds tightened) reports itself without
 * anyone opening an editor. These specs pin the scope rules end to end in
 * the production CanvasHost + Problems panel:
 *
 * - only STORED values are diagnosed (schema defaults are the author's
 *   contract, not the document's)
 * - explicit JSON null is a stored value (ASSET / MOUNT "no value"),
 *   not an absent one, and must validate clean
 * - link-driven inputs are skipped: the wire decides the executed value and
 *   the dormant stored literal underneath must not nag
 * - diagnostics REPLACE per scene build (never accumulate) and clear the
 *   moment the value is fixed through the real editor
 * - every message names the visible node and field, while refs retain the
 *   storage address for focus and fixes
 */
import { expect, openRailPanel, nativeTest as test, subgraphMarkPoint, waitForWorkspaceReady, type Page } from './fixtures.js'

const problems = (page: Page) => page.getByTestId('problems-panel')

const problemEntries = (page: Page, text: string) =>
  problems(page).getByTestId('problem-box-line').filter({ hasText: text })

async function openEditor(page: Page, nodeId: string, inputId: string): Promise<void> {
  await page.waitForFunction(({ nodeId, inputId }) => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === nodeId && node.layout.rows.some((row) => row.kind === 'widget' && row.inputId === inputId)), { nodeId, inputId }, { timeout: 5_000 })
  const point = await page.evaluate(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
  }, { nodeId, inputId })
  await page.mouse.click(point.x, point.y)
}

/** Page coordinates for one node badge, resolved by stable badge id. */
async function badgePoint(page: Page, nodeId: string, badgeId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(({ nodeId, badgeId }) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === nodeId)!
    const tab = renderer.getNodeBadgeLayout(node).find((entry) => entry.badge.id === badgeId)
    if (!tab) throw new Error(`no badge '${badgeId}' on '${nodeId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x: rect.left + (tab.x + tab.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (tab.y + tab.height / 2) * viewport.scale + viewport.y,
    }
  }, { nodeId, badgeId })
}

/**
 * Every test opens its own document over the same schema pair: a widgets
 * node carrying one input per widget kind under test, and an INT producer
 * for the link-driven exclusion. Values (and links) vary per test, so the
 * fixture takes them as arguments instead of baking one broken document.
 */
async function openFixture(
  page: Page,
  values: Record<string, unknown>,
  links: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(async ({ values, links }) => {
    const widget = (id: string, widgetType: string, defaultValue: unknown, options: Record<string, unknown> = {}) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType === 'COMBO' ? 'COMBO' : widgetType }, optional: false,
      widget: { widgetType, options, default: defaultValue },
    })
    window.__dinksterTest!.app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'DiagWidgetsTest', displayName: 'Diag Widgets', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          widget('count', 'INT', 5, { min: 0, max: 100 }),
          widget('choice', 'COMBO', 'alpha', { options: ['alpha', 'beta', 'gamma'] }),
          { kind: 'input', id: 'required', displayName: 'Required value', type: { kind: 'concrete', name: 'INT' }, optional: false },
          { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: true,
            widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } },
          { kind: 'input', id: 'mount', type: { kind: 'concrete', name: 'MOUNT' }, optional: true,
            widget: { widgetType: 'MOUNT', options: {}, default: null } },
        ],
      },
      {
        type: 'DiagIntSourceTest', displayName: 'Int Source', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }],
      },
    ])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'widget-diagnostics', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        widgets: { id: 'widgets', type: 'DiagWidgetsTest', values },
        src: { id: 'src', type: 'DiagIntSourceTest', values: {} },
      }, links, nets: {}, reroutes: {}, nextOrdinal: 9 } },
      view: { graphs: { g0: { nodes: {
        widgets: { position: { x: 300, y: 100 } },
        src: { position: { x: 40, y: 100 } },
      } } } },
    }, 'Widget Diagnostics')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, { values, links })
}

test.beforeEach(async ({ page }) => {
  // Synthetic schemas have no account binding; a live principal must not invalidate their read.
  await page.route('/api/account', (route) => route.fulfill({ json: {
    available: false, canStartSignIn: false, signInUnavailableReason: 'account-unavailable',
    signedIn: false, profile: null, signIn: { state: 'idle' },
  } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'widget-diagnostics-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
})

test('nested retained wires stay listed and marked through every subgraph view', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  const run = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([
      { type: 'ProblemSource', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] },
      { type: 'ProblemControls', displayName: 'Controls', category: 'test', source: 'v3', isOutputNode: true,
        body: [{ kind: 'input', id: 'current', displayName: 'Current value', optional: true, type: { kind: 'concrete', name: 'INT' } }] },
    ])
    const empty = { links: {}, nets: {}, reroutes: {}, nextOrdinal: 5 }
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'nested-problem', root: 'root',
      graphs: {
        root: { ...empty, id: 'root', name: 'Workflow', nodes: {
          saved: { id: 'saved', type: '#saved', title: 'Saved use', values: {} },
          caller: { id: 'caller', type: '#inner', title: 'Caller', values: {} },
        } },
        saved: { ...empty, id: 'saved', name: 'Saved use', boundary: { body: [] }, nodes: {
          caller: { id: 'caller', type: '#inner', title: 'Caller', values: {} },
        } },
        inner: { ...empty, id: 'inner', name: 'Caller', boundary: { body: [] }, nodes: {
          source: { id: 'source', type: 'ProblemSource', values: {} },
          controls: { id: 'controls', type: 'ProblemControls', values: {} },
        }, links: {
          first: { id: 'first', from: { node: 'source', port: 'out' }, to: { node: 'controls', port: 'old_count' } },
          second: { id: 'second', from: { node: 'source', port: 'out' }, to: { node: 'controls', port: 'old_steps' } },
        } },
      },
      view: { graphs: {
        root: { nodes: { saved: { position: { x: 100, y: 150 } }, caller: { position: { x: 480, y: 150 } } } },
        saved: { nodes: { caller: { position: { x: 180, y: 150 } } } },
        inner: { nodes: { source: { position: { x: 80, y: 150 } }, controls: { position: { x: 430, y: 150 } } } },
      } },
    }, 'Subgraph problems')
    app.settings.set('shell.layout.right.width', 580)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    const result = app.compileTab(app.activeTab()!)
    return result?.ok === false ? result.diagnostics : result
  })
  expect(run).toHaveLength(4)
  expect(run).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'error', code: 'compile.port.unknownInput' })]))
  await openRailPanel(page, 'Problems')
  await expect(problemEntries(page, 'It no longer has old_count. A wire is still connected to it.')).toHaveCount(1)
  await expect(problemEntries(page, 'It no longer has old_steps. A wire is still connected to it.')).toHaveCount(1)
  await expect(problems(page).getByRole('group', { name: 'Controls', exact: true })
    .locator('.dinkster-problem-node-heading')).toHaveText('Controls in Caller 2 places')
  await expect(page.getByTestId('status-problems')).toHaveText('2 problems')
  await expect(page.getByTestId('status-problems')).toHaveAttribute('data-severity', 'error')
  const initial = await problems(page).getByTestId('problem-box-line').allTextContents()
  const badgeKinds = () => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    return Object.fromEntries(renderer.getScene().nodes.map((node) => [node.id,
      renderer.getNodeBadgeLayout(node).map((entry) => entry.badge.id)]))
  })
  await expect.poll(badgeKinds).toMatchObject({ saved: expect.arrayContaining(['core.problem.error']), caller: expect.arrayContaining(['core.problem.error']) })
  await page.screenshot({ path: testInfo.outputPath('nested-top.png'), animations: 'disabled' })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'caller', open: true } })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 40, scale: 0.8 })
  })
  await expect.poll(() => problems(page).getByTestId('problem-box-line').allTextContents()).toEqual(initial)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const controls = renderer.getScene().nodes.find((node) => node.source?.nodeId === 'controls')
    return controls && renderer.getNodeBadgeLayout(controls).map((entry) => entry.badge.id)
  })).toContain('core.problem.error')
  await page.screenshot({ path: testInfo.outputPath('nested-open-frame.png'), animations: 'disabled' })
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'caller', open: false } })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const savedMark = await subgraphMarkPoint(page, 'saved')
  await page.mouse.dblclick(savedMark.x, savedMark.y)
  await expect.poll(() => problems(page).getByTestId('problem-box-line').allTextContents()).toEqual(initial)
  await expect.poll(badgeKinds).toMatchObject({ caller: expect.arrayContaining(['core.problem.error']) })
  await page.screenshot({ path: testInfo.outputPath('nested-container.png'), animations: 'disabled' })
  const callerMark = await subgraphMarkPoint(page, 'caller')
  await page.mouse.dblclick(callerMark.x, callerMark.y)
  await expect.poll(() => problems(page).getByTestId('problem-box-line').allTextContents()).toEqual(initial)
  await expect.poll(badgeKinds).toMatchObject({ controls: expect.arrayContaining(['core.problem.error']) })
  await page.screenshot({ path: testInfo.outputPath('nested-entered.png'), animations: 'disabled' })
  await problems(page).getByRole('group', { name: 'Controls', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get())).toEqual(['caller'])
})

test('an additive nested combo field keeps the node editable without a catalog warning in workflow Problems', async ({ page }, testInfo) => {
  const warnings: string[] = []
  page.on('console', (entry) => { if (entry.type() === 'warning') warnings.push(entry.text()) })
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'additive-widget-fixture', schemaWire: 2 },
    nodes: { TolerantWidgets: { body: [{ kind: 'input', id: 'choice', required: true,
      type: { kind: 'concrete', types: ['COMBO'] }, default: 'nearest',
      widget: { type: 'COMBO', options: ['nearest', 'cubic'].map((value) => ({ value, futureHint: 'ignored' })) },
    }] } },
  } }))
  await page.reload()
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'additive-widget', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        sample: { id: 'sample', type: 'TolerantWidgets', values: { choice: 'nearest' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { sample: { position: { x: 280, y: 100 } } } } } },
    }, 'Additive widget field')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await openRailPanel(page, 'Problems')
  await expect.poll(() => warnings.some((text) => text.includes("unknown field 'futureHint'"))).toBe(true)
  await expect(problems(page)).toContainText('No problems in this workflow')
  await openEditor(page, 'sample', 'choice')
  const search = page.locator('[data-editor-surface="in-row-list"] input')
  await search.fill('cubic'); await search.press('ArrowDown'); await search.press('Enter')
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.sample!.values.choice,
  )).toBe('cubic')
  await openRailPanel(page, 'Problems')
  await expect(problems(page)).toBeVisible()
  await expect(problems(page)).toContainText('No problems in this workflow')
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('shell.layout.right.width', 560))
  await page.screenshot({ path: testInfo.outputPath('additive-widget-warning.png'), animations: 'disabled' })
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 2, dinkster: { version: 'clean-widget-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.refreshBackendSchemas(app.backendForTab(app.activeTab()!))
  })
  await expect(problemEntries(page, 'Some field settings are not recognized by this version.')).toHaveCount(0)
})

test('out-of-range stored INT reports anchored in Problems and clears when fixed in the editor', async ({ page }) => {
  await openFixture(page, { count: 999 })
  await openRailPanel(page, 'Problems')
  // The panel names the visible node and field.
  await expect(problems(page)).toContainText('count Stored value 999 is outside the allowed values.')
  // Fixing the value through the real editor rebuilds the scene and the
  // diagnostic goes with it - replace semantics, not append.
  await openEditor(page, 'widgets', 'count')
  const input = page.getByTestId('widget-editor').locator('input')
  await input.fill('42'); await input.press('Enter')
  await expect(problemEntries(page, 'count Stored value 999 is outside the allowed values.')).toHaveCount(0)
})

test('a stored value of the wrong JSON shape reports badValue instead of crashing the validator', async ({ page }) => {
  // A hand-edited document can store anything; the kind's valueSchema gate
  // must catch the shape mismatch BEFORE validate() sees the value.
  await openFixture(page, { count: 'not a number' })
  await openRailPanel(page, 'Problems')
  await expect(problems(page)).toContainText('count The saved value does not fit this field.')
})

test('unknown stored COMBO option reports and clears when a listed option is picked', async ({ page }) => {
  await openFixture(page, { choice: 'omega' })
  await openRailPanel(page, 'Problems')
  await expect(problems(page)).toContainText("choice 'omega' is not in the option list")
  await openEditor(page, 'widgets', 'choice')
  const search = page.locator('[data-editor-surface="in-row-list"] input')
  await search.fill('beta'); await search.press('ArrowDown'); await search.press('Enter')
  await expect(problemEntries(page, 'is not in the option list')).toHaveCount(0)
})

test('invalid stored mount reports the grammar violation and clears through the picker', async ({ page }) => {
  await page.route('**/api/mounts*', (route) => void route.fulfill({ json: { mountChangesAllowed: false, mounts: [
    { id: 'comfy-output', path: '/srv/out', mode: 'readwrite', source: 'derived', state: 'ready' },
  ] } }))
  await page.reload()
  await waitForWorkspaceReady(page)
  await openFixture(page, { mount: '/etc/passwd' })
  await openRailPanel(page, 'Problems')
  await expect(problems(page)).toContainText('mount Mount must be a mount id')
  await openEditor(page, 'widgets', 'mount')
  await page.getByRole('option', { name: 'comfy-output', exact: true }).click()
  await expect(problemEntries(page, 'mount Mount must be a mount id')).toHaveCount(0)
})

test('explicit null ASSET and MOUNT are stored values that validate clean', async ({ page }) => {
  // null is "no value chosen", a legal state for both kinds - it must not
  // be mistaken for absent (skipped) OR for a shape violation (badValue).
  await openFixture(page, { image: null, mount: null })
  await expect(problems(page)).toContainText('No problems in this workflow')
})

test('a link-driven input does not report its dormant stored literal', async ({ page }) => {
  // The wire decides the executed value; the stored 999 survives untouched
  // underneath (companion display) and must not nag while driven.
  await openFixture(page, { count: 999 }, {
    l1: { id: 'l1', from: { node: 'src', port: 'out' }, to: { node: 'widgets', port: 'count' } },
  })
  await expect(problemEntries(page, 'count:')).toHaveCount(0)
})

test('diagnostics replace per scene rebuild: unrelated edits never duplicate an entry', async ({ page }) => {
  await openFixture(page, { count: 999 })
  await openRailPanel(page, 'Problems')
  await expect(problemEntries(page, 'count Stored value 999 is outside the allowed values.')).toHaveCount(1)
  // Editing a DIFFERENT widget rebuilds the scene; the standing diagnostic
  // must stay a single entry, not accumulate one copy per rebuild.
  await openEditor(page, 'widgets', 'choice')
  const search = page.locator('[data-editor-surface="in-row-list"] input')
  await search.fill('gamma'); await search.press('ArrowDown'); await search.press('Enter')
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'widgets')!
    return {
      stored: window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.widgets!.values.choice,
      rendered: (node as unknown as { node: { values: Record<string, unknown> } }).node.values.choice,
    }
  })).toEqual({ stored: 'gamma', rendered: 'gamma' })
  await expect(page.locator('[data-editor-surface="in-row-list"]')).toHaveCount(0)
  await expect(problemEntries(page, 'count Stored value 999 is outside the allowed values.')).toHaveCount(1)
})

test('node problem badges expose friendly details, clear live, and distinguish blocking warnings', async ({ page }) => {
  await openFixture(page, { count: 999 })

  // The widget sweep is advisory: it paints the warning tab, not the error tab.
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['widgets'] ?? []).map((badge) => badge.id),
  )).toContain('core.problem.warning')
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['widgets'] ?? []).map((badge) => badge.id),
  )).not.toContain('core.problem.error')

  const advisory = await badgePoint(page, 'widgets', 'core.problem.warning')
  await page.keyboard.down('Alt')
  await page.mouse.move(advisory.x, advisory.y)
  const tooltip = page.getByTestId('app-tooltip')
  await expect(tooltip).toContainText('Diag Widgets: count: Stored value 999 is outside the allowed values.', { timeout: 1_500 })
  await page.keyboard.up('Alt')

  await page.mouse.click(advisory.x, advisory.y)
  const box = page.getByTestId('problem-box')
  await expect(box).toHaveAttribute('data-node', 'widgets')
  const detail = box.getByTestId('problem-box-line').filter({ hasText: 'Stored value 999 is outside the allowed values.' })
  await expect(detail).toHaveAttribute('data-row', 'count')
  await expect(detail).toContainText('count Stored value 999 is outside the allowed values.')
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)

  // Fixing the value replaces solveDiagnostics. The effect dependency must
  // rederive overlays and remove the warning badge without another gesture.
  await openEditor(page, 'widgets', 'count')
  const input = page.getByTestId('widget-editor').locator('input')
  await input.fill('42'); await input.press('Enter')
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['widgets'] ?? []).map((badge) => badge.id),
  )).not.toContain('core.problem.warning')

  // Compile the fixture's unvalued required API input and publish that real
  // compile sweep under the active tab owner. It stops a run, so it shows on
  // the Error tab.
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const result = app.compileTab(tab)
    if (!result?.ok) throw new Error('fixture compile failed')
    const missing = result.artifact.diagnostics.filter((diagnostic) => diagnostic.code === 'compile.input.missing')
    if (missing.length !== 1) throw new Error(`expected one missing-input diagnostic, got ${missing.length}`)
    app.problems.report(tab.id, missing)
  })
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['widgets'] ?? []).map((badge) => badge.id),
  )).toContain('core.problem.error')
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['widgets'] ?? []).map((badge) => badge.id),
  )).not.toContain('core.problem.warning')

  // Show on canvas opens the node's box with the problem's line
  // highlighted; nothing opened it before the click.
  await expect(page.getByTestId('problem-box')).toHaveCount(0)
  await openRailPanel(page, 'Problems')
  const block = problems(page).getByRole('group', { name: 'Diag Widgets' })
  await block.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Show on canvas' }).click()
  await expect(box).toHaveAttribute('data-node', 'widgets')
  await expect(box.locator('[data-highlighted="true"]')).toHaveAttribute('data-row', 'required')
  // The panel and the box word a required input as the same row sentence.
  await expect(box.locator('[data-highlighted="true"] .problem-box-message')).toHaveText(/^\S.* is required\.$/)
  await expect(block.locator('.problem-box-message')).toHaveText(
    await box.locator('[data-highlighted="true"] .problem-box-message').innerText())
})
