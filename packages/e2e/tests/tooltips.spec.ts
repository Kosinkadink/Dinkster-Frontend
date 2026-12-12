import { expect, focusByTab, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test.beforeEach(async ({ page }) => { await page.goto('/') })

test('workflow tab help previews that document without activating it and preserves title rules', async ({ page }, info) => {
  await page.route('/api/**', (route) => {
    if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/library') return route.fallback()
    return route.fulfill({ status: 503, json: {} })
  })
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'tab-preview', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.reload()
  await waitForWorkspaceReady(page)
  const ids = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'PreviewNode', displayName: 'Preview node', category: 'test', source: 'v3', isOutputNode: false, body: [] }])
    const open = async (title: string, count: number) => {
      await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: title, root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: count, links: {}, nets: {}, reroutes: {},
          nodes: Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, { id: `n${i}`, type: 'PreviewNode', values: {} }])) } },
        view: { graphs: { g0: { nodes: Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, { position: { x: i * 350, y: i % 2 * 200 } }])) } } },
      }, title)
      return app.activeTab()!.id
    }
    const whole = await open('Portrait', 3)
    const cut = await open('A workflow with a title much longer than the tab can show', 5)
    const empty = await open('Empty', 0)
    app.activeTabId.set(whole)
    return { whole, cut, empty }
  })
  const tab = (id: string) => page.locator(`[data-tab-id="${id}"]`).getByRole('tab')
  const tooltip = page.getByTestId('app-tooltip')
  const picture = tooltip.locator('img')
  await tab(ids.whole).hover()
  await expect(picture).toBeVisible()
  await expect(picture).toHaveJSProperty('clientWidth', 200)
  await expect(picture).toHaveJSProperty('clientHeight', 120)
  await expect(tooltip).toHaveText('')
  const wholePicture = await picture.getAttribute('src')
  await page.screenshot({ path: info.outputPath('tab-current-whole.png') })
  await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-12-01T12:00:01Z'))
  await tab(ids.cut).hover()
  expect(await picture.getAttribute('src')).not.toBe(wholePicture)
  await page.mouse.move(600, 500)
  expect(await picture.count()).toBe(0)
  await page.clock.runFor(299)
  await tab(ids.empty).hover()
  expect(await picture.count()).toBe(1)
  await page.mouse.move(600, 500)
  await page.clock.runFor(300)
  await tab(ids.whole).hover()
  expect(await picture.count()).toBe(0)
  await page.clock.runFor(500)
  await expect(picture).toBeVisible()
  await page.clock.resume()
  await page.mouse.move(600, 500)
  await expect(tooltip).toBeHidden()
  await tab(ids.cut).hover()
  await expect(tooltip).toContainText('A workflow with a title much longer than the tab can show')
  await expect(picture).toBeVisible()
  expect(await picture.getAttribute('src')).not.toBe(wholePicture)
  await expect(tab(ids.whole)).toHaveAttribute('aria-selected', 'true')
  const caption = tooltip.locator('.app-tooltip-line').first()
  expect((await caption.boundingBox())!.width).toBe((await picture.boundingBox())!.width)
  expect((await tooltip.boundingBox())!.width).toBe(220)
  await page.screenshot({ path: info.outputPath('tab-cut.png') })
  await page.mouse.move(600, 500)
  await page.evaluate((id) => window.__dinksterTest!.app.renameTab(id,
    'A workflow with a title much longer than the tab can show, describing the portrait lighting, camera, background, clothing, image dimensions, sampler and final output settings'), ids.cut)
  await tab(ids.cut).hover()
  await expect(picture).toBeVisible()
  const lineHeight = await caption.evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight))
  expect((await caption.boundingBox())!.height).toBeCloseTo(lineHeight * 3, 0)
  expect(await caption.evaluate((el) => el.scrollHeight)).toBeGreaterThan(lineHeight * 3)
  await page.screenshot({ path: info.outputPath('tab-cut-three-lines.png') })
  await page.mouse.move(600, 500)
  await page.evaluate((id) => window.__dinksterTest!.app.renameTab(id, 'A workflow with a title much longer than the tab can show'), ids.cut)
  await focusByTab(page, tab(ids.whole))
  await expect(picture).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()
  await tab(ids.empty).click()
  await tab(ids.whole).hover()
  await expect(picture).toBeVisible()
  await expect(tooltip).toHaveText('')
  await expect(tab(ids.empty)).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: info.outputPath('tab-inactive-whole.png') })
  await tab(ids.empty).hover()
  await expect(picture).toBeVisible()
  await expect(tooltip).toHaveText('')
  expect(await picture.getAttribute('src')).not.toBe(wholePicture)
  await page.screenshot({ path: info.outputPath('tab-empty.png') })
  await page.setViewportSize({ width: 780, height: 800 })
  await page.mouse.move(600, 500)
  await tab(ids.cut).hover()
  await expect(picture).toBeVisible()
  const bounds = (await tooltip.boundingBox())!
  expect(bounds.x).toBeGreaterThanOrEqual(8)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(772)
  expect(await tooltip.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
  await page.screenshot({ path: info.outputPath('tab-right-edge.png') })
  await page.getByTestId('settings-button').click()
  await page.getByRole('button', { name: 'Open as tab', exact: true }).click()
  const settingsTab = page.getByRole('tab', { name: 'Settings', exact: true })
  await settingsTab.hover()
  await expect(tooltip).toBeHidden()
  await expect(settingsTab).not.toHaveAttribute('data-tooltip-picture')
  await page.screenshot({ path: info.outputPath('tab-page-unchanged.png') })
  await page.evaluate(() => {
    const backend = window.__dinksterTest!.app.backends.get()[0]!
    backend.registry.set(undefined)
    backend.keptRegistry.set(undefined)
  })
  await tab(ids.cut).hover()
  await expect(tooltip).toHaveText('A workflow with a title much longer than the tab can show')
  await expect(picture).toHaveCount(0)
})

test('Board tab help previews current content without activating the Board', async ({ page }, info) => {
  await page.route('/api/**', (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.reload()
  await page.waitForFunction(() => window.__dinksterTest?.app !== undefined)
  const ids = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.settings.set('features.board.enabled', true)
    const open = (lineage: string, title: string, count: number) => {
      const items = Array.from({ length: count }, (_, i) => ({
        id: `note${i}`, kind: 'note' as const, text: `Note ${i + 1}`,
        rect: { x: i * 400 - 200, y: i % 2 * 250, width: 260, height: 120 },
      }))
      const entry = app.boards.open({ format: 'dinkster-board', formatVersion: 1, lineage,
        items: Object.fromEntries(items.map((item) => [item.id, item])), order: items.map((item) => item.id),
      }, title, app.backends.get()[0]!.baseUrl)
      app.pages.open(`board:${entry.id}`)
      return `page:board:${entry.id}`
    }
    const whole = open('preview-whole', 'Portrait board', 2)
    const cut = open('preview-cut', 'A Board with a title much longer than the tab can show', 5)
    const empty = open('preview-empty', 'Empty board', 0)
    app.activeTabId.set(whole)
    return { whole, cut, empty }
  })
  const tab = (id: string) => page.locator(`[data-tab-id="${id}"]`).getByRole('tab')
  const tooltip = page.getByTestId('app-tooltip')
  const picture = tooltip.locator('img')
  const before = await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.boards.entries.get().map((entry) => entry.session.doc)))
  await tab(ids.whole).hover()
  await expect(picture).toBeVisible()
  await expect(tooltip).toHaveText('')
  const wholePicture = await picture.getAttribute('src')
  await page.screenshot({ path: info.outputPath('board-tab-current.png') })
  await page.mouse.move(600, 500)
  await expect(tooltip).toBeHidden()
  await tab(ids.cut).hover()
  await expect(tooltip).toContainText('A Board with a title much longer than the tab can show')
  await expect(picture).toBeVisible()
  const cutPicture = await picture.getAttribute('src')
  expect(cutPicture).not.toBe(wholePicture)
  await expect(tab(ids.whole)).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: info.outputPath('board-tab-cut.png') })
  await page.mouse.move(600, 500)
  await focusByTab(page, tab(ids.whole))
  await expect(picture).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()
  expect(await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.boards.entries.get().map((entry) => entry.session.doc)))).toBe(before)
  await tab(ids.empty).click()
  await tab(ids.whole).hover()
  await expect(picture).toBeVisible()
  await expect(tooltip).toHaveText('')
  await expect(tab(ids.empty)).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: info.outputPath('board-tab-inactive.png') })
  await tab(ids.empty).hover()
  await expect(picture).toBeVisible()
  await expect(tooltip).toHaveText('')
  expect(await picture.getAttribute('src')).not.toBe(wholePicture)
  await page.screenshot({ path: info.outputPath('board-tab-empty.png') })
  await page.mouse.move(600, 500)
  await page.evaluate(() => {
    const entry = window.__dinksterTest!.app.boards.entries.get().find((entry) => entry.id === 'preview-cut')!
    const result = entry.session.dispatch({ command: 'board.item.add', params: { items: [
      { id: 'new-note', kind: 'note', text: 'New content', rect: { x: 3200, y: -700, width: 300, height: 200 } },
    ] } })
    if (!result.ok) throw new Error('Could not add Board content')
  })
  await page.setViewportSize({ width: 780, height: 800 })
  await tab(ids.cut).hover()
  await expect(picture).toBeVisible()
  expect(await picture.getAttribute('src')).not.toBe(cutPicture)
  await expect(tab(ids.empty)).toHaveAttribute('aria-selected', 'true')
  const bounds = (await tooltip.boundingBox())!
  expect(bounds.x).toBeGreaterThanOrEqual(8)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(772)
  expect(await tooltip.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
  await page.screenshot({ path: info.outputPath('board-tab-right-edge.png') })
  await page.mouse.move(600, 500)
  await expect(tooltip).toBeHidden()
})

test('canvas hover sentences follow Chinese and English while retaining workflow names', async ({ page }, testInfo) => {
  await page.route('/api/**', (route) => route.fulfill({ status: 503 }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'hover-locale-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.reload()
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'HoverExample', displayName: 'Example source', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', default: 39, options: { min: 0, max: 100, step: 3 }, controller: 'after_generate' } },
        { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' }, maybeAbsent: true },
      ],
    }] as never)
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'hover-locales', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
          example: { id: 'example', type: 'HoverExample', title: 'Workflow name', values: { seed: 39 }, controllers: { seed: 'increment' } },
          loop: { id: 'loop', type: '#body', values: { item: [2, 5] }, region: { kind: 'map', elementPorts: ['item'], maxIterations: 7 } },
        } },
        body: { id: 'body', name: 'Body', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
          nodes: { inner: { id: 'inner', type: 'HoverExample', values: {} } },
          boundary: { body: [
            { kind: 'input', id: 'item', binds: { kind: 'port', node: 'inner', port: 'seed' } },
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'result' } },
          ] } },
      },
      view: { graphs: { g0: { nodes: { example: { position: { x: 160, y: 140 } }, loop: { position: { x: 600, y: 140 } } } } } },
    } as never, 'Hover translations')
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id))).toEqual(['example', 'loop'])
  const tooltip = page.getByTestId('app-tooltip')
  const english = [
    'Value: 39', 'result', 'Renamed from Example source',
    'Goes up by its step after each run.', 'Runs what is inside once for each item of item',
  ]
  const chinese = [
    '\u503c\uff1a39', 'result', '\u539f\u540d\u4e3a Example source',
    '\u6bcf\u6b21\u8fd0\u884c\u540e\u589e\u52a0\u4e00\u4e2a\u6b65\u957f\u3002', '\u4e3a item \u4e2d\u7684\u6bcf\u4e2a\u9879\u76ee\u8fd0\u884c\u4e00\u6b21\u5185\u90e8\u5185\u5bb9',
  ]
  for (const locale of ['en', 'zh', 'fr']) {
    await page.evaluate((locale) => window.__dinksterTest!.app.settings.set('dinkster.locale', locale), locale)
    const points = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const scene = renderer.getScene()
      const node = scene.nodes.find((item) => item.id === 'example')!
      const loop = scene.nodes.find((item) => item.id === 'loop')!
      const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'seed')!
      const pin = node.layout.pins.find((item) => item.direction === 'out' && item.portId === 'result')!
      const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const vp = renderer.getViewport()
      const point = (x: number, y: number) => ({ x: canvas.left + x * vp.scale + vp.x, y: canvas.top + y * vp.scale + vp.y })
      const size = row.height - 8
      const zone = renderer.getDesignTokens().rowGeometry.stepperZone
      const inset = row.inset ?? 0
      const chipX = Math.max(zone, node.layout.width - inset * 2 - zone - 6 - size)
      return [
        point(node.x + node.layout.width / 4, node.y + row.y + row.height / 2),
        point(node.x + node.layout.width, node.y + pin.y),
        point(node.x + node.layout.width / 2, node.y + 12),
        point(node.x + inset + chipX + size / 2, node.y + row.y + row.height / 2),
        point(loop.x + loop.layout.width / 2, loop.y + 12),
      ]
    })
    for (const [index, point] of points.entries()) {
      await page.evaluate((seedControl) => {
        Object.assign(window.__dinksterTest!.renderer!.getDesignTokens(), { widgetEditing: seedControl ? 'card' : 'in-row' })
      }, index === 3)
      await page.mouse.move(1100, 650)
      await expect(tooltip).toBeHidden()
      await page.mouse.move(point.x, point.y)
      await expect(tooltip).toContainText((locale === 'zh' ? chinese : english)[index]!)
      if (locale === 'zh') {
        for (const [sentenceIndex, sentence] of english.entries()) if (sentenceIndex !== 1) await expect(tooltip).not.toContainText(sentence)
        await expect(tooltip).not.toContainText('Output: result')
      }
      if (locale !== 'fr') await page.screenshot({ path: testInfo.outputPath(`hover-${locale}-${['widget', 'pin', 'node', 'seed', 'region'][index]}.png`) })
    }
  }
})

test('opening Library dismisses its focused activity-bar tooltip', async ({ page }) => {
  const library = page.getByTestId('library-toggle')
  if (await library.getAttribute('aria-pressed') === 'true') await library.click()
  await page.mouse.move(600, 400)
  await library.focus()
  await expect(page.getByTestId('app-tooltip')).toBeHidden()
  await focusByTab(page, library)
  await expect(page.getByTestId('app-tooltip')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(library).toBeFocused()
  await expect(library).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('app-tooltip')).toBeHidden()
  await library.hover()
  await expect(page.getByTestId('app-tooltip')).toHaveText('Library\nBrowse packs, templates, and saved workflows', { timeout: 250 })
  await page.keyboard.press('Enter')
  await expect(library).toHaveAttribute('aria-pressed', 'false')
  await page.mouse.move(600, 400)
  await library.blur()
  await focusByTab(page, library)
  await expect(page.getByTestId('app-tooltip')).toBeVisible()
})

test('icon-only activity items show immediate name-first help on hover and focus, selected or not', async ({ page }, testInfo) => {
  await waitForWorkspaceReady(page)
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('tooltips.delayMs', 3000))
  await page.evaluate(() => window.__dinksterTest!.app.panels.register({
    id: 'long-pack-panel',
    title: 'Image review workspace',
    description: 'Inspect the images produced by this pack.',
    placement: 'dock',
    allowedPlacements: ['dock'],
    order: 1,
    toggleTestId: 'long-pack-panel-toggle',
    component: () => document.createElement('div'),
  }))
  await page.evaluate(() => document.fonts.ready)
  const long = page.getByTestId('long-pack-panel-toggle')
  const library = page.getByTestId('library-toggle')
  if (await library.getAttribute('aria-pressed') === 'true') await library.click()
  const tooltip = page.getByTestId('app-tooltip')
  const fullHelp = 'Image review workspace\nInspect the images produced by this pack.'
  const libraryHelp = 'Library\nBrowse packs, templates, and saved workflows'
  await expect(long).toHaveAccessibleName('Image review workspace')
  await expect(long).toHaveText('')
  await expect(long.locator('svg')).toBeVisible()
  await expect(library).toHaveText('')

  await page.mouse.move(600, 400)
  await long.hover()
  await expect(tooltip).toHaveText(fullHelp, { timeout: 250 })
  await page.screenshot({ path: testInfo.outputPath('plain-item-help.png') })
  await page.mouse.move(600, 400)
  await focusByTab(page, long)
  await expect(tooltip).toHaveText(fullHelp, { timeout: 250 })
  await page.keyboard.press('Enter')
  await expect(long).toBeFocused()
  await expect(long).toHaveAttribute('aria-pressed', 'true')
  await expect(tooltip).toBeHidden()
  await page.screenshot({ path: testInfo.outputPath('selected-item.png') })
  await long.hover()
  await expect(tooltip).toHaveText(fullHelp, { timeout: 250 })
  await page.screenshot({ path: testInfo.outputPath('selected-item-help.png') })
  await page.mouse.move(600, 400)
  await long.blur()
  await focusByTab(page, long)
  await expect(tooltip).toHaveText(fullHelp, { timeout: 250 })
  await page.keyboard.press('Enter')
  await expect(long).toHaveAttribute('aria-pressed', 'false')
  await page.mouse.move(600, 400)
  await long.blur()
  await focusByTab(page, long)
  await expect(tooltip).toHaveText(fullHelp, { timeout: 250 })

  await page.getByTestId('graph-canvas').focus()
  await library.hover()
  await expect(tooltip).toHaveText(libraryHelp)
  await page.mouse.move(600, 400)
  await focusByTab(page, library)
  await expect(tooltip).toHaveText(libraryHelp)
})

test('Settings keeps immediate help, shortcut keys, and hover-out', async ({ page }) => {
  await waitForWorkspaceReady(page)
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('tooltips.delayMs', 3000))
  const settings = page.getByTestId('settings-button')
  await settings.hover()
  const tooltip = page.getByTestId('app-tooltip')
  await expect(tooltip).toHaveText('Settings Ctrl+,', { timeout: 250 })
  await expect(tooltip.locator('kbd')).toHaveText('Ctrl+,')
  await page.mouse.move(600, 400)
  await expect(page.getByTestId('app-tooltip')).toBeHidden()

  await page.keyboard.down('Alt')
  await settings.hover()
  await expect(page.getByTestId('app-tooltip')).toHaveText('Settings Ctrl+,', { timeout: 250 })
  await page.keyboard.up('Alt')
  await expect(page.getByTestId('app-tooltip')).toHaveText('Settings Ctrl+,')
})

test('top-right tooltip uses its real width and follows content changes', async ({ page }, testInfo) => {
  const target = page.getByTestId('left-panel-toggle')
  const tooltip = page.getByTestId('app-tooltip')
  await focusByTab(page, target)
  await expect(tooltip).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('top-right-tooltip.png') })
  const assertPlacement = async () => {
    await expect.poll(async () => {
      const anchor = (await target.boundingBox())!
      const box = (await tooltip.boundingBox())!
      const expectedX = Math.max(8, Math.min(anchor.x + (anchor.width - box.width) / 2, page.viewportSize()!.width - box.width - 8))
      return Math.abs(box.x - expectedX) + Math.abs(box.y - anchor.y - anchor.height - 8)
    }).toBeLessThan(0.1)
  }
  await assertPlacement()
  // A neighbour widening in the same group moves the anchor.
  await page.getByTestId('collab-button').evaluate((element) => { (element as HTMLElement).style.minWidth = '160px' })
  await assertPlacement()
  await target.evaluate((element) => { (element as HTMLElement).dataset['tooltipDetail'] = 'Additional layout information that changes the measured tooltip width.|Second detail line.' })
  await page.keyboard.down('Alt')
  await expect(tooltip).toContainText('Second detail line.')
  await assertPlacement()
  await page.keyboard.up('Alt')
  await expect(tooltip).not.toContainText('Second detail line.')
  await assertPlacement()
  await target.evaluate((element) => {
    Object.assign((element as HTMLElement).style, { position: 'fixed', left: '50%', top: '40%' })
  })
  await page.setViewportSize({ width: 1100, height: 700 })
  await assertPlacement()
  await target.evaluate((element) => {
    (element as HTMLElement).dataset['tooltipDetail'] = Array.from({ length: 30 }, (_, index) => `Layout detail line ${index + 1}`).join('|')
  })
  await page.setViewportSize({ width: 1100, height: 300 })
  await page.keyboard.down('Alt')
  await expect(tooltip).toContainText('Layout detail line 1')
  await assertPlacement()
  const box = (await tooltip.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(292)
  await page.screenshot({ path: testInfo.outputPath('short-window-tooltip.png') })
  await page.keyboard.up('Alt')
})

test('bottom-edge tooltip flips above its element without overlapping it', async ({ page }, testInfo) => {
  const target = page.getByTestId('canvas-fit-view')
  const tooltip = page.getByTestId('app-tooltip')
  await focusByTab(page, target)
  await expect(tooltip).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('bottom-edge-tooltip.png') })
  await expect.poll(async () => {
    const anchor = (await target.boundingBox())!
    const box = (await tooltip.boundingBox())!
    return Math.abs(box.y + box.height + 8 - anchor.y)
  }).toBeLessThan(0.1)
  const box = (await tooltip.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(8)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width - 8)
})

test('activity rail tooltip stays beside its item at desktop and compact widths', async ({ page }, testInfo) => {
  const target = page.getByTestId('settings-button')
  const tooltip = page.getByTestId('app-tooltip')
  for (const width of [1440, 480]) {
    await page.setViewportSize({ width, height: 900 })
    await focusByTab(page, target)
    await expect(tooltip).toBeVisible()
    await expect.poll(async () => {
      const anchor = (await target.boundingBox())!
      const box = (await tooltip.boundingBox())!
      return Math.abs(box.x - anchor.x - anchor.width - 8) + Math.abs(box.y - anchor.y - (anchor.height - box.height) / 2)
    }).toBeLessThan(0.1)
    await page.screenshot({ path: testInfo.outputPath(`activity-help-${width}.png`) })
  }
})

test('shell and minimap seams use product tooltips without document writes', async ({ page }) => {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'shell-tooltip-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.reload()
  await expect(page.getByTestId('left-panel-toggle')).toBeEnabled()
  await page.getByTestId('minimap-settings').click()
  const minimapToggle = page.getByTestId('minimap-marker-toggle')
  const shellToggle = page.getByTestId('left-panel-toggle')
  const revision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)

  const proveTooltip = async (target: typeof shellToggle, wording: string) => {
    await page.getByTestId('graph-canvas').focus()
    await expect(target).not.toHaveAttribute('title')
    await expect(target).toHaveAttribute('data-tooltip-label', wording)
    await target.hover()
    await expect(page.getByTestId('app-tooltip')).toHaveText(wording, { timeout: 1_500 })
    await page.mouse.move(700, 500)
    await expect(page.getByTestId('app-tooltip')).toBeHidden()
    await focusByTab(page, target)
    await expect(target).toBeFocused()
    await expect(page.getByTestId('app-tooltip')).toHaveText(wording)
    await page.keyboard.press('Tab')
  }

  await proveTooltip(
    shellToggle,
    'Toggle left panel',
  )
  await expect(shellToggle).toHaveAccessibleName('Toggle left panel')
  await expect(shellToggle).toHaveAttribute('aria-pressed', /true|false/)
  await proveTooltip(minimapToggle, 'Show bookmark numbers on the minimap')
  await expect(minimapToggle).toHaveAccessibleName('Bookmark numbers')

  const checked = await minimapToggle.getAttribute('aria-checked')
  await minimapToggle.click()
  await expect(minimapToggle).toHaveAttribute('aria-checked', checked === 'true' ? 'false' : 'true')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(revision)
})

test('stateful control tooltip dismisses on click and re-reads its label on fresh hover', async ({ page }) => {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  const toggle = page.getByTestId('minimap-toggle')
  await expect(toggle).toHaveAttribute('data-tooltip-label', 'Hide minimap')
  await toggle.hover()
  await expect(page.getByTestId('app-tooltip')).toHaveText('Hide minimap', { timeout: 1_500 })
  await toggle.click()
  await expect(toggle).toHaveAttribute('data-tooltip-label', 'Show minimap')
  await expect(page.getByTestId('app-tooltip')).toBeHidden()
  await page.mouse.move(700, 500)
  await toggle.hover()
  await expect(page.getByTestId('app-tooltip')).toHaveText('Show minimap')
})

test('canvas pin and widget tooltips use scene coordinates and hide on mouse-down', async ({ page }) => {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.evaluate(async () => {
    const bridge = window.__dinksterTest!
    const failures = await bridge.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'canvas-tooltip', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: { float: { id: 'float', type: 'dinkster.utilities.primitive_float', values: { value: 1.5 } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
      } },
      view: { graphs: { g0: { nodes: { float: { position: { x: 160, y: 180 } } } } } },
    }, 'Canvas tooltip')
    if (failures.length > 0) throw new Error(JSON.stringify(failures))
    bridge.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === 'float' && node.layout.rows.some((row) => row.kind === 'widget')))).toBe(true)
  const points = await page.evaluate(() => {
    const test = window.__dinksterTest!
    const renderer = test.renderer!
    const node = renderer.getScene().nodes.find((candidate) =>
      candidate.layout.pins.length > 0 && candidate.layout.rows.some((row) => row.kind === 'widget'))
    if (!node) throw new Error('fixture has no node with a pin and widget')
    const pin = node.layout.pins[0]! as any
    const row = node.layout.rows.find((candidate) => candidate.kind === 'widget')! as any
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const vp = renderer.getViewport()
    const pagePoint = (worldX: number, worldY: number) => ({
      x: rect.left + worldX * vp.scale + vp.x,
      y: rect.top + worldY * vp.scale + vp.y,
    })
    return {
      pin: pagePoint(node.x + (pin.direction === 'in' ? 0 : node.layout.width), node.y + pin.y),
      pinName: pin.label ?? pin.portId,
      pinType: pin.type.name ?? pin.type.kind,
      widget: pagePoint(node.x + node.layout.width / 2, node.y + row.y + row.height / 2),
    }
  })

  await page.mouse.move(points.pin.x, points.pin.y)
  const tooltip = page.getByTestId('app-tooltip')
  await expect(tooltip).toContainText(points.pinName, { timeout: 1_500 })
  await expect(tooltip).toContainText(points.pinType)

  await page.keyboard.down('Alt')
  await page.mouse.move(points.widget.x, points.widget.y)
  await expect(tooltip).toBeVisible({ timeout: 250 })
  await expect(tooltip).toContainText('Value: 1.5', { timeout: 250 })
  await page.mouse.down()
  await expect(tooltip).toBeHidden()
  await page.mouse.up()
  await page.keyboard.up('Alt')
})

test('mismatch noodle midpoint grab-dot tooltip names the shown nodes and types', async ({ page }) => {
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([
      {
        type: 'TooltipImage', displayName: 'Image source', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'IMAGE' } }],
      },
      {
        type: 'TooltipLatent', displayName: 'Latent sink', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'input', type: { kind: 'concrete', name: 'LATENT' }, optional: false }],
      },
    ])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'tooltip-mismatch', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        source: { id: 'source', type: 'TooltipImage', values: {} },
        target: { id: 'target', type: 'TooltipLatent', values: {} },
      }, links: {
        bad: { id: 'bad', from: { node: 'source', port: 'out' }, to: { node: 'target', port: 'input' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 80, y: 180 } },
        target: { position: { x: 520, y: 180 } },
      } } } },
    }, 'Tooltip mismatch')
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().links.some((link) => link.id === 'bad'),
    undefined, { timeout: 5000 })
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const link = renderer.getScene().links.find((candidate) => candidate.id === 'bad')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const world = { x: (link.x1 + link.x2) / 2, y: (link.y1 + link.y2) / 2 }
    renderer.setViewport({ x: canvas.width / 2 - world.x, y: canvas.height / 2 - world.y, scale: 1 })
    return { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 }
  })

  await page.mouse.move(point.x, point.y)
  const tooltip = page.getByTestId('app-tooltip')
  await expect(tooltip).toContainText('Type mismatch', { timeout: 1_500 })
  await expect(tooltip).toContainText('Latent sink: input needs latent data, but Image source sends an image.')
})
