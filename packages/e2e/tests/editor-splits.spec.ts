/**
 * Center-region editor splits (#165): multiple editor groups visible side by
 * side, driven by the pure split tree in editor-layout.ts. Client-only: the
 * spec changes persisted layout state but never submits work to the backend.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, appViewTest as test } from './fixtures.js'
import { evidencePath } from './evidence-output.js'

const capture = async (page: Page, name: string): Promise<void> => {
  if (process.env['DINKSTER_CAPTURE_ISSUE_165'] !== '1') return
  await page.screenshot({
    path: evidencePath('issue-165', `${name}.png`),
    animations: 'disabled',
  })
}

const groups = (page: Page): Locator => page.getByTestId('editor-group')

const groupById = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="editor-group"][data-group-id="${id}"]`)

const tabIn = (group: Locator, title: string): Locator =>
  group.locator('.tab', {
    has: group.page().locator('.tab-select', { hasText: title }),
  })

const stripTitles = (group: Locator): Promise<string[]> =>
  group.locator('.tab-select').allTextContents()

const laidOutBox = async (
  page: Page,
  selector: string,
): Promise<NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>> => {
  await expect(page.locator(selector)).toBeVisible()
  // Query and measure together so metadata publication cannot detach a captured array.
  const box = await page.evaluate((selector) => {
    const elements = document.querySelectorAll(selector)
    if (elements.length !== 1) return null
    const element = elements[0]!
    if (element.getClientRects().length === 0) return null
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  }, selector)
  expect(box).not.toBeNull()
  return box!
}

const center = async (
  page: Page,
  selector: string,
): Promise<{ x: number; y: number }> => {
  const box = await laidOutBox(page, selector)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

const activeTitle = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const id = app.activeTabId.get()
    return app.tabs.get().find((entry) => entry.id === id)?.title
  })

const contextMenuAction = async (
  group: Locator,
  title: string,
  itemId: string,
): Promise<void> => {
  const page = group.page()
  await tabIn(group, title).click({ button: 'right' })
  const menu = page.getByTestId('context-menu')
  await expect(menu).toBeVisible()
  await menu.locator(`[data-item-id="${itemId}"]`).click()
  await expect(menu).toHaveCount(0)
}

/** Drag a tab from its strip to a client point, asserting the drop preview. */
const dragTabTo = async (
  page: Page,
  tab: Locator,
  to: { x: number; y: number },
): Promise<void> => {
  const id = await tab.locator('.tab-select').getAttribute('id')
  expect(id).not.toBeNull()
  const from = await center(page, `[id=${JSON.stringify(id)}]`)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 4, from.y)
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await expect(page.getByTestId('split-drop-preview')).toBeVisible()
  await page.mouse.up()
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('tab-bar').locator('.tab')).toHaveCount(2)
  await expect(groups(page)).toHaveCount(1)
})

test('split right renders two groups side by side; unsplit merges them back', async ({
  page,
}) => {
  await contextMenuAction(groups(page), 'Subgraph', 'workflow.splitRight')

  await expect(groups(page)).toHaveCount(2)
  const first = groupById(page, 'group-1')
  const second = groupById(page, 'group-2')
  expect(await stripTitles(first)).toEqual(['Basic'])
  expect(await stripTitles(second)).toEqual(['Subgraph'])
  await expect(second).toHaveAttribute('data-focused', 'true')
  await expect(first).toHaveAttribute('data-focused', 'false')

  // Both panes render their editors simultaneously, side by side.
  await expect(first.locator('[role="tabpanel"]')).toBeVisible()
  await expect(second.locator('[role="tabpanel"]')).toBeVisible()
  const firstBox = (await first.boundingBox())!
  const secondBox = (await second.boundingBox())!
  expect(firstBox.x + firstBox.width).toBeLessThanOrEqual(secondBox.x)
  expect(Math.abs(firstBox.y - secondBox.y)).toBeLessThanOrEqual(1)

  const divider = page.getByTestId('editor-split-divider')
  await expect(divider).toHaveAttribute('role', 'separator')
  await expect(divider).toHaveAttribute('aria-orientation', 'vertical')
  await expect(divider).toHaveAttribute('aria-valuenow', '50')
  await capture(page, 'side-by-side-canvases')

  await contextMenuAction(second, 'Subgraph', 'workflow.unsplit')
  await expect(groups(page)).toHaveCount(1)
  expect(await stripTitles(groups(page))).toEqual(['Basic', 'Subgraph'])
  await expect(divider).toHaveCount(0)
})

test('divider drag and keyboard arrows change the split ratio', async ({
  page,
}) => {
  await contextMenuAction(groups(page), 'Subgraph', 'workflow.splitRight')
  const divider = page.getByTestId('editor-split-divider')
  const start = await center(page, '[data-testid="editor-split-divider"]')
  const widthBefore = (await groupById(page, 'group-1').boundingBox())!.width

  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x - 200, start.y, { steps: 4 })
  // The preview restyles panes mid-gesture, before release commits.
  const mid = Number(await divider.getAttribute('aria-valuenow'))
  expect(mid).toBeLessThan(50)
  await capture(page, 'ratio-drag')
  await page.mouse.up()

  const committed = Number(await divider.getAttribute('aria-valuenow'))
  expect(committed).toBe(mid)
  const widthAfter = (await groupById(page, 'group-1').boundingBox())!.width
  expect(widthAfter).toBeLessThan(widthBefore - 100)

  await divider.focus()
  await page.keyboard.press('ArrowRight')
  await expect(divider).toHaveAttribute('aria-valuenow', String(committed + 2))
  await page.keyboard.press('ArrowLeft')
  await expect(divider).toHaveAttribute('aria-valuenow', String(committed))
})

test('dragging a tab moves it into a pane center or splits at a pane edge', async ({
  page,
}) => {
  await contextMenuAction(groups(page), 'Subgraph', 'workflow.splitRight')
  const second = groupById(page, 'group-2')
  await capture(page, 'both-minimaps')
  await second.getByTestId('minimap-toggle').click()
  await page.getByTestId('new-tab').click()
  await page
    .getByRole('menuitem', { name: 'Blank workflow', exact: true })
    .click()
  await expect.poll(() => stripTitles(second)).toEqual(['Subgraph', 'Untitled'])
  await expect(second.getByTestId('minimap-toggle')).toHaveAttribute('aria-pressed', 'false')

  // Center drop moves the tab into the other group and focuses it.
  const first = groupById(page, 'group-1')
  await dragTabTo(
    page,
    tabIn(second, 'Untitled'),
    await center(page, '[data-group-id="group-1"] [role="tabpanel"]'),
  )
  await expect.poll(() => stripTitles(first)).toEqual(['Basic', 'Untitled'])
  expect(await stripTitles(second)).toEqual(['Subgraph'])
  await expect(first.getByTestId('minimap-toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(second.getByTestId('minimap-toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(first.getByTestId('minimap')).toBeVisible()
  await expect(second.getByTestId('minimap')).toBeHidden()
  await capture(page, 'moved-to-visible-minimap')
  await expect(first).toHaveAttribute('data-focused', 'true')
  expect(await activeTitle(page)).toBe('Untitled')

  // Edge drop splits the pane, putting the tab in a new group.
  const firstPane = await laidOutBox(
    page,
    '[data-group-id="group-1"] [role="tabpanel"]',
  )
  await dragTabTo(page, tabIn(first, 'Untitled'), {
    x: firstPane.x + firstPane.width - 20,
    y: firstPane.y + firstPane.height / 2,
  })
  await expect(groups(page)).toHaveCount(3)
  const created = groupById(page, 'group-3')
  expect(await stripTitles(created)).toEqual(['Untitled'])
  await expect(created).toHaveAttribute('data-focused', 'true')
  expect(await stripTitles(first)).toEqual(['Basic'])
})

for (const scenario of [
  { name: 'wide top', width: 1800, height: 1000, nested: false, nx: 0.3, ny: 0.28, zone: 'top' },
  { name: 'tall bottom', width: 1000, height: 1500, nested: false, nx: 0.7, ny: 0.8, zone: 'bottom' },
  { name: 'nested top', width: 1800, height: 1100, nested: true, nx: 0.3, ny: 0.28, zone: 'top' },
] as const) {
  test(`a ${scenario.name} corner previews and drops into the nearest normalized half`, async ({ page }) => {
    await page.setViewportSize({ width: scenario.width, height: scenario.height })
    let target = groups(page)
    let title = 'Subgraph'
    if (scenario.nested) {
      await contextMenuAction(target, title, 'workflow.splitRight')
      target = groupById(page, 'group-2')
      await target.getByTestId('new-tab').click()
      await page.getByRole('menuitem', { name: 'Blank workflow', exact: true }).click()
      title = 'Untitled'
    }
    const pane = (await target.boundingBox())!
    const from = (await tabIn(target, title).locator('.tab-select').boundingBox())!
    const point = { x: pane.x + pane.width * scenario.nx, y: pane.y + pane.height * scenario.ny }
    // These vertical targets extend past the old fixed 160px cap.
    expect(Math.min(point.y - pane.y, pane.y + pane.height - point.y)).toBeGreaterThan(160)
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2)
    await page.mouse.move(point.x, point.y, { steps: 5 })
    const preview = page.getByTestId('split-drop-preview')
    await expect(preview).toBeVisible()
    const highlight = (await preview.boundingBox())!
    expect(highlight.x).toBeCloseTo(pane.x, 0)
    expect(highlight.width).toBeCloseTo(pane.width, 0)
    expect(highlight.height).toBeCloseTo(pane.height / 2, 0)
    expect(highlight.y).toBeCloseTo(pane.y + (scenario.zone === 'bottom' ? pane.height / 2 : 0), 0)
    if (process.env['DINKSTER_CAPTURE_ISSUE_2934'] === '1') {
      await page.screenshot({ path: evidencePath('issue-2934', `${scenario.name}-preview.png`), animations: 'disabled' })
    }
    await page.mouse.up()
    await expect(preview).toHaveCount(0)
    await expect(groups(page)).toHaveCount(scenario.nested ? 3 : 2)
    const created = groupById(page, scenario.nested ? 'group-3' : 'group-2')
    const remaining = groupById(page, scenario.nested ? 'group-2' : 'group-1')
    expect(await stripTitles(created)).toEqual([title])
    const dropped = (await created.boundingBox())!
    const sibling = (await remaining.boundingBox())!
    expect(dropped.x).toBeCloseTo(pane.x, 0)
    expect(dropped.width).toBeCloseTo(pane.width, 0)
    if (scenario.zone === 'top') expect(dropped.y + dropped.height).toBeLessThanOrEqual(sibling.y)
    else expect(sibling.y + sibling.height).toBeLessThanOrEqual(dropped.y)
    await expect(created).toHaveAttribute('data-focused', 'true')
    if (process.env['DINKSTER_CAPTURE_ISSUE_2934'] === '1') {
      await page.screenshot({ path: evidencePath('issue-2934', `${scenario.name}-drop.png`), animations: 'disabled' })
    }
  })
}

test('the split survives reload and repairs itself when a tab closes', async ({
  page,
  context,
}) => {
  await contextMenuAction(groups(page), 'Subgraph', 'workflow.splitRight')
  await groupById(page, 'group-2').getByTestId('minimap-toggle').click()
  const peer = await context.newPage()
  await peer.goto(page.url())
  await expect(groups(peer)).toHaveCount(1)
  await expect(peer.getByTestId('minimap')).toBeVisible()
  await peer.close()
  const divider = page.getByTestId('editor-split-divider')
  const start = await center(page, '[data-testid="editor-split-divider"]')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x - 150, start.y, { steps: 4 })
  await page.mouse.up()
  const ratio = await divider.getAttribute('aria-valuenow')

  await page.reload()
  await expect(groups(page)).toHaveCount(2)
  await expect(groupById(page, 'group-2').getByTestId('minimap')).toBeHidden()
  await expect(groupById(page, 'group-1').getByTestId('minimap')).toBeVisible()
  expect(await stripTitles(groupById(page, 'group-1'))).toEqual(['Basic'])
  expect(await stripTitles(groupById(page, 'group-2'))).toEqual(['Subgraph'])
  await expect(groupById(page, 'group-2')).toHaveAttribute(
    'data-focused',
    'true',
  )
  await expect(page.getByTestId('editor-split-divider')).toHaveAttribute(
    'aria-valuenow',
    ratio ?? '',
  )

  // Closing the second group's only tab needs no split-aware code: the
  // read-boundary repair prunes the emptied group and collapses the split.
  await tabIn(groupById(page, 'group-2'), 'Subgraph').click({
    button: 'middle',
  })
  await page
    .getByRole('dialog', { name: 'Close "Subgraph"?' })
    .getByRole('button', { name: 'Close and discard' })
    .click()
  await expect(groups(page)).toHaveCount(1)
  expect(await stripTitles(groups(page))).toEqual(['Basic'])
  await expect(page.getByTestId('editor-split-divider')).toHaveCount(0)
})

test('a cross-group tab opens a stable full-width slot and commits that position', async ({
  page,
}) => {
  await contextMenuAction(groups(page), 'Subgraph', 'workflow.splitRight')
  const first = groupById(page, 'group-1')
  const second = groupById(page, 'group-2')
  await second.getByTestId('new-tab').click()
  await page
    .getByRole('menuitem', { name: 'Blank workflow', exact: true })
    .click()
  const source = tabIn(second, 'Untitled')
  await expect(source).toBeVisible()
  await expect(tabIn(first, 'Basic')).toBeVisible()
  // Session publication can replace tab elements between handle lookup and measurement.
  const geometry = await page.evaluate(() => {
    const box = (groupId: string, title: string) => {
      const elements = Array.from(
        document.querySelectorAll(
          `[data-testid="editor-group"][data-group-id="${groupId}"] .tab`,
        ),
      ).filter((tab) =>
        tab.querySelector('.tab-select')?.textContent?.includes(title),
      )
      if (elements.length !== 1) return null
      const element = elements[0]!
      if (!element?.isConnected || element.getClientRects().length === 0)
        return null
      const { x, y, width, height } = element.getBoundingClientRect()
      return width > 0 && height > 0 ? { x, y, width, height } : null
    }
    const sourceBox = box('group-2', 'Untitled')
    const destination = box('group-1', 'Basic')
    return sourceBox && destination ? { sourceBox, destination } : null
  })
  expect(geometry).not.toBeNull()
  const { sourceBox, destination } = geometry!
  const point = {
    x: destination.x + destination.width * 0.75,
    y: destination.y + destination.height / 2,
  }
  const from = await center(
    page,
    `[id=${JSON.stringify(await source.locator('.tab-select').getAttribute('id'))}]`,
  )
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 8, from.y)
  await page.mouse.move(point.x, point.y, { steps: 4 })
  const slot = first.locator('.tab-drop-slot')
  await expect(slot).toBeVisible()
  expect((await slot.boundingBox())!.width).toBeCloseTo(sourceBox.width, 1)
  for (let step = 0; step < 3; step++) {
    await page.mouse.move(point.x, point.y)
    expect((await slot.boundingBox())!.x).toBeGreaterThan(destination.x)
  }
  expect(await stripTitles(first)).toEqual(['Basic'])
  await page.mouse.up()
  await expect(slot).toHaveCount(0)
  expect(await stripTitles(first)).toEqual(['Basic', 'Untitled'])
  expect(await stripTitles(second)).toEqual(['Subgraph'])
})

test('per-group activation moves focus and F6 cycles between groups', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await contextMenuAction(groups(page), 'Subgraph', 'workflow.splitRight')
  const first = groupById(page, 'group-1')
  const second = groupById(page, 'group-2')
  await expect(second).toHaveAttribute('data-focused', 'true')
  expect(await activeTitle(page)).toBe('Subgraph')
  await page.mouse.move(0, 0)
  await expect(first.locator('.canvas-view-controls')).toHaveCSS(
    'opacity',
    '0.5',
  )
  await expect(second.locator('.canvas-view-controls')).toHaveCSS(
    'opacity',
    '1',
  )
  await expect(first.locator('.workflow-queue-control')).toBeHidden()
  await expect(second.locator('.workflow-queue-control')).toBeVisible()
  await expect(first.getByTestId('minimap')).toHaveCSS('opacity', '0.5')
  await expect(first.locator('.canvas-corner-bar')).toHaveCSS('opacity', '0.5')
  await first.getByTestId('canvas-zoom-level').hover()
  await expect(first.locator('.canvas-corner-bar')).toHaveCSS('opacity', '1')
  await expect(first.getByTestId('minimap')).toHaveCSS('opacity', '0.5')
  await expect(first).toHaveAttribute('data-focused', 'false')

  const lens = first.getByTestId('lens-switcher')
  await lens.hover()
  await expect(first.locator('.canvas-view-controls')).toHaveCSS('opacity', '1')
  await expect(first).toHaveAttribute('data-focused', 'false')
  await lens.click()
  await expect(first).toHaveAttribute('data-focused', 'true')
  await expect(first.locator('.lens-menu')).toBeVisible()
  await expect(first.locator('.workflow-queue-control')).toBeVisible()
  await expect(second.locator('.workflow-queue-control')).toBeHidden()
  await page.keyboard.press('Escape')
  await second.getByTestId('minimap').click({ position: { x: 24, y: 24 } })
  await expect(second).toHaveAttribute('data-focused', 'true')
  await expect(second.getByTestId('minimap')).toHaveCSS('opacity', '1')

  // Activating a tab in the other group moves focus and the global active tab.
  await tabIn(first, 'Basic').locator('.tab-select').click()
  await expect(first).toHaveAttribute('data-focused', 'true')
  await expect(second).toHaveAttribute('data-focused', 'false')
  expect(await activeTitle(page)).toBe('Basic')

  await page.keyboard.press('F6')
  await expect(second).toHaveAttribute('data-focused', 'true')
  expect(await activeTitle(page)).toBe('Subgraph')
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(
    'editor-panel-group-2',
  )

  await page.keyboard.press('Shift+F6')
  await expect(first).toHaveAttribute('data-focused', 'true')
  expect(await activeTitle(page)).toBe('Basic')
})

test('a narrow App View pane renders mobile while its wide sibling stays desktop', async ({
  page,
}) => {
  // Wide enough that a 50/50 split leaves both panes above the App View
  // mobile breakpoint even with the sidebar and right rail visible.
  await page.setViewportSize({ width: 1800, height: 800 })
  await contextMenuAction(groups(page), 'Subgraph', 'workflow.splitRight')
  const first = groupById(page, 'group-1')
  const second = groupById(page, 'group-2')

  for (const group of [second, first]) {
    await group.getByTestId('views-switcher').click()
    await page.getByRole('menuitemradio', { name: 'App', exact: true }).click()
  }
  await expect(first.locator('[data-app-breakpoint]')).toHaveAttribute(
    'data-app-breakpoint',
    'desktop',
  )
  await expect(second.locator('[data-app-breakpoint]')).toHaveAttribute(
    'data-app-breakpoint',
    'desktop',
  )

  // Narrow the first pane below the App View mobile breakpoint (640px).
  const start = await center(page, '[data-testid="editor-split-divider"]')
  const region = (await page.getByTestId('editor-split-region').boundingBox())!
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(region.x + 420, start.y, { steps: 4 })
  await page.mouse.up()

  expect((await first.boundingBox())!.width).toBeLessThan(640)
  expect((await second.boundingBox())!.width).toBeGreaterThanOrEqual(640)
  await expect(first.locator('[data-app-breakpoint]')).toHaveAttribute(
    'data-app-breakpoint',
    'mobile',
  )
  await expect(second.locator('[data-app-breakpoint]')).toHaveAttribute(
    'data-app-breakpoint',
    'desktop',
  )
  await capture(page, 'app-view-mobile-next-to-desktop')
})
