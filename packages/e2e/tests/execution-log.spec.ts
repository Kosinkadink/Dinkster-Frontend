import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ExecutionState } from '@dinkster/client'
import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'
import { evidencePath } from './evidence-output.js'

const proofDir = process.env['DINKSTER_EXECUTION_LOG_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

const settlePaint = (page: Page): Promise<void> => page.evaluate(() =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))

interface Seed {
  readonly execution: { readonly connection: string; readonly prompt: string }
  readonly firstNode: string
  readonly lastNode: string
}

interface LogFixtureApp {
  readonly connection: { disconnect(): void }
  readonly store: { readonly executions: {
    get(): Map<string, ExecutionState>
    set(value: ReadonlyMap<string, ExecutionState>): void
  } }
  readonly logs: { set(value: readonly { timestamp: number; severity: 'info' | 'warn'; source: string; message: string }[]): void }
}

/** Open a workflow, register a run, and feed it log events plus one error report. */
async function seedRun(page: Page, workflowName = 'Execution log proof'): Promise<Seed> {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'execution-log-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const seed = await page.evaluate(async (workflowName) => {
    const bridge = window.__dinksterTest!
    bridge.app.registerSchemas([
      {
        type: 'dinkster.image.empty_image', displayName: 'Empty Image', category: 'e2e', source: 'e2e', isOutputNode: false,
        body: [{ kind: 'output', id: 'IMAGE', type: { kind: 'concrete', name: 'IMAGE' } }],
      },
      {
        type: 'dinkster.image.image_scale_by', displayName: 'Scale Image', category: 'e2e', source: 'e2e', isOutputNode: false,
        body: [
          { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
          { kind: 'output', id: 'IMAGE', type: { kind: 'concrete', name: 'IMAGE' } },
        ],
      },
      {
        type: 'dinkster.utilities.preview', displayName: 'Preview', category: 'e2e', source: 'e2e', isOutputNode: true,
        body: [
          { kind: 'input', id: 'input', type: { kind: 'variable', templateId: 'shown' }, optional: false },
          { kind: 'output', id: 'output', type: { kind: 'variable', templateId: 'shown' } },
        ],
      },
    ])
    const diagnostics = (await bridge.app.openDocument(
      bridge.syntheticWorkflow({ chains: 1, chainLength: 4, reroutes: false }),
      workflowName,
    ))
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    const tab = bridge.app.activeTab()!
    const nodeIds = Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes)
    const connection = bridge.app.backends.get()[0]!.id
    const execution = { connection, prompt: 'execution-log-proof-run' }
    type Artifact = Parameters<typeof bridge.app.store.register>[1]
    const app = bridge.app as typeof bridge.app & {
      compilePreviews: { compileTabCached(candidate: typeof tab): { ok: true; artifact: Artifact } | { ok: false } | undefined }
    }
    const compiled = app.compilePreviews.compileTabCached(tab)
    if (compiled === undefined || !compiled.ok) throw new Error(`compile failed: ${JSON.stringify(compiled)}`)
    app.store.register(execution as never, compiled.artifact, Date.now(), { workflowName })
    const base = Date.now()
    const apply = (event: Record<string, unknown>): void => bridge.app.store.apply(event as never)
    apply({ kind: 'started', execution, timestamp: base })
    apply({
      kind: 'log', execution, timestamp: base + 1, level: 'info',
      message: 'loading checkpoint shards', runtimeNodeId: nodeIds[0]!,
      origin: 'logging', logger: 'dinkster.engine', seq: 1,
    })
    apply({
      kind: 'log', execution, timestamp: base + 2, level: 'warning',
      message: 'low free vram, enabling attention slicing', seq: 2,
    })
    apply({
      kind: 'log', execution, timestamp: base + 3, level: 'info',
      message: 'denoising step batch complete', runtimeNodeId: nodeIds[2]!,
      origin: 'stdout', seq: 3,
    })
    apply({
      kind: 'error', execution, timestamp: base + 4, runtimeNodeId: nodeIds[2]!,
      detail: {
        exceptionType: 'RuntimeError',
        exceptionMessage: "execution: input 'image': CUDA out of memory while decoding latents",
        traceback: ['Traceback (most recent call last):', 'RuntimeError: CUDA out of memory'],
        currentInputs: { image: ['latent-image'] },
      },
    })
    return { execution, firstNode: nodeIds[0]!, lastNode: nodeIds[2]! }
  }, workflowName)
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab !== undefined && 'status' in tab.store
  })
  return seed
}

test('App and Run copy the shown records and Run opens on the newest without a placeholder', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1600, height: 1000 })
  await seedRun(page, 'Harbor panorama')
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as LogFixtureApp
    app.connection.disconnect()
    const first = [...app.store.executions.get().values()][0]!
    app.store.executions.set(new Map([
      [first.key, { ...first, queuedAt: 1000 }],
      ['newest', { ...first, key: 'newest', workflowName: 'Mountain sunrise', queuedAt: 2000,
        logs: [{ timestamp: 2001, level: 'info', message: 'Newest run output', seq: 1 }], errors: [] }],
    ]))
  })
  await page.getByTestId('bottom-panel-toggle').click()
  for (let index = 0; index < 12; index++) await page.getByTestId('bottom-resize').press('ArrowUp')
  const scope = page.getByTestId('log-scope')
  await scope.click()
  await page.getByRole('option', { name: 'App', exact: true }).click()
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as LogFixtureApp
    app.logs.set(Array.from({ length: 10 }, (_, index) => ({ timestamp: 1000 + index * 1000,
      severity: index === 4 ? 'warn' : 'info', source: 'schema', message: `Catalog record ${index + 1}` })))
    document.querySelector<HTMLButtonElement>('.activity-log [data-testid="log-copy"]')!.click()
  })
  await expect(page.getByTestId('log-copy').filter({ visible: true })).toHaveText('Copy')
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied.split('\n')).toHaveLength(10)
  expect(copied.split('\n')[0]).toMatch(/^\d\d:\d\d:\d\d \| schema \| Info \| Catalog record 1$/)
  expect(copied.split('\n')[4]).toContain('| schema | Warning | Catalog record 5')
  expect(copied).not.toContain('sc...ma')
  if (proofDir) {
    await page.screenshot({ path: join(proofDir, 'app.png'), animations: 'disabled' })
    console.log(`COPIED LOG:\n${copied}`)
  }
  await scope.click()
  await page.getByRole('option', { name: 'Run', exact: true }).click()
  await expect(page.getByTestId('execution-log-run-select')).toContainText('Mountain sunrise')
  await page.getByTestId('execution-log-run-select').click()
  const options = page.getByRole('option')
  await expect(options).toHaveCount(2)
  await expect(options.nth(0)).toContainText('Mountain sunrise')
  await expect(options.nth(1)).toContainText('Harbor panorama')
  await options.nth(1).click()
  await page.getByTestId('log-copy').filter({ visible: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('loading checkpoint shards')
  await page.getByTestId('execution-log-level-warning').click()
  await page.getByTestId('log-copy').filter({ visible: true }).click()
  const filtered = await page.evaluate(() => navigator.clipboard.readText())
  expect(filtered.split('\n')).toHaveLength(1)
  expect(filtered).toContain('| Run | Warning | low free vram')
  await page.getByTestId('execution-log-level-all').click()
  await page.getByTestId('execution-log-list').evaluate((list) => { list.scrollTop = 0 })
  if (proofDir) await page.screenshot({ path: join(proofDir, 'run.png'), animations: 'disabled' })
  await page.evaluate(() => (window.__dinksterTest!.app as unknown as LogFixtureApp).store.executions.set(new Map()))
  await scope.click()
  await page.getByRole('option', { name: 'Run', exact: true }).click()
  await expect(page.getByTestId('execution-log-run-select')).toHaveCount(0)
  await expect(page.getByTestId('execution-log-empty')).toContainText('No runs yet')
  await expect(page.locator('.execution-log [data-testid="log-copy"]')).toHaveCount(0)
  if (proofDir) await page.screenshot({ path: join(proofDir, 'never-run.png'), animations: 'disabled' })
})

test('run name returns in full when the Log has room again', async ({ page }) => {
  const name = 'Northern observatory calibration and photogrammetry expedition - final copper-wing panorama'
  await page.setViewportSize({ width: 1600, height: 1000 })
  await seedRun(page, name)
  await page.getByTestId('bottom-panel-toggle').click()
  await page.getByTestId('log-scope').click()
  await page.getByRole('option', { name: 'Run', exact: true }).click()
  const label = page.locator('.execution-log-run-name')
  await expect(label).toHaveText(name)
  const suffix = await page.locator('.execution-log-run-label > span:last-child').innerText()
  await expect.poll(() => label.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 760, height: 1000 })
  await expect.poll(() => label.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect(label).toHaveAttribute('data-tooltip-label', name)
  await expect(page.locator('.execution-log-run-label > span:last-child')).toHaveText(suffix)
  if (proofDir) await page.screenshot({ path: join(proofDir, 'run-narrow.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect(label).toHaveText(name)
  await expect.poll(() => label.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
})

test('execution log panel shows live records and changes mounted chrome locale', async ({ page, request }) => {
  let objectInfoRequests = 0
  page.on('request', (event) => {
    if (new URL(event.url()).pathname === '/object_info') objectInfoRequests += 1
  })
  await page.setViewportSize({ width: 1600, height: 1000 })
  const seed = await seedRun(page)
  await page.getByTestId('bottom-panel-toggle').click()
  await page.getByTestId('log-scope').click()
  await page.getByRole('option', { name: 'Run', exact: true }).click()
  await expect(page.getByTestId('execution-log-panel')).toBeVisible()

  const rows = page.getByTestId('execution-log-row')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText('loading checkpoint shards')
  await expect(rows.nth(1)).toContainText('low free vram, enabling attention slicing')
  await expect(rows.nth(3)).toContainText('CUDA out of memory while decoding latents')
  // The error row is the run's error report (the same diagnostic that badges
  // the node), projected into the feed - not a separate error log record.
  await expect(rows.nth(3)).toHaveAttribute('data-source', 'diagnostic')
  await expect(rows.nth(3)).toHaveAttribute('data-level', 'error')
  await expect(rows.nth(0)).toHaveAttribute('data-origin', 'logging')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('app-tooltip')).toHaveCount(0)
  await page.getByTestId('execution-log-panel').screenshot({ path: evidencePath('issue-457', 'execution-log-i18n-en.png'), animations: 'disabled' })

  if (proofDir) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.mouse.move(1000, 80)
    await page.screenshot({ path: join(proofDir, '01-execution-log-panel.png'), animations: 'disabled', fullPage: true })
  }

  // Warnings and errors each select their own records, including diagnostics.
  await page.getByTestId('execution-log-level-warning').click()
  await expect(rows).toHaveCount(1)
  await expect(rows.nth(0)).toHaveAttribute('data-level', 'warning')
  await page.getByTestId('execution-log-level-error').click()
  await expect(rows).toHaveCount(1)
  await expect(rows.nth(0)).toHaveAttribute('data-level', 'error')
  if (proofDir) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.mouse.move(1000, 80)
    await page.screenshot({ path: join(proofDir, '02-level-filter.png'), animations: 'disabled', fullPage: true })
  }
  await page.getByTestId('execution-log-level-all').click()
  await expect(rows).toHaveCount(4)

  // Node filter narrows to one node's records, log and error alike.
  await page.getByTestId('execution-log-node-select').click()
  await page.locator(`[role="option"][data-option-id="${seed.lastNode}"]`).click()
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('denoising step batch complete')
  await expect(rows.nth(1)).toHaveAttribute('data-source', 'diagnostic')
  const objectInfoRequestsBeforeLocaleChange = objectInfoRequests
  const localeModule = await (await request.get('/src/locale.ts')).text()
  const i18nModule = localeModule.match(/import \{[^}]*\bregisterCatalog\b[^}]*\} from "([^"]+)"/)?.[1]
  expect(i18nModule).toBeDefined()
  await page.evaluate(async ({ i18nModule }) => {
    const { registerCatalog, setLocale } = await import(i18nModule)
    registerCatalog('de-DE', {
      'executionLog.aria.contents': '[Ausfuhrungsprotokoll]',
      'executionLog.aria.levelFilters': '[Stufenfilter]',
      'executionLog.aria.records': '[Protokolleintrage]',
      'executionLog.field.node': '[Knoten]',
      'executionLog.field.run': '[Lauf]',
      'executionLog.level.error': '[FEHLER]',
      'executionLog.level.info': '[INFO]',
      'executionLog.level.warning': '[WARNUNG]',
      'executionLog.option.allNodes': '[Alle Knoten]',
      'executionLog.option.current': '[Aktuell]',
      'executionLog.run.label': '[{prompt} :: {status}]',
      'executionLog.status.error': '[STATUS-FEHLER]',
      'executionLog.title.showNode': '[Knoten {id} auf Leinwand zeigen]',
    })
    setLocale('de-DE')
  }, { i18nModule: new URL(i18nModule!, page.url()).href })
  const panel = page.getByTestId('execution-log-panel')
  await expect(panel).toHaveAttribute('aria-label', '[Ausfuhrungsprotokoll]')
  await expect(page.getByTestId('execution-log-list')).toHaveAttribute('aria-label', '[Protokolleintrage]')
  await expect(page.getByTestId('execution-log-node-select')).toHaveAttribute('data-selected-id', seed.lastNode)
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('denoising step batch complete')
  await expect(rows.nth(1)).toContainText('CUDA out of memory while decoding latents')
  await expect(rows.nth(0)).toHaveAttribute('data-origin', 'stdout')
  await expect(rows.nth(1)).toHaveAttribute('data-level', 'error')
  await expect(page.getByTestId('execution-log-node').first()).toHaveAttribute('data-tooltip-label', /auf Leinwand zeigen\]/)
  await page.getByTestId('execution-log-run-select').click()
  await expect(page.getByRole('option').first()).toContainText('[STATUS-FEHLER]')
  await expect(page.getByRole('listbox', { name: '[Lauf]', exact: true })).not.toContainText(seed.execution.prompt)
  await page.keyboard.press('Escape')
  await settlePaint(page)
  expect(objectInfoRequests).toBe(objectInfoRequestsBeforeLocaleChange)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('app-tooltip')).toHaveCount(0)
  await panel.screenshot({ path: evidencePath('issue-457', 'execution-log-i18n-de-DE.png'), animations: 'disabled' })

  // A row's node chip focuses that node on canvas (diagnostic focus path).
  await page.getByTestId('execution-log-node').first().click()
  await settlePaint(page)
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
})

test('tail follow pauses on scroll-up and resumes from the jump button', async ({ page }) => {
  const seed = await seedRun(page)
  await page.getByTestId('bottom-panel-toggle').click()
  await page.getByTestId('log-scope').click()
  await page.getByRole('option', { name: 'Run', exact: true }).click()
  await expect(page.getByTestId('execution-log-panel')).toBeVisible()

  await page.evaluate(({ execution }) => {
    const base = Date.now()
    for (let index = 0; index < 60; index += 1) {
      window.__dinksterTest!.app.store.apply({
        kind: 'log', execution, timestamp: base + index, level: 'info',
        message: `sampler step ${index + 1}/60 complete`, seq: 10 + index,
      } as never)
    }
  }, seed)
  const rowCount = 64
  await expect(page.getByTestId('execution-log-row')).toHaveCount(rowCount)

  const list = page.getByTestId('execution-log-list')
  const atTail = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 8)
  expect(await atTail()).toBe(true)
  await expect(page.getByTestId('execution-log-resume')).toHaveCount(0)

  // Scrolling up disengages tail follow: new records no longer move the view.
  await list.evaluate((el) => { el.scrollTop = 0 })
  await expect(page.getByTestId('execution-log-resume')).toBeVisible()
  await page.evaluate(({ execution }) => {
    window.__dinksterTest!.app.store.apply({
      kind: 'log', execution, timestamp: Date.now(), level: 'warning',
      message: 'appended while scrolled up', seq: 99,
    } as never)
  }, seed)
  await expect(page.getByTestId('execution-log-row')).toHaveCount(rowCount + 1)
  expect(await list.evaluate((el) => el.scrollTop)).toBeLessThan(50)

  await page.getByTestId('execution-log-resume').click()
  await expect(page.getByTestId('execution-log-resume')).toHaveCount(0)
  expect(await atTail()).toBe(true)
})

/** Page coordinates inside a named badge, or the first below-lane badge. */
async function bottomBadgePoint(page: Page, nodeId: string, badgeId?: string): Promise<{ x: number; y: number }> {
  await page.waitForFunction((nodeId) => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === nodeId),
    nodeId, { timeout: 5000 })
  return page.evaluate(({ nodeId, badgeId }) => {
    const r = window.__dinksterTest!.renderer!
    const vp = r.getViewport()
    const node = r.getScene().nodes.find((n) => n.id === nodeId)
    if (!node) throw new Error(`no scene node '${nodeId}'`)
    const tab = r.getNodeBadgeLayout(node).find((entry) => badgeId === undefined ? entry.badge.placement === 'below' : entry.badge.id === badgeId)
    if (!tab) throw new Error(`no bottom tab on '${nodeId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + (tab.x + 8) * vp.scale + vp.x,
      y: rect.top + (tab.y + tab.height / 2) * vp.scale + vp.y,
    }
  }, { nodeId, badgeId })
}

test('bottom badges expose the run error report and log records per node', async ({ page }, testInfo) => {
  const seed = await seedRun(page)
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await settlePaint(page)

  // The errored node carries its error tab on the bottom edge.
  const errorPoint = await bottomBadgePoint(page, seed.lastNode)
  await page.mouse.click(errorPoint.x, errorPoint.y)
  const box = page.getByTestId('problem-box')
  await expect(box).toBeVisible()
  await expect(box.getByTestId('problem-box-line')).toContainText('CUDA out of memory while decoding latents')
  await expect(box).not.toContainText('RuntimeError')
  await expect(box).not.toContainText("input 'image':")
  await expect(box).not.toContainText('latent-image')
  await expect.poll(() => page.evaluate((nodeId) =>
    window.__dinksterTest!.renderer!.getRowMarks()[nodeId]?.['image'], seed.lastNode)).toBe('error')
  await expect(box.locator('.traceback')).toHaveCount(0)
  await expect(box.locator('.badge-popover-title')).toHaveCount(0)
  await box.screenshot({ path: testInfo.outputPath('run-error-box-dark.png') })

  // Open in Execution log pre-filters the panel to the node's rows.
  await box.getByRole('button', { name: 'Show in Log', exact: true }).click()
  await expect(box).not.toBeVisible()
  await expect(page.getByTestId('execution-log-panel')).toBeVisible()
  await expect(page.getByTestId('execution-log-node-select')).toHaveAttribute('data-selected-id', seed.lastNode)
  const rows = page.getByTestId('execution-log-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.locator('.traceback').first()).toContainText('RuntimeError: CUDA out of memory')
  await expect(rows.locator('.traceback').last()).toContainText('latent-image')
  await page.getByTestId('execution-log-panel').screenshot({ path: testInfo.outputPath('run-error-log-dark.png') })

  // The info-logging node carries the compact info dot; its popover lists
  // the run's records for that node.
  const infoPoint = await bottomBadgePoint(page, seed.firstNode)
  await page.mouse.click(infoPoint.x, infoPoint.y)
  await expect(box).toBeVisible()
  await expect(box).toHaveAttribute('data-kind', 'info')
  await expect(box.getByTestId('problem-box-line')).toContainText('loading checkpoint shards')

  // Different tabs on the same node switch the box in a single click.
  await page.mouse.click(errorPoint.x, errorPoint.y)
  await expect(box).toHaveAttribute('data-kind', 'error')
  const sameNodeInfoPoint = await bottomBadgePoint(page, seed.lastNode, 'core.log.info')
  await page.mouse.click(sameNodeInfoPoint.x, sameNodeInfoPoint.y)
  await expect(box).toBeVisible()
  await expect(box).toHaveAttribute('data-kind', 'info')

  // Dismissing the error badge hides it; the error report is untouched.
  await page.mouse.click(errorPoint.x, errorPoint.y)
  await expect(box).toHaveAttribute('data-kind', 'error')
  await box.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await expect(box).not.toBeVisible()
  await settlePaint(page)
  // The lane is left-aligned, so the node's info dot takes the freed slot:
  // clicking the same point now opens the info popover, not the error one.
  await page.mouse.click(errorPoint.x, errorPoint.y)
  await expect(box).toBeVisible()
  await expect(box).toHaveAttribute('data-kind', 'info')
  await box.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await expect(box).not.toBeVisible()
  await expect.poll(() => page.evaluate((nodeId) =>
    (window.__dinksterTest!.renderer!.getBadges()[nodeId] ?? []).map((badge) => badge.id), seed.lastNode))
    .not.toContain('core.log.info')
  const errorCount = await page.evaluate(({ execution }) => {
    const state = [...window.__dinksterTest!.app.store.executions.get().values()]
      .find((entry) => entry.ref.prompt === execution.prompt)
    return state?.errors.length ?? 0
  }, seed)
  expect(errorCount).toBe(1)
  await expect.poll(() => page.evaluate((nodeId) =>
    window.__dinksterTest!.renderer!.getRowMarks()[nodeId]?.['image'], seed.lastNode)).toBeUndefined()

  await page.evaluate(({ execution, firstNode }) => {
    window.__dinksterTest!.app.store.apply({ kind: 'log', execution, timestamp: Date.now(), level: 'warning',
      message: 'The image has no color profile.', runtimeNodeId: firstNode, seq: 4 } as never)
  }, seed)
  await settlePaint(page)
  const warningPoint = await bottomBadgePoint(page, seed.firstNode, 'core.log.warning')
  await page.mouse.click(warningPoint.x, warningPoint.y)
  await expect(box).toHaveAttribute('data-kind', 'warning')
  await expect(box).toContainText('The image has no color profile.')
  await box.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await expect(box).not.toBeVisible()
  await expect.poll(() => page.evaluate((nodeId) =>
    (window.__dinksterTest!.renderer!.getBadges()[nodeId] ?? []).map((badge) => badge.id), seed.firstNode))
    .not.toContain('core.log.warning')
})
