/**
 * First-class visual groups: view-only rectangles with SPATIAL membership
 * (no stored node list). Covers menu-driven create/rename/color/delete, the
 * one-undo-step header drag that carries member nodes, resize, body
 * fall-through to panning, graph-definition scoping, and the invariant that
 * group operations never touch semantic state.
 */
import { expect, test, settleWorkflow, waitForWorkspaceReady, subgraphMarkPoint, type Page } from './fixtures.js'

const xy = (p: { x: number; y: number }): [number, number] => [p.x, p.y]

async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

/** Page coordinates of a node's header center (assumes identity viewport). */
async function headerPoint(page: Page, nodeId: string): Promise<{ x: number; y: number }> {
  await page.waitForFunction((nodeId) => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === nodeId),
    nodeId, { timeout: 5000 })
  return page.evaluate((nodeId) => {
    const r = window.__dinksterTest!.renderer!
    const vp = r.getViewport()
    const node = r.getScene().nodes.find((n) => n.id === nodeId)
    if (!node) throw new Error(`no scene node '${nodeId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * vp.scale + vp.x,
      y: rect.top + (node.y + node.layout.headerHeight / 2) * vp.scale + vp.y,
    }
  }, nodeId)
}

type GroupPart = 'header' | 'nw' | 'se' | 'body'

/** Page coordinates of a feature of a scene group (assumes identity viewport). */
async function groupPoint(page: Page, groupId: string, part: GroupPart): Promise<{ x: number; y: number }> {
  await page.waitForFunction((groupId) => window.__dinksterTest!.renderer!.getScene().groups.some((group) => group.id === groupId),
    groupId, { timeout: 5000 })
  return page.evaluate(
    ({ groupId, part }) => {
      const r = window.__dinksterTest!.renderer!
      const vp = r.getViewport()
      const g = r.getScene().groups.find((sg) => sg.id === groupId)
      if (!g) throw new Error(`no scene group '${groupId}'`)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const toPage = (wx: number, wy: number) => ({
        x: rect.left + wx * vp.scale + vp.x,
        y: rect.top + wy * vp.scale + vp.y,
      })
      switch (part) {
        case 'header':
          return toPage(g.x + g.width / 2, g.y + 13) // GROUP_HEADER_HEIGHT / 2
        case 'nw':
          return toPage(g.x, g.y)
        case 'se':
          return toPage(g.x + g.width, g.y + g.height)
        case 'body':
          // Just below the title band at the left edge: inside the group but
          // clear of the header, the resize corner, and any member node.
          return toPage(g.x + 8, g.y + 26 + 12)
      }
    },
    { groupId, part },
  )
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
}

const activeDoc = async (page: Page) => {
  await settleWorkflow(page)
  return page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
}
const revision = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
const groupsInDoc = async (page: Page, graphId = 'g0') =>
  (await activeDoc(page)).view.graphs[graphId]?.groups ?? {}

const menu = (page: Page) => page.getByTestId('context-menu')
const menuItem = (page: Page, id: string) => page.locator(`[data-item-id="${id}"]`)

/** Create a group around node n0 via selection + context menu; returns its id. */
async function groupAroundN0(page: Page): Promise<string> {
  const header = await headerPoint(page, 'n0')
  await page.mouse.click(...xy(header))
  await page.mouse.click(...xy(header), { button: 'right' })
  await menuItem(page, 'core.node.groupSelection').click()
  const groups = await groupsInDoc(page)
  const ids = Object.keys(groups)
  expect(ids).toHaveLength(1)
  // Clear the node selection: while n0 is selected, the selection toolbox
  // floats over the new group's header and swallows clicks aimed at it.
  await page.mouse.click(700, 750)
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '0')
  return ids[0]!
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => {
    const backend = window.__dinksterTest!.app.backends.get()[0]!
    return backend.schemaState.get().status === 'ready' && backend.workerCatalog.get().status === 'ready'
  })).toBe(true)
  await identityViewport(page)
})

test('canvas menu Add Group creates a view-only rectangle; undo removes it', async ({ page }) => {
  // Startup replacements must finish before measuring a view-only edit.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  const semanticBefore = await page.evaluate(() =>
    JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs),
  )
  await page.mouse.click(700, 750, { button: 'right' })
  await expect(menu(page)).toBeVisible()
  await menuItem(page, 'core.canvas.addGroup').click()

  const groups = await groupsInDoc(page)
  const ids = Object.keys(groups)
  expect(ids).toHaveLength(1)
  const g = groups[ids[0]!]!
  expect(g.title).toBe('Group')
  expect(g.bounds.width).toBe(320)
  expect(g.bounds.height).toBe(220)
  // Rendered in the scene, and semantic state untouched.
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups)).toHaveLength(1)
  expect(
    await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc.graphs)),
  ).toBe(semanticBefore)

  await page.keyboard.press('Control+z')
  expect(Object.keys(await groupsInDoc(page))).toHaveLength(0)
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups)).toHaveLength(0)
})

test('folding hides members, dragging carries them and the group menu unfolds them', async ({ page }) => {
  const id = await groupAroundN0(page)
  const before = await activeDoc(page)
  const corner = await groupPoint(page, id, 'nw')
  await page.mouse.click(corner.x + 13, corner.y + 13)
  const visible = () => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'n0'))
  await expect.poll(visible).toBe(false)
  const start = await groupPoint(page, id, 'header')
  await drag(page, start, { x: start.x + 35, y: start.y + 57 })
  const pos = before.view.graphs.g0!.nodes.n0!.position!
  await expect.poll(async () => (await activeDoc(page)).view.graphs.g0!.nodes.n0!.position).toEqual({ x: pos.x + 35, y: pos.y + 57 })
  await page.mouse.click(...xy(await groupPoint(page, id, 'header')), { button: 'right' })
  await menuItem(page, 'core.group.fold').click()
  await expect.poll(visible).toBe(true)
  await page.keyboard.press('Control+z')
  await expect.poll(visible).toBe(false)
  expect((await activeDoc(page)).graphs).toEqual(before.graphs)
})

test('Group Node wraps the selection; header drag carries members in ONE undo step', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'n0')?.node.type))
    .toBe((await activeDoc(page)).graphs.g0!.nodes.n0!.type)
  const id = await groupAroundN0(page)
  // n0 is still selected, so its selection toolbox floats exactly over the
  // group's title band; clear the selection before grabbing the header.
  await page.mouse.click(700, 750)
  const groups = await groupsInDoc(page)
  const bounds = groups[id]!.bounds

  // The rectangle wraps n0 (with padding + title headroom above).
  const n0 = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((n) => n.id === 'n0')!
    return { x: node.x, y: node.y, w: node.layout.width, h: node.layout.height }
  })
  expect(bounds.x).toBeLessThan(n0.x)
  expect(bounds.y).toBeLessThan(n0.y)
  expect(bounds.x + bounds.width).toBeGreaterThan(n0.x + n0.w)
  expect(bounds.y + bounds.height).toBeGreaterThan(n0.y + n0.h)

  // Drag the title band: the group AND n0 move; n1 (outside) does not.
  const before = await revision(page)
  const from = await groupPoint(page, id, 'header')
  await drag(page, from, { x: from.x + 150, y: from.y + 60 })

  await expect.poll(() => revision(page)).toBe(before + 1) // ONE command
  const moved = await activeDoc(page)
  expect(moved.view.graphs['g0']!.groups![id]!.bounds).toEqual({
    ...bounds,
    x: bounds.x + 150,
    y: bounds.y + 60,
  })
  expect(moved.view.graphs['g0']!.nodes['n0']!.position).toEqual({ x: 230, y: 180 })
  expect(moved.view.graphs['g0']!.nodes['n1']!.position).toEqual({ x: 420, y: 120 })

  // ONE undo restores the group and the carried node together.
  await page.keyboard.press('Control+z')
  const undone = await activeDoc(page)
  expect(undone.view.graphs['g0']!.groups![id]!.bounds).toEqual(bounds)
  expect(undone.view.graphs['g0']!.nodes['n0']!.position).toEqual({ x: 80, y: 120 })

  await page.keyboard.press('Control+Shift+z')
  const redone = await activeDoc(page)
  expect(redone.view.graphs['g0']!.nodes['n0']!.position).toEqual({ x: 230, y: 180 })
})

test('membership is spatial: a node moved out of the rectangle stops being carried', async ({ page }) => {
  const id = await groupAroundN0(page)
  // Move n0 far outside the rectangle.
  const n0 = await headerPoint(page, 'n0')
  await drag(page, n0, { x: n0.x + 400, y: n0.y + 300 })

  const from = await groupPoint(page, id, 'header')
  await drag(page, from, { x: from.x + 50, y: from.y })

  const doc = await activeDoc(page)
  // The group moved alone; n0 stayed where it was dropped.
  expect(doc.view.graphs['g0']!.nodes['n0']!.position).toEqual({ x: 480, y: 420 })
})

test('NW group resize moves only the frame, commits once, and undo restores', async ({ page }) => {
  const id = await groupAroundN0(page)
  const bounds = (await groupsInDoc(page))[id]!.bounds
  const nodeBefore = (await activeDoc(page)).view.graphs['g0']!.nodes['n0']!.position

  const before = await revision(page)
  const corner = await groupPoint(page, id, 'nw')
  const from = { x: corner.x - 1, y: corner.y - 1 }
  await drag(page, from, { x: from.x - 80, y: from.y - 50 })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })

  expect(await revision(page)).toBe(before + 1)
  const resized = (await groupsInDoc(page))[id]!.bounds
  expect(resized).toEqual({
    x: bounds.x - 80,
    y: bounds.y - 50,
    width: bounds.width + 80,
    height: bounds.height + 50,
  })
  expect((await activeDoc(page)).view.graphs['g0']!.nodes['n0']!.position).toEqual(nodeBefore)

  await page.keyboard.press('Control+z')
  expect((await groupsInDoc(page))[id]!.bounds).toEqual(bounds)
})

test('SE group corner grows the frame without moving members', async ({ page }) => {
  const id = await groupAroundN0(page)
  const before = await activeDoc(page)
  const bounds = before.view.graphs['g0']!.groups![id]!.bounds
  const nodeBefore = before.view.graphs['g0']!.nodes['n0']!.position
  const from = await groupPoint(page, id, 'se')
  await drag(page, from, { x: from.x + 80, y: from.y + 50 })
  await expect.poll(async () => (await groupsInDoc(page))[id]!.bounds).toEqual({
    ...bounds, width: bounds.width + 80, height: bounds.height + 50,
  })
  const after = await activeDoc(page)
  expect(after.view.graphs['g0']!.nodes['n0']!.position).toEqual(nodeBefore)
})

test('group body falls through: plain drag pans the canvas, Ctrl+drag marquees, doc untouched', async ({ page }) => {
  const id = await groupAroundN0(page)
  const before = await revision(page)
  const from = await groupPoint(page, id, 'body')

  // Ctrl+drag on empty space (group bodies fall through) marquee-selects:
  // the viewport must NOT move and nothing commits.
  await page.keyboard.down('Control')
  await drag(page, from, { x: from.x + 120, y: from.y + 40 })
  await page.keyboard.up('Control')
  const still = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  expect(still.x).toBe(0)
  expect(still.y).toBe(0)

  // The marquee selects n0 and materializes its toolbox over this group-body
  // point. Clear it so the next gesture still exercises body fall-through.
  await page.mouse.click(700, 750)
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '0')

  // Plain drag is the hand tool: it pans.
  await drag(page, from, { x: from.x + 120, y: from.y + 40 })
  const vp = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  expect(vp.x).toBe(120)
  expect(vp.y).toBe(40)
  expect(await revision(page)).toBe(before) // nothing committed
})

test('group rename covers the title across zoom levels; Enter commits and Escape cancels', async ({ page }) => {
  const id = await groupAroundN0(page)
  const input = page.getByTestId('group-prompt-input')
  const bounds = (await groupsInDoc(page))[id]!.bounds
  for (const scale of [1, 0.5, 2]) {
    await page.evaluate((scale) => {
      window.__dinksterTest!.renderer!.setViewport({ x: 37, y: 29, scale })
    }, scale)
    const header = await groupPoint(page, id, 'header')
    await page.mouse.click(...xy(header), { button: 'right' })
    await menuItem(page, 'core.group.rename').click()
    await expect(input).toBeVisible()
    const canvas = (await page.getByTestId('graph-canvas').boundingBox())!
    const box = (await page.getByTestId('group-prompt').boundingBox())!
    // The title starts 10 world pixels into the band, independent of the pointer.
    expect(box.x).toBeCloseTo(canvas.x + 37 + (bounds.x + 10) * scale, 1)
    expect(box.y).toBeCloseTo(canvas.y + 29 + (bounds.y + (26 - 13 * 1.4) / 2) * scale, 1)
    expect(box.width).toBeCloseTo((bounds.width - 20) * Math.max(1, scale), 1)
    expect(box.height).toBeCloseTo(13 * 1.4 * Math.max(1, scale), 1)
    await input.fill(scale === 1 ? 'Loaders' : 'Cancelled name')
    await input.press(scale === 1 ? 'Enter' : 'Escape')
    await expect(input).toHaveCount(0)
    expect((await groupsInDoc(page))[id]!.title).toBe('Loaders')
  }

  expect((await groupsInDoc(page))[id]!.title).toBe('Loaders')
})

test('a canvas press or a tab switch closes the group name prompt without renaming', async ({ page }) => {
  const id = await groupAroundN0(page)
  const title = (await groupsInDoc(page))[id]!.title
  const input = page.getByTestId('group-prompt-input')
  const open = async () => {
    await page.mouse.click(...xy(await groupPoint(page, id, 'header')), { button: 'right' })
    await menuItem(page, 'core.group.rename').click()
    await expect(input).toBeVisible()
    await expect(menu(page)).toBeHidden()
    await input.fill('Cancelled name')
  }
  // The prompt does not consume the press: it closes and the press still selects n1.
  await open()
  await page.mouse.click(...xy(await headerPoint(page, 'n1')))
  await expect(input).toHaveCount(0)
  expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual(['n1'])

  // A tab switch that does not move focus still closes it.
  await open()
  const tabs = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return { basic: app.activeTabId.get(), other: app.tabs.get().find((tab) => tab.id !== app.activeTabId.get())!.id }
  })
  await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), tabs.other)
  await expect(input).toHaveCount(0)
  await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), tabs.basic)
  await expect(input).toHaveCount(0)
  expect((await groupsInDoc(page))[id]!.title).toBe(title)
})

test('Group belongs to one drawn surface and covers selected frame descendants', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const diagnostics = await page.evaluate(() => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'group-surfaces', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
        beside: { id: 'beside', type: '#atom', values: {} },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, boundary: { body: [] },
        nodes: { nested: { id: 'nested', type: '#leaf', values: {} } } },
      leaf: { id: 'leaf', name: 'Leaf', nextOrdinal: 1, links: {}, nets: {}, reroutes: { bend: { id: 'bend', position: { x: 150, y: 120 } } }, boundary: { body: [] }, nodes: {
        a: { id: 'a', type: '#atom', values: {} }, b: { id: 'b', type: '#atom', values: {} },
      } },
      atom: { id: 'atom', name: 'Amount', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {}, boundary: { body: [] } },
    }, view: { graphs: {
      root: { nodes: { first: { position: { x: 100, y: 150 }, frame: { open: true } },
        second: { position: { x: 1000, y: 150 }, frame: { open: true } }, beside: { position: { x: 100, y: 850 } } } },
      body: { nodes: { nested: { position: { x: 30, y: 40 }, frame: { open: true } } } },
      leaf: { nodes: { a: { position: { x: 30, y: 60 } }, b: { position: { x: 330, y: 160 } } },
        reroutes: { bend: { position: { x: 150, y: 120 } } } },
    } },
  }, 'Group surfaces'))
  expect(diagnostics).toEqual([])
  await waitForWorkspaceReady(page)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.6 }))
  const nodes = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map(node => ({
    id: node.id, nodeId: node.source?.nodeId ?? node.id, path: node.source?.instancePath ?? [],
    x: node.x, y: node.y, width: node.layout.width, height: node.layout.height,
  })))
  const firstA = nodes.find(node => node.nodeId === 'a' && node.path[0] === 'first')!
  const firstB = nodes.find(node => node.nodeId === 'b' && node.path[0] === 'first')!
  const secondA = nodes.find(node => node.nodeId === 'a' && node.path[0] === 'second')!
  const first = nodes.find(node => node.id === 'first')!
  const select = async (ids: readonly string[]) => {
    await page.keyboard.press('Escape')
    const canvas = page.getByTestId('graph-canvas')
    const box = (await canvas.boundingBox())!
    await canvas.click({ position: { x: box.width - 300, y: box.height - 300 } })
    for (const [index, id] of ids.entries()) {
      const point = await headerPoint(page, id)
      if (index > 0) await page.keyboard.down('Shift')
      await page.mouse.click(point.x, point.y)
      if (index > 0) await page.keyboard.up('Shift')
    }
    const point = await headerPoint(page, ids[0]!)
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await expect(page.getByTestId('context-menu')).toBeVisible()
  }
  const group = page.locator('[data-item-id="core.node.groupSelection"]')
  const extract = page.locator('[data-item-id="core.subgraph.extract"]')
  const before = await activeDoc(page)
  // One definition used twice still has two distinct drawn surfaces.
  await select([firstA.id, secondA.id])
  await expect(group).toHaveCount(0)
  await expect(extract).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('context-menu')).toBeHidden()
  await page.keyboard.press('Control+Shift+E')
  await expect(page.getByTestId('gesture-refusal-toast')).toHaveText('Select things inside one frame to make a subgraph.')
  expect(await activeDoc(page)).toEqual(before)
  await page.getByRole('button', { name: 'Dismiss refusal message' }).click()
  await select([firstA.id, 'beside'])
  await expect(group).toHaveCount(0)
  await expect(extract).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('mixed-surface-menu.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('context-menu')).toBeHidden()
  await page.keyboard.press('Control+Shift+E')
  await expect(page.getByTestId('gesture-refusal-toast')).toHaveText('Select things inside one frame to make a subgraph.')
  await page.screenshot({ path: test.info().outputPath('mixed-surface-refusal.png'), animations: 'disabled' })
  expect(await activeDoc(page)).toEqual(before)
  await page.getByRole('button', { name: 'Dismiss refusal message' }).click()
  await select([firstA.id, firstB.id])
  await expect(extract).toBeVisible()
  await group.click()
  await expect(page.getByTestId('context-menu')).toBeHidden()
  const grouped = await activeDoc(page)
  const bounds = Object.values(grouped.view.graphs.leaf!.groups!)[0]!.bounds
  expect(bounds).toEqual({ x: 10, y: 10, width: 340 + firstB.width, height: 170 + firstB.height })
  expect(grouped.view.graphs.root!.groups).toBeUndefined()
  expect(grouped.view.graphs.body!.groups).toBeUndefined()
  expect(grouped.graphs).toEqual(before.graphs)
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups.length)).toBe(2)
  const drawnGroup = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups[0]!.id)
  await page.getByTestId('graph-canvas').click({ position: { x: 800, y: 700 } })
  const groupHeader = await groupPoint(page, drawnGroup, 'header')
  await page.mouse.click(groupHeader.x, groupHeader.y)
  await page.mouse.click(groupHeader.x, groupHeader.y, { button: 'right' })
  await extract.click()
  await expect.poll(async () => Object.keys((await activeDoc(page)).graphs).length).toBe(Object.keys(before.graphs).length + 1)
  const groupExtracted = await activeDoc(page)
  expect(groupExtracted.graphs.root).toEqual(before.graphs.root)
  expect(groupExtracted.graphs.leaf!.reroutes).toEqual({})
  const groupReplacement = Object.values(groupExtracted.graphs.leaf!.nodes)[0]!
  const groupDefinitionId = groupReplacement.type.slice(1)
  const groupDefinition = groupExtracted.graphs[groupDefinitionId]!
  expect(Object.keys(groupDefinition.nodes)).toHaveLength(2)
  expect(Object.keys(groupDefinition.reroutes)).toHaveLength(1)
  expect(groupExtracted.view.graphs[groupDefinitionId]!.groups).toEqual({})
  expect(groupDefinition).toMatchObject({ name: Object.values(grouped.view.graphs.leaf!.groups!)[0]!.title })
  expect(groupExtracted.view.graphs.leaf!.nodes[groupReplacement.id]!.frame?.open).toBe(true)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).view.graphs.leaf!.groups).toEqual(grouped.view.graphs.leaf!.groups)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).view.graphs.leaf!.groups ?? {}).toEqual({})
  // The selected outer frame covers its selected descendants at every depth.
  await select([first.id, firstA.id, 'beside'])
  await group.click()
  const parent = Object.values((await activeDoc(page)).view.graphs.root!.groups!)[0]!.bounds
  expect(parent.x).toBe(first.x - 20)
  expect(parent.y).toBe(first.y - 50)
  expect(parent.x + parent.width).toBeGreaterThanOrEqual(first.x + first.width + 20)
  expect((await activeDoc(page)).view.graphs.leaf!.groups ?? {}).toEqual({})
  await page.keyboard.press('Control+z')
  const beforeParentExtraction = await activeDoc(page)
  await select([first.id, firstA.id, 'beside'])
  await extract.click()
  await expect(page.getByTestId('context-menu')).toBeHidden()
  await expect.poll(async () => Object.keys((await activeDoc(page)).graphs).length).toBe(Object.keys(before.graphs).length + 1)
  const extracted = await activeDoc(page)
  expect(extracted.graphs.leaf).toEqual(beforeParentExtraction.graphs.leaf)
  expect(extracted.graphs.root!.nodes.first).toBeUndefined()
  expect(extracted.graphs.root!.nodes.beside).toBeUndefined()
  expect(extracted.graphs.root!.nodes.second).toEqual(before.graphs.root!.nodes.second)
  await page.keyboard.press('Control+z')
  const undone = await activeDoc(page)
  expect(Object.keys(undone.graphs).sort()).toEqual(Object.keys(before.graphs).sort())
  for (const [id, graph] of Object.entries(before.graphs)) {
    const { actorCursors: _cursors, ...restored } = undone.graphs[id]!
    expect(restored).toEqual(graph)
  }
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.8 }))
  await page.screenshot({ path: test.info().outputPath('inner-surface-before-extraction.png'), animations: 'disabled' })
  await select([firstA.id, firstB.id])
  await expect(extract).toBeVisible()
  await extract.click()
  await expect.poll(async () => Object.keys((await activeDoc(page)).graphs).length).toBe(Object.keys(before.graphs).length + 1)
  const innerExtracted = await activeDoc(page)
  expect(innerExtracted.graphs.root).toEqual(undone.graphs.root)
  expect(innerExtracted.graphs.body).toEqual(undone.graphs.body)
  expect(innerExtracted.graphs.leaf!.nodes.a).toBeUndefined()
  expect(innerExtracted.graphs.leaf!.nodes.b).toBeUndefined()
  const [replacementId, replacement] = Object.entries(innerExtracted.graphs.leaf!.nodes)[0]!
  const definition = innerExtracted.graphs[replacement.type.slice(1)]!
  expect(Object.values(definition.nodes).map(node => ({ type: node.type, values: node.values }))).toEqual([
    { type: '#atom', values: {} }, { type: '#atom', values: {} },
  ])
  const placement = innerExtracted.view.graphs.leaf!.nodes[replacementId]!.position!
  expect(placement).toEqual({ x: 180 + firstB.width / 2, y: 110 + firstB.height / 2 })
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
  const appearances = await page.evaluate((id) => window.__dinksterTest!.renderer!.getScene().nodes
    .filter(node => node.source?.nodeId === id).map(node => node.source!.instancePath[0]), replacementId)
  expect(appearances.sort()).toEqual(['first', 'second'])
  await page.screenshot({ path: test.info().outputPath('inner-surface-extraction.png'), animations: 'disabled' })
  const selectedReplacement = await page.evaluate((id) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find(node => node.source?.nodeId === id)!
    return { id: node.id, width: node.layout.width, height: node.layout.height }
  }, replacementId)
  const replacementHeader = await headerPoint(page, selectedReplacement.id)
  await page.mouse.click(replacementHeader.x, replacementHeader.y, { button: 'right' })
  await expect(page.locator('[data-item-id="core.subgraph.flatten"]')).toHaveAttribute('aria-disabled', 'false')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+F')
  await expect.poll(async () => (await activeDoc(page)).graphs.leaf!.nodes[replacementId]).toBeUndefined()
  const flattened = await activeDoc(page)
  expect(flattened.graphs.root).toEqual(innerExtracted.graphs.root)
  expect(flattened.graphs.body).toEqual(innerExtracted.graphs.body)
  const splicedIds = Object.keys(flattened.graphs.leaf!.nodes)
  expect(splicedIds).toHaveLength(2)
  const splicedPositions = splicedIds.map(id => flattened.view.graphs.leaf!.nodes[id]!.position!).sort((a, b) => a.x - b.x)
  expect(splicedPositions[1]!.x - splicedPositions[0]!.x).toBe(300)
  expect(splicedPositions[1]!.y - splicedPositions[0]!.y).toBe(100)
  expect({ x: (splicedPositions[0]!.x + splicedPositions[1]!.x + firstB.width) / 2,
    y: (splicedPositions[0]!.y + splicedPositions[1]!.y + firstB.height) / 2 }).toEqual({
    x: placement.x + selectedReplacement.width / 2, y: placement.y + selectedReplacement.height / 2,
  })
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '2')
  expect(await page.evaluate((ids) => window.__dinksterTest!.renderer!.getScene().nodes
    .filter(node => node.source !== undefined && ids.includes(node.source.nodeId)).length, splicedIds)).toBe(4)
  await page.screenshot({ path: test.info().outputPath('inner-surface-flattened.png'), animations: 'disabled' })
  await page.keyboard.press('Control+z')
  const flattenUndone = await activeDoc(page)
  const { actorCursors: _flattenCursors, ...restoredLeaf } = flattenUndone.graphs.leaf!
  const { actorCursors: _extractCursors, ...extractedLeaf } = innerExtracted.graphs.leaf!
  expect(restoredLeaf).toEqual(extractedLeaf)
  await page.keyboard.press('Control+z')
  const innerUndone = await activeDoc(page)
  for (const [id, graph] of Object.entries(before.graphs)) {
    const { actorCursors: _cursors, ...restored } = innerUndone.graphs[id]!
    expect(restored).toEqual(graph)
  }
  await select(['first'])
  await page.keyboard.press('Escape')
  const originalNested = nodes.find(node => node.nodeId === 'nested' && node.path[0] === 'first')!
  const outerBefore = { x: originalNested.x, y: originalNested.y }
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find(node => node.source?.nodeId === 'nested' && node.source.instancePath[0] === 'first')!
    return { x: node.x, y: node.y }
  })).toEqual(outerBefore)
  await page.screenshot({ path: test.info().outputPath('outer-frame-before-flatten.png'), animations: 'disabled' })
  await select(['first'])
  await page.locator('[data-item-id="core.subgraph.flatten"]').click()
  await expect.poll(async () => (await activeDoc(page)).graphs.root!.nodes.first).toBeUndefined()
  const outerFlattened = await activeDoc(page)
  expect(outerFlattened.graphs.body).toEqual(innerUndone.graphs.body)
  expect(outerFlattened.graphs.leaf).toEqual(innerUndone.graphs.leaf)
  expect(outerFlattened.graphs.root!.nodes.second).toEqual(before.graphs.root!.nodes.second)
  const outerSpliced = Object.entries(outerFlattened.graphs.root!.nodes).find(([id]) => id !== 'second' && id !== 'beside')!
  expect(outerSpliced[1].type).toBe('#leaf')
  expect(outerFlattened.view.graphs.root!.nodes[outerSpliced[0]]!.frame!.open).toBe(true)
  expect(await page.evaluate((id) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find(node => node.id === id)!
    return { x: node.x, y: node.y }
  }, outerSpliced[0])).toEqual(outerBefore)
  await page.screenshot({ path: test.info().outputPath('outer-frame-flattened.png'), animations: 'disabled' })
  await page.keyboard.press('Control+z')
  const outerUndone = await activeDoc(page)
  for (const [id, graph] of Object.entries(before.graphs)) {
    const { actorCursors: _cursors, ...restored } = outerUndone.graphs[id]!
    expect(restored).toEqual(graph)
  }
  await select([firstA.id, firstB.id])
  await group.click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups.length)).toBe(2)
  const bodyMarksBefore = await page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return { groups: scene.groups.map(({ x, y, width, height }) => ({ x, y, width, height })),
      reroutes: scene.reroutes.map(({ x, y }) => ({ x, y })) }
  })
  const nestedBefore = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter(node => node.source?.instancePath[0] === 'first' && ['a', 'b'].includes(node.source.nodeId))
    .map(node => ({ x: node.x, y: node.y })).sort((a, b) => a.x - b.x))
  const nestedId = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find(node => node.source?.nodeId === 'nested' && node.source.instancePath[0] === 'first')!.id)
  await select([nestedId])
  await page.keyboard.press('Escape')
  await page.getByTestId('graph-canvas').click({ position: { x: 1500, y: 700 } })
  await page.screenshot({ path: test.info().outputPath('nested-frame-before-flatten.png'), animations: 'disabled' })
  await select([nestedId])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+F')
  await expect.poll(async () => (await activeDoc(page)).graphs.body!.nodes.nested).toBeUndefined()
  const nestedFlattened = await activeDoc(page)
  expect(nestedFlattened.graphs.root).toEqual(outerUndone.graphs.root)
  // Both frames share one body. Flattening its only leaf collects that definition.
  expect(nestedFlattened.graphs.leaf).toBeUndefined()
  expect(nestedFlattened.view.graphs.leaf).toBeUndefined()
  expect(nestedFlattened.graphs.atom).toEqual(outerUndone.graphs.atom)
  const nestedSpliced = Object.keys(nestedFlattened.graphs.body!.nodes)
  expect(nestedSpliced).toHaveLength(2)
  expect(await page.evaluate((ids) => window.__dinksterTest!.renderer!.getScene().nodes
    .filter(node => node.source?.instancePath[0] === 'first' && ids.includes(node.source.nodeId))
    .map(node => ({ x: node.x, y: node.y })).sort((a, b) => a.x - b.x), nestedSpliced)).toEqual(nestedBefore)
  expect(await page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return { groups: scene.groups.map(({ x, y, width, height }) => ({ x, y, width, height })),
      reroutes: scene.reroutes.map(({ x, y }) => ({ x, y })) }
  })).toEqual(bodyMarksBefore)
  await page.getByTestId('graph-canvas').click({ position: { x: 1500, y: 700 } })
  await page.screenshot({ path: test.info().outputPath('nested-frame-flattened.png'), animations: 'disabled' })
  await page.keyboard.press('Control+z')
  const nestedUndone = await activeDoc(page)
  for (const [id, graph] of Object.entries(before.graphs)) {
    const { actorCursors: _cursors, ...restored } = nestedUndone.graphs[id]!
    expect(restored).toEqual(graph)
  }
})

test('edits a nested frame group through its menu without changing the parent group', async ({ page }) => {
  const diagnostics = await page.evaluate(() => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'inline-group-menu', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, boundary: { body: [] },
        nodes: { nested: { id: 'nested', type: '#leaf', values: {} } } },
      leaf: { id: 'leaf', name: 'Leaf', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {}, boundary: { body: [] } },
    }, view: { graphs: {
      root: { nodes: { first: { position: { x: 100, y: 150 }, frame: { open: true } },
        second: { position: { x: 800, y: 150 }, frame: { open: true } } },
        groups: { work: { id: 'work', title: 'Parent', bounds: { x: 50, y: 700, width: 300, height: 100 } } } },
      body: { nodes: { nested: { position: { x: 30, y: 40 }, frame: { open: true } } } },
      leaf: { nodes: {}, groups: { work: { id: 'work', title: 'Work', bounds: { x: 20, y: 20, width: 300, height: 200 } } } },
    } },
  }, 'Nested group menus'))
  expect(diagnostics).toEqual([])
  await waitForWorkspaceReady(page)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  const openGroupMenu = async () => {
    const point = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const group = renderer.getScene().groups.find(group => group.title === 'Work' || group.title === 'Loaders')!
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + viewport.x + (group.x + 40) * viewport.scale,
        y: rect.top + viewport.y + (group.y + 12) * viewport.scale }
    })
    await page.mouse.click(point.x, point.y, { button: 'right' })
  }
  const documentState = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  const before = await documentState()
  await openGroupMenu()
  await page.locator('[data-item-id="core.group.rename"]').click()
  await expect(page.getByTestId('context-menu')).toBeHidden()
  await expect(page.getByTestId('group-prompt-input')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('nested-group-rename.png'), animations: 'disabled' })
  await page.getByTestId('group-prompt-input').fill('Loaders')
  await page.getByTestId('group-prompt-input').press('Enter')
  await expect.poll(async () => (await documentState()).view.graphs.leaf!.groups!.work!.title).toBe('Loaders')
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups.filter(group => group.title === 'Loaders').length)).toBe(2)
  await openGroupMenu()
  await page.locator('[data-item-id="core.group.color"]').hover()
  await page.locator('[data-item-id="core.group.color.blue"]').click()
  await expect(page.getByTestId('context-menu')).toBeHidden()
  expect((await documentState()).view.graphs.leaf!.groups!.work!.color).toBe('#355c7d')
  await openGroupMenu()
  await page.locator('[data-item-id="core.group.delete"]').click()
  await expect(page.getByTestId('context-menu')).toBeHidden()
  const deleted = await documentState()
  expect(deleted.view.graphs.leaf!.groups!.work).toBeUndefined()
  expect(deleted.view.graphs.root!.groups).toEqual(before.view.graphs.root!.groups)
  expect(deleted.graphs).toEqual(before.graphs)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await documentState()).view.graphs.leaf!.groups!.work).toMatchObject({ title: 'Loaders', color: '#355c7d' })
})

test('color preset and delete via the group menu; undo restores the colored group', async ({ page }) => {
  const id = await groupAroundN0(page)
  const header = await groupPoint(page, id, 'header')

  await page.mouse.click(...xy(header), { button: 'right' })
  await menuItem(page, 'core.group.color').hover()
  await menuItem(page, 'core.group.color.blue').click()
  expect((await groupsInDoc(page))[id]!.color).toBe('#355c7d')

  await page.mouse.click(...xy(header), { button: 'right' })
  await menuItem(page, 'core.group.color').hover()
  await expect(menuItem(page, 'core.group.color.blue')).toHaveAttribute('data-checked', '')
  await menuItem(page, 'core.group.delete').click()
  expect(Object.keys(await groupsInDoc(page))).toHaveLength(0)

  await page.keyboard.press('Control+z')
  const restored = (await groupsInDoc(page))[id]
  expect(restored).toBeDefined()
  expect(restored!.color).toBe('#355c7d')
})

test('groups are graph-definition scoped: invisible inside a subgraph drill-in', async ({ page }) => {
  await page.getByTestId('tab-bar').locator('.tab', { hasText: 'Subgraph' }).click()
  await identityViewport(page)

  // Create a group in the ROOT graph, then drill into the subgraph instance.
  await page.mouse.click(700, 750, { button: 'right' })
  await menuItem(page, 'core.canvas.addGroup').click()
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return { graphId: scene.graphId, groups: scene.groups.length }
  })).toEqual({ graphId: 'g0', groups: 1 })

  const mark = await subgraphMarkPoint(page, 'n0')
  await page.mouse.dblclick(mark.x, mark.y)
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return { graphId: scene.graphId, groups: scene.groups.length }
  })).toEqual({ graphId: 'g1', groups: 0 })

  await page.getByTestId('graph-breadcrumb').locator('.crumb').first().click()
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return { graphId: scene.graphId, groups: scene.groups.length }
  })).toEqual({ graphId: 'g0', groups: 1 })
})
