import type { Page } from '@playwright/test'
import { desktopWindows } from './desktop-windows.js'
import {
  nativeTest as test,
  expect,
  waitForWorkspaceReady,
} from './fixtures.js'

const catalog = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { version: 'window-test', schemaWire: 2 },
  nodes: { TestNode: { displayName: 'Test node', category: 'test', body: [] } },
}

test.beforeEach(async ({ context }) => {
  await context.route('**/api/nodes*', (route) =>
    route.fulfill({ json: catalog }),
  )
  await context.route('**/supervisor/status', (route) =>
    route.fulfill({ status: 502 }),
  )
  await context.routeWebSocket('**/api/events?*', () => {})
})

async function ready(page: Page): Promise<void> {
  await waitForWorkspaceReady(page)
  await page.evaluate(() =>
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'TestNode',
        displayName: 'Test node',
        category: 'test',
        source: 'v3',
        isOutputNode: false,
        body: [],
      },
    ]),
  )
}

async function addNode(page: Page): Promise<void> {
  expect(
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      const tab = app.activeTab() ?? app.tabs.get()[0]!
      const index = Object.keys(
        tab.store.doc.graphs[tab.store.doc.root]!.nodes,
      ).length
      const outcome = tab.store.dispatch({
        command: 'node.add',
        params: {
          graphId: tab.store.doc.root,
          type: 'TestNode',
          position: { x: (index % 3) * 360, y: Math.floor(index / 3) * 180 },
        },
      })
      await (tab.store as unknown as { settle(): Promise<void> }).settle()
      return outcome.ok
    }),
  ).toBe(true)
}

async function nodes(page: Page, id: string) {
  return page.evaluate((id) => {
    const tab = window
      .__dinksterTest!.app.tabs.get()
      .find((tab) => tab.id === id)!
    return tab.store.doc.graphs[tab.store.doc.root]!.nodes
  }, id)
}

async function move(page: Page, destination: Page): Promise<void> {
  await page.locator('[id^="workflow-tab-"]').click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: 'Move to new window', exact: true })
    .click()
  await expect(destination.locator('[id^="workflow-tab-"]')).toBeVisible()
  await expect(page.locator('[id^="workflow-tab-"]')).toHaveCount(0)
}

test('opening the default project again preserves clean blank panes', async ({ page, context }) => {
  await page.goto('/?dinksterProject=default')
  await waitForWorkspaceReady(page)
  await page.getByTestId('new-tab').click()
  await page.getByRole('menuitem', { name: 'Blank workflow' }).click()
  const tabs = page.locator('.tab[data-tab-id]')
  await expect(tabs).toHaveCount(2)
  await tabs.first().locator('.tab-select').click({ button: 'right' })
  await page.locator('[data-item-id="workflow.splitRight"]').click()
  await expect(page.getByTestId('editor-group')).toHaveCount(2)
  const ids = () => tabs.evaluateAll(elements => elements.map(element => element.getAttribute('data-tab-id')))
  const original = await ids()
  const peer = await context.newPage()
  await peer.goto(page.url())
  await waitForWorkspaceReady(peer)
  await expect(peer.getByTestId('editor-group')).toHaveCount(1)
  await peer.reload()
  await waitForWorkspaceReady(peer)
  await expect(page.getByTestId('editor-group')).toHaveCount(2)
  expect(await ids()).toEqual(original)
})

test('without Web Locks, drafts survive both normal close and a missing pagehide', async ({ page, context }) => {
  await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
  await page.goto('/')
  await ready(page)
  await addNode(page)
  const first = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.id)
  const peer = await context.newPage()
  await peer.goto('/')
  await ready(peer)
  const second = await peer.evaluate(() => window.__dinksterTest!.app.activeTab()!.id)
  expect(second).not.toBe(first)
  await addNode(peer)
  await addNode(peer)
  await peer.close()
  const reopened = await context.newPage()
  // A renderer crash cannot deliver pagehide to the editor.
  await reopened.addInitScript(() => {
    window.addEventListener('pagehide', event => event.stopImmediatePropagation(), true)
  })
  await reopened.goto('/')
  await ready(reopened)
  expect(Object.keys(await nodes(reopened, second))).toHaveLength(2)
  expect(Object.keys(await nodes(page, first))).toHaveLength(1)

  await reopened.close()
  const recovered = await context.newPage()
  await recovered.goto('/')
  await ready(recovered)
  expect(Object.keys(await nodes(recovered, second))).toHaveLength(2)
  expect(Object.keys(await nodes(page, first))).toHaveLength(1)
})

test('closing a workspace preserves its draft without moving it to the surviving window', async ({ page, context }) => {
  await desktopWindows(context)
  await page.goto('/')
  await ready(page)
  const id = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.id)
  const peer = await context.newPage()
  await peer.goto('/?dinksterWindow=peer')
  await ready(peer)
  await move(page, peer)
  await addNode(peer)
  const draft = await nodes(peer, id)
  await peer.getByTestId('new-tab').click()
  await peer.getByRole('menuitem', { name: 'Blank workflow' }).click()
  await expect(peer.locator('.tab[data-tab-id]')).toHaveCount(2)
  await ready(peer)
  await addNode(peer)
  expect(await peer.evaluate(() => (window as unknown as {
    prepareClose(save: boolean): Promise<boolean>
  }).prepareClose(false))).toBe(true)
  await peer.close()
  await expect(page.locator('.tab[data-tab-id]')).toHaveCount(0)
  await page.goto('/?alone')
  await ready(page)
  await expect(page.locator('.tab[data-tab-id]')).toHaveCount(0)
  await expect(page.getByText('Untitled 2', { exact: true })).toBeVisible()
  await page.getByTestId('new-tab').click()
  await page.getByRole('menuitem', { name: 'Blank workflow' }).click()
  await expect(page.locator('.tab[data-tab-id]')).toHaveCount(1)
  await page.getByTestId('new-tab').click()
  await page.getByRole('menuitem', { name: 'Untitled', exact: true }).click()
  await expect(page.locator(`.tab[data-tab-id="${id}"]`)).toBeVisible()
  await expect(page.locator('.tab[data-tab-id]')).toHaveCount(2)
  await expect(page.locator('.tab[data-tab-id]').filter({ hasText: 'Untitled 2' })).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.id)).toBe(id)
  expect(await nodes(page, id)).toEqual(draft)
})

test('repeated detach and rejoin preserves foreign edits and remains editable', async ({
  page,
  context,
}, info) => {
  const errors: string[] = []
  const observe = (p: Page) => {
    p.on('pageerror', (error) => errors.push(error.message))
    p.on('console', (message) => {
      if (
        message.type() === 'error' &&
        message.text().includes('[SharedDocumentSession]')
      )
        errors.push(message.text())
    })
  }
  observe(page)
  context.on('page', observe)
  await desktopWindows(context)
  await page.goto('/')
  await ready(page)
  const id = await page.evaluate(
    () => window.__dinksterTest!.app.activeTab()!.id,
  )
  await addNode(page)
  const detached = await context.newPage()
  await detached.goto('/?dinksterWindow=peer')
  await ready(detached)
  for (let cycle = 0; cycle < 3; cycle++) {
    await move(page, detached)
    await addNode(detached)
    expect(
      await detached.evaluate(async (cycle) => {
        const tab = window.__dinksterTest!.app.activeTab()!
        const nodeId = Object.keys(
          tab.store.doc.graphs[tab.store.doc.root]!.nodes,
        )[0]!
        for (const title of [
          `Detached edit ${cycle}`,
          `Final detached edit ${cycle}`,
        ]) {
          const outcome = tab.store.dispatch({
            command: 'node.setTitle',
            params: { graphId: tab.store.doc.root, nodeId, title },
          })
          if (!outcome.ok) return false
          await (tab.store as unknown as { settle(): Promise<void> }).settle()
        }
        return true
      }, cycle),
    ).toBe(true)
    const detachedNodes = await nodes(detached, id)
    await expect.poll(() => nodes(page, id)).toEqual(detachedNodes)
    await move(detached, page)
    await addNode(page)
    expect(Object.keys(await nodes(page, id))).toHaveLength(3 + cycle * 2)
    expect(Object.values(await nodes(page, id))[0]!.title).toBe(
      `Final detached edit ${cycle}`,
    )
  }
  const beforeUndo = await nodes(page, id)
  expect(
    await page.evaluate(() =>
      window.__dinksterTest!.app.activeTab()!.store.undo(),
    ),
  ).toBe(true)
  await expect
    .poll(async () => Object.keys(await nodes(page, id)).length)
    .toBe(6)
  expect(
    await page.evaluate(() =>
      window.__dinksterTest!.app.activeTab()!.store.redo(),
    ),
  ).toBe(true)
  await expect.poll(() => nodes(page, id)).toEqual(beforeUndo)
  await expect(page.getByTestId('workflow-session-recovery')).toHaveCount(0)
  const dragNodeId = Object.keys(beforeUndo)[0]!
  await expect.poll(() => page.evaluate((nodeId) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === nodeId),
  dragNodeId)).toBe(true)
  const drag = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    renderer.setViewport({ x: 100, y: 180, scale: 1 })
    const node = renderer.getScene().nodes[0]!
    const rect = document
      .querySelector('[data-testid=graph-canvas]')!
      .getBoundingClientRect()
    return {
      id: node.id,
      x: rect.left + 100 + node.x + 40,
      y: rect.top + 180 + node.y + 12,
      position: { x: node.x + 80, y: node.y + 50 },
    }
  })
  await page.mouse.move(drag.x, drag.y)
  await page.mouse.down()
  await page.mouse.move(drag.x + 80, drag.y + 50, { steps: 8 })
  await page.mouse.up()
  await expect
    .poll(() =>
      page.evaluate((nodeId) => {
        const tab = window.__dinksterTest!.app.activeTab()!
        return tab.store.doc.view.graphs[tab.store.doc.root]!.nodes[nodeId]!
          .position
      }, drag.id),
    )
    .toEqual(drag.position)
  await page.getByTestId('canvas-fit-view').click()
  await page.screenshot({ path: info.outputPath('rejoined.png') })
  expect(errors).toEqual([])
})

test('a stopped session keeps its workflow visible and opens an editable copy without replacing the original', async ({ page }) => {
  await page.route('**/api/settings', route => route.fulfill({ json: {
    features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {},
  } }))
  await page.route('**/api/models/presence', route => route.fulfill({ json: {
    models: route.request().postDataJSON().models.map((model: Record<string, unknown>) => ({ ...model, status: 'missing', plannable: true })),
  } }))
  await page.goto('/')
  await ready(page)
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'TestNode', displayName: 'Test node', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'model', optional: true, type: { kind: 'concrete', name: 'ASSET' },
      widget: { widgetType: 'ASSET', kind: 'model/vae', options: {} } }],
  }]))
  await addNode(page)
  await addNode(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app, tab = app.activeTab()!
    const nodeId = Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes)[0]!
    const result = tab.store.dispatch({ command: 'node.setValue', params: { graphId: tab.store.doc.root, nodeId, inputId: 'model', value: 'missing.safetensors' } })
    if (!result.ok) throw new Error('The missing-model value was refused')
    await app.settleWorkflow(tab)
  })
  await expect(page.getByTestId('run-missing-assets')).toHaveText('1 model missing')
  await expect(page.getByTestId('missing-models-banner')).toHaveCount(0)
  const original = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    await app.settleWorkflow(tab)
    const { id, store } = tab
    if (!('close' in store) || typeof store.close !== 'function') throw new Error('The workflow has no shared session')
    store.close()
    return { id, title: tab.title, root: store.doc.root, graphs: store.doc.graphs }
  })
  const canvas = page.getByTestId('graph-canvas')
  const banner = page.getByTestId('workflow-session-recovery')
  await expect(canvas).toBeVisible()
  await expect(banner).toContainText('Editing stopped')
  await expect(banner).toContainText('in this tab.')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  await page.setViewportSize({ width: 900, height: 1000 })
  await banner.getByRole('button', { name: 'Open as copy', exact: true }).click()
  await expect(banner).toHaveCount(0)
  const copyId = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
    return app.activeTab()!.id
  })
  expect(copyId).not.toBe(original.id)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.title)).toBe(`${original.title} copy`)
  expect(await nodes(page, copyId)).toEqual(original.graphs[original.root]!.nodes)
  await addNode(page)
  expect(Object.keys(await nodes(page, copyId))).toHaveLength(3)
  for (const ordinal of [2, 3]) {
    await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), original.id)
    await banner.getByRole('button', { name: 'Open as copy', exact: true }).click()
    await expect(banner).toHaveCount(0)
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.title)).toBe(`${original.title} copy ${ordinal}`)
  }
  expect(await page.evaluate((id) => window.__dinksterTest!.app.tabs.get().find((tab) => tab.id === id)!.store.doc.graphs,
    original.id)).toEqual(original.graphs)
})
