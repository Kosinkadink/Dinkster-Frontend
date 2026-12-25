/**
 * The node's problem box, end to end in the editor: row outlines, counted
 * tabs, the box opened by a tab click and nothing else, highlight from a line
 * to its row, and one list behind the tab, the box and Problems.
 */
import { expect, mockProjectPacks, openRailPanel, settleWorkflow, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

interface Rect { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
const overlaps = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The node and its pins in page px. */
async function nodeRects(page: Page, nodeId: string): Promise<{ node: Rect; pins: readonly Rect[] }> {
  return page.evaluate((nodeId) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === nodeId)!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const v = renderer.getViewport()
    const at = (x: number, y: number) => ({ x: canvas.left + x * v.scale + v.x, y: canvas.top + y * v.scale + v.y })
    const a = at(node.x, node.y)
    const b = at(node.x + node.layout.width, node.y + node.layout.height)
    return {
      node: { left: a.x, top: a.y, right: b.x, bottom: b.y },
      pins: node.layout.pins.map((pin) => {
        const p = at(node.x + (pin.direction === 'in' ? 0 : node.layout.width), node.y + pin.y)
        return { left: p.x - 8, top: p.y - 8, right: p.x + 8, bottom: p.y + 8 }
      }),
    }
  }, nodeId)
}

async function tabPoint(page: Page, nodeId: string, badgeId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(({ nodeId, badgeId }) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === nodeId)!
    const tab = renderer.getNodeBadgeLayout(node).find((entry) => entry.badge.id === badgeId)!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const v = renderer.getViewport()
    return { x: canvas.left + (tab.x + tab.width / 2) * v.scale + v.x, y: canvas.top + (tab.y + tab.height / 2) * v.scale + v.y }
  }, { nodeId, badgeId })
}

async function rowPoint(page: Page, nodeId: string, inputId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(({ nodeId, inputId }) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === nodeId)!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const v = renderer.getViewport()
    return { x: canvas.left + (node.x + node.layout.width / 2) * v.scale + v.x, y: canvas.top + (node.y + row.y + row.height / 2) * v.scale + v.y }
  }, { nodeId, inputId })
}

const nodeHeight = async (page: Page) => {
  await page.waitForFunction(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((item) => item.id === 'gen'))
  return page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'gen')!.layout.height)
}

test.beforeEach(async ({ page }) => {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'problem-box-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
})

test('import losses appear on the imported node', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'ImportedNode', displayName: 'Imported node', category: 'test', source: 'v3', body: [],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'import-loss', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        imported: { id: 'imported', type: 'ImportedNode', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { imported: { position: { x: 200, y: 120 } } } } } },
    }, 'Imported workflow')
    app.problems.report(app.activeTab()!.id, [{
      severity: 'warning', origin: 'import', code: 'replace.case.warning',
      message: 'The file must be chosen again.',
      refs: [{ graphId: 'g0', nodeId: 'imported' }],
    }])
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['imported'] ?? []).map((badge) => badge.glyph))).toContain('Warning')
  const point = await tabPoint(page, 'imported', 'core.problem.warning')
  await page.mouse.click(point.x, point.y)
  await expect(page.getByTestId('problem-box').getByTestId('problem-box-line'))
    .toHaveText('The file must be chosen again.')

  await page.evaluate(() => window.__dinksterTest!.app.showTransientStatus('Some workflow files could not be found.', { persistent: true }))
  const notice = page.locator('.dinkster-toast-message:not([data-message-measuring])').filter({ hasText: 'Some workflow files could not be found.' })
  await expect(notice).toBeVisible()
  await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'imported')!
    const badge = renderer.getNodeBadgeLayout(node).find((entry) => entry.badge.id === 'core.problem.warning')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const toast = document.querySelector('.dinkster-toast-message:not([data-message-measuring])')!.getBoundingClientRect()
    renderer.setViewport({ x: 100 - node.x, y: toast.top - canvas.top - 40 - badge.y, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => {
    const toast = document.querySelector('.dinkster-toast-message:not([data-message-measuring])')!
    const notice = toast.getBoundingClientRect()
    const box = document.querySelector('[data-testid=problem-box]')!.getBoundingClientRect()
    const left = Math.max(notice.left, box.left), right = Math.min(notice.right, box.right)
    const top = Math.max(notice.top, box.top), bottom = Math.min(notice.bottom, box.bottom)
    return left < right && top < bottom && toast.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
  })).toBe(true)
  await notice.getByRole('button', { name: 'Dismiss notification', exact: true }).click()
  await expect(notice).toHaveCount(0)
})

test('Problems removes retained input findings when their node is deleted', async ({ page }, testInfo) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'RequiredImage', displayName: 'Blur Image', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'deleted-problem', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        blur: { id: 'blur', type: 'RequiredImage', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { blur: { position: { x: 100, y: 100 } } } } } },
    }, 'Deleted problem')
    const tab = app.activeTab()!
    const result = app.compileTab(tab) as import('@dinkster/core').CompileResult
    const missing = (result.ok ? result.artifact.diagnostics : result.diagnostics).find(diagnostic => diagnostic.code === 'compile.input.missing')!
    if (!missing) throw new Error('Expected a real missing input compiler finding')
    app.problems.report(tab.id, [missing, {
      ...missing, origin: 'validation', code: 'validation.missing-input', message: 'image needs a value or a wire.',
    }, { severity: 'warning', origin: 'import', code: 'import.notice', message: 'Workflow notice remains.' }])
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  await expect(panel).toContainText('Blur Image')
  await expect(panel).toContainText('is required')
  await page.screenshot({ path: testInfo.outputPath('before-deletion.png'), animations: 'disabled' })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchEditTo(app.activeTab()!, { command: 'node.remove', params: { graphId: 'g0', nodeIds: ['blur'] } })
  })
  await page.screenshot({ path: testInfo.outputPath('after-deletion.png'), animations: 'disabled' })
  await expect(panel.locator('.problem-box-line')).toHaveCount(1)
  await expect(panel).toContainText('Workflow notice remains.')
  await expect(panel).not.toContainText('is required')
  await expect(panel).not.toContainText('needs a value or a wire')
  await page.getByTestId('graph-canvas').click({ position: { x: 500, y: 300 } })
  await page.keyboard.press('Control+z')
  await expect(panel).toContainText('Blur Image')
  await expect(panel).toContainText('is required')
  await expect(panel.locator('.problem-box-line')).toHaveCount(2)
  await page.screenshot({ path: testInfo.outputPath('after-undo.png'), animations: 'disabled' })
})

test('a blocked tab opens its full reason in the shared box and toggles closed', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'BlockedBoxOutput', displayName: 'Output', category: 'test', source: 'v3', isOutputNode: true, body: [],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'blocked-box', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        output: { id: 'output', type: 'BlockedBoxOutput', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { output: { position: { x: 200, y: 120 } } } } } },
    }, 'Blocked output')
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error('compile failed')
    const execution = { connection: compiled.artifact.connection, prompt: 'blocked-box' } as import('@dinkster/core').ExecutionRef
    app.store.register(execution, compiled.artifact, Date.now())
    const store = app.store as Pick<import('@dinkster/client').ExecutionStore, 'apply'>
    store.apply({ kind: 'nodeBlocked', execution, timestamp: Date.now(), runtimeNodeId: 'output',
      blocked: { origin: 'loader/VAE', message: 'This checkpoint has no VAE. Wire one from Load VAE.' } })
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['output'] ?? []).map(badge => badge.id))).toContain('core.execution.blocked')
  const point = await tabPoint(page, 'output', 'core.execution.blocked')
  const box = page.getByTestId('problem-box')
  await expect(box).toHaveCount(0)
  await page.mouse.click(point.x, point.y)
  await expect(box).toHaveAttribute('data-node', 'output')
  await expect(box.getByTestId('problem-box-line')).toHaveText('This checkpoint has no VAE. Wire one from Load VAE.')
  await page.mouse.click(point.x, point.y)
  await expect(box).toHaveCount(0)
  await page.mouse.click(point.x, point.y)
  await expect(box).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  await page.mouse.click(point.x, point.y)
  await expect(box).toBeVisible()
  await page.mouse.click(800, 500)
  await expect(box).toHaveCount(0)
})

test('a problem outlines its row and the tab opens one box under the node', async ({ page }) => {
  // Generate image: width and height with no lower limit, steps with an upper limit of 10000.
  await page.evaluate(async () => {
    const field = (id: string, value: number, options: Record<string, unknown> = {}) => ({
      kind: 'input', id, type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options, default: value },
    })
    window.__dinksterTest!.app.registerSchemas([{
      type: 'ProblemBoxGenerate', displayName: 'Generate image', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
        field('width', 1024), field('height', 1024), field('steps', 20, { min: 1, max: 10000 }),
      ],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'problem-box', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        gen: { id: 'gen', type: 'ProblemBoxGenerate', values: { width: 1024, height: 1024, steps: 20 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { gen: { position: { x: 200, y: 120 } } } } } },
    }, 'Problem Box')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  // Open-time processing applies number fixes to the document as it finds it, so
  // the out-of-range steps below is written only after it finishes.
  await settleWorkflow(page)
  const cleanHeight = await nodeHeight(page)

  // Width and height are 0, breaking one rule each that reads only that field,
  // reported as the editor reports a failed node rule; steps is beyond its limit.
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    for (const [inputId, value] of [['width', 0], ['height', 0], ['steps', 12000]] as const)
      tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'gen', inputId, value } })
    const rule = (index: number, field: string, message: string) => ({
      severity: 'error' as const, origin: 'compile' as const, code: 'node.rule.failed', message,
      refs: [{ graphId: 'g0', nodeId: 'gen', portId: field, valueKey: field, direction: 'input' as const }],
      data: { rule: index, hasFix: false, fields: [field] },
    })
    app.problems.report(tab.id, [rule(0, 'width', 'Width must be positive.'), rule(1, 'height', 'Height must be positive.')])
  })

  // Row outlines in the kind's color, nothing at the node's edge, counted tabs.
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getRowMarks()['gen'])).toEqual({
    width: 'error', height: 'error', steps: 'warning',
  })
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['gen'] ?? []).map((badge) => badge.glyph))).toEqual(['Error 2', 'Warning'])
  expect(await nodeHeight(page)).toBe(cleanHeight)

  // Selecting the node and pointing at its rows open nothing.
  const steps = await rowPoint(page, 'gen', 'steps')
  await page.mouse.move(steps.x, steps.y)
  const box = page.getByTestId('problem-box')
  await expect(box).toHaveCount(0)
  const nodes = await nodeRects(page, 'gen')
  await page.mouse.click((nodes.node.left + nodes.node.right) / 2, nodes.node.top + 10)
  await page.waitForTimeout(300)
  await expect(box).toHaveCount(0)

  // Clicking Error 2 opens the box: three lines, rows top to bottom.
  const errorTab = await tabPoint(page, 'gen', 'core.problem.error')
  await page.mouse.click(errorTab.x, errorTab.y)
  await expect(box).toHaveAttribute('data-node', 'gen')
  await expect(box.getByTestId('problem-box-line')).toHaveText([
    /^width Width must be positive\./,
    /^height Height must be positive\./,
    /^steps Stored value 12000 /,
  ])

  // Pointing at the height line lights the height row.
  await box.getByTestId('problem-box-line').nth(1).hover()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getProblemRowHighlight()))
    .toEqual({ nodeId: 'gen', row: 'height' })

  // The box's left edge is under the node's; it is at most 400 px wide on screen, and covers
  // neither the node nor any pin.
  const rect = await box.boundingBox()
  const boxRect = { left: rect!.x, top: rect!.y, right: rect!.x + rect!.width, bottom: rect!.y + rect!.height }
  expect(Math.abs(boxRect.left - nodes.node.left)).toBeLessThan(1)
  expect(rect!.width).toBeLessThan(401)
  expect(overlaps(boxRect, nodes.node)).toBe(false)
  for (const pin of nodes.pins) expect(overlaps(boxRect, pin)).toBe(false)

  // Panning to either edge moves the box inside the canvas without squeezing it.
  const viewport = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  for (const edge of ['right', 'left'] as const) {
    await page.evaluate((edge) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'gen')!
      const width = document.querySelector('[data-testid=graph-canvas]')!.clientWidth
      renderer.setViewport({ ...renderer.getViewport(), x: (edge === 'right' ? width - 50 : -80) - node.x })
    }, edge)
    await expect.poll(async () => {
      const bounds = await box.boundingBox()
      const canvas = await page.getByTestId('graph-canvas').boundingBox()
      return bounds !== null && canvas !== null && bounds.x >= canvas.x + 16
        && bounds.x + bounds.width <= canvas.x + canvas.width - 16
    }).toBe(true)
    expect((await box.boundingBox())!.width).toBeCloseTo(rect!.width, 0)
  }
  await page.evaluate((viewport) => window.__dinksterTest!.renderer!.setViewport(viewport), viewport)
  await page.evaluate(() => {
    window.__dinksterTest!.app.settings.set('canvas.detailMode', 'fixed')
    window.__dinksterTest!.app.settings.set('canvas.detailMinPercent', 50)
  })
  await page.evaluate((v) => window.__dinksterTest!.renderer!.setViewport({ ...v, scale: 0.4 }), viewport)
  await expect(box).toHaveCount(0)
  await page.evaluate((v) => window.__dinksterTest!.renderer!.setViewport(v), viewport)
  await expect(box).toHaveAttribute('data-node', 'gen')

  // One list behind the tab, the box and Problems: 2 + 1 causes.
  await openRailPanel(page, 'Problems')
  await expect(page.getByTestId('problems-panel').getByTestId('problem-box-line')).toHaveCount(3)

  // An unrelated value commit must not tear down a focused action while fields are checked.
  const edit = page.getByTestId('problems-panel').locator('[data-row="width"]').getByTestId('problem-box-edit-field')
  await edit.focus()
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'gen', inputId: 'steps', value: 12001 },
  }))
  await settleWorkflow(page)
  await expect(edit).toBeFocused()

  // A minimized node keeps every problem's tab, including a field check on a
  // row it no longer draws.
  await page.keyboard.press('Escape')
  await page.mouse.click(nodes.node.left + 20, nodes.node.top + 10)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'gen')!.layout.minimized)).toBe(true)
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['gen'] ?? []).map((badge) => badge.glyph))).toEqual(['Error 2', 'Warning'])
})

test('numeric Ask me fixes keep other problems, recheck stale offers and undo one fix', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    app.registerSchemas([{
      type: 'ProblemBoxNumbers', displayName: 'Numbers', category: 'test', source: 'v3', isOutputNode: false,
      body: ['amount', 'other'].map((id) => ({
        kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: { min: 0, max: 20, step: 4 }, default: 0 },
      })),
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'numeric-problem-box', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        gen: { id: 'gen', type: 'ProblemBoxNumbers', values: { amount: 14, other: 29 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { gen: { position: { x: 200, y: 120 } } } } } },
    }, 'Numeric problems')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const values = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.gen!.values)
  const box = page.getByTestId('problem-box')
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['gen'] ?? []).map((badge) => badge.id)))
    .toContain('core.problem.warning')
  const point = await tabPoint(page, 'gen', 'core.problem.warning')
  await page.mouse.click(point.x, point.y)
  await expect(box.getByTestId('problem-box-line')).toHaveCount(2)
  await box.getByRole('button', { name: 'Use 12', exact: true }).click()
  await expect.poll(values).toEqual({ amount: 12, other: 29 })
  await expect(box.getByTestId('problem-box-line')).toHaveCount(1)
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(values).toEqual({ amount: 14, other: 29 })
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(values).toEqual({ amount: 12, other: 29 })
  await page.keyboard.press('Control+z')
  await expect.poll(values).toEqual({ amount: 14, other: 29 })
  await expect(box.getByRole('button', { name: 'Use 12', exact: true })).toBeVisible()

  // A remote edit can change a cause without closing the box or granting
  // permission to silently replace the action the person already saw.
  await page.evaluate(() => window.__dinksterTest!.app.dispatchTo(window.__dinksterTest!.app.activeTab()!, {
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'gen', inputId: 'amount', value: 18 },
  }))
  await expect(box.getByRole('button', { name: 'Use 12', exact: true })).toBeVisible()
  await box.getByRole('button', { name: 'Use 12', exact: true }).click()
  await expect(box).toContainText('Could not apply this fix. The workflow changed.')
  await expect.poll(values).toEqual({ amount: 18, other: 29 })
  await box.getByRole('button', { name: 'Check again', exact: true }).click()
  await expect(box.getByRole('button', { name: 'Use 16', exact: true })).toBeVisible()
  expect(await values()).toEqual({ amount: 18, other: 29 })
  await box.getByRole('button', { name: 'Use 16', exact: true }).click()
  await expect.poll(values).toEqual({ amount: 16, other: 29 })
  await expect(box.getByTestId('problem-box-line')).toHaveCount(1)
  await box.getByRole('button', { name: 'Use 20', exact: true }).click()
  await expect.poll(values).toEqual({ amount: 16, other: 20 })
  await expect(box).toHaveCount(0)

  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.settings.set('automaticFixes.numberOutsideLimits', 'apply')
    const doc = app.activeTab()!.store.doc
    await app.openDocument({ ...doc, lineage: 'undo-kept-number', graphs: { ...doc.graphs, g0: {
      ...doc.graphs.g0!, nodes: { gen: { ...doc.graphs.g0!.nodes.gen!, values: { amount: 14, other: 20 } } },
    } } }, 'Kept number')
  })
  await expect.poll(values).toEqual({ amount: 12, other: 20 })
  await page.getByTestId('fixes-notice').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(values).toEqual({ amount: 14, other: 20 })
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['gen'] ?? []).filter((badge) => badge.id.startsWith('core.problem.')))).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getRowMarks()['gen'] ?? {})).toEqual({})
  const kept = await rowPoint(page, 'gen', 'amount')
  await page.mouse.move(kept.x, kept.y)
  await expect(page.getByTestId('app-tooltip')).toContainText('Kept until you change it.')
  await page.mouse.click(kept.x, kept.y)
  const editor = page.getByTestId('widget-editor')
  await expect(editor).toContainText('Kept until you change it.')
  const input = editor.locator('input').first()
  await expect(input).toBeEditable()
  await input.fill('8')
  await input.press('Enter')
  await expect.poll(values).toEqual({ amount: 8, other: 20 })
})

test('a missing model opens only its own review and never queues a workflow', async ({ page }) => {
  const plans: unknown[] = []
  const submissions: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/jobs') submissions.push(request.url())
  })
  await page.route('**/api/models/presence', async (route) => {
    const { models } = route.request().postDataJSON() as { models: { name: string; kind: string }[] }
    await route.fulfill({ json: { models: models.map((model) => ({ ...model, status: 'missing', plannable: true })) } })
  })
  await page.route('**/api/models/downloads?*', (route) => route.fulfill({ json: { instance: 'test', jobs: [] } }))
  await page.route('**/api/models/downloads/plan?*', async (route) => {
    plans.push(route.request().postDataJSON())
    await route.fulfill({ json: { status: 'destination-required' } })
  })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'ProblemBoxModel', displayName: 'Load checkpoint', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'model', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
        widget: { widgetType: 'ASSET', kind: 'model/checkpoint', options: {}, default: null } }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'model-problems', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        gen: { id: 'gen', type: 'ProblemBoxModel', values: { model: 'missing-checkpoint.safetensors' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { gen: { position: { x: 200, y: 120 } } } } } },
    }, 'Missing checkpoint')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getBadges()['gen'] ?? []).map((badge) => badge.id)))
    .toContain('core.problem.error')
  const point = await tabPoint(page, 'gen', 'core.problem.error')
  await page.mouse.click(point.x, point.y)
  const box = page.getByTestId('problem-box')
  await expect(box).toContainText('missing-checkpoint.safetensors is not in a model folder this project uses')
  await expect(box.getByTestId('problem-box-line')).toHaveCount(1)
  await expect(box.getByRole('button', { name: 'Locate or replace', exact: true })).toBeVisible()
  expect(plans).toEqual([])
  await page.screenshot({ path: process.env['DINKSTER_MODEL_BOX_CAPTURE'] ?? test.info().outputPath('missing-model-box.png') })
  await box.getByRole('button', { name: 'Download models', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Download models', exact: true })
  const row = dialog.locator('.dinkster-model-download-row')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('missing-checkpoint.safetensors')
  await expect(row).toContainText('No folder to save it in')
  await expect(row.getByRole('button', { name: 'Choose a folder', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Run', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('asset-consent-acquire')).toHaveCount(0)
  await expect.poll(() => plans.length).toBe(1)
  expect(plans[0]).toMatchObject({ name: 'missing-checkpoint.safetensors', kind: 'model/checkpoint', project: 'default', scope: 'local' })
  await page.screenshot({ path: process.env['DINKSTER_MODEL_REVIEW_CAPTURE'] ?? test.info().outputPath('missing-model-review.png') })
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(row).toHaveCount(0)
  expect(submissions).toEqual([])
  expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
})

for (const status of ['model-hidden', 'folder-disabled'] as const) {
  test(`a ${status} model opens its settings without changing visibility or folders`, async ({ page }) => {
    let releaseSettings!: () => void
    const settingsGate = new Promise<void>((resolve) => { releaseSettings = resolve })
    let releaseLicenses!: () => void
    const licenseGate = new Promise<void>((resolve) => { releaseLicenses = resolve })
    let licenseRequested = false
    if (status === 'model-hidden') await page.route('**/api/models/settings?scope=local', async (route) => {
      const response = await route.fetch()
      await settingsGate
      await route.fulfill({ response })
    })
    if (status === 'model-hidden') await page.route('**/api/models/licenses?scope=local', async (route) => {
      const response = await route.fetch()
      licenseRequested = true
      await licenseGate
      await route.fulfill({ response })
    })
    const writes: string[] = []
    const settingsReads: string[] = []
    page.on('request', (request) => {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(new URL(request.url()).pathname)
      if (request.method() === 'GET' && ['/api/models/providers/huggingface', '/api/models/licenses'].includes(new URL(request.url()).pathname)) settingsReads.push(new URL(request.url()).pathname)
    })
    await page.route('**/api/models/presence', async (route) => {
      const { models } = route.request().postDataJSON() as { models: { name: string; kind: string }[] }
      await route.fulfill({ json: { models: models.map((model) => ({ ...model, status,
        ...(status === 'folder-disabled' ? { disabledLocations: ['Archive', 'Backup'] } : {}),
      })) } })
    })
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([{
        type: 'SettingsModel', displayName: 'Load checkpoint', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'model', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', kind: 'model/checkpoint', options: {}, default: null } }],
      }])
      await app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'model-settings-navigation', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: {
          gen: { id: 'gen', type: 'SettingsModel', values: { model: 'checkpoint.safetensors' } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
        view: { graphs: { g0: { nodes: { gen: { position: { x: 200, y: 120 } } } } } },
      }, 'Model settings navigation')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    })
    await expect.poll(() => page.evaluate(() =>
      (window.__dinksterTest!.renderer!.getBadges()['gen'] ?? []).map((badge) => badge.id)))
      .toContain('core.problem.error')
    const point = await tabPoint(page, 'gen', 'core.problem.error')
    await page.mouse.click(point.x, point.y)
    const box = page.getByTestId('problem-box')
    await expect(box.getByTestId('problem-box-line')).toHaveCount(1)
    await expect(box).toContainText(status === 'model-hidden'
      ? 'checkpoint.safetensors is hidden in this project.'
      : 'checkpoint.safetensors is in a folder this project does not use: Archive and 1 more.')
    await expect(box.getByRole('button', { name: 'Review download', exact: true })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath(`${status}-box.png`) })
    await box.getByRole('button', { name: status === 'model-hidden' ? 'Open model management' : 'Open Storage', exact: true }).click()
    const storage = page.getByTestId('storage-panel')
    await expect(storage).toBeVisible()
    if (status === 'model-hidden') {
      await expect(storage.getByTestId('model-provider').getByRole('button', { name: 'Check sign-in status', exact: true })).toBeVisible()
      releaseSettings()
    }
    await expect(storage.getByTestId('storage-folders')).not.toContainText('Loading')
    if (status === 'model-hidden') {
      await expect.poll(() => licenseRequested).toBe(true)
      releaseLicenses()
      await expect(storage.getByRole('heading', { name: 'Model license rules', exact: true })).toBeVisible()
      await expect(storage.getByTestId('hidden-models')).toBeInViewport()
      expect(settingsReads.sort()).toEqual(['/api/models/licenses', '/api/models/providers/huggingface'])
    } else {
      await expect(storage.getByTestId('model-settings')).toHaveCount(0)
      await expect(storage.locator('.storage-places-heading')).toBeVisible()
    }
    await page.screenshot({ path: test.info().outputPath(`${status}-settings.png`) })
    expect(writes.filter((path) => path !== '/api/models/presence')).toEqual([])
    expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
  })
}

test('a long declared fix keeps a short button and readable help inside a narrow Problems panel', async ({ page }, info) => {
  const label = 'Reset the width to the largest tile this upscaler supports'
  const explanation = 'Keeps the width inside the supported tile size.'
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 2, dinkster: { version: 'long-rule-fix-fixture', schemaWire: 2 },
    nodes: { RuleSized: { displayName: 'Tiled upscaler', body: [
      { kind: 'input', id: 'w', required: true, type: { kind: 'concrete', types: ['INT'] }, default: 3, widget: { type: 'NUMBER', min: 0 } },
    ], validate: [{ check: { formula: 'w <= 6' }, message: 'Width must be 6 or less', severity: 'error',
      fix: [{ step: 'set', field: 'w', value: { value: 6 } }], fixLabel: label, fixDescription: explanation },
    { check: { formula: 'w % 2 == 0' }, message: 'Width must be even', severity: 'error' }] } },
  } }))
  await page.reload()
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'long-rule-fix', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { r: { id: 'r', type: 'RuleSized', values: { w: 9 } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { r: { position: { x: 120, y: 120 } } } } } },
    }, 'Long rule fix')
    app.settings.set('shell.layout.right.width', 300)
  })
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  const action = panel.getByRole('button', { name: 'Fix', exact: true })
  await expect(action).toBeEnabled()
  await expect(panel.locator('[data-group="stops"]')).toBeVisible()
  await expect(panel).toContainText('Tiled upscaler')
  await expect(panel.getByTestId('problem-box-line')).toHaveCount(2)
  for (const width of [400, 300]) {
    await page.evaluate((width) => window.__dinksterTest!.app.shell.rightWidth.set(width), width)
    await expect(page.locator('aside.rail')).toHaveCSS('width', `${width}px`)
    const editField = panel.getByRole('button', { name: 'Edit field', exact: true })
    await expect(editField).toBeEnabled()
    expect(await action.evaluate((button) => button.getBoundingClientRect().width))
      .toBeLessThan(await editField.evaluate((button) => button.getBoundingClientRect().width))
    expect(await action.evaluate((button) => button.getBoundingClientRect().height))
      .toBe(await editField.evaluate((button) => button.getBoundingClientRect().height))
    await page.mouse.move(0, 0)
    await page.screenshot({ path: info.outputPath(`open-group-${width}.png`), animations: 'disabled' })
  }
  await expect.poll(() => panel.evaluate((root) => {
    const right = root.getBoundingClientRect().right
    return root.scrollWidth <= root.clientWidth &&
      Array.from(root.querySelectorAll('.dinkster-problem-block, .problem-box-line, .problem-box-actions'))
        .every((element) => element.getBoundingClientRect().right <= right + 0.5)
  })).toBe(true)
  await expect(panel.getByRole('button', { name: 'Fix all', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Context help', exact: true }).click()
  const help = page.getByRole('tooltip')
  await expect(help).toContainText(label)
  await expect(help).toContainText(explanation)
  expect(await panel.getByTestId('problem-box-line').evaluateAll((rows) => {
    const hovered = rows.find((row) => row.matches(':hover'))!
    const other = rows.find((row) => row !== hovered)!
    const block = hovered.parentElement!
    return getComputedStyle(hovered).backgroundColor === getComputedStyle(other).backgroundColor &&
      getComputedStyle(block).backgroundColor === getComputedStyle(other).backgroundColor
  })).toBe(true)
  await page.screenshot({ path: info.outputPath('declared-help-300.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  const values = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.r!.values)
  await action.focus()
  await expect(action).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(values).toEqual({ w: 6 })
  expect(await page.evaluate(() => (window.__dinksterTest!.app as any).canvasBridge.get().selectedNodes())).toEqual([])
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(values).toEqual({ w: 9 })
  await action.click()
  await expect.poll(values).toEqual({ w: 6 })
})

test('removing a missing node refuses a used output until its wire is removed', async ({ page }) => {
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 2, dinkster: { version: 'join-fix-fixture', schemaWire: 2 },
    nodes: {
      ImageSource: { body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } }] },
      ImagePreview: { displayName: 'Preview image', outputNode: true,
        body: [{ kind: 'input', id: 'image', required: true, type: { kind: 'concrete', types: ['IMAGE'] } }],
        replacements: [{ kind: 'join', from: 'MissingImageEffect', apply: 'fix', joins: [{ input: 'image', output: 'image' }],
          sourceBody: [
            { kind: 'input', id: 'image', required: true, type: { kind: 'concrete', types: ['IMAGE'] } },
            { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
            { kind: 'output', id: 'mask', type: { kind: 'concrete', types: ['IMAGE'] } },
          ] }],
      },
    },
  } }))
  await page.reload()
  await waitForWorkspaceReady(page, 2)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ version: 0.4, nodes: [
      { id: 1, type: 'ImageSource', pos: [30, 80], outputs: [{ name: 'image', links: [1] }] },
      { id: 2, type: 'MissingImageEffect', pos: [350, 80], inputs: [{ name: 'image', link: 1 }],
        outputs: [{ name: 'image', links: [2] }, { name: 'mask', links: [3] }] },
      { id: 3, type: 'ImagePreview', pos: [760, 80], inputs: [{ name: 'image', link: 2 }] },
      { id: 4, type: 'ImagePreview', pos: [760, 360], inputs: [{ name: 'image', link: 3 }] },
    ], links: [[1, 1, 0, 2, 0, 'IMAGE'], [2, 2, 0, 3, 0, 'IMAGE'], [3, 2, 1, 4, 0, 'IMAGE']] }, 'Missing image effect')
    const tab = app.activeTab()!
    const result = app.compileTab(tab)!
    if (!result.ok) app.problems.report(tab.id, result.diagnostics)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  await expect(panel.getByRole('button', { name: 'Fix all', exact: true })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id).sort()))
    .toEqual(['n1', 'n2', 'n3', 'n4'])
  const errorTab = await tabPoint(page, 'n2', 'core.problem.error')
  await page.mouse.click(errorTab.x, errorTab.y)
  const box = page.getByTestId('problem-box')
  const remove = box.getByRole('button', { name: 'Remove and join wires', exact: true })
  await expect(box).toContainText('Joining its wires can change the result.')
  await expect(remove).toHaveAttribute('data-role', 'remove')
  const original = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  await remove.click()
  const refusal = 'Its mask output is still used by Preview image. Unplug it first.'
  await expect(box).toContainText(refusal)
  await expect(box.getByRole('button', { name: 'Check again', exact: true })).toBeVisible()
  await page.getByTestId('graph-canvas').focus()
  await expect(panel).toContainText(refusal)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(original)
  expect((await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'link.disconnect', params: { graphId: 'g0', linkId: 'l3' },
  }))).ok).toBe(true)
  await panel.getByRole('button', { name: 'Remove and join wires', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n2 === undefined)).toBe(true)
  expect(await page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links)
    .map((link) => [link.from, link.to]))).toEqual([
    [{ node: 'n1', port: 'image' }, { node: 'n3', port: 'image' }],
  ])
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n2 !== undefined)).toBe(true)
  expect(await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links))).toHaveLength(2)
})
