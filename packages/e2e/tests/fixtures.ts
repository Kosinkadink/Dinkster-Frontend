/** Shared browser settings and startup readiness checks. */
import {
  test as base,
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
  type Route,
  type TestInfo,
} from '../visual.js'
import seedBasic from '../../core/fixtures/workflows/seed-basic.json' with { type: 'json' }
import seedSubgraph from '../../core/fixtures/workflows/seed-subgraph.json' with { type: 'json' }
import components from '../../../branding/tokens/dinkster-components.json' with { type: 'json' }

const nativeCatalogBackend = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'
let nativeCatalogAvailable: Promise<boolean> | undefined

export function mockOutputImages(page: Page, respond: (route: Route, digest: string) => Promise<void>) {
  const path = /^\/api\/assets\/([^/]+)(?:\/thumbnail)?$/
  return page.route((url) => path.test(url.pathname), (route) => {
    const digest = path.exec(new URL(route.request().url()).pathname)![1]!
    return respond(route, decodeURIComponent(digest))
  })
}

/** Isolated fixtures have no retained jobs, but still echo the requested scope. */
export function mockEmptyHistory(page: Page) {
  return page.route(url => url.pathname === '/api/history', route => {
    const params = new URL(route.request().url()).searchParams
    return route.fulfill({ json: { records: [], project: params.get('project'), workflowLineage: params.get('workflowLineage') } })
  })
}

export async function mockProjectPacks(page: Page, packs: readonly string[] = []): Promise<void> {
  const project = {
    id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Default',
    created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    packs: { extra: packs }, environment: null, accountProject: null,
  }
  await page.route('/api/projects?limit=100', (route) => {
    if (route.request().method() !== 'GET') throw new Error(`Unexpected project write: ${route.request().method()}`)
    return route.fulfill({ json: { items: [project], cursor: null } })
  })
  await page.route('/api/projects/default', (route) => {
    if (route.request().method() !== 'GET') throw new Error(`Unexpected project write: ${route.request().method()}`)
    return route.fulfill({ json: { project } })
  })
  await page.route('/api/projects/default/needs', (route) => route.fulfill({ json: {
    packs: [], extra: packs, unknown: [], installed: packs.map((pack) => ({ pack, version: null })),
  } }))
}

export async function waitForWorkspaceReady(page: Page, expectedSchemaCount?: number): Promise<void> {
  await expect.poll(() => page.evaluate((expectedCount) => {
    const app = window.__dinksterTest?.app
    const registry = app?.backends.get()[0]?.registry.get()
    return app !== undefined && registry !== undefined &&
      (expectedCount === undefined || registry.schemas.size === expectedCount) &&
      app.tabs.get().every((tab) => tab.execution !== undefined || 'status' in tab.store)
  }, expectedSchemaCount), { timeout: 30_000 }).toBe(true)
  await settleWorkflow(page)
}

/** Wait for accepted edits and their displayed scene before reading or exporting a document. */
export async function settleWorkflow(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const app = window.__dinksterTest?.app
    const tab = app?.activeTab()
    // An engine that is still starting or composing packs keeps its catalog pending,
    // and settling would wait for it to finish; such a workspace is ready as it stands.
    if (app && tab && !tab.execution && !app.workflowCatalogPending(tab)) {
      await app.settleWorkflow(tab)
    }
  })
}

/** Keep the last hit targets on screen while the document changes. */
export async function holdDisplayedScene(page: Page) {
  await settleWorkflow(page)
  return page.evaluateHandle(() => {
    const renderer = window.__dinksterTest!.renderer! as unknown as { setScene(...args: unknown[]): void }
    const original = renderer.setScene
    let latest: unknown[] | undefined
    renderer.setScene = (...args) => { latest = args }
    return () => {
      renderer.setScene = original
      if (latest) renderer.setScene(...latest)
    }
  })
}

export async function skipWithoutNativeCatalog(request: APIRequestContext, testInfo: TestInfo): Promise<void> {
  nativeCatalogAvailable ??= request.get(`${nativeCatalogBackend}/api/nodes`, { timeout: 3000 })
    .then(async (response) => {
      const available = response.ok()
      await response.dispose()
      return available
    })
    .catch(() => false)
  testInfo.skip(!await nativeCatalogAvailable, `native catalog backend (${nativeCatalogBackend}) unavailable`)
}

export async function productOption(page: Page, optionId: string): Promise<Locator> {
  const escapedId = await page.evaluate((id) => CSS.escape(id), optionId)
  const option = page.getByRole('option').and(page.locator(`[data-option-id="${escapedId}"]`))
  await expect(option).toHaveCount(1)
  return option
}

/** Arrive by keyboard navigation rather than arbitrary or restored focus. */
export async function focusByTab(page: Page, target: Locator): Promise<void> {
  await target.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(target).toBeFocused()
}

/** Shows this workflow's runs or every workflow's in the Runs panel. */
export async function chooseRunScope(page: Page, scope: 'workflow' | 'all'): Promise<void> {
  const control = page.getByTestId('runs-scope')
  await control.locator('.dinkster-segment').filter({ has: page.locator(`input[value="${scope}"]`) }).click()
  await expect(control).toHaveAttribute('data-selected-id', scope)
}

export async function selectProductOption(page: Page, control: Locator, optionId: string, selectedId = optionId): Promise<void> {
  await control.click()
  await (await productOption(page, optionId)).click()
  await expect(control).toHaveAttribute('data-selected-id', selectedId)
}

/** Chooses a Library tab, through its dropdown when the tabs do not fit the panel. */
export async function chooseLibrarySource(page: Page, id: string): Promise<void> {
  const tabs = page.getByTestId('library-overlay').getByTestId('library-source-tabs')
  const tab = tabs.locator(`label:has(input[value="${id}"])`)
  // The tabs measure their width after they mount, then show as tabs or as a dropdown.
  await expect.poll(async () => await tab.isVisible() || await tabs.getByRole('combobox').isVisible()).toBe(true)
  if (await tab.isVisible()) await tab.click()
  else {
    await tabs.getByRole('combobox').click()
    await page.getByRole('option', { name: (await tab.textContent())!, exact: true }).click()
  }
  await expect(page.getByTestId('library-overlay')).toHaveAttribute('data-source', id)
}

/** Page point at the middle of a subgraph node's title-bar mark; a double-click there enters the subgraph. */
export async function subgraphMarkPoint(page: Page, nodeId: string): Promise<{ x: number; y: number }> {
  const point = await page.waitForFunction((nodeId) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === nodeId)
    const mark = node === undefined ? undefined : renderer.getNodeBadgeLayout(node).find((entry) => entry.badge.id === 'core.subgraph')
    if (mark === undefined) return undefined
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + (mark.x + mark.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (mark.y + mark.height / 2) * viewport.scale + viewport.y,
    }
  }, nodeId)
  return await point.jsonValue() as { x: number; y: number }
}

/**
 * Opens a closed editor through its row, or keeps an already open editor,
 * and returns the controls laid over its space.
 */
export async function unfoldNodeEditor(page: Page, nodeId: string, inputId: string): Promise<Locator> {
  const editor = page.locator(`.node-editor-space-overlay[data-node-id="${nodeId}"][data-value-key="${inputId}"]`)
  if (await editor.isVisible()) return editor
  const point = await page.waitForFunction(({ nodeId, inputId }) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((entry) => entry.id === nodeId)
    const row = node?.layout.rows.find((entry) => entry.kind === 'widget' && entry.inputId === inputId)
    if (node === undefined || row === undefined) return undefined
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  }, { nodeId, inputId })
  const { x, y } = await point.jsonValue() as { x: number; y: number }
  if (await editor.isVisible()) return editor
  await page.mouse.click(x, y)
  await expect(editor).toBeVisible()
  return editor
}

export async function expectRunFailure(row: Locator, detail: string): Promise<void> {
  const page = row.page()
  await expect(row.getByTestId('chosen-run').getByRole('status')).toHaveText('Run failed.')
  await expect(row).not.toContainText(detail)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await row.getByRole('button', { name: /^More for / }).click()
  await page.getByRole('menuitem', { name: 'Copy details', exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(detail)
}

export async function openFileDetails(selection: Locator): Promise<Locator> {
  await selection.getByRole('button', { name: 'Info', exact: true }).click()
  const info = selection.getByRole('dialog', { name: 'Info', exact: true })
  await info.getByText('File details', { exact: true }).click()
  return info
}

/** Opens a finished run's Details menu action or a pending run's Details fold. */
export async function executionDetails(row: Locator): Promise<Locator> {
  const chosen = row.getByTestId('chosen-run')
  const fold = row.locator('details[data-surface="runs"]')
  if (await chosen.count() === 0 && await fold.count() === 0) await row.locator('.run-row-toggle').click()
  await expect(chosen.or(fold).first()).toBeAttached()
  if (await chosen.count() > 0) {
    const details = row.getByTestId('run-details')
    if (await details.count() === 0) {
      await row.getByRole('button', { name: /^More for / }).click()
      await row.page().getByRole('menuitem', { name: 'Details', exact: true }).click()
    }
    await expect(details).toBeVisible()
    return details
  }
  if (!await fold.evaluate((element) => (element as HTMLDetailsElement).open)) await fold.locator('summary').click()
  return row.getByTestId('run-details')
}

const regionSwitches = {
  left: { testId: 'left-panel-toggle', item: 'Left panel' },
  bottom: { testId: 'bottom-panel-toggle', item: 'Bottom panel' },
  right: { testId: 'rail-toggle', item: 'Right panel' },
} as const

/**
 * Opens or closes a shell region with its switch in the top bar, or with its item in the
 * layout menu when the bar is in its narrow row.
 */
export async function setShellRegion(page: Page, region: keyof typeof regionSwitches, open: boolean): Promise<void> {
  const { testId, item } = regionSwitches[region]
  // Waits until the bar shows the row its current width calls for.
  await expect.poll(() => page.locator('.dinkster-window-toolbar-host').evaluate((host, [id, width]) => {
    const style = getComputedStyle(host)
    const content = host.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    return (content < width) === (host.querySelector(`[data-testid="${id}"]`) === null)
  }, [testId, components.layout.toolbarFullRowWidth] as const)).toBe(true)
  const button = page.getByTestId(testId)
  if (await button.count() > 0) {
    if ((await button.getAttribute('aria-pressed') === 'true') !== open) await button.click()
    await expect(button).toHaveAttribute('aria-pressed', String(open))
    return
  }
  const menuItem = page.getByRole('menu', { name: 'Customize layout' }).getByRole('menuitemcheckbox', { name: item })
  await page.getByRole('button', { name: 'Customize layout' }).click()
  if ((await menuItem.getAttribute('aria-checked') === 'true') !== open) await menuItem.click()
  else await page.keyboard.press('Escape')
}

export async function openRailPanel(page: Page, title: string): Promise<void> {
  const rail = page.getByTestId('dock-zone-right')
  if (!await rail.isVisible()) await setShellRegion(page, 'right', true)
  await expect(rail).toBeVisible()

  const tab = rail.locator('[role="tab"]').filter({ hasText: title })
  await expect(tab).toHaveCount(1)
  if (await tab.isVisible()) {
    await tab.click()
  } else {
    const overflowButtons = rail.getByTestId('dock-zone-overflow-button')
    let activated = false
    for (let index = 0; index < await overflowButtons.count(); index += 1) {
      const button = overflowButtons.nth(index)
      if (!await button.isVisible()) continue
      await button.click()
      const menu = rail.locator('[data-testid="dock-zone-overflow-menu"]:visible')
      await expect(menu).toBeVisible()
      const item = menu.getByRole('menuitemradio').filter({ has: page.getByText(title, { exact: true }) })
      if (await item.count() > 0) {
        await item.click()
        activated = true
        break
      }
      await page.keyboard.press('Escape')
    }
    if (!activated) throw new Error(`No inspector tab is titled '${title}'`)
  }

  await expect(tab).toBeVisible()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

export const nativeTest = base.extend<{ appView: boolean; seedWorkflows: boolean }>({
  appView: [false, { option: true }],
  seedWorkflows: [false, { option: true }],
  page: async ({ page, seedWorkflows }, use) => {
    if (seedWorkflows) {
      const basic = structuredClone(seedBasic)
      basic.graphs.g0.links.l2.from.port = 'IMAGE'
      const subgraph = structuredClone(seedSubgraph)
      subgraph.graphs.g1.boundary.body[1]!.binds.port = 'IMAGE'
      await page.addInitScript(({ basic, subgraph }) => {
        if (localStorage.getItem('dinkster.openTabs') !== null) return
        localStorage.setItem('dinkster.openTabs', JSON.stringify({
          v: 1,
          active: basic.lineage,
          tabs: [{ title: 'Basic', doc: basic, documentRevision: 0 }, { title: 'Subgraph', doc: subgraph, documentRevision: 0 }],
        }))
      }, { basic, subgraph })
    }
    await use(page)
  },
  context: async ({ context, appView }, use) => {
    // Historical-schema fixtures do not import identities from the live pack
    // directory. Import integration tests override this with explicit metadata.
    await context.route('**/replacements/index.json', (route) =>
      route.fulfill({ json: { schemaVersion: 1, items: [] } }))
    if (appView) await context.addInitScript(() => {
      const stored = JSON.parse(localStorage.getItem('dinkster.settings') ?? 'null')
      localStorage.setItem('dinkster.settings', JSON.stringify({
        v: 1, values: { ...stored?.values, 'features.appView.enabled': true },
      }))
    })
    await use(context)
  },
})

// Editing and execution tests start with explicit documents, while nativeTest
// exercises the product's schema-independent blank startup.
export const test = nativeTest.extend({ seedWorkflows: true })

export const appViewTest = test.extend({ appView: true })
export const nativeAppViewTest = nativeTest.extend({ appView: true })
export { expect }
export type { Page, Locator, Route, Request, WebSocketRoute } from '../visual.js'
