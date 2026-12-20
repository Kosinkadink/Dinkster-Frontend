import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'canvas-controls-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    const type = { kind: 'concrete' as const, name: 'INT' }
    test.app.registerSchemas([{
      type: 'CanvasControls', displayName: 'Canvas controls', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'group', id: 'values', keys: { kind: 'numbered', prefix: 'v', start: 0, pad: 0 }, grows: 'button', minMembers: 1,
          value: { kind: 'input', id: 'value', type, optional: true, widget: { widgetType: 'INT', default: 7, options: {} } } },
        { kind: 'input', id: 'seed', type, optional: false, widget: {
          widgetType: 'INT', default: 17, options: {}, controller: 'after_generate', controllerInitial: 'increment',
        } },
        { kind: 'output', id: 'value', type },
      ],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'unavailable-canvas-controls', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: 3, nets: {}, reroutes: {}, links: {}, nodes: {
        minimum: { id: 'minimum', type: 'CanvasControls', values: { seed: 17 }, controllers: { seed: 'increment' }, dynamic: { values: { members: ['v0'], seq: 1 } } },
        extra: { id: 'extra', type: 'CanvasControls', values: { seed: 29 }, controllers: { seed: 'decrement' }, dynamic: { values: { members: ['v0', 'v1'], seq: 2 } } },
      } } },
      view: { graphs: { g0: { nodes: {
        minimum: { position: { x: 140, y: 140 }, size: { width: 360, height: 160 } },
        extra: { position: { x: 620, y: 140 }, size: { width: 360, height: 190 } },
      } } } },
    }, 'Canvas controls')
    test.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
})

async function cross(page: Page, nodeId: string) {
  return page.evaluate((nodeId) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === nodeId)!
    const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'values.v0')!
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const rect = canvas.getBoundingClientRect()
    const x = node.x + node.layout.width - row.crossInset! - 4
    const y = node.y + row.y + row.height / 2
    const pixels = canvas.getContext('2d')!.getImageData(x - 4, y - 4, 8, 8).data
    let ink = 0
    for (let index = 0; index < pixels.length; index += 4) {
      if (Math.max(pixels[index]!, pixels[index + 1]!, pixels[index + 2]!) > 70) ink++
    }
    return { ink, x: rect.left + x, y: rect.top + y, width: row.width, inset: row.inset, nodeWidth: node.layout.width }
  }, nodeId)
}

test('selection actions highlight individually and color swatches apply and reset the selection', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const canvas = page.getByTestId('graph-canvas')
  const menuItem = (id: string) => page.locator(`[data-item-id="core.node.color.${id}"]`)
  const button = (id: string) => page.evaluate((id) => {
    const renderer = window.__dinksterTest!.renderer!
    const entry = renderer.getToolboxLayout()!.buttons.find((entry) => entry.button.id === id)!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const rect = canvas.getBoundingClientRect()
    const x = entry.x * viewport.scale + viewport.x
    const y = entry.y * viewport.scale + viewport.y
    const size = entry.size * viewport.scale
    return { x: rect.left + x + size / 2, y: rect.top + y + size / 2, size,
      pixel: [...canvas.getContext('2d')!.getImageData(x + 5, y + 5, 1, 1).data] }
  }, id)
  const colors = () => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.color))
  for (const selected of [['minimum'], ['minimum', 'extra']]) {
    await page.evaluate((ids) => window.__dinksterTest!.controller!.setSelection(ids), selected)
    await expect(canvas).toHaveAttribute('data-selection', String(selected.length))
    const ids = await page.evaluate(() => window.__dinksterTest!.renderer!.getToolboxLayout()!.buttons
      .filter((entry) => !entry.button.disabled && !entry.button.active).map((entry) => entry.button.id))
    await page.mouse.move(5, 5)
    await page.screenshot({ path: testInfo.outputPath(`${selected.length}-selection-idle.png`) })
    for (const id of ids) {
      await page.mouse.move(5, 5)
      const idle = await button(id)
      await page.mouse.move(idle.x, idle.y)
      await expect.poll(async () => (await button(id)).pixel).not.toEqual(idle.pixel)
      const hover = await button(id)
      expect({ x: hover.x, y: hover.y, size: hover.size }).toEqual({ x: idle.x, y: idle.y, size: idle.size })
      if (id === 'core.queueUpToHere' || id === 'core.color')
        await page.screenshot({ path: testInfo.outputPath(`${selected.length}-selection-${id}.png`) })
    }
    const point = await button('core.color')
    await page.mouse.click(point.x, point.y)
    await expect(menuItem('default')).toHaveAttribute('data-checked', '')
    const palette = [['blue', '#355c7d'], ['green', '#3f6e4e'], ['red', '#7d3b3b'], ['yellow', '#7d6f3b'], ['purple', '#5e4b7d']]
    const start = (await menuItem('default').locator('.menu-label').boundingBox())!.x
    for (const [name, color] of palette) {
      await expect(menuItem(name!).locator('rect')).toHaveAttribute('fill', color!)
      expect((await menuItem(name!).locator('.menu-label').boundingBox())!.x).toBe(start)
    }
    await page.screenshot({ path: testInfo.outputPath(`${selected.length}-selection-colors.png`) })
    // The menu owns keyboard focus; one arrow reaches Blue, and Escape returns to the canvas.
    await expect(page.locator('.context-menu-cascade')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('context-menu')).toHaveCount(0)
    await expect.poll(colors).toEqual(selected.length === 1 ? ['#355c7d', undefined] : ['#355c7d', '#355c7d'])
    const reopen = await button('core.color')
    await page.mouse.click(reopen.x, reopen.y)
    await expect(menuItem('blue')).toHaveAttribute('data-checked', '')
    await menuItem('default').click()
    await expect.poll(colors).toEqual([undefined, undefined])
    await page.mouse.click(reopen.x, reopen.y)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('context-menu')).toHaveCount(0)
    await expect(canvas).toBeFocused()
    await page.mouse.click(reopen.x, reopen.y)
    await page.mouse.click(1100, 700)
    await expect(page.getByTestId('context-menu')).toHaveCount(0)
  }
})

test('the minimum-row cross is absent without moving the field, and returns after undo', async ({ page }, testInfo) => {
  const before = await cross(page, 'extra')
  await page.mouse.move(before.x, before.y)
  await page.screenshot({ path: testInfo.outputPath('minimum-and-extra.png') })
  await expect.poll(async () => (await cross(page, 'extra')).ink).toBeGreaterThan(0)
  const minimum = await cross(page, 'minimum')
  await page.mouse.move(minimum.x, minimum.y)
  await expect.poll(async () => (await cross(page, 'minimum')).ink).toBe(0)
  await page.mouse.click(before.x, before.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.extra!.dynamic!.values!.members)).toEqual(['v1'])
  // The remaining row occupies exactly the same field bounds.
  const remaining = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'extra')!
    const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'values.v1')!
    return { width: row.width, inset: row.inset, nodeWidth: node.layout.width, removable: row.remove !== undefined }
  })
  expect(remaining).toEqual({ width: before.width, inset: before.inset, nodeWidth: before.nodeWidth, removable: false })
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await page.mouse.move(minimum.x, minimum.y)
  await page.mouse.move(before.x, before.y)
  await expect.poll(async () => (await cross(page, 'extra')).ink).toBeGreaterThan(0)
  await page.screenshot({ path: testInfo.outputPath('restored-extra.png') })
})

test('a wired seed hides its mode and disconnect restores the stored mode', async ({ page }, testInfo) => {
  const mode = () => page.evaluate(() => {
    const test = window.__dinksterTest!
    const renderer = test.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'minimum')!
    const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'seed')!
    const tokens = renderer.getDesignTokens()
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const context = canvas.getContext('2d')!
    context.save()
    context.font = '12px "Noto Sans"'
    const valueWidth = context.measureText('17').width
    context.restore()
    // The mode occupies the twelve-pixel square before the right-aligned value.
    const width = row.width ?? node.layout.width - row.inset! * 2
    const x = node.x + row.inset! + width - tokens.rowGeometry.stepperZone - 2 - valueWidth - 8 - 12
    const y = node.y + row.y + row.height / 2 - 6
    const pixels = context.getImageData(x, y, 12, 12).data
    let ink = 0
    for (let index = 0; index < pixels.length; index += 4) {
      if (Math.max(pixels[index]!, pixels[index + 1]!, pixels[index + 2]!) > 45) ink++
    }
    return { visible: ink > 0, stored: test.app.activeTab()!.store.doc.graphs.g0!.nodes.minimum!.controllers!.seed }
  })
  await expect.poll(mode).toEqual({ visible: true, stored: 'increment' })
  await page.screenshot({ path: testInfo.outputPath('seed-unwired.png') })
  await page.evaluate(() => {
    const store = window.__dinksterTest!.app.activeTab()!.store
    store.dispatch({ command: 'link.connect', params: { graphId: store.doc.root,
      from: { node: 'extra', port: 'value' }, to: { node: 'minimum', port: 'seed' } } })
  })
  await expect.poll(() => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links)
    .some((link) => 'port' in link.to && link.to.node === 'minimum' && link.to.port === 'seed'))).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('seed-wired.png') })
  await expect.poll(mode).toEqual({ visible: false, stored: 'increment' })
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(mode).toEqual({ visible: true, stored: 'increment' })
  await page.screenshot({ path: testInfo.outputPath('seed-disconnected.png') })
})

test('unavailable run actions explain the refusal without submitting a run', async ({ page }, testInfo) => {
  let submissions = 0
  await page.route('**/api/jobs', (route) => {
    if (route.request().method() === 'POST') submissions++
    return route.fulfill({ status: 500, json: {} })
  })
  for (const kind of ['circle', 'noTargets'] as const) {
    await page.evaluate(async (kind) => {
      const test = window.__dinksterTest!
      const doc = structuredClone(test.app.activeTab()!.store.doc)
      const graph = doc.graphs.g0!
      if (kind === 'circle') {
        const links = {
          a: { id: 'a', from: { node: 'minimum', port: 'value' }, to: { node: 'extra', port: 'seed' } },
          b: { id: 'b', from: { node: 'extra', port: 'value' }, to: { node: 'minimum', port: 'seed' } },
        }
        graph.links = links
      } else {
        graph.links = {}
        graph.nodes.minimum = { ...graph.nodes.minimum!, mode: 'muted' }
      }
      await test.app.openDocument(doc, `Unavailable run: ${kind}`)
      test.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, kind)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'minimum')?.node.mode)).toBe(kind === 'noTargets' ? 'muted' : undefined)
    await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['minimum']))
    const reason = kind === 'circle' ? 'Some of these nodes are wired in a circle.' : 'Nothing selected can run.'
    await expect.poll(() => page.evaluate(() =>
      window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons.some((entry) => entry.button.id === 'core.queueUpToHere'))).toBe(true)
    const runButton = () => page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const button = renderer.getToolboxLayout()!.buttons.find((entry) => entry.button.id === 'core.queueUpToHere')!
      const viewport = renderer.getViewport()
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
      const rect = canvas.getBoundingClientRect()
      const pixels = canvas.getContext('2d')!.getImageData(button.x * viewport.scale + viewport.x,
        button.y * viewport.scale + viewport.y, button.size * viewport.scale, button.size * viewport.scale).data
      let ink = 0
      for (let index = 0; index < pixels.length; index += 4) {
        if (Math.max(pixels[index]!, pixels[index + 1]!, pixels[index + 2]!) > 110) ink++
      }
      return { x: rect.left + button.x * viewport.scale + viewport.x + button.size * viewport.scale / 2,
        y: rect.top + button.y * viewport.scale + viewport.y + button.size * viewport.scale / 2, ink }
    })
    await expect.poll(async () => (await runButton()).ink).toBeGreaterThan(0)
    const point = await runButton()
    await page.screenshot({ path: testInfo.outputPath(`${kind}-toolbox.png`) })
    await page.mouse.move(point.x, point.y)
    await expect(page.getByRole('tooltip')).toContainText('Run up to here')
    await expect(page.getByRole('tooltip')).toContainText(reason)
    const hover = await page.getByRole('tooltip').innerText()
    await page.screenshot({ path: testInfo.outputPath(`${kind}-hover.png`) })
    await page.mouse.click(point.x, point.y)
    await expect(page.locator('.dinkster-toast-stack').getByText(reason, { exact: true }).filter({ visible: true })).toBeVisible()
    expect(hover).toContain(reason)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: testInfo.outputPath(`${kind}-toast.png`), animations: 'disabled' })
    expect(submissions).toBe(0)
    expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
    await page.getByRole('button', { name: 'Dismiss notification', exact: true }).click()
    await expect(page.locator('.dinkster-toast-message')).toHaveCount(0)
  }
})
