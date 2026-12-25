import { expect, openRailPanel, test, waitForWorkspaceReady } from './fixtures.js'
import { evidencePath } from './evidence-output.js'

test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.title.startsWith('Problems locale, text selection')) {
    await page.route('/api/diagnostics*', (route) => route.fulfill({
      json: { compatSkips: [{ packId: 'raw-pack', nodeId: 'RawNode', reason: 'raw compatibility refusal' }] },
    }))
  }
  await page.route('/system_stats', (route) =>
    route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }),
  )
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'ProblemSource', displayName: 'Problem Source', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'IMAGE' } }],
      },
      {
        type: 'ProblemTarget', displayName: 'Problem Target', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'input', type: { kind: 'concrete', name: 'INT' }, optional: false }],
      },
    ])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'problems-focus', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        source: { id: 'source', type: 'ProblemSource', values: {} },
        target: { id: 'target', type: 'ProblemTarget', values: {} },
      }, links: {
        bad: { id: 'bad', from: { node: 'source', port: 'out' }, to: { node: 'target', port: 'input' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 40, y: 80 } },
        target: { position: { x: 1200, y: 500 } },
      } } } },
    }, 'Problems Focus')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await openRailPanel(page, 'Problems')
})

test('Open subgraph problems use each occurrence outer input before entering', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'NumberSource', displayName: 'Number source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }],
    }])
    return await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-occurrence-problems', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 5, nets: {}, reroutes: {}, nodes: {
          image: { id: 'image', type: 'ProblemSource', values: {} },
          number: { id: 'number', type: 'NumberSource', values: {} },
          bad: { id: 'bad', type: '#body', title: 'Image detail', values: {} },
          good: { id: 'good', type: '#body', title: 'Number detail', values: {} },
        }, links: {
          imageWire: { id: 'imageWire', from: { node: 'image', port: 'out' }, to: { node: 'bad', port: 'input' } },
          numberWire: { id: 'numberWire', from: { node: 'number', port: 'out' }, to: { node: 'good', port: 'input' } },
        } },
        body: { id: 'body', name: 'Detail', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
          nodes: { target: { id: 'target', type: 'ProblemTarget', values: {} } },
          boundary: { body: [{ kind: 'input', id: 'input', binds: { kind: 'port', node: 'target', port: 'input' } }] } },
      },
      view: { graphs: { root: { nodes: {
        image: { position: { x: 30, y: 50 } }, number: { position: { x: 30, y: 400 } },
        bad: { position: { x: 350, y: 50 }, frame: { open: true } },
        good: { position: { x: 350, y: 400 }, frame: { open: true } },
      } }, body: { nodes: { target: { position: { x: 60, y: 80 } } } } } },
    }, 'Occurrence problems')
  })).toEqual([])
  const panel = page.getByTestId('problems-panel')
  const cause = panel.getByTestId('problem-box-line')
  await expect(cause).toHaveCount(1)
  await expect(cause).toContainText('Problem Source')
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    return Object.fromEntries(renderer.getScene().nodes.filter((node) => node.source?.nodeId === 'target')
      .map((node) => [node.source!.instancePath[0], renderer.getNodeBadgeLayout(node).map((entry) => entry.badge.id)]))
  })).toMatchObject({ bad: expect.arrayContaining(['core.problem.error']), good: [] })
  await expect(panel.getByRole('group', { name: 'Detail', exact: true })).toBeVisible()
  await expect(panel.getByRole('group', { name: 'Problem Target', exact: true })).toHaveCount(0)
  await page.screenshot({ path: evidencePath('open-subgraph-problems', 'open.png') })
  const heading = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((entry) => entry.id === 'bad')!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: rect.left + viewport.x + (node.x + node.layout.width - 12) * viewport.scale,
      y: rect.top + viewport.y + (node.y + 12) * viewport.scale }
  })
  await page.mouse.dblclick(heading.x, heading.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get())).toEqual(['bad'])
  await expect(cause).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((entry) => entry.id === 'target')!
    return renderer.getNodeBadgeLayout(node).map((entry) => entry.badge.id)
  })).toContain('core.problem.error')
  await page.screenshot({ path: evidencePath('open-subgraph-problems', 'entered.png') })
})

test('Open subgraph declared rules list the inner cause once', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'LimitedNumber', displayName: 'Limited number', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'number', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 1 } }],
      validate: [{ check: { formula: 'number <= 6' }, message: 'Use a number no greater than six', fix: [] }],
    }])
    return await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-rule-problems', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
          nodes: { box: { id: 'box', type: '#body', values: {} } } },
        body: { id: 'body', name: 'Problem body', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
          boundary: { body: [] }, nodes: { target: { id: 'target', type: 'LimitedNumber', values: { number: 9 } } } },
      },
      view: { graphs: { root: { nodes: { box: { frame: { open: true } } } } } },
    }, 'Open rule problem')
  })).toEqual([])
  const panel = page.getByTestId('problems-panel')
  const cause = panel.getByTestId('problem-box-line').filter({ hasText: 'Use a number no greater than six' })
  await expect(cause).toHaveCount(1)
  const inner = panel.getByRole('group', { name: 'Limited number', exact: true })
  await expect(inner).toContainText('in Problem body')
  await inner.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Show on canvas' }).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get())).toEqual(['box'])
  await expect(cause).toHaveCount(1)
})

test('Show on canvas from a block menu centers and selects a warned node', async ({ page }) => {
  const block = page.getByTestId('problems-panel').getByRole('group', { name: 'Problem Target' })
  await expect(block).toBeVisible()
  await block.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Show on canvas' }).click()

  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'target')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return Math.hypot(
      (node.x + node.layout.width / 2) * viewport.scale + viewport.x - canvas.width / 2,
      (node.y + node.layout.height / 2) * viewport.scale + viewport.y - canvas.height / 2,
    )
  })).toBeLessThan(2)
})

test('Problems keeps root refs and workflow-wide notices out of the current subgraph', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'problem-graph-context', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nodes: {
          target: { id: 'target', type: 'ProblemSource', title: 'Root source', values: {} },
          first: { id: 'first', type: '#inner', title: 'First detail', values: {} },
          second: { id: 'second', type: '#inner', title: 'Second detail', values: {} },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 4 },
        inner: { id: 'inner', name: 'Detail pass', boundary: { body: [] }, nodes: {
          target: { id: 'target', type: 'ProblemSource', title: 'Inner source', values: {} },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 },
      },
      view: { graphs: {} },
    }, 'Diagnostic contexts')
    app.problems.report(app.activeTab()!.id, [
      { severity: 'warning', origin: 'runtime', code: 'runtime.rootPort', message: 'Root output warning',
        refs: [{ graphId: 'root', nodeId: 'target', portId: 'out', direction: 'output' }],
        anchor: { port: { node: 'target', port: 'out' } } },
      { severity: 'warning', origin: 'environment', code: 'environment.global', message: 'Workflow-wide notice' },
      { severity: 'error', origin: 'compile', code: 'node.rule.failed', message: 'Definition rule failed',
        refs: [{ graphId: 'inner', nodeId: 'target', portId: 'out', direction: 'output' }],
        anchor: { port: { node: 'target', port: 'out' } }, data: { rule: 1, hasFix: false } },
      ...['first', 'second'].map((instance) => ({
        severity: 'error' as const, origin: 'compile' as const, code: 'node.rule.failed', message: `Inner rule failed in ${instance}`,
        refs: [{ graphId: 'inner', nodeId: 'target' }],
        anchor: { occurrence: { instancePath: [instance], node: 'target' } },
        data: { rule: 0, hasFix: false },
      })),
    ])
  })
  const panel = page.getByTestId('problems-panel')
  await panel.locator('[data-group="run"] summary').click()
  const warning = panel.getByTestId('problem-box-line').filter({ hasText: 'Root output warning' })
  const global = panel.getByRole('group').filter({ hasText: 'Workflow-wide notice' })
  const root = panel.getByRole('group', { name: 'Root source', exact: true })
  const first = panel.getByRole('group', { name: 'Inner source', exact: true }).filter({ hasText: 'Inner rule failed in first' })
  const second = panel.getByRole('group', { name: 'Inner source', exact: true }).filter({ hasText: 'Inner rule failed in second' })
  for (const occurrence of [undefined, first, second]) {
    if (occurrence !== undefined) {
      await occurrence.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Show on canvas' }).click()
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get()))
        .toEqual([occurrence === first ? 'first' : 'second'])
      await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
    }
    await expect(warning).toHaveCount(1)
    await expect(root).toContainText('Root output warning')
    await expect(global).toHaveCount(1)
    await expect(global.locator('strong')).toHaveText('Workflow')
    await expect(first).toContainText('Inner rule failed in first')
    await expect(first).toContainText('in Detail pass')
    await expect(first).not.toContainText('Inner rule failed in second')
    await expect(second).toContainText('Inner rule failed in second')
    await expect(second).toContainText('in Detail pass')
    await expect(second).not.toContainText('Inner rule failed in first')
    const shared = panel.getByRole('group', { name: 'Inner source', exact: true }).filter({ hasText: '2 places' })
    await expect(shared).toContainText('Definition rule failed')
    await expect(panel.getByTestId('problem-box-line').filter({ hasText: 'Definition rule failed' })).toHaveCount(1)
  }
  await root.click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get())).toEqual([])
  await expect(warning).toHaveCount(1)
})

test('Problems groups shared rule causes and edits their intended fields', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'RepeatedRuleSource', displayName: 'Rule source', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'section', id: 'size', displayName: 'Size', collapsedByDefault: true, rows: [
          { kind: 'input', id: 'w', type: { kind: 'concrete', name: 'INT' }, optional: false,
            widget: { widgetType: 'INT', options: {}, default: 3 } },
        ] },
        { kind: 'input', id: 'h', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 3 } },
        { kind: 'input', id: 'flag', type: { kind: 'concrete', name: 'BOOLEAN' }, optional: false,
          widget: { widgetType: 'BOOLEAN', options: {}, default: false } },
        { kind: 'input', id: 'curve', type: { kind: 'concrete', name: 'CURVE' }, optional: false,
          widget: { widgetType: 'CURVE', options: {} } },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'IMAGE' } },
      ],
      validate: ['w <= 6', 'w % 2 == 0', 'h % 2 == 0'].map((formula) => ({
        check: { formula }, message: 'Use a smaller even value', fix: [],
      })),
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeated-rule-causes', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nodes: {
          target: { id: 'target', type: 'RepeatedRuleSource', title: 'Root source', values: { w: 4, h: 6 } },
          first: { id: 'first', type: '#inner', title: 'First detail', values: {} },
          second: { id: 'second', type: '#inner', title: 'Second detail', values: {} },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 4 },
        inner: { id: 'inner', name: 'Detail pass', boundary: { body: [] }, nodes: {
          target: { id: 'target', type: 'RepeatedRuleSource', title: 'Inner source', values: { w: 9, h: 11 } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 },
      },
      view: { graphs: {} },
    }, 'Repeated rule causes')
    await app.queue(app.activeTab()!)
    app.problems.report(app.activeTab()!.id, [
      { severity: 'warning', origin: 'runtime', code: 'runtime.root',
        message: 'Root notice', refs: [{ graphId: 'root', nodeId: 'target' }] },
      { severity: 'info', origin: 'runtime', code: 'runtime.info', message: 'Workflow information' },
    ])
  })
  const panel = page.getByTestId('problems-panel')
  await panel.locator('[data-group="run"] summary').click()
  const shared = panel.getByRole('group', { name: 'Inner source', exact: true })
  const root = panel.getByRole('group', { name: 'Root source', exact: true })
  for (const [view, occurrence] of [['root', undefined], ['first', shared], ['back-to-root', root]] as const) {
    if (occurrence !== undefined) {
      await occurrence.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Show on canvas' }).click()
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get()))
        .toEqual(view === 'back-to-root' ? [] : [view])
      await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
    }
    await expect(shared).toHaveCount(1)
    await expect(shared).toContainText('2 places')
    const lines = shared.getByTestId('problem-box-line')
    await expect(lines).toHaveCount(2)
    await expect(lines.filter({ hasText: 'w Use a smaller even value' })).toHaveCount(1)
    await expect(lines.filter({ hasText: 'h Use a smaller even value' })).toHaveCount(1)
    await expect(shared.getByRole('button', { name: 'Edit field', exact: true })).toHaveCount(2)
    await expect(root.getByTestId('problem-box-line')).toHaveCount(1)
    await expect(panel).toContainText('Workflow information')
    const tabBadge = page.getByTestId('dock-zone-right').locator('[role="tab"][data-tab-id="problems"]').getByTestId('panel-indicator')
    const regionBadge = page.getByTestId('rail-toggle').getByTestId('panel-indicator')
    for (const badge of [tabBadge, regionBadge]) {
      await expect(badge.locator('[aria-hidden="true"]')).toHaveText('3')
      await expect(badge).toHaveAttribute('data-severity', 'error')
    }
    await expect(page.getByTestId('status-problems')).toHaveText('3 problems')
    await expect(page.getByTestId('status-problems')).toHaveAttribute('data-severity', 'error')
    const refusal = page.locator('.dinkster-toast-message[data-kind="error"]').filter({ hasText: 'Run refused' })
    await expect(refusal.locator('.dinkster-toast-detail')).toHaveText('3 problems')
    await page.screenshot({ path: evidencePath('problems-rule-causes', `${view}.png`) })
  }
  const input = page.getByTestId('widget-editor').locator('input')
  for (const [field, value] of [['w', '9'], ['h', '11']] as const) {
    await root.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Show on canvas' }).click()
    if (field === 'w') await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.dispatchTo(app.activeTab()!, { command: 'view.setSectionCollapsed',
        params: { graphId: 'inner', nodeId: 'target', sectionId: 'size', collapsed: true } })
    })
    const before = await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs))
    await shared.getByTestId('problem-box-line').filter({ hasText: `${field} Use a smaller even value` })
      .first().getByRole('button', { name: 'Edit field', exact: true }).click()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue(value)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get())).toEqual(['first'])
    expect(await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs))).toBe(before)
    await expect(panel).not.toContainText('This stored asset has no editable ASSET row')
    await page.screenshot({ path: evidencePath('problems-field-editor', `shared-${field}.png`) })
    await input.press('Escape')
  }
  await shared.getByTestId('problem-box-line').filter({ hasText: 'w Use a smaller even value' })
    .first().getByRole('button', { name: 'Edit field', exact: true }).click()
  await expect(input).toBeFocused()
  await input.fill('4')
  await input.press('Enter')
  await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['inner']!.nodes['target']!.values['w'])).toBe(4)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.problems.report(app.activeTab()!.id, ['flag', 'curve'].map((valueKey) => ({
      severity: 'error' as const, origin: 'runtime' as const, code: 'runtime.field', message: `${valueKey} needs editing`,
      refs: [{ graphId: 'root', nodeId: 'target', valueKey }],
    })))
  })
  const values = await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs))
  for (const field of ['flag', 'curve']) {
    for (let repeat = 0; repeat < 2; repeat += 1) {
      await root.getByTestId('problem-box-line').filter({ hasText: `${field} needs editing` })
        .getByRole('button', { name: 'Edit field', exact: true }).click()
      await expect(page.getByTestId('graph-canvas')).toBeFocused()
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.instancePath.get())).toEqual([])
      expect(await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs))).toBe(values)
      if (field === 'curve') await expect(page.locator('.node-editor-space-overlay[data-node-id="target"][data-value-key="curve"]')).toBeVisible()
    }
    await page.screenshot({ path: evidencePath('problems-field-editor', `${field}-focused.png`) })
  }
})

test('a link-only problem selects and centers the anchored link', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.problems.report(app.activeTab()!.id, [{
      severity: 'error', origin: 'runtime', code: 'runtime.link',
      message: 'Target input: connected types do not match', anchor: { link: 'bad' },
    }])
  })
  await page.getByTestId('problems-panel').locator('[data-group="run"] summary').click()
  await page.getByTestId('problems-panel').getByRole('group', { name: 'Workflow', exact: true })
    .filter({ hasText: 'Target input: connected types do not match' }).click()
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-link-selection', '1')
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const link = renderer.getScene().links.find((candidate) => candidate.id === 'bad')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return Math.hypot(
      (link.x1 + link.x2) / 2 * viewport.scale + viewport.x - canvas.width / 2,
      (link.y1 + link.y2) / 2 * viewport.scale + viewport.y - canvas.height / 2,
    )
  })).toBeLessThan(2)
})

test('Problems locale, text selection, Copy details, and canvas activation remain independent', async ({ context, page, request }) => {
  let objectInfoRequests = 0
  let diagnosticRequests = 0
  page.on('request', (event) => {
    const path = new URL(event.url()).pathname
    if (path === '/object_info') objectInfoRequests += 1
    if (path === '/api/diagnostics') diagnosticRequests += 1
  })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.problems.report(app.activeTab()!.id, [
      {
        severity: 'error', origin: 'runtime', code: 'runtime.browserProof',
        message: 'A long selectable browser proof error message.',
        refs: [{ graphId: 'g0', nodeId: 'source' }],
        anchor: { occurrence: { instancePath: [], node: 'source' } },
        runtime: {
          exceptionType: 'BrowserProofError', exceptionMessage: 'browser proof failed',
          hints: [{ code: 'repair', message: 'Select this runtime hint with the mouse.', suggestion: 'Keep browser copy native.' }],
          traceback: ['Traceback line one', 'Traceback line two'],
        },
      },
      {
        severity: 'warning', origin: 'runtime', code: 'runtime.warningProof',
        message: 'Warning with nested guidance.',
        refs: [{ graphId: 'g0', nodeId: 'target', portId: 'input', direction: 'input' }],
        anchor: { port: { node: 'target', port: 'input' } },
        runtime: {
          exceptionType: 'BrowserProofWarning', exceptionMessage: 'warning proof',
          hints: [{ code: 'warning-help', message: 'Nested warning guidance is fully disclosed.' }],
          traceback: ['Warning traceback'],
        },
      },
    ])
  })

  const panel = page.getByTestId('problems-panel')
  await panel.locator('[data-group="run"] summary').click()
  const error = panel.locator('[data-group="run"]').getByRole('group', { name: 'Problem Source' })
  const warning = panel.locator('[data-group="run"]').getByRole('group', { name: 'Problem Target' })
  await expect(error).toContainText('A long selectable browser proof error message.')
  await expect(warning).toContainText('Warning with nested guidance.')
  // Codes, hints and tracebacks are for bug reports: Copy details carries them, the panel does not draw them.
  await expect(panel).not.toContainText('runtime.browserProof')
  await expect(panel).not.toContainText('Traceback line two')
  await error.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy details' }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  const details = await page.evaluate(() => navigator.clipboard.readText())
  expect(details).toContain('runtime.browserProof')
  expect(details).toContain('Traceback line two')
  expect(details).toContain('Keep browser copy native.')
  expect(details).not.toContain('runtime.warningProof')
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '0')

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await panel.screenshot({ path: evidencePath('issue-457', 'problems-static-i18n-en.png'), animations: 'disabled' })

  await error.locator('.problem-box-message').evaluate((message) => {
    const range = document.createRange()
    range.selectNodeContents(message)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString() ?? '')).toContain('A long selectable browser proof error message.')

  await panel.evaluate((element) => { element.dataset['localeIdentity'] = 'panel' })
  await error.evaluate((element) => { element.dataset['localeIdentity'] = 'error' })
  const objectInfoRequestsBeforeLocaleChange = objectInfoRequests
  const diagnosticRequestsBeforeLocaleChange = diagnosticRequests
  const localeModule = await (await request.get('/src/locale.ts')).text()
  const i18nModule = localeModule.match(/import \{[^}]*\bregisterCatalog\b[^}]*\} from "([^"]+)"/)?.[1]
  expect(i18nModule).toBeDefined()
  await page.evaluate(async ({ i18nModule }) => {
    const { registerCatalog, setLocale } = await import(i18nModule)
    registerCatalog('de-DE', {
      'shell.panel.problems.title': '[Probleme]',
      'problems.action.showOnCanvas': '[Auf Leinwand zeigen]',
      'problems.action.copyDetails': '[Details kopieren]',
    })
    setLocale('de-DE')
  }, { i18nModule: new URL(i18nModule!, page.url()).href })
  await expect(panel).toHaveAttribute('aria-label', '[Probleme]')
  await expect(panel).toHaveAttribute('data-locale-identity', 'panel')
  await expect(error).toHaveAttribute('data-locale-identity', 'error')
  await expect(error).toContainText('A long selectable browser proof error message.')
  await expect(panel).toContainText('raw-pack: raw compatibility refusal')
  await expect(panel).not.toContainText('RawNode')
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString() ?? '')).toContain('A long selectable browser proof error message.')
  await page.waitForTimeout(50)
  expect(objectInfoRequests).toBe(objectInfoRequestsBeforeLocaleChange)
  expect(diagnosticRequests).toBe(diagnosticRequestsBeforeLocaleChange)

  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>('[data-testid="graph-canvas"]')!
    canvas.focus()
    if (document.activeElement !== canvas) throw new Error('canvas did not take focus')
  })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+c' : 'Control+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('A long selectable browser proof error message.')
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '0')
  await page.evaluate(() => document.getSelection()?.removeAllRanges())
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await panel.screenshot({ path: evidencePath('issue-457', 'problems-static-i18n-de-DE.png'), animations: 'disabled' })

  await error.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: '[Details kopieren]' })).toBeVisible()
  await page.getByRole('menuitem', { name: '[Auf Leinwand zeigen]' }).click()
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
  expect(await page.evaluate(() => (window.__dinksterTest!.app as any).canvasBridge.get().selectedNodes())).toEqual(['source'])

  await page.evaluate(() => {
    document.getSelection()?.removeAllRanges()
    window.__dinksterTest!.controller!.setSelection(['target'], [], [])
    document.querySelector<HTMLElement>('[data-testid="graph-canvas"]')!.focus()
  })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+c' : 'Control+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toContain('runtime.browserProof')
})

test('pointing at a pin with a problem opens nothing; the message is in the node\'s box', async ({ page }) => {
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'target'))).toBe(true)
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'target')!
    const pin = node.layout.pins.find((candidate) => candidate.portId === 'input')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    // The fixture places 'target' far from the origin, outside the visible
    // canvas at the seeded viewport; center it so the pin is hoverable.
    renderer.setViewport({
      x: canvas.width / 2 - (node.x + node.layout.width / 2),
      y: canvas.height / 2 - (node.y + node.layout.height / 2),
      scale: 1,
    })
    const viewport = renderer.getViewport()
    return {
      x: canvas.left + node.x * viewport.scale + viewport.x,
      y: canvas.top + (node.y + pin.y) * viewport.scale + viewport.y,
    }
  })
  await page.mouse.move(point.x, point.y)
  await expect(page.getByTestId('app-tooltip')).toContainText('input', { timeout: 1_500 })
  await expect(page.getByTestId('app-tooltip')).toContainText('INT')
  await expect(page.getByTestId('app-tooltip')).not.toContainText('cannot feed')
  await expect(page.getByTestId('problem-box')).toHaveCount(0)
})

test('a clicked Problems tab shows no focus ring; keyboard focus does', async ({ page }) => {
  const tab = page.getByTestId('dock-zone-right').locator('[role="tab"][data-tab-id="problems"]')
  await tab.click()
  await expect(tab).toBeFocused()
  await expect(tab).toHaveCSS('outline-style', 'none')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowRight')
  await expect(tab).toBeFocused()
  await expect(tab).toHaveCSS('outline-style', 'solid')
})
