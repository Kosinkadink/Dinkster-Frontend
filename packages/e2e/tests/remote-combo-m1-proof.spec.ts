import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

async function rowPoint(page: Page, inputId: string) {
  return page.evaluate((inputId) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'n0')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  }, inputId)
}

test('engine-provided choices keep the saved value through loading, refresh failure and retry', async ({ page }, testInfo) => {
  for (const multi of [false, true]) {
    const portrait = multi ? 'Portrait' : 'dinkster_flux_dev_transformer_fp8_e4m3fn_v2_20261201.safetensors'
    let releaseReady!: () => void
    const readyGate = new Promise<void>((resolve) => { releaseReady = resolve })
    let requests = 0
    await page.unroute('**/api/choices/proof*')
    await page.route('**/api/choices/proof*', async (route) => {
      if (route.request().url().includes('proof-empty')) return route.fulfill({ json: [] })
      requests += 1
      if (requests === 1) {
        await readyGate
        return route.fulfill({ json: ['a', portrait] })
      }
      if (requests === 2) return route.fulfill({ status: 400, body: 'refresh failed' })
      return route.fulfill({ json: [portrait, 'Line art'] })
    })
    await page.route('/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'choice-lists', schemaWire: 2 }, nodes: {},
    } }))
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(async (multi) => {
      const widgetType = multi ? 'MULTI_COMBO' : 'COMBO'
      window.__dinksterTest!.app.registerSchemas([{
        type: 'Choices', displayName: 'Image style', category: 'test', source: 'v3', isOutputNode: false,
        body: ['style', 'empty'].map((id) => ({
          kind: 'input', id, displayName: id === 'style' ? 'Style' : 'Empty list',
          type: { kind: 'concrete', name: widgetType }, optional: false,
          widget: { widgetType, options: {}, ...(!multi ? { default: 'a' } : {}), remote: {
            route: id === 'style' ? '/api/choices/proof' : '/api/choices/proof-empty', refreshButton: true,
          } },
        })),
      }] as never)
      await window.__dinksterTest!.app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: multi ? 'multiple-choices' : 'single-choice', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Styles', nodes: {
          n0: { id: 'n0', type: 'Choices', values: { style: multi ? ['a'] : 'a', empty: multi ? [] : null } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
        view: { graphs: { g0: { nodes: { n0: { position: { x: 160, y: 140 }, size: { width: 220, height: 180 } } } } } },
      } as never, multi ? 'Multiple choices' : 'Single choice')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, multi)
    await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'n0'))
    const prefix = multi ? 'multiple-choice' : 'single-choice'
    const surface = multi ? page.getByTestId('multi-combo-dropdown') : page.locator('[data-editor-surface="in-row-list"]')
    if (!multi) await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'n0')!
      const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'style')!
      const canvas = document.querySelector('[data-testid=graph-canvas]')!
      renderer.setViewport({ x: 200, y: canvas.clientHeight - 40 - (node.y + row.y + row.height / 2) * 0.7, scale: 0.7 })
    })
    const point = await rowPoint(page, 'style')
    await page.mouse.click(point.x, point.y)
    await expect(surface.getByText('Loading options...', { exact: true })).toBeVisible()
    const actions = surface.getByRole('button', { name: 'Apply', exact: true })
    const resultList = surface.getByRole('listbox')
    const pendingActions = multi ? await actions.boundingBox() : undefined
    const pendingResults = multi ? await resultList.boundingBox() : undefined
    const side = surface.locator('.dinkster-canvas-field-side')
    const defaultLink = side.getByRole('button', { name: 'a', exact: true })
    if (!multi) {
      await expect(side).toHaveAttribute('data-place', 'above-field')
      const label = (await side.locator('dt').filter({ hasText: 'Default' }).boundingBox())!
      const value = (await defaultLink.boundingBox())!
      expect(value.x).toBe(label.x)
      expect(value.y).toBeGreaterThanOrEqual(label.y + label.height)
    }
    await page.screenshot({ path: testInfo.outputPath(`${prefix}-loading.png`), animations: 'disabled' })
    const fixed = !multi ? await defaultLink.boundingBox() : undefined
    const pointer = fixed ? { x: fixed.x + fixed.width / 2, y: fixed.y + fixed.height - 2 } : undefined
    if (pointer) await page.mouse.move(pointer.x, pointer.y)
    releaseReady()
    await expect(surface.getByRole('option')).toHaveText(['a', portrait])
    if (multi) {
      await expect.poll(() => actions.boundingBox()).toEqual(pendingActions)
      await expect.poll(() => resultList.boundingBox()).toEqual(pendingResults)
    }
    if (!multi) {
      await expect(side).toHaveAttribute('data-place', 'above-field')
      await expect.poll(() => defaultLink.boundingBox()).toEqual(fixed)
      expect(await defaultLink.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), pointer!)).toBe(true)
      await surface.locator('input').press('End')
      const highlighted = side.locator('.dinkster-canvas-side-fact').filter({ hasText: portrait })
      const label = (await highlighted.locator('dt').boundingBox())!
      const fullName = (await highlighted.locator('dd').boundingBox())!
      expect(fullName.x).toBe(label.x)
      expect(fullName.y).toBeGreaterThanOrEqual(label.y + label.height)
      await expect.poll(() => defaultLink.boundingBox()).toEqual(fixed)
      await page.screenshot({ path: testInfo.outputPath('single-choice-above-ready.png'), animations: 'disabled' })
      await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 460, y: 40, scale: 1 }))
      await surface.getByRole('option', { name: portrait, exact: true }).hover()
      const name = side.locator('dd').filter({ hasText: portrait })
      await expect(name).toHaveText(portrait)
      const lines = await name.evaluate((element) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        const lines = new Map<number, string>()
        while (walker.nextNode()) for (let index = 0; index < walker.currentNode.textContent!.length; index++) {
          const range = document.createRange()
          range.setStart(walker.currentNode, index)
          range.setEnd(walker.currentNode, index + 1)
          const top = range.getBoundingClientRect().top
          lines.set(top, (lines.get(top) ?? '') + walker.currentNode.textContent![index])
        }
        return [...lines.values()]
      })
      expect(lines.length).toBeGreaterThan(1)
      expect(lines.join('')).toBe(portrait)
      for (const line of lines.slice(0, -1)) expect(line).toMatch(/[_./-]$/)
    }
    await page.screenshot({ path: testInfo.outputPath(`${prefix}-ready.png`), animations: 'disabled' })
    await surface.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(surface.getByText('Could not refresh options', { exact: true })).toBeVisible()
    await expect(surface.getByRole('option')).toHaveText(['a', portrait])
    if (multi) {
      await expect.poll(() => actions.boundingBox()).toEqual(pendingActions)
      await expect.poll(() => resultList.boundingBox()).toEqual(pendingResults)
    }
    await page.screenshot({ path: testInfo.outputPath(`${prefix}-stale.png`), animations: 'disabled' })
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
    await surface.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(surface.getByRole('option')).toHaveText([portrait, 'Line art'])
    if (multi) {
      await expect.poll(() => actions.boundingBox()).toEqual(pendingActions)
      await expect.poll(() => resultList.boundingBox()).toEqual(pendingResults)
    }
    if (multi) await surface.getByRole('button', { name: 'Cancel', exact: true }).click()
    else await page.keyboard.press('Escape')
    if (!multi) await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
    const empty = await rowPoint(page, 'empty')
    await page.mouse.click(empty.x, empty.y)
    await expect(surface.getByText('No options available', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`${prefix}-empty.png`), animations: 'disabled' })
    if (multi) await surface.getByRole('button', { name: 'Cancel', exact: true }).click()
    else await page.keyboard.press('Escape')
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n0!.values)).toEqual({
      style: multi ? ['a'] : 'a', empty: multi ? [] : null,
    })
  }
})
