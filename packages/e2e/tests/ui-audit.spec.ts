/**
 * UI layout audit: opens every widget editor surface against real layout
 * (real browser, real stylesheet) and asserts the geometry invariants in
 * ui-audit.ts, saving a full-page screenshot of each surface so an agent or
 * human can visually scrutinize the result without driving the app.
 *
 * Screenshots land in the test output dir (test-results/...): after a run,
 * inspect them with any image viewer. A failing audit prints exactly which
 * element violates which invariant.
 *
 * Behavioral e2e coverage alone can miss sliver-width and overlapping
 * controls that Playwright can still click. Every new editor or overlay
 * surface needs an audited, screenshotted state here.
 */
import { expect, selectProductOption, setShellRegion, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'
import { auditLayout } from './ui-audit.js'

const MOCK = 'http://ui-audit.test'
const IMAGE_DIGEST = `blake3:${'1'.repeat(64)}`
const SECOND_DIGEST = `blake3:${'2'.repeat(64)}`

async function rowPoint(page: Page, inputId: string): Promise<{ x: number; y: number }> {
  await page.waitForFunction((inputId) => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'widgets')?.layout.rows.some((row) => row.kind === 'widget' && row.inputId === inputId),
  inputId, { timeout: 5000 })
  return page.evaluate((inputId) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'widgets')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
  }, inputId)
}

async function openEditor(page: Page, inputId: string): Promise<void> {
  const point = await rowPoint(page, inputId)
  await page.mouse.click(point.x, point.y)
}

/** Audit + screenshot one opened editor surface, then close it. */
async function auditSurface(page: Page, name: string, rootSelector: string, numberHitWidth?: number): Promise<void> {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
  expect(await auditLayout(page, rootSelector, numberHitWidth), `layout audit of ${name}`).toEqual([])
  await page.keyboard.press('Escape')
}

async function openNumberAtHitEdges(page: Page, inputId: string, decreased: number, restored: number): Promise<number> {
  await page.waitForFunction((inputId) => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'widgets')?.layout.rows.some((row) => row.kind === 'widget' && row.inputId === inputId),
  inputId, { timeout: 5000 })
  const area = await page.evaluate((inputId) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'widgets')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)
    if (row?.kind !== 'widget') throw new Error(`Missing number row ${inputId}`)
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    const inset = row.inset!
    const width = row.width ?? node.layout.width - inset * 2
    const stepper = (renderer as typeof renderer & {
      widgetRowStepperZone(node: unknown, row: unknown): number
    }).widgetRowStepperZone(node, row)
    return {
      left: canvas.left + (node.x + inset + stepper) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
      width: (width - stepper * 2) * viewport.scale,
      stepper: stepper * viewport.scale,
    }
  }, inputId)
  expect(area.width).toBeGreaterThanOrEqual(24)
  const editor = page.getByTestId('widget-editor')
  for (const [x, expected] of [[area.left - area.stepper / 2, decreased], [area.left + area.width + area.stepper / 2, restored]] as const) {
    await page.mouse.click(x, area.y)
    await expect(editor).toHaveCount(0)
    await expect.poll(() => page.evaluate((inputId) =>
      window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.widgets!.values[inputId], inputId)).toBe(expected)
  }
  for (const x of [area.left + 1, area.left + area.width - 1]) {
    await page.mouse.click(x, area.y)
    await expect(editor.locator('input')).toBeFocused()
    await expect(editor.locator('input')).toHaveValue(String(restored))
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
  }
  await page.mouse.click(area.left + area.width / 2, area.y)
  await expect(editor.locator('input')).toBeFocused()
  const drawnWidth = await editor.locator('input').evaluate((input) => input.getBoundingClientRect().width)
  await test.info().attach(`${inputId}-hit-target`, {
    body: JSON.stringify({ ...area, drawnWidth }), contentType: 'application/json',
  })
  return area.width
}

test.describe('universal search surfaces', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('topbar-search')).toBeVisible()
  })

  test('open universal search palette passes the layout audit', async ({ page }) => {
    await page.getByTestId('topbar-search').click()
    await expect(page.getByTestId('universal-search-input')).toBeFocused()
    await auditSurface(page, 'search-palette-open', '.search-dialog')
  })
})

test.describe('plain widget editors', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(async () => {
      const widget = (id: string, widgetType: string, defaultValue: unknown, options: Record<string, unknown> = {}) => ({
        kind: 'input', id, type: { kind: 'concrete', name: widgetType === 'COMBO' ? 'COMBO' : widgetType }, optional: false,
        widget: { widgetType, options, default: defaultValue },
      })
      window.__dinksterTest!.app.registerSchemas([{
        type: 'UiAuditTest', displayName: 'UI Audit', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          widget('count', 'INT', 5, { min: 0, max: 100, step: 5 }),
          widget('amount', 'FLOAT', 1.5, { min: 0, max: 10 }),
          widget('title', 'STRING', 'old'),
          widget('notes', 'STRING', 'first', { multiline: true }),
          widget('color', 'COLOR', '#11223380'),
          widget('choice', 'COMBO', 'alpha', { options: ['alpha', 'beta', 'gamma'] }),
        ],
      }])
      await window.__dinksterTest!.app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'ui-audit', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: { widgets: { id: 'widgets', type: 'UiAuditTest', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
        view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
      }, 'UI Audit')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    })
  })

  test('INT editor passes the layout audit', async ({ page }) => {
    const hitWidth = await openNumberAtHitEdges(page, 'count', 0, 5)
    await expect(page.getByTestId('widget-editor').locator('input')).toBeVisible()
    await auditSurface(page, 'editor-int', '[data-testid=widget-editor]', hitWidth)
  })

  test('FLOAT editor passes the layout audit', async ({ page }) => {
    const hitWidth = await openNumberAtHitEdges(page, 'amount', 1.4, 1.5)
    await expect(page.getByTestId('widget-editor').locator('input')).toBeVisible()
    await auditSurface(page, 'editor-float', '[data-testid=widget-editor]', hitWidth)
  })

  test('STRING editor passes the layout audit', async ({ page }) => {
    await openEditor(page, 'title')
    await expect(page.getByTestId('widget-editor').locator('input')).toBeVisible()
    await auditSurface(page, 'editor-string', '[data-testid=widget-editor]')
  })

  test('multiline STRING editor passes the layout audit', async ({ page }) => {
    await openEditor(page, 'notes')
    await expect(page.getByTestId('widget-editor')).toBeVisible()
    await auditSurface(page, 'editor-string-multiline', '[data-testid=widget-editor]')
  })

  test('COLOR editor passes the layout audit', async ({ page }) => {
    await openEditor(page, 'color')
    await expect(page.getByTestId('color-picker-square')).toBeVisible()
    await auditSurface(page, 'editor-color', '[data-testid=widget-editor]')
  })

  test('COMBO list in the row passes the layout audit', async ({ page }) => {
    await openEditor(page, 'choice')
    await expect(page.locator('[data-editor-surface="in-row-list"] input')).toBeVisible()
    await auditSurface(page, 'editor-combo', '[data-editor-surface="in-row-list"]')
  })
})

test.describe('asset and mount editors (mock dinkster backend)', () => {
  test.beforeEach(async ({ page }) => {
    await page.routeWebSocket('ws://ui-audit.test/api/events?*', () => {})
    const mounts = [
      { id: 'input', mode: 'read', state: 'ready', path: '/fixture/input' },
      { id: 'output', mode: 'readwrite', state: 'ready', path: '/fixture/output' },
    ]
    const entries = mounts.flatMap((mount) => [
      { virtualPath: `mounts/${mount.id}/photos/sunset.png`, name: 'sunset.png', digest: IMAGE_DIGEST, size: 2048, mediaType: 'image/png', kind: 'media/image' },
      { virtualPath: `mounts/${mount.id}/photos/moon.png`, name: 'moon.png', digest: SECOND_DIGEST, size: 3072, mediaType: 'image/png', kind: 'media/image' },
    ])
    await page.route('/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'ui-audit-fixture', schemaWire: 2 }, nodes: {},
    } }))
    await page.route(`${MOCK}/api/nodes*`, (route) => void route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, nodes: {},
    } }))
    await page.route(`${MOCK}/api/models/settings*`, (route) => route.fulfill({ json: {
      settings: { version: 1, locations: [], downloadLocation: null }, locations: [],
      revision: 'ui-audit-models', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
    } }))
    await page.route('**/api/mounts**', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/mounts') {
        await route.fulfill({ json: { mounts } })
        return
      }
      if (url.pathname === '/api/mounts/locations') {
        const digest = url.searchParams.get('digest')
        await route.fulfill({ json: digest === null ? { mounts, activeMounts: mounts } : {
          locations: entries.filter((entry) => entry.digest === digest).map((entry) => ({
            storage: 'mount', mount: entry.virtualPath.split('/')[1], virtualPath: entry.virtualPath,
            path: `/fixture/${entry.virtualPath.slice('mounts/'.length)}`,
          })),
        } })
        return
      }
      const mount = url.pathname.match(/^\/api\/mounts\/([^/]+)\/entries$/)?.[1]
      if (mount !== undefined || url.pathname === '/api/mounts/entries') {
        const ids = mount === undefined ? url.searchParams.getAll('mount') : [mount]
        const kind = url.searchParams.get('kind')
        const rows = entries.filter((entry) => (ids.length === 0 || ids.includes(entry.virtualPath.split('/')[1]!)) &&
          (kind === null || entry.kind === kind))
        await route.fulfill({ json: { entries: rows, total: rows.length } })
        return
      }
      await route.fulfill({ status: 404 })
    })
    await page.route('**/api/assets/**', (route) => void route.fulfill(
      new URL(route.request().url()).pathname.endsWith('/metadata') ? { status: 404 } : {
        contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
      },
    ))
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.getByTestId('status-connection').click()
    await page.getByRole('button', { name: 'Add machine', exact: true }).click()
    await page.getByTestId('backend-url-input').fill(MOCK)
    await page.getByTestId('backend-add').click()
    await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
    await expect.poll(() => page.evaluate((url) => {
      const backend = window.__dinksterTest!.app.backends.get().find((backend) => backend.baseUrl === url)
      return backend?.registry.get() !== undefined && backend.connection.status.get() === 'connected'
    },
    MOCK)).toBe(true)
    await page.evaluate(async () => {
      window.__dinksterTest!.app.registerSchemas([{
        type: 'UiAuditAsset', displayName: 'UI Audit Asset', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
            widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } },
          { kind: 'input', id: 'mount', type: { kind: 'concrete', name: 'MOUNT' }, optional: true,
            widget: { widgetType: 'MOUNT', options: {}, default: null } },
        ],
      }])
      await window.__dinksterTest!.app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'ui-audit-asset', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: { widgets: { id: 'widgets', type: 'UiAuditAsset', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
        view: { graphs: { g0: { nodes: { widgets: { position: { x: 100, y: 100 } } } } } },
      }, 'UI Audit Asset')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    })
    // The opened tab targets the default backend; retarget it to the mock.
    // Changing protocols replaces backend-discovered schemas, so re-register
    // the synthetic schema after the mock connection settles.
    await selectProductOption(page, page.getByTestId('tab-target'), MOCK)
    await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
      type: 'UiAuditAsset', displayName: 'UI Audit Asset', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'ASSET' }, optional: false,
          widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } },
        { kind: 'input', id: 'mount', type: { kind: 'concrete', name: 'MOUNT' }, optional: true,
          widget: { widgetType: 'MOUNT', options: {}, default: null } },
      ],
    }]))
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'widgets')?.layout.rows.some((item) => item.kind === 'widget' && item.inputId === 'image'))).toBe(true)
  })

  test('ASSET editor with a populated browser passes the layout audit', async ({ page }) => {
    await openEditor(page, 'image')
    await page.getByRole('button', { name: 'Browse', exact: true }).click()
    const asset = page.getByTestId('asset-editor')
    await expect(asset).toBeVisible()
    await expect(asset.getByTestId('collection-panel')).toBeVisible()
    // Populated list: at least one row/tile rendered before auditing.
    await expect(asset.getByTestId('collection-entry').first()).toBeVisible()
    await auditSurface(page, 'editor-asset', '[data-testid=widget-modal-surface]')
  })

  test('ASSET editor with a staged selection passes the layout audit', async ({ page }) => {
    await openEditor(page, 'image')
    await page.getByRole('button', { name: 'Browse', exact: true }).click()
    const asset = page.getByTestId('asset-editor')
    await expect(asset.getByTestId('collection-panel')).toBeVisible()
    await asset.getByTestId('collection-entry').first().click()
    await expect(asset.getByTestId('asset-selection-summary')).toBeVisible()
    await expect(asset.getByTestId('collection-entry').first()).toHaveAttribute('aria-selected', 'true')
    await auditSurface(page, 'editor-asset-selected', '[data-testid=widget-modal-surface]')
  })

  // Narrow viewport: the product dialog is clamped by the viewport, and the
  // selection panel must stack vertically instead of squeezing the item
  // list into a sliver (the original field failure mode).
  test('ASSET editor passes the layout audit on a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 460, height: 720 })
    // At this width the Backends panel and right rail (opened by the
    // fixture) cover the whole canvas; close them to expose the node.
    await page.getByRole('button', { name: 'Close Primary dock panels' }).click()
    await setShellRegion(page, 'right', false)
    await expect(page.getByTestId('graph-canvas')).toBeVisible()
    await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
    await openEditor(page, 'image')
    await page.getByRole('button', { name: 'Browse', exact: true }).click()
    const asset = page.getByTestId('asset-editor')
    await expect(asset.getByTestId('collection-panel')).toBeVisible()
    await asset.getByTestId('collection-entry').first().click()
    await expect(asset.getByTestId('asset-selection-summary')).toBeVisible()
    await expect(asset.getByTestId('collection-entry').first()).toHaveAttribute('aria-selected', 'true')
    await auditSurface(page, 'editor-asset-narrow', '[data-testid=widget-modal-surface]')
  })

  test('MOUNT list passes the layout audit', async ({ page }) => {
    await openEditor(page, 'mount')
    await expect(page.locator('[data-editor-surface="in-row-list"] input')).toBeVisible()
    await expect(page.getByRole('option', { name: 'Outputs', exact: true })).toBeVisible()
    await auditSurface(page, 'editor-mount', '[data-editor-surface="in-row-list"]')
  })

  test('MOUNT retry stays visible after a folder lookup fails', async ({ page }) => {
    let unavailable = true
    await page.route(`${MOCK}/api/models/settings*`, (route) => route.fulfill(unavailable ? { status: 503 } : { json: {
      settings: { version: 1, locations: [], downloadLocation: null }, locations: [],
      revision: 'ui-audit-models', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
    } }))
    await openEditor(page, 'mount')
    const editor = page.locator('[data-editor-surface="in-row-list"]')
    await expect(editor.getByRole('status')).toHaveText('Could not load folders.')
    await expect(editor.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('editor-mount-unavailable.png') })
    expect(await auditLayout(page, '[data-editor-surface="in-row-list"]')).toEqual([])
    unavailable = false
    await editor.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(editor.getByRole('option', { name: 'Outputs', exact: true })).toBeVisible()
    await auditSurface(page, 'editor-mount-recovered', '[data-editor-surface="in-row-list"]')
  })
})
