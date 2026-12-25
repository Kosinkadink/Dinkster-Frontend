/**
 * Node preview panels: output thumbnails come from a REAL backend execution
 * (executed -> outputs -> native rendition -> decode -> panel). Live sampling frames are
 * injected through the SAME ExecutionStore.apply path the metadata preview
 * protocol uses, because the CPU fixture workflow finishes too fast to catch
 * a real sampler frame deterministically.
 *
 * Remote combos: the option route is intercepted at the network layer, so
 * specs assert the real scoped-client behavior (dedupe, cache, refresh,
 * failure) without depending on any particular backend endpoint.
 */
import { expect, test, waitForWorkspaceReady, type Page } from './fixtures.js'


const xy = (p: { x: number; y: number }): [number, number] => [p.x, p.y]

/** Reset the viewport to identity so world coords == canvas CSS pixels. */
async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

/** Page coordinates of a widget row's center (assumes identity viewport). */
async function widgetPoint(page: Page, nodeId: string, inputId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ nodeId, inputId }) => {
      const r = window.__dinksterTest!.renderer!
      const vp = r.getViewport()
      const node = r.getScene().nodes.find((n) => n.id === nodeId)
      if (!node) throw new Error(`no scene node '${nodeId}'`)
      const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === inputId)
      if (!row) throw new Error(`no widget row '${inputId}' on '${nodeId}'`)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return {
        x: rect.left + (node.x + node.layout.width / 2) * vp.scale + vp.x,
        y: rect.top + (node.y + row.y + row.height / 2) * vp.scale + vp.y,
      }
    },
    { nodeId, inputId },
  )
}

/** Queue the active tab and wait for the newest execution row to complete. */
async function queueAndComplete(page: Page): Promise<void> {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.getByTestId('queue-button').click()
  const row = page.getByTestId('execution-row').first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await expect(row.locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
}

/** node id -> decoded panel dimensions currently held by the renderer. */
const panels = (page: Page) =>
  page.evaluate(() => {
    const out: Record<string, { width: number; height: number }> = {}
    for (const [id, p] of Object.entries(window.__dinksterTest!.renderer!.getNodePreviews())) {
      if (typeof p.width === 'number' && typeof p.height === 'number') {
        out[id] = { width: p.width, height: p.height }
      }
    }
    return out
  })

/** Inject an attributed live frame (encoded PNG) for the latest execution. */
async function injectFrame(page: Page, runtimeNodeId: string, width: number, height: number, running = false): Promise<void> {
  await page.evaluate(
    async ({ runtimeNodeId, width, height, running }) => {
      const canvas = new OffscreenCanvas(width, height)
      const g = canvas.getContext('2d')!
      g.fillStyle = '#c00'
      g.fillRect(0, 0, width, height)
      const blob = await canvas.convertToBlob({ type: 'image/png' })
      const payload = await blob.arrayBuffer()
      const store = window.__dinksterTest!.app.store
      const latest = [...store.executions.get().values()].sort((a, b) => b.queuedAt - a.queuedAt)[0]!
      if (running) (store as unknown as { apply(event: unknown): void }).apply({
        kind: 'nodeStates', execution: latest.ref, timestamp: Date.now(),
        nodes: { [runtimeNodeId]: { state: 'running' } },
      })
      store.apply({
        kind: 'preview',
        execution: latest.ref,
        timestamp: Date.now(),
        runtimeNodeId,
        channel: 'comfy/preview-image',
        payload,
      })
    },
    { runtimeNodeId, width, height, running },
  )
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
})

// ---------------------------------------------------------------------------
// Node preview panels
// ---------------------------------------------------------------------------

test('completed execution shows each native image on its producing node', async ({ page }) => {
  await queueAndComplete(page)
  // Both EmptyImage and PreviewImage declare native IMAGE outputs.
  await expect.poll(() => panels(page), { timeout: 10_000 }).toEqual({
    n0: { width: 64, height: 64 }, n1: { width: 64, height: 64 },
  })
})

test('attributed live frame attaches to its node; other nodes stay clean', async ({ page }) => {
  await queueAndComplete(page)
  // A live running-node event makes its attributed frame authoritative.
  await injectFrame(page, 'n0', 32, 16, true)
  await expect.poll(() => panels(page).then((p) => p['n0']), { timeout: 10_000 }).toEqual({ width: 32, height: 16 })
  // The output node keeps its own thumbnail; the frame did not leak onto it.
  await expect.poll(() => panels(page).then((p) => Object.keys(p).sort())).toEqual(['n0', 'n1'])
  await test.info().attach('Native running frame', {
    body: await page.screenshot({ path: test.info().outputPath('native-running-frame.png'), animations: 'disabled' }), contentType: 'image/png',
  })
})

test('output thumbnail wins over a live frame once the node is finished', async ({ page }) => {
  await queueAndComplete(page)
  await expect.poll(() => panels(page).then((p) => p['n1']), { timeout: 10_000 }).toBeDefined()
  const before = (await panels(page))['n1']!
  // A late frame for the finished output node must NOT replace the output.
  await injectFrame(page, 'n1', 3, 3)
  await page.waitForTimeout(300)
  await test.info().attach('Native completed output after late frame', {
    body: await page.screenshot({ path: test.info().outputPath('native-completed-late-frame.png'), animations: 'disabled' }), contentType: 'image/png',
  })
  expect((await panels(page))['n1']).toEqual(before)
})

test('frozen tab shows its pinned execution imagery; other tabs stay clean', async ({ page }) => {
  await queueAndComplete(page)
  await injectFrame(page, 'n0', 32, 16)
  await expect.poll(() => panels(page).then((p) => Object.keys(p).sort()), { timeout: 10_000 }).toEqual(['n0', 'n1'])

  // The frozen view is pinned to the execution: same imagery.
  await page.getByTestId('execution-row').first().locator('.execution-open').click()
  await expect(page.getByTestId('frozen-banner')).toBeVisible()
  await expect.poll(() => panels(page).then((p) => Object.keys(p).sort()), { timeout: 10_000 }).toEqual(['n0', 'n1'])

  // A tab with no execution shows no panels.
  await page.getByTestId('tab-bar').locator('.tab', { hasText: 'Subgraph' }).click()
  await expect.poll(() => panels(page).then((p) => Object.keys(p))).toEqual([])
})

// ---------------------------------------------------------------------------
// Remote combo options
// ---------------------------------------------------------------------------

const REMOTE_ROUTE = '/api/choices/dinkster-test-remote-options'

/** Two nodes sharing one remote combo route, plus a static combo. */
async function openRemoteWorkflow(page: Page): Promise<void> {
  await page.evaluate(async (route) => {
    const app = window.__dinksterTest!.app
    const remoteCombo = (id: string) => ({
      kind: 'input',
      id,
      type: { kind: 'concrete', name: 'COMBO' },
      optional: false,
      widget: { widgetType: 'COMBO', options: {}, remote: { route, refreshButton: true } },
    })
    app.registerSchemas([
      {
        type: 'RemoteComboTest',
        displayName: 'Remote Combo Test',
        category: 'test',
        source: 'v3',
        isOutputNode: false,
        body: [remoteCombo('model'), { kind: 'output', id: 'out0', type: { kind: 'concrete', name: 'IMAGE' } }],
      },
      {
        type: 'StaticComboTest',
        displayName: 'Static Combo Test',
        category: 'test',
        source: 'v3',
        isOutputNode: false,
        body: [
          {
            kind: 'input',
            id: 'mode',
            type: { kind: 'concrete', name: 'COMBO' },
            optional: false,
            widget: { widgetType: 'COMBO', options: { options: ['alpha', 'beta'] } },
          },
        ],
      },
    ])
    await app.openDocument(
      {
        format: 'dinkster-workflow',
        formatVersion: 1,
        lineage: 'lineage-remote',
        root: 'g0',
        graphs: {
          g0: {
            id: 'g0',
            name: 'root',
            nodes: {
              r0: { id: 'r0', type: 'RemoteComboTest', values: { model: 'old.safetensors' } },
              r1: { id: 'r1', type: 'RemoteComboTest', values: { model: 'old.safetensors' } },
              s0: { id: 's0', type: 'StaticComboTest', values: { mode: 'alpha' } },
            },
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 100,
          },
        },
        view: {
          graphs: {
            g0: {
              nodes: {
                r0: { position: { x: 60, y: 80 } },
                r1: { position: { x: 60, y: 300 } },
                s0: { position: { x: 420, y: 80 } },
              },
            },
          },
        },
      },
      'Remote',
    )
  }, REMOTE_ROUTE)
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id).sort(),
  )).toEqual(['r0', 'r1', 's0'])
  await identityViewport(page)
}

function interceptRemote(page: Page, options: readonly string[]): { count: () => number } {
  let hits = 0
  void page.route(`**${REMOTE_ROUTE}*`, (route) => {
    hits++
    void route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(options) })
  })
  return { count: () => hits }
}

test('remote combo loads options through the scoped client and commits the pick', async ({ page }) => {
  const remote = interceptRemote(page, ['a.safetensors', 'b.safetensors'])
  await openRemoteWorkflow(page)

  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  const dropdown = page.locator('[data-editor-surface="in-row-list"]')
  await expect(dropdown).toHaveAttribute('data-lookup', 'ready')
  await dropdown.getByRole('option', { name: 'b.safetensors' }).click()

  await expect.poll(() => page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['r0']!.values['model'],
  )).toBe('b.safetensors')
  expect(remote.count()).toBe(1)
})

test('nodes sharing one route cause one request; refresh bypasses the cache', async ({ page }) => {
  const remote = interceptRemote(page, ['a.safetensors'])
  await openRemoteWorkflow(page)

  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  await expect(page.locator('[data-editor-surface="in-row-list"]')).toHaveAttribute('data-lookup', 'ready')
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-editor-surface="in-row-list"]')).not.toBeVisible()

  // Second node, same route: served from the scoped-client cache.
  await page.mouse.click(...xy(await widgetPoint(page, 'r1', 'model')))
  await expect(page.locator('[data-editor-surface="in-row-list"]')).toHaveAttribute('data-lookup', 'ready')
  expect(remote.count()).toBe(1)

  // Explicit refresh re-fetches.
  await page.locator('[data-editor-surface="in-row-list"]').getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect.poll(() => remote.count()).toBe(2)
})

test('remote failure is visible and never corrupts the stored value', async ({ page }) => {
  await page.route(`**${REMOTE_ROUTE}*`, (route) => void route.fulfill({ status: 500, body: 'nope' }))
  await openRemoteWorkflow(page)

  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  const dropdown = page.locator('[data-editor-surface="in-row-list"]')
  await expect(dropdown).toHaveAttribute('data-lookup', 'unavailable')
  await expect(dropdown.getByText('Could not load options.', { exact: true })).toBeVisible()

  await page.keyboard.press('Escape')
  const value = await page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['r0']!.values['model'],
  )
  expect(value).toBe('old.safetensors')
})

test('remote combo: type-to-filter plus Enter commits the highlighted option', async ({ page }) => {
  interceptRemote(page, ['alpha.safetensors', 'beta.safetensors', 'gamma.safetensors'])
  await openRemoteWorkflow(page)

  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  await expect(page.locator('[data-editor-surface="in-row-list"]')).toHaveAttribute('data-lookup', 'ready')
  const search = page.locator('[data-editor-surface="in-row-list"] input')
  // Typing resets the highlight to the first filtered option; Enter takes it.
  await search.fill('be')
  await search.press('Enter')
  await expect.poll(() => page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['r0']!.values['model'],
  )).toBe('beta.safetensors')

  // Arrow keys move the highlight through the (cached) remote options.
  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  await expect(page.locator('[data-editor-surface="in-row-list"]')).toHaveAttribute('data-lookup', 'ready')
  await search.press('ArrowDown')
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect.poll(() => page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['r0']!.values['model'],
  )).toBe('gamma.safetensors')
})

test('remote combo: blur does not commit or close the in-row list', async ({ page }) => {
  interceptRemote(page, ['alpha.safetensors', 'beta.safetensors'])
  await openRemoteWorkflow(page)

  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  await expect(page.locator('[data-editor-surface="in-row-list"]')).toHaveAttribute('data-lookup', 'ready')
  const search = page.locator('[data-editor-surface="in-row-list"] input')
  await search.fill('beta')
  await search.blur()
  await expect(search).toBeVisible()
  const value = await page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['r0']!.values['model'],
  )
  expect(value).toBe('old.safetensors')
  await page.keyboard.press('Escape')
  await expect(search).not.toBeVisible()
})

test('a slow response for a closed remote editor never hijacks the next combo (stale-response race)', async ({ page }) => {
  // Hold the remote route open until the test releases it.
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  await page.route(`**${REMOTE_ROUTE}*`, async (route) => {
    await gate
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(['late.safetensors']) })
  })
  await openRemoteWorkflow(page)

  // A second consumer keeps the shared request alive after the editor closes.
  const requested = page.waitForRequest((request) => request.url().includes(REMOTE_ROUTE))
  const sharedAnswer = page.evaluate((route) => {
    const app = window.__dinksterTest!.app
    return app.backendForTab(app.activeTab()!).scopedClient.remoteChoices(route)
  }, REMOTE_ROUTE)
  const request = await requested
  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  const dropdown = page.locator('[data-editor-surface="in-row-list"][data-lookup="loading"]')
  await expect(dropdown.getByRole('combobox')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.click(...xy(await widgetPoint(page, 's0', 'mode')))
  const staticList = page.locator('[data-editor-surface="in-row-list"]')
  await expect(staticList).toHaveAttribute('data-lookup', 'static')
  await expect(staticList.getByRole('combobox', { name: 'mode', exact: true })).toBeFocused()
  await expect(staticList.getByRole('option')).toHaveText(['alpha', 'beta'])

  // The shared consumer receives the late answer, but the closed editor must
  // not publish it into the static editor.
  release()
  const response = await request.response()
  expect(response).not.toBeNull()
  expect(await response!.finished()).toBeNull()
  expect(await sharedAnswer).toEqual(['late.safetensors'])
  await expect(dropdown).not.toBeVisible()
  await expect(staticList.getByRole('combobox', { name: 'mode', exact: true })).toBeFocused()
  await expect(staticList.getByRole('option')).toHaveText(['alpha', 'beta'])
})

test('an empty remote payload is READY with zero options, not an error', async ({ page }) => {
  interceptRemote(page, [])
  await openRemoteWorkflow(page)

  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  const dropdown = page.locator('[data-editor-surface="in-row-list"]')
  await expect(dropdown).toHaveAttribute('data-lookup', 'ready')
  await expect(dropdown.getByRole('option')).toHaveCount(0)
  await expect(dropdown.getByText('No options available', { exact: true })).toBeVisible()
  await expect(dropdown.locator('.dinkster-canvas-side-problem')).toContainText('Not in the current list')
  await page.keyboard.press('Escape')
  const value = await page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['r0']!.values['model'],
  )
  expect(value).toBe('old.safetensors')
})

test('a malformed (non-array) remote payload is a visible failure that preserves the value', async ({ page }) => {
  await page.route(`**${REMOTE_ROUTE}*`, (route) =>
    void route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ not: 'an array' }) }))
  await openRemoteWorkflow(page)

  await page.mouse.click(...xy(await widgetPoint(page, 'r0', 'model')))
  const dropdown = page.locator('[data-editor-surface="in-row-list"]')
  await expect(dropdown).toHaveAttribute('data-lookup', 'unavailable')
  await expect(dropdown.getByText('Could not load options.', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  const value = await page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.nodes['r0']!.values['model'],
  )
  expect(value).toBe('old.safetensors')
})
