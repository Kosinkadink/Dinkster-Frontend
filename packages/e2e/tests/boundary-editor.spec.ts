/**
 * Boundary editor: while editing a subgraph definition, the Boundary panel
 * lists the definition's forwarded inputs and outputs. Renames are single
 * undo steps that wait for acceptance, names round-trip through the
 * document, frozen views stay inspectable, and region roles stay owned by
 * the occurrence.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { boundaryItems, type Boundary } from '@dinkster/core'
import { expect, openRailPanel, nativeTest as test, waitForWorkspaceReady, subgraphMarkPoint, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_BOUNDARY_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

async function capture(page: Page, name: string): Promise<void> {
  if (!proofDir) return
  await page.screenshot({ path: join(proofDir, `${name}.png`), animations: 'disabled', fullPage: true })
}

async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

const activeDoc = (page: Page) =>
  page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)

const boundaryTab = (page: Page) =>
  page.getByTestId('dock-zone-right').locator('[role="tab"][data-tab-id="boundary"]')

const runsTab = (page: Page) =>
  page.getByTestId('dock-zone-right').locator('[role="tab"][data-tab-id="runs"]')

async function widenRail(page: Page): Promise<void> {
  await page.getByTestId('rail-resize').focus()
  await page.keyboard.press('End')
}

async function drillIntoOccurrence(page: Page): Promise<void> {
  await page.getByTestId('rail-resize').focus()
  await page.keyboard.press('Home')
  await identityViewport(page)
  await runsTab(page).click()
  const activeRailTabId = await page.getByTestId('dock-zone-right')
    .locator('[role="tab"][aria-selected="true"]')
    .getAttribute('data-tab-id')
  const previousRailTab = page.getByTestId('dock-zone-right')
    .locator(`[role="tab"][data-tab-id="${activeRailTabId}"]`)
  const mark = await subgraphMarkPoint(page, 'i0')
  await page.mouse.dblclick(mark.x, mark.y)
  await expect(page.getByTestId('graph-breadcrumb')).toBeVisible()
  await expect(previousRailTab).toHaveAttribute('aria-selected', 'true')
  await widenRail(page)
  await expect(boundaryTab(page)).toBeVisible()
  if (await boundaryTab(page).getAttribute('aria-selected') === 'false') {
    await capture(page, 'boundary-tab-subgraph')
  }
  await openRailPanel(page, 'Boundary')
  await expect(page.getByTestId('boundary-panel')).toBeVisible()
}

async function openBoundaryWorkflow(page: Page, shared = false): Promise<void> {
  await page.evaluate(async (shared) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([
      {
        type: 'GrowTest',
        displayName: 'Grow Test',
        category: 'test',
        source: 'v3',
        isOutputNode: false,
        body: [
          { kind: 'input', id: 'masks_m4', type: { kind: 'concrete', name: 'MASK' }, optional: true, onAbsent: 'fail' },
          { kind: 'input', id: 'masks_m7', type: { kind: 'concrete', name: 'MASK' }, optional: true },
          { kind: 'input', id: 'image_3', type: { kind: 'concrete', name: 'IMAGE' }, optional: true },
          { kind: 'output', id: 'out0', type: { kind: 'concrete', name: 'IMAGE' } },
          { kind: 'output', id: 'MASK', type: { kind: 'concrete', name: 'MASK' } },
          { kind: 'input', id: 'strength', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
            widget: { widgetType: 'FLOAT', default: 0.5, options: {} } },
          { kind: 'button', id: 'reset', label: 'Reset strength',
            steps: [{ step: 'set', field: 'strength', value: { formula: '0.5' } }] },
          ...Array.from({ length: 6 }, (_, index) => ({
            kind: 'input' as const,
            id: `dense_input_${index}`,
            displayName: `Dense input ${index + 1}`,
            type: { kind: 'concrete' as const, name: 'IMAGE' },
            optional: true,
          })),
          ...Array.from({ length: 6 }, (_, index) => ({
            kind: 'output' as const,
            id: `dense_output_${index}`,
            displayName: `Dense output ${index + 1}`,
            type: { kind: 'concrete' as const, name: index === 1 ? 'BOOLEAN' : 'IMAGE' },
          })),
        ],
      },
    ])
    await app.openDocument(
      {
        format: 'dinkster-workflow',
        formatVersion: 1,
        lineage: 'lineage-boundary-editor',
        root: 'g0',
        graphs: {
          g0: {
            id: 'g0',
            name: 'root',
            nodes: { i0: { id: 'i0', type: '#sub', values: {} }, ...(shared ? { i1: { id: 'i1', type: '#sub', values: {} } } : {}) },
            links: shared ? {
              outside0: { id: 'outside0', from: { node: 'i0', port: 'MASK' }, to: { node: 'i1', port: 'workflow.input.masks_m4' } },
              outside1: { id: 'outside1', from: { node: 'i1', port: 'MASK' }, to: { node: 'i0', port: 'workflow.input.masks_m4' } },
            } : {},
            nets: {},
            reroutes: {},
            nextOrdinal: 100,
          },
          sub: {
            id: 'sub',
            name: 'Grower',
            nodes: { n1: { id: 'n1', type: 'GrowTest', values: {} } },
            links: {},
            nets: {},
            reroutes: {},
            boundary: {
              body: [
                { kind: 'input', id: 'workflow.input.masks_m4', binds: { kind: 'port', node: 'n1', port: 'masks_m4' } },
                { kind: 'input', id: 'workflow.input.masks_m7', binds: { kind: 'port', node: 'n1', port: 'masks_m7' } },
                { kind: 'input', id: 'image_3', binds: { kind: 'port', node: 'n1', port: 'image_3' } },
                ...Array.from({ length: 6 }, (_, index) => ({
                  kind: 'input' as const,
                  id: `workflow.input.${'long-path-segment.'.repeat(index === 5 ? 3 : 0)}${index}`,
                  binds: { kind: 'port' as const, node: 'n1', port: `dense_input_${index}` },
                })),
                { kind: 'output', id: 'image', binds: { kind: 'port', node: 'n1', port: 'out0' } },
                { kind: 'output', id: 'MASK', binds: { kind: 'port', node: 'n1', port: 'MASK' } },
                ...Array.from({ length: 6 }, (_, index) => ({
                  kind: 'output' as const,
                  id: `workflow.output.${'long-path-segment.'.repeat(index === 5 ? 3 : 0)}${index}`,
                  binds: { kind: 'port' as const, node: 'n1', port: `dense_output_${index}` },
                })),
              ],
            },
            nextOrdinal: 100,
          },
        },
        view: {
          graphs: {
            g0: { nodes: { i0: { position: { x: 120, y: 120 } } } },
            sub: { nodes: { n1: { position: { x: 120, y: 120 } } } },
          },
        },
      },
      'BoundaryEditor',
    )
  }, shared)
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab?.store.doc.lineage === 'lineage-boundary-editor' && 'status' in tab.store
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await widenRail(page)
  await runsTab(page).click()
  await expect(runsTab(page)).toHaveAttribute('aria-selected', 'true')
  await expect(boundaryTab(page)).toHaveCount(0)
  await capture(page, 'boundary-tab-normal-root')
  // Drill into the definition: the panel edits definitions, not instances.
  await drillIntoOccurrence(page)
}

/** Blur the last-clicked checkbox so window-level undo keys are not
 * swallowed by the in-field guard. (The panel's own h2 is display:none
 * under the rail section host, so blur programmatically.) */
async function blurControls(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.annotations.some((annotation) => annotation.type === 'mock-boundary-dispatch')) {
    await page.route(/\/(supervisor|memory)\//, (route) => route.fulfill({ status: 503, json: {} }))
    await page.route(/\/api\/.*/, (route) => route.fulfill({ status: 503, json: {} }))
    await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'boundary-fixture', schemaWire: 2 }, nodes: {},
    } }))
    await page.routeWebSocket('**/api/events?*', () => {})
  }
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await openBoundaryWorkflow(page, testInfo.annotations.some((annotation) => annotation.type === 'shared-boundary'))
})

test('the Boundary panel edits pin retention for the shared definition', {
  annotation: { type: 'shared-boundary' },
}, async ({ page }) => {
  const toggle = page.getByRole('checkbox', { name: 'Keep unused pins' })
  await expect(toggle).not.toBeChecked()
  await page.getByText('Keep unused pins', { exact: true }).click()
  await expect(toggle).toBeChecked()
  await expect.poll(async () => (await activeDoc(page)).graphs.sub!.keepUnusedPins).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.8 }))
  await capture(page, 'keep-unused-pins-panel')
  await blurControls(page)
  await page.keyboard.press('Control+z')
  await expect(toggle).not.toBeChecked()
})

test('boundary edits await acceptance and preserve refused drafts for retry', {
  annotation: { type: 'mock-boundary-dispatch' },
}, async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    const dispatch = app.dispatchTo.bind(app)
    ;(window as any).__boundaryPending = []
    app.dispatchTo = (tab: any, invocation: any) => new Promise((resolve) => {
      ;(window as any).__boundaryPending.push((accepted: boolean) => resolve(accepted
        ? dispatch(tab, invocation)
        : { ok: false, diagnostics: [{ severity: 'error', origin: 'command', code: 'command.rejected', message: 'Boundary edit refused for test' }] }))
    })
  })
  const panel = page.getByTestId('boundary-panel')
  const item = page.locator('[data-entry-id="workflow.input.masks_m4"]')
  const input = panel.getByTestId('boundary-name-input')
  const settle = (index: number, accepted: boolean) => page.evaluate(({ index, accepted }) => {
    ;(window as any).__boundaryPending[index](accepted)
  }, { index, accepted })
  await item.click()
  await page.screenshot({ path: testInfo.outputPath('boundary-default.png') })
  await input.fill('  Batch Masks  ')
  await input.press('Tab')
  await expect(panel).toHaveAttribute('aria-busy', 'true')
  await expect(input).toBeDisabled()
  await expect(input).toHaveValue('  Batch Masks  ')
  expect(boundaryItems((await activeDoc(page)).graphs.sub!.boundary as Boundary | undefined, 'inputs')[0]).not.toHaveProperty('displayName')
  await input.dispatchEvent('change')
  expect(await page.evaluate(() => (window as any).__boundaryPending.length)).toBe(1)
  await page.screenshot({ path: testInfo.outputPath('boundary-pending.png') })
  await settle(0, false)
  await expect(input).toBeEnabled()
  await expect(input).toHaveValue('  Batch Masks  ')
  await expect(panel.getByTestId('boundary-notice')).toHaveText('Boundary edit refused for test')
  await page.screenshot({ path: testInfo.outputPath('boundary-refused.png') })
  await input.focus()
  await input.press('Tab')
  await settle(1, true)
  await expect(input).toBeEnabled()
  await expect(input).toHaveValue('Batch Masks')
  await expect(panel.getByTestId('boundary-notice')).toHaveCount(0)
  expect(boundaryItems((await activeDoc(page)).graphs.sub!.boundary as Boundary | undefined, 'inputs')[0]).toMatchObject({ displayName: 'Batch Masks' })
  await page.screenshot({ path: testInfo.outputPath('boundary-accepted.png') })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await expect(input).toHaveValue('')
})

test('canvas selection clears the edited row and shared pin removal is immediate with complete Undo', {
  annotation: [{ type: 'mock-boundary-dispatch' }, { type: 'shared-boundary' }],
}, async ({ page }) => {
  await page.getByTestId('rail-resize').focus()
  await page.keyboard.press('Home')
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
  const point = (kind: 'input' | 'output' | 'node' | 'input-pin') => page.evaluate((kind) => {
    const renderer = window.__dinksterTest!.renderer!
    const scene = renderer.getScene()
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    const node = scene.nodes.find((node) => node.id === 'n1')!
    const boundary = scene.boundaryNodes.find((node) => node.side === (kind === 'output' ? 'outputs' : 'inputs'))!
    const pin = boundary.layout.pins.find((pin) => pin.portId !== '__add__')!
    const x = kind === 'node' ? node.x + node.layout.width / 2 : boundary.x + boundary.layout.width / (kind === 'input-pin' ? 1 : 2)
    const y = kind === 'node' ? node.y + node.layout.headerHeight / 2 : boundary.y + pin.y
    return { x: rect.left + x * viewport.scale + viewport.x, y: rect.top + y * viewport.scale + viewport.y }
  }, kind)
  const click = async (kind: 'input' | 'output' | 'node') => {
    const position = await point(kind)
    await page.mouse.click(position.x, position.y)
  }
  const panel = page.getByTestId('boundary-panel')
  const settings = panel.getByTestId('boundary-settings')
  await click('input')
  await expect(settings).toHaveAttribute('data-boundary-id', 'workflow.input.masks_m4')
  await click('output')
  await expect(settings).toHaveAttribute('data-boundary-id', 'image')
  await capture(page, 'boundary-row-clicked')
  await click('node')
  await expect(settings).toHaveCount(0)
  await expect(panel.getByTestId('boundary-pick')).toBeVisible()
  await capture(page, 'boundary-row-after-node')
  await click('input')
  await expect(settings).toBeVisible()
  await page.getByTestId('graph-canvas').click({ position: { x: 30, y: 700 } })
  await expect(settings).toHaveCount(0)
  await expect(panel.getByTestId('boundary-pick')).toBeVisible()
  await capture(page, 'boundary-row-after-empty')

  await click('input')
  const before = await activeDoc(page)
  expect(Object.keys(before.graphs.g0!.links)).toEqual(['outside0', 'outside1'])
  const pin = await point('input-pin')
  await page.mouse.click(pin.x, pin.y, { button: 'right' })
  await page.getByTestId('context-menu').locator('[data-item-id="core.boundary.remove"]').click()
  await expect(panel.getByTestId('boundary-remove-confirm')).toHaveCount(0)
  const toast = page.locator('.dinkster-toast-row').filter({ hasText: 'Removed in 2 places' })
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: 'Undo', exact: true }).hover()
  await expect.poll(async () => boundaryItems((await activeDoc(page)).graphs.sub!.boundary as Boundary | undefined, 'inputs')
    .some((item) => item.id === 'workflow.input.masks_m4')).toBe(false)
  const removed = await activeDoc(page)
  expect(removed.graphs.g0!.links).toEqual({})
  expect(removed.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
  expect(removed.graphs.sub!.nodes).toEqual(before.graphs.sub!.nodes)
  expect(Object.values(removed.graphs.g0!.nodes).filter((node) => node.type === '#sub')).toHaveLength(2)
  await capture(page, 'single-shared-pin-toast-dark')
  await click('node')
  await expect(settings).toHaveCount(0)
  await toast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(() => activeDoc(page)).toEqual(before)
})

test('disconnected pins and exposed buttons remove immediately and each toast Undo restores the document', {
  annotation: [{ type: 'mock-boundary-dispatch' }, { type: 'shared-boundary' }],
}, async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const doc = structuredClone(app.activeTab()!.store.doc)
    const sub = doc.graphs.sub!
    sub.keepUnusedPins = true
    sub.boundary = { body: [...sub.boundary!.body,
      { kind: 'input', id: 'strength', binds: { kind: 'port', node: 'n1', port: 'strength' }, promoted: true },
      ...Array.from({ length: 4 }, (_, index) => ({ kind: 'input', id: `unused${index}`,
        binds: { kind: 'unbound', type: { kind: 'concrete', name: 'MASK' } } })),
      { kind: 'button', id: 'reset', node: 'n1', button: 'reset' },
    ] } as NonNullable<typeof sub.boundary>
    Object.assign(doc.graphs.g0!.links, {
      unusedOutside0: { id: 'unusedOutside0', from: { node: 'i0', port: 'MASK' }, to: { node: 'i1', port: 'unused0' } },
      unusedOutside1: { id: 'unusedOutside1', from: { node: 'i1', port: 'MASK' }, to: { node: 'i0', port: 'unused1' } },
    })
    const diagnostics = await app.openDocument(doc, 'Removal Undo')
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
  })
  await waitForWorkspaceReady(page)
  await drillIntoOccurrence(page)
  await expect(page.locator('[data-entry-id="unused3"]')).toBeVisible()
  const before = await activeDoc(page)
  await page.getByTestId('rail-resize').focus()
  await page.keyboard.press('Home')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().boundaryNodes
    .some((node) => node.side === 'inputs' && node.layout.pins.some((pin) => pin.portId === 'unused0')))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
  const pin = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const boundary = renderer.getScene().boundaryNodes.find((node) => node.side === 'inputs')!
    const pin = boundary.layout.pins.find((pin) => pin.portId === 'unused0')!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return { x: rect.left + (boundary.x + boundary.layout.width) * viewport.scale + viewport.x,
      y: rect.top + (boundary.y + pin.y) * viewport.scale + viewport.y }
  })
  await page.mouse.click(pin.x, pin.y, { button: 'right' })
  await page.getByTestId('context-menu').locator('[data-item-id="core.boundary.removeDisconnected"]').click()
  await expect(page.locator('.dinkster-confirmation')).toHaveCount(0)
  const bulkToast = page.locator('.dinkster-toast-row').filter({ hasText: 'Removed 4 pins in 2 places' })
  await expect(bulkToast).toBeVisible()
  await bulkToast.getByRole('button', { name: 'Undo', exact: true }).hover()
  for (let index = 0; index < 4; index++) await expect(page.locator(`[data-entry-id="unused${index}"]`)).toHaveCount(0)
  expect(Object.keys(before.graphs.g0!.links)).toEqual(['outside0', 'outside1', 'unusedOutside0', 'unusedOutside1'])
  expect((await activeDoc(page)).graphs.g0!.links).toEqual({ outside0: before.graphs.g0!.links.outside0, outside1: before.graphs.g0!.links.outside1 })
  await capture(page, 'disconnected-pins-toast-dark')
  await bulkToast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(() => activeDoc(page)).toEqual(before)

  const separator = await page.getByTestId('rail-resize').boundingBox()
  expect(separator).not.toBeNull()
  await page.mouse.move(separator!.x + separator!.width / 2, separator!.y + 100)
  await page.mouse.down()
  await page.mouse.move(1000, separator!.y + 100)
  await page.mouse.up()
  await expect(page.locator('[data-entry-id="reset"] .boundary-tree-label')).toHaveText('Reset strength')
  await page.locator('[data-entry-id="reset"]').click()
  await page.getByTestId('boundary-panel').getByRole('button', { name: 'Remove row', exact: true }).click()
  await expect(page.locator('.dinkster-confirmation')).toHaveCount(0)
  const buttonToast = page.locator('.dinkster-toast-row').filter({ hasText: 'Hidden "Reset strength"' })
  await expect(buttonToast).toBeVisible()
  await buttonToast.getByRole('button', { name: 'Undo', exact: true }).hover()
  await expect(page.locator('[data-entry-id="reset"]')).toHaveCount(0)
  expect((await activeDoc(page)).graphs.sub!.nodes).toEqual(before.graphs.sub!.nodes)
  await capture(page, 'hidden-button-toast-dark')
  await buttonToast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(() => activeDoc(page)).toEqual(before)
})

test('root prompt reopens definitions and the panel follows the drilled tab', async ({ page }) => {
  await expect(page.locator('[data-entry-id="image"]')).toBeVisible()

  const drilledTabId = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string } | undefined
      createWorkflow(): unknown
    }
    const drilled = app.activeTab()!.id
    await app.createWorkflow()
    return drilled
  })
  await expect(boundaryTab(page).getByTestId('panel-indicator')).toHaveCount(0)
  await page.evaluate((drilled) => { window.__dinksterTest!.app.activeTabId.set(drilled) }, drilledTabId)
  await expect(boundaryTab(page)).toBeVisible()

  const setBoundaryPlacement = (placement: 'rail' | 'floating') => page.evaluate((next) => {
    const app = window.__dinksterTest!.app as unknown as {
      panels: { setPlacement(id: string, placement: 'rail' | 'floating'): boolean }
    }
    return app.panels.setPlacement('boundary', next)
  }, placement)
  expect(await setBoundaryPlacement('floating')).toBe(true)
  const floatingBoundary = page.locator('[data-testid="floating-panel"][data-panel="boundary"]')
  await expect(floatingBoundary).toBeVisible()
  expect(await setBoundaryPlacement('rail')).toBe(true)
  await expect(boundaryTab(page)).toBeVisible()

  await page.setViewportSize({ width: 1600, height: 950 })
  await capture(page, 'after-boundary-wide')
  await page.setViewportSize({ width: 390, height: 844 })
  await capture(page, 'after-boundary-narrow')
  await page.setViewportSize({ width: 1440, height: 900 })

  // The root offers navigation, not definition-editing controls.
  await page.getByTestId('graph-breadcrumb').locator('.crumb').first().click()
  await expect(boundaryTab(page)).toHaveCount(0)
  await expect(page.locator('.boundary-tree [data-entry-id]')).toHaveCount(0)
  await capture(page, 'boundary-root-hidden')
  await drillIntoOccurrence(page)
  await expect(page.locator('[data-entry-id="image"]')).toBeVisible()
})

test('exact ids and custom names round-trip through document persistence', async ({ page }) => {
  const panel = page.getByTestId('boundary-panel')
  const item = (id: string) => panel.locator(`[data-entry-id="${id}"]`)
  const itemName = (id: string) => item(id).locator('.boundary-tree-label')
  const firstMask = 'workflow.input.masks_m4'

  await expect(itemName(firstMask)).toHaveText('masks m4')
  await expect(itemName('workflow.input.masks_m7')).toHaveText('masks m7')
  await expect(itemName('image_3')).toHaveText('image 3')
  await expect(itemName('MASK')).toHaveText('mask')
  await item(firstMask).click()
  await expect(panel.getByTestId('boundary-name-input')).toHaveAttribute('placeholder', 'masks m4')

  await capture(page, 'before-boundary-generated-names-wide')

  const input = panel.getByTestId('boundary-name-input')
  await input.focus()
  await expect(input).toBeFocused()
  await input.fill('Subject mask')
  await input.press('Enter')
  await expect(itemName(firstMask)).toHaveText('Subject mask')
  expect(await page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene() as unknown as {
      boundaryNodes: readonly {
        side: 'inputs' | 'outputs'
        layout: { rows: readonly { kind: string; output?: { portId: string; label: string } }[] }
      }[]
    }
    const node = scene.boundaryNodes.find((candidate) => candidate.side === 'inputs')!
    const row = node.layout.rows.find(
      (candidate) => candidate.kind === 'ports' && candidate.output?.portId === 'workflow.input.masks_m4',
    )
    return row?.output?.label
  })).toBe('Subject mask')
  await capture(page, 'after-boundary-custom-name-wide')

  await blurControls(page)
  await page.keyboard.press('Control+z')
  await expect(itemName(firstMask)).toHaveText('masks m4')
  await page.keyboard.press('Control+Shift+z')
  await expect(itemName(firstMask)).toHaveText('Subject mask')

  await page.getByTestId('graph-breadcrumb').locator('.crumb').first().click()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const doc = structuredClone(app.activeTab()!.store.doc)
    doc.lineage = 'lineage-boundary-editor-name-roundtrip'
    const diagnostics = (await app.openDocument(doc, 'Boundary name round-trip'))
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
  })
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab?.id === 'lineage-boundary-editor-name-roundtrip' && 'status' in tab.store
  })
  await drillIntoOccurrence(page)
  await expect(itemName(firstMask)).toHaveText('Subject mask')

  await item(firstMask).click()
  const persistedInput = panel.getByTestId('boundary-name-input')
  await persistedInput.fill('')
  await persistedInput.press('Enter')
  await expect(itemName(firstMask)).toHaveText('masks m4')
})

test('empty and frozen states preserve inspection semantics', async ({ page }) => {
  const panel = page.getByTestId('boundary-panel')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    ;(app as unknown as { disableWorkspaceAuthority(keepLocalTabs: boolean): void })
      .disableWorkspaceAuthority(true)
    const tab = app.activeTab()!
    const result = app.compileTab(tab)
    if (!result?.ok) throw new Error('boundary fixture compile failed')
    const ref = { connection: result.artifact.connection, prompt: 'boundary-frozen-proof' }
    app.store.register(ref, result.artifact, Date.now())
    if (!await app.openExecutionView(ref)) throw new Error('boundary frozen view did not open')
    const frozen = app.activeTab()!
    frozen.graphStack.set(['g0', 'sub'])
    frozen.instancePath.set(['i0'])
  })
  await openRailPanel(page, 'Boundary')
  await expect(panel.getByTestId('boundary-frozen')).toHaveAttribute('role', 'status')
  await panel.locator('[data-entry-id="image_3"]').click()
  await expect(panel.getByTestId('boundary-name-input')).toBeDisabled()
  await expect(panel.getByTestId('boundary-remove')).toBeDisabled()
  await expect(panel.getByTestId('boundary-show-on-canvas')).toBeEnabled()
  await capture(page, 'after-boundary-frozen-wide')

  await page.reload()
  await waitForWorkspaceReady(page)
  await openBoundaryWorkflow(page)
  await page.evaluate(() => {
    type BoundItem = {
      kind: string
      id: string
      binds: { node: string; port: string }
    }
    const tab = window.__dinksterTest!.app.activeTab()! as unknown as {
      store: {
        doc: { graphs: Record<string, { boundary?: { body: readonly BoundItem[] } }> }
        dispatch(command: unknown): { ok: boolean; diagnostics?: readonly { message: string }[] }
      }
    }
    const boundary = tab.store.doc.graphs.sub!.boundary!
    for (const side of ['inputs', 'outputs'] as const) {
      for (const item of boundary.body.filter((entry) => entry.kind === (side === 'inputs' ? 'input' : 'output'))) {
        const outcome = tab.store.dispatch({
          command: 'boundary.unbind',
          params: {
            graphId: 'sub',
            side,
            itemId: item.id,
            node: item.binds.node,
            port: item.binds.port,
          },
        })
        if (!outcome.ok) throw new Error(outcome.diagnostics?.[0]?.message ?? 'boundary unbind failed')
      }
    }
  })
  await expect(page.locator('[data-testid=boundary-empty]')).toHaveCount(1)
  await capture(page, 'after-boundary-empty-wide')
})

test('region roles and continuation settings remain occurrence-owned', async ({ page }) => {
  await page.getByTestId('graph-breadcrumb').locator('.crumb').first().click()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const doc = structuredClone(app.activeTab()!.store.doc)
    const occurrence = doc.graphs.g0!.nodes.i0! as unknown as { region?: unknown; values: Record<string, unknown> }
    occurrence.values['workflow.input.0'] = 0
    occurrence.region = {
      kind: 'while',
      statePorts: ['workflow.input.0'],
      continueOutput: 'workflow.output.1',
      outputRoles: { 'workflow.output.0': { kind: 'state', statePort: 'workflow.input.0' } },
      maxIterations: 12,
    }
    const sibling = structuredClone(doc.graphs.g0!.nodes.i0!)
    sibling.id = 'i1'
    ;(sibling as unknown as { region?: unknown }).region = structuredClone(occurrence.region)
    doc.graphs.g0!.nodes.i1 = sibling
    doc.view!.graphs.g0!.nodes.i1 = { position: { x: 500, y: 120 } }
    const diagnostics = (await app.openDocument(doc, 'Boundary region proof'))
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
  })
  await drillIntoOccurrence(page)
  const region = page.getByTestId('region-panel')
  await expect(region).toHaveAttribute('aria-label', 'While region settings')
  await page.locator('[data-entry-id="workflow.input.0"]').click()
  await expect(page.locator('[data-region-input="workflow.input.0"][data-role-choice=state]')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('[data-entry-id="workflow.output.1"]').click()
  await expect(page.locator('[data-region-output="workflow.output.1"][data-role-choice=continue]')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('[data-entry-id="image"]').click()
  const compact = page.locator('[data-region-output=image][data-role-choice=compact]')
  await compact.click()
  await expect(compact).toHaveAttribute('aria-pressed', 'true')
  await compact.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(compact).toBeFocused()
  await expect(page.getByTestId('app-tooltip')).toContainText(
    'Compact output - Collect only values produced by present iterations, without gaps.',
  )
  expect(await page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    const roleOf = (node: 'i0' | 'i1') => (doc.graphs.g0!.nodes[node] as unknown as {
      region: { outputRoles?: Record<string, unknown> }
    }).region.outputRoles?.image
    return {
      selected: roleOf('i0'),
      sibling: roleOf('i1'),
      definitionOwnsRegion: 'region' in (doc.graphs.sub as object),
    }
  })).toEqual({ selected: { kind: 'compact' }, sibling: undefined, definitionOwnsRegion: false })
  await blurControls(page)
  await page.keyboard.press('Control+z')
  await expect(compact).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Control+Shift+z')
  await expect(compact).toHaveAttribute('aria-pressed', 'true')
  await compact.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await compact.focus()
  await capture(page, 'after-boundary-region-compact-explanation-wide')
  await page.getByTestId('rail-resize').focus()
  await page.keyboard.press('Home')
  await identityViewport(page)
  const inputPin = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'n1')!
    const pin = node.layout.pins.find((candidate) =>
      candidate.direction === 'in' && candidate.portId === 'masks_m4')!
    const canvas = document.querySelector<HTMLElement>('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x: canvas.left + node.x * viewport.scale + viewport.x,
      y: canvas.top + (node.y + pin.y) * viewport.scale + viewport.y,
    }
  })
  await page.mouse.move(inputPin.x, inputPin.y)
  await expect(page.getByTestId('app-tooltip')).toContainText('If this gets nothing, the run stops with an error.', { timeout: 1_500 })
  await capture(page, 'after-boundary-consumer-absence-explanation-wide')
  await widenRail(page)
  if (proofDir) {
    await compact.locator('xpath=ancestor::*[@data-testid="boundary-settings"]')
      .screenshot({ path: join(proofDir, 'boundary-region-compact-output.png'), animations: 'disabled' })
  }
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const exported = app.exportDocument(tab.id) as typeof tab.store.doc
    const role = (exported.graphs.g0!.nodes.i0 as unknown as {
      region: { outputRoles: Record<string, unknown> }
    }).region.outputRoles.image
    const diagnostics = (await app.openDocument(exported, 'Compact region round-trip'))
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    const reopened = app.activeTab()!.store.doc
    return {
      role,
      reopened: (reopened.graphs.g0!.nodes.i0 as unknown as {
        region: { outputRoles: Record<string, unknown> }
      }).region.outputRoles.image,
    }
  })).toEqual({
    role: { kind: 'compact' },
    reopened: { kind: 'compact' },
  })
})

test('an entered outer counter replaces an inner counter through an open frame with one Undo', async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'CounterInt', displayName: 'Counter int', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', default: 0, options: {} } },
        { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' } },
      ],
    }])
    const region = { kind: 'repeat', countPort: '$times' }
    const graph = (id: string, nodes: unknown, output?: string) => ({
      id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
      boundary: { body: output === undefined ? [] : [
        { kind: 'output', id: 'result', binds: { kind: 'port', node: output, port: 'result' } },
      ] },
    })
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'nested-counters', root: 'root',
      graphs: {
        root: graph('root', { outer: { id: 'outer', type: '#outer', values: { $times: 2 }, region } }),
        outer: graph('outer', { inner: { id: 'inner', type: '#inner', values: { $times: 3 }, region } }, 'inner'),
        inner: graph('inner', { int: { id: 'int', type: 'CounterInt', values: { value: 0 } } }, 'int'),
      },
      occurrenceTopologies: { 'outer.inner': {
        owner: { instancePath: ['outer'], node: 'inner' }, bodyGraph: 'inner', nextOrdinal: 1,
        links: { l0: { id: 'l0', from: { kind: 'body', endpoint: { node: '$region', port: 'index' } },
          to: { kind: 'body', endpoint: { node: 'int', port: 'value' } } } },
      } },
      view: { graphs: {
        root: { nodes: { outer: { position: { x: 100, y: 100 } } } },
        outer: { nodes: { inner: { position: { x: 450, y: 120 }, frame: { open: true } } },
          boundary: { inputs: { position: { x: 40, y: 120 } }, outputs: { position: { x: 950, y: 120 } } } },
        inner: { nodes: { int: { position: { x: 30, y: 80 } } } },
      } },
    } as never, 'Nested counters')
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
  })
  await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.instancePath.set(['outer'])
    tab.graphStack.set(['root', 'outer'])
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.source?.nodeId === 'int'))).toBe(true)
  await identityViewport(page)
  const before = await activeDoc(page)
  const points = await page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    const inputs = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    const counter = inputs.layout.pins.find((pin) => pin.portId === '@region:index')!
    const int = scene.nodes.find((node) => node.source?.nodeId === 'int')!
    const value = int.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'value')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { from: { x: rect.left + inputs.x + inputs.layout.width, y: rect.top + inputs.y + counter.y },
      to: { x: rect.left + int.x, y: rect.top + int.y + value.y } }
  })
  await page.mouse.move(points.from.x, points.from.y)
  await page.mouse.down()
  await page.mouse.move(points.to.x, points.to.y, { steps: 20 })
  await page.mouse.up()
  await expect.poll(async () => Object.keys((await activeDoc(page)).occurrenceTopologies?.outer?.links ?? {}).length).toBe(1)
  expect(Object.values((await activeDoc(page)).occurrenceTopologies?.['outer.inner']?.links ?? {})).toEqual([])
  const compiled = await page.evaluate(() => window.__dinksterTest!.app.compileTab(window.__dinksterTest!.app.activeTab()!))
  expect(compiled?.ok, JSON.stringify(compiled)).toBe(true)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => Object.keys((await activeDoc(page)).occurrenceTopologies?.outer?.links ?? {}).length).toBe(0)
  const undone = await activeDoc(page)
  expect(undone.graphs).toEqual(before.graphs)
  expect(undone.occurrenceTopologies?.['outer.inner']?.links).toEqual(before.occurrenceTopologies?.['outer.inner']?.links)
})
