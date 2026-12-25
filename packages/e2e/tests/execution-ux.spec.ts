/**
 * execution UX suite: frozen snapshot views, live/frozen sync status,
 * runtime error badges with exact tracebacks, and partial-execution scope
 * (preview highlight + queue-selection submission). Runs against a REAL
 * backend; the only synthetic piece is an injected runtime-error event,
 * pushed through the SAME ExecutionStore.apply path the connection uses.
 */
import { executionDetails, expect, openRailPanel, test, waitForWorkspaceReady, type Page } from './fixtures.js'

const xy = (p: { x: number; y: number }): [number, number] => [p.x, p.y]

/** Reset the viewport to identity so world coords == canvas CSS pixels. */
async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

type Part = { kind: 'header' } | { kind: 'widget'; inputId: string } | { kind: 'badge'; index: number }

/** The run states the canvas is drawing, as {nodeId: state}. */
const drawnStates = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.entries((window.__dinksterTest!.renderer! as unknown as { nodeStates: Record<string, { state: string }> }).nodeStates)
    .map(([id, progress]) => [id, progress.state])))

const settlePaint = (page: Page): Promise<void> => page.evaluate(() =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

/** Page coordinates of a feature of a scene node (assumes identity viewport). */
async function pointOn(page: Page, nodeId: string, part: Part): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ nodeId, part }) => {
      const r = window.__dinksterTest!.renderer!
      const vp = r.getViewport()
      const node = r.getScene().nodes.find((n) => n.id === nodeId)
      if (!node) throw new Error(`no scene node '${nodeId}'`)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const toPage = (wx: number, wy: number) => ({
        x: rect.left + wx * vp.scale + vp.x,
        y: rect.top + wy * vp.scale + vp.y,
      })
      const l = node.layout
      switch (part.kind) {
        case 'header':
          return toPage(node.x + l.width / 2, node.y + l.headerHeight / 2)
        case 'widget': {
          const row = l.rows.find((r) => r.kind === 'widget' && r.inputId === part.inputId)
          if (!row) throw new Error(`no widget row '${part.inputId}' on '${nodeId}'`)
          return toPage(node.x + l.width / 2, node.y + row.y + row.height / 2)
        }
        case 'badge': {
          // Runtime badges are tabs below the node.
          const tab = r.getNodeBadgeLayout(node).filter((entry) => entry.badge.placement === 'below')[part.index]
          if (!tab) throw new Error(`no bottom tab ${part.index} on '${nodeId}'`)
          return toPage(tab.x + tab.width / 2, tab.y + tab.height / 2)
        }
      }
    },
    { nodeId, part },
  )
}

async function toolboxButtonPoint(page: Page, buttonId: string): Promise<{ x: number; y: number }> {
  return page.evaluate((buttonId) => {
    const renderer = window.__dinksterTest!.renderer!
    const layout = renderer.getToolboxLayout()!
    const button = layout.buttons.find((entry) => entry.button.id === buttonId)
    if (!button) throw new Error(`no toolbox button '${buttonId}'`)
    const viewport = renderer.getViewport()
    const rect = document.querySelector<HTMLCanvasElement>('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: rect.left + (button.x + button.size / 2) * viewport.scale + viewport.x,
      y: rect.top + (button.y + button.size / 2) * viewport.scale + viewport.y,
    }
  }, buttonId)
}

/** Queue the active tab and wait for the newest execution row to complete. */
async function queueAndComplete(page: Page): Promise<void> {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.getByTestId('queue-button').click()
  const row = page.getByTestId('execution-row').first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await expect(row.locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
}

const latestExecution = (page: Page) =>
  page.evaluate(() => {
    const execs = [...window.__dinksterTest!.app.store.executions.get().values()]
    const latest = execs.sort((a, b) => b.queuedAt - a.queuedAt)[0]
    if (!latest) throw new Error('no executions')
    return {
      ref: latest.ref,
      status: latest.status,
      scopeKind: latest.artifact?.scope.kind,
      partialTargets: latest.artifact?.partialTargets ?? null,
      promptIds: Object.keys(latest.artifact?.prompt ?? {}).sort(),
    }
  })

/** Root-graph widget values of a tab's document (by tab id, or active tab). */
const rootValues = (page: Page, tabId?: string) =>
  page.evaluate((tabId) => {
    const app = window.__dinksterTest!.app
    const tab = tabId ? app.tabs.get().find((t) => t.id === tabId) : app.activeTab()
    if (!tab) throw new Error(`no tab '${tabId ?? '<active>'}'`)
    const root = tab.graphStack.get()[0]!
    const out: Record<string, Record<string, unknown>> = {}
    for (const [id, n] of Object.entries(tab.store.doc.graphs[root]!.nodes)) out[id] = n.values
    return out
  }, tabId)

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await waitForWorkspaceReady(page)
})

test('a finished run menu remains usable after a late log', async ({ page }, info) => {
  await queueAndComplete(page)
  const execution = await latestExecution(page)
  const row = page.getByTestId('execution-row').first()
  await row.getByRole('button', { name: /^More for / }).click()
  const details = page.getByRole('menuitem', { name: 'Details', exact: true })
  await expect(details).toBeVisible()
  await page.screenshot({ path: info.outputPath('run-menu-before-log.png') })
  await page.evaluate((execution) => {
    const store = window.__dinksterTest!.app.store as Pick<import('@dinkster/client').ExecutionStore, 'apply'>
    store.apply({ kind: 'log', execution: execution.ref as import('@dinkster/core').ExecutionRef, timestamp: Date.now(),
      level: 'info', message: 'Late completed-run diagnostic', seq: 1000000 })
  }, execution)
  await page.screenshot({ path: info.outputPath('run-menu-after-log.png') })
  await expect(details).toBeVisible()
  await details.click()
  await expect(row.getByTestId('run-details')).toBeVisible()
  await expect(row.getByTestId('run-details')).toContainText('Nodes')
})

test('execution row opens a frozen view pinned to that execution', async ({ page }) => {
  await queueAndComplete(page)
  await page.getByTestId('execution-row').first().locator('.execution-open').click()

  // A third, frozen tab opened and became active.
  const tabs = page.getByTestId('tab-bar').locator('.tab')
  await expect(tabs).toHaveCount(3)
  await expect(page.getByTestId('tab-bar').locator('.tab[data-frozen="true"].active')).toHaveCount(1)

  const banner = page.getByTestId('frozen-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toHaveAttribute('data-sync', 'in-sync')
  await expect(banner).toContainText('Matches the live workflow.')
  await expect(banner.locator('.frozen-words')).toHaveAttribute('data-tooltip-label', 'Frozen run, completed')

  // Frozen views never queue and never edit.
  await expect(page.getByTestId('queue-button')).toHaveCount(0)
  await identityViewport(page)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'n0'))).toBe(true)
  await page.mouse.click(...xy(await pointOn(page, 'n0', { kind: 'widget', inputId: 'width' })))
  await expect(page.getByTestId('widget-editor')).not.toBeVisible()

  // Reopening the same execution reuses the tab instead of stacking another.
  await page.getByTestId('frozen-go-live').click()
  await expect(page.getByTestId('tab-bar').locator('.tab[data-frozen="true"].active')).toHaveCount(0)
  await page.getByTestId('execution-row').first().locator('.execution-open').click()
  await expect(tabs).toHaveCount(3)
})

test('frozen snapshot survives live edits and reports the divergence', async ({ page }) => {
  await queueAndComplete(page)
  await page.getByTestId('execution-row').first().locator('.execution-open').click()
  await expect(page.getByTestId('tab-bar').locator('.tab[data-frozen="true"].active')).toHaveCount(1)
  await expect(page.getByTestId('frozen-banner')).toHaveAttribute('data-sync', 'in-sync')
  const frozenTabId = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.id)
  // The frozen view draws what the run did; the engine may serve it from cache.
  await expect.poll(async () => {
    const states = Object.values(await drawnStates(page))
    return states.length > 0 && states.every((state) => state === 'done' || state === 'cached')
  }).toBe(true)

  // The live editor carries no execution chip once the run has finished,
  // and leaves what ran, came from cache or was skipped to the frozen view.
  await page.getByTestId('frozen-go-live').click()
  await expect(page.getByTestId('tab-bar').locator('.tab[data-frozen="true"].active')).toHaveCount(0)
  await expect(page.getByTestId('sync-chip')).toHaveCount(0)
  await settlePaint(page)
  expect(Object.values(await drawnStates(page)).filter((state) => state !== 'error')).toEqual([])

  // Edit a semantic value on the live workflow.
  await identityViewport(page)
  await page.mouse.click(...xy(await pointOn(page, 'n0', { kind: 'widget', inputId: 'width' })))
  const editor = page.getByTestId('widget-editor').locator('input')
  await expect(editor).toBeVisible()
  await editor.fill('128')
  await editor.press('Enter')

  await expect.poll(async () => (await rootValues(page))['n0']!['width']).toBe(128)
  // The frozen document is the compile-time snapshot: untouched by the edit.
  expect((await rootValues(page, frozenTabId))['n0']!['width']).toBe(64)

  // Reopening the run returns to the SAME frozen tab, now reporting divergence.
  await page.getByTestId('execution-row').first().locator('.execution-open').click()
  await expect(page.getByTestId('tab-bar').locator('.tab')).toHaveCount(3)
  await expect(page.getByTestId('frozen-banner')).toHaveAttribute('data-sync', 'diverged')

  // Closing the frozen tab lands back on a live tab.
  const frozenTab = page.getByTestId('tab-bar').locator('.tab[data-frozen="true"]')
  await frozenTab.hover()
  await frozenTab.getByTestId('tab-close').click()
  await expect(page.getByTestId('tab-bar').locator('.tab')).toHaveCount(2)
  await expect(page.getByTestId('frozen-banner')).not.toBeVisible()
})

test('a frozen view without its compile-time schemas warns instead of borrowing others', async ({ page }) => {
  await queueAndComplete(page)

  // A run registered AROUND the compile path (store.register directly) whose
  // recorded schema hash matches no registry this session ever held: the
  // frozen view must show the visible warning, never silently resolve with
  // the backend's current schemas (AP5).
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const result = app.compileTab(tab)
    if (!result?.ok) throw new Error('compile failed')
    const artifact = { ...result.artifact, schemaHash: 'hash-never-held-this-session' }
    const ref = { connection: artifact.connection, prompt: 'synthetic-frozen-registry' }
    app.store.register(ref, artifact, Date.now())
    if (!await app.openExecutionView(ref)) throw new Error('frozen view did not open')
  })
  await expect(page.getByTestId('frozen-banner')).toBeVisible()
  await expect(page.getByTestId('frozen-schema-missing')).toBeVisible()

  // The REAL run's frozen view resolves its retained compile-time registry:
  // banner present, no warning.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const real = [...app.store.executions.get().values()].find(
      (e) => String(e.ref.prompt) !== 'synthetic-frozen-registry',
    )
    if (!real) throw new Error('no real execution')
    if (!await app.openExecutionView(real.ref)) throw new Error('frozen view did not open')
  })
  await expect(page.getByTestId('frozen-banner')).toBeVisible()
  await expect(page.getByTestId('frozen-schema-missing')).not.toBeVisible()
})

test('runtime error opens the shared box and keeps its traceback in Log', async ({ page }) => {
  await queueAndComplete(page)

  // Inject a runtime error through the normalized-event path (same shape the
  // connection produces from execution_error) so the failure is deterministic.
  // The error must land on a NON-terminal run: authoritative terminal states
  // are final by contract (a late error event after 'completed' is ignored),
  // so the error targets a fresh registered run, not the completed one.
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const store = app.store
    const result = app.compileTab(app.activeTab()!)
    if (!result?.ok) throw new Error('compile failed')
    const ref = { connection: result.artifact.connection, prompt: 'synthetic-runtime-error' }
    store.register(ref, result.artifact, Date.now())
    store.apply({
      kind: 'error',
      execution: ref,
      timestamp: Date.now(),
      runtimeNodeId: 'n1',
      detail: {
        exceptionType: 'BoomError',
        exceptionMessage: 'preview exploded',
        traceback: ['Traceback (most recent call last):', '  File "nodes.py", line 42, in preview', 'BoomError: preview exploded'],
        currentInputs: { images: '<tensor 1x64x64x3>' },
      },
    })
  })

  const row = page.getByTestId('execution-row').first()
  await expect(row).toHaveAttribute('data-status', 'error')
  await executionDetails(row)
  await expect(row.locator('.run-chosen-reason')).toHaveText('Run failed.')

  // The badge anchors to the failed node on the canvas.
  await expect
    .poll(() => page.evaluate(() => (window.__dinksterTest!.renderer!.getBadges()['n1'] ?? []).map((b) => b.id)))
    .toContain('core.error')

  await identityViewport(page)
  await settlePaint(page)
  await page.mouse.click(...xy(await pointOn(page, 'n1', { kind: 'badge', index: 0 })))
  const box = page.getByTestId('problem-box')
  await expect(box).toBeVisible()
  await expect(box.getByTestId('problem-box-line')).toContainText('preview exploded')
  await expect(box).not.toContainText('BoomError')
  await expect(box.locator('.traceback')).toHaveCount(0)
  await box.getByRole('button', { name: 'Show in Log', exact: true }).click()
  await expect(page.getByTestId('execution-log-panel')).toBeVisible()
  await expect(page.getByTestId('execution-log-panel')).toContainText('BoomError: preview exploded')
  await expect(page.getByTestId('execution-log-row').locator('.traceback').first()).toContainText('File "nodes.py", line 42, in preview')
  await expect(page.getByTestId('execution-log-panel')).toContainText('images')

  // The same diagnostic is listed in Problems (execution-level view).
  await openRailPanel(page, 'Problems')
  await page.getByTestId('problems-panel').locator('summary').filter({ hasText: 'From the last run' }).click()
  await expect(page.getByTestId('problems-panel')).toContainText('preview exploded')
})

test('a run error loses its color once the failed node changes, and undo brings it back', async ({ page }) => {
  // A synthetic error on a registered run of the current document, as above.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
    const result = app.compileTab(app.activeTab()!)
    if (!result?.ok) throw new Error('compile failed')
    const ref = { connection: result.artifact.connection, prompt: 'synthetic-runtime-error-changed' }
    app.store.register(ref, result.artifact, Date.now())
    app.store.apply({
      kind: 'error', execution: ref, timestamp: Date.now(), runtimeNodeId: 'n1',
      detail: { exceptionType: 'BoomError', exceptionMessage: 'preview exploded', traceback: ['BoomError: preview exploded'] },
    })
  })
  const badgeIds = () => page.evaluate(() => (window.__dinksterTest!.renderer!.getBadges()['n1'] ?? []).map((b) => b.id))
  await expect.poll(badgeIds).toContain('core.error')

  // Changing the failed node's upstream: a Last run tab instead of Error.
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'width', value: 128 },
  }))
  await expect.poll(badgeIds).toContain('core.error.lastRun')
  expect(await badgeIds()).not.toContain('core.error')
  await identityViewport(page)
  await settlePaint(page)
  await page.mouse.click(...xy(await pointOn(page, 'n1', { kind: 'badge', index: 0 })))
  const box = page.getByTestId('problem-box')
  await expect(box).toHaveAttribute('data-kind', 'error')
  await expect(box.locator('.problem-box-notice')).toHaveText('From the last run. Changed since.')
  await expect(box.getByTestId('problem-box-line')).toContainText('preview exploded')
  await page.keyboard.press('Escape')

  // Undo back to the document that ran.
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  await expect.poll(badgeIds).toContain('core.error')
  expect(await badgeIds()).not.toContain('core.error.lastRun')
})

test('queue-up-to-here toolbox hover previews and click submits the partial closure', async ({ page }, info) => {
  const highlight = () =>
    page.evaluate(() => {
      const s = window.__dinksterTest!.renderer!.getScopeHighlight()
      return s ? [...s.nodes].sort() : null
    })

  await identityViewport(page)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'n1'))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['n1']))
  await expect.poll(highlight).toBeNull()
  await settlePaint(page)
  await page.screenshot({ path: info.outputPath('single-node-toolbox.png') })
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons
      .filter(({ button }) => button.id.startsWith('core.queue'))
      .map(({ button }) => button.id))).toEqual(['core.queueUpToHere', 'core.queueFromHere'])

  await expect.poll(async () => {
    const button = await toolboxButtonPoint(page, 'core.queueUpToHere')
    await page.mouse.move(button.x, button.y)
    return highlight()
  }).toEqual(['n0', 'n1'])

  await page.mouse.move(5, 5)
  await expect.poll(highlight).toBeNull()
  const queueButton = await toolboxButtonPoint(page, 'core.queueUpToHere')
  await page.mouse.click(queueButton.x, queueButton.y)

  const row = page.getByTestId('execution-row').first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await expect(row.locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  const exec = await latestExecution(page)
  expect(exec.scopeKind).toBe('partial')
  expect(exec.partialTargets).toEqual(['n1'])
  expect(exec.promptIds).toEqual(['n0', 'n1'])

  expect((await rootValues(page))['n0']!['width']).toBe(64)
})

test('execute-between toolbox hover previews and submits the selected sinks', async ({ page }, info) => {
  const highlight = () =>
    page.evaluate(() => {
      const scope = window.__dinksterTest!.renderer!.getScopeHighlight()
      return scope ? [...scope.nodes].sort() : null
    })

  await identityViewport(page)
  await expect.poll(() => page.evaluate(() =>
    ['n0', 'n1'].every((id) => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id)))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['n0', 'n1']))
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons
      .some(({ button }) => button.id === 'core.queueBetween'))).toBe(true)
  await page.screenshot({ path: info.outputPath('connected-range-toolbox.png') })
  await expect.poll(async () => {
    const button = await toolboxButtonPoint(page, 'core.queueBetween')
    await page.mouse.move(button.x, button.y)
    return highlight()
  }).toEqual(['n0', 'n1'])
  // A document update under a stationary pointer must refresh the same action.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, {
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n0', inputId: 'width', value: 65 },
    })
  })
  await expect.poll(highlight).toEqual(['n0', 'n1'])
  const betweenButton = await toolboxButtonPoint(page, 'core.queueBetween')
  await page.mouse.click(betweenButton.x, betweenButton.y)

  const row = page.getByTestId('execution-row').first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await expect(row.locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  const exec = await latestExecution(page)
  expect(exec.scopeKind).toBe('partial')
  expect(exec.partialTargets).toEqual(['n1'])
  expect(exec.promptIds).toEqual(['n0', 'n1'])
})

test('region toolbar runs the actual nested members, expanded or folded, like explicit selection', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'region-actions', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Region actions', nodes: {
        upstream: { id: 'upstream', type: 'dev.execution.value', values: { value: 17 } },
        first: { id: 'first', type: 'dev.execution.add', values: { amount: 3 } },
        second: { id: 'second', type: 'dev.execution.add', values: { amount: 5 } },
        downstream: { id: 'downstream', type: 'dev.execution.output', values: {} },
        unrelated: { id: 'unrelated', type: 'dev.execution.output', values: { value: 99 } },
      }, links: Object.fromEntries([
        ['upstream', 'first'], ['first', 'second'], ['second', 'downstream'],
      ].map(([from, to], index) => [`l${index}`, {
        id: `l${index}`, from: { node: from, port: 'value' }, to: { node: to, port: 'value' },
      }])), nets: {}, reroutes: {}, nextOrdinal: 6 } },
      view: { graphs: { g0: { nodes: Object.fromEntries([
        ['upstream', 20, 300], ['first', 320, 300], ['second', 640, 300],
        ['downstream', 1400, 300], ['unrelated', 1400, 600],
      ].map(([id, x, y]) => [id, { position: { x, y } }])) } } },
    } as never, 'Region actions')
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
    const tab = app.activeTab()!
    for (const [title, bounds] of [
      ['Inner', { x: 620, y: 250, width: 300, height: 280 }],
      ['Region', { x: 300, y: 200, width: 640, height: 360 }],
    ] as const) await app.dispatchTo(tab, { command: 'view.createGroup', params: { graphId: 'g0', title, bounds } })
    await app.settleWorkflow(tab)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.6 })
  })
  await queueAndComplete(page)
  const select = (region: boolean) => page.evaluate((region) => {
    window.__dinksterTest!.controller!.setSelection(region ? [] : ['first', 'second'], [], [], region ? ['grp1'] : [])
  }, region)
  const highlight = () => page.evaluate(() => {
    const scope = window.__dinksterTest!.renderer!.getScopeHighlight()
    return scope ? [...scope.nodes].sort() : null
  })
  const run = async (id: string) => {
    const previous = (await latestExecution(page)).ref
    await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons
      .some(({ button }) => button.id === id), id)).toBe(true)
    await expect.poll(async () => {
      const point = await toolboxButtonPoint(page, id)
      await page.mouse.move(point.x, point.y)
      return highlight()
    }).not.toBeNull()
    const scope = await highlight()
    await page.mouse.click(...xy(await toolboxButtonPoint(page, id)))
    await expect.poll(async () => (await latestExecution(page)).ref).not.toEqual(previous)
    await expect.poll(async () => (await latestExecution(page)).status).toBe('completed')
    const execution = await latestExecution(page)
    return { scope, scopeKind: execution.scopeKind, targets: execution.partialTargets, prompt: execution.promptIds }
  }
  for (const id of ['core.queueBetween', 'core.queueFromHere']) {
    await select(false)
    const explicit = await run(id)
    expect(explicit.scopeKind).toBe('partial')
    expect(explicit.prompt).toContain('second')
    expect(explicit.prompt).not.toContain('unrelated')
    expect(explicit.prompt.includes('downstream')).toBe(id === 'core.queueFromHere')
    for (const folded of [false, true]) {
      await page.evaluate(async (folded) => {
        const app = window.__dinksterTest!.app
        const doc = app.activeTab()!.store.doc as import('@dinkster/core').WorkflowDocument
        if ((doc.view.graphs.g0!.groups!.grp1!.folded === true) !== folded) {
          await app.dispatchTo(app.activeTab()!, { command: 'view.toggleGroupFold', params: { graphId: 'g0', groupId: 'grp1' } })
        }
      }, folded)
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'first'))).toBe(!folded)
      await select(true)
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons
        .filter(({ button }) => button.id.startsWith('core.queue')).map(({ button }) => button.id)))
        .toEqual(['core.queueBetween', 'core.queueFromHere'])
      expect(await run(id)).toEqual(explicit)
      expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual([])
      await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-group-selection', '1')
      await page.mouse.move(5, 5)
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons
        .filter(({ button }) => button.id.startsWith('core.queue')).map(({ button }) => button.id)))
        .toEqual(['core.queueBetween', 'core.queueFromHere'])
      await page.screenshot({ path: info.outputPath(`region-${id}-${folded ? 'folded' : 'expanded'}.png`), animations: 'disabled' })
    }
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.dispatchTo(app.activeTab()!, { command: 'view.toggleGroupFold', params: { graphId: 'g0', groupId: 'grp1' } })
    })
  }
  await select(true)
  const beforeColor = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  const openColor = async () => page.mouse.click(...xy(await toolboxButtonPoint(page, 'core.color')))
  await openColor()
  await expect(page.locator('[data-item-id="core.group.color.blue"]')).toBeVisible()
  await page.screenshot({ path: info.outputPath('region-color-menu.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('context-menu')).toBeHidden()
  await openColor()
  await page.mouse.click(5, 5)
  await expect(page.getByTestId('context-menu')).toBeHidden()
  await openColor()
  await page.locator('[data-item-id="core.group.color.blue"]').click()
  await expect(page.getByTestId('context-menu')).toBeHidden()
  const colored = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  expect(colored.graphs).toEqual(beforeColor.graphs)
  expect(colored.view.graphs.g0!.nodes).toEqual(beforeColor.view.graphs.g0!.nodes)
  expect(colored.view.graphs.g0!.groups!.grp0).toEqual(beforeColor.view.graphs.g0!.groups!.grp0)
  expect(colored.view.graphs.g0!.groups!.grp1!.color).toBe('#355c7d')
  await page.mouse.click(...xy(await toolboxButtonPoint(page, 'core.extractSubgraph')))
  await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes).length)).toBe(4)
  const converted = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
  const shell = Object.values(converted.nodes).find((node) => node.type.startsWith('#'))!
  expect(Object.values(converted.links).some((link) => 'node' in link.from && 'node' in link.to && link.from.node === 'upstream' && link.to.node === shell.id)).toBe(true)
  expect(Object.values(converted.links).some((link) => 'node' in link.from && 'node' in link.to && link.from.node === shell.id && link.to.node === 'downstream')).toBe(true)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await settlePaint(page)
  await page.screenshot({ path: info.outputPath('region-converted.png'), animations: 'disabled' })
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)).toEqual(colored.graphs.g0!.nodes)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links)).toEqual(colored.graphs.g0!.links)
})

test('Results lens toggles via the lens menu and D hotkey; panels are presentation only', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    for (const nodeId of ['n0', 'n1']) await app.dispatchTo(tab, {
      command: 'view.setPreviewFolded', params: { graphId: tab.store.doc.root, nodeId, folded: false },
    })
  })
  await queueAndComplete(page)

  const panels = () => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const content = renderer.getLensCapabilities().nodeBodyContent
    if (!content) return null
    return Object.fromEntries(renderer.getScene().nodes.flatMap((node) => {
      const rows = content(node)
      return rows == null ? [] : [[node.id, rows]]
    }))
  })
  // Off by default: no panels and the menu reports Standard.
  await expect(page.getByTestId('lens-toggle')).toHaveCount(0)
  await expect(page.getByTestId('lens-switcher')).toHaveAttribute('aria-label', 'Lens: Standard')
  expect(await panels()).toBeNull()
  // Completed previews persist their initial sizes independently of lens changes.
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return ['n0', 'n1'].every((id) => doc.view.graphs[doc.root]?.nodes[id]?.size !== undefined)
  })).toBe(true)
  const revisionBefore = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)

  // Menu on: every non-subgraph scene node gets a panel.
  await page.getByTestId('lens-switcher').click()
  await page.getByRole('menuitemradio', { name: /Results/ }).click()
  await expect(page.getByTestId('lens-switcher')).toContainText('Results')
  await expect.poll(async () => Object.keys((await panels()) ?? {}).sort()).toEqual(['n0', 'n1'])

  // The document never changed: lens is view state only.
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(
    revisionBefore,
  )

  // D hotkey off again (canvas focus, not a text field).
  await page.getByTestId('graph-canvas').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('d')
  await expect(page.getByTestId('lens-switcher')).toHaveAttribute('aria-label', 'Lens: Standard')
  await expect.poll(panels).toBeNull()
})
