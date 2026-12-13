import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

async function installStartup(page: Page): Promise<void> {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'form-language-e2e', schemaWire: 2 },
    nodes: {},
  } }))
  await page.route('/api/diagnostics*', (route) => route.fulfill({ json: { diagnostics: [] } }))
}

async function openNumericWidget(page: Page): Promise<void> {
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'FormLanguageWidget', displayName: 'Form language', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'input', id: 'count', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: { min: 0, max: 100, step: 5 }, default: 5 },
      }],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'form-language', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { form: { id: 'form', type: 'FormLanguageWidget', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { form: { position: { x: 180, y: 160 } } } } } },
    }, 'Form language')
  })
  await expect.poll(() => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab?.id === 'form-language' && 'status' in tab.store
  })).toBe(true)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'form')?.layout.rows
      .some((row) => row.kind === 'widget' && row.inputId === 'count'),
  )).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  const point = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'form')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'count')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + row.y + row.height / 2 }
  })
  await page.mouse.click(point.x, point.y)
}

test('settings validation stays associated and contained at wide and narrow sizes', async ({ page }, testInfo) => {
  await installStartup(page)
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto('/')
  await expect(page.getByTestId('settings-button')).toBeVisible()
  await page.evaluate(() => (window.__dinksterTest!.app as any).settings.register({
    id: 'proof.maximumSuggestions',
    name: 'Maximum visible suggestions',
    description: 'Controls how many ranked suggestions remain visible before the list scrolls.',
    category: 'interaction',
    type: 'number',
    defaultValue: 8,
    min: 1,
    max: 20,
    step: 1,
  }))
  await page.getByTestId('settings-button').click()
  await page.getByRole('combobox', { name: 'Search settings', exact: true }).fill('Maximum visible suggestions')
  const row = page.locator('[data-setting-id="proof.maximumSuggestions"]')
  const input = row.getByRole('spinbutton')
  await input.fill('999')
  await input.press('Enter')
  await expect(row.getByRole('alert')).toHaveText('Enter 20 or less.')
  const errorId = await row.getByRole('alert').getAttribute('id')
  expect(errorId).toBeTruthy()
  expect((await input.getAttribute('aria-describedby'))?.split(' ')).toContain(errorId)
  await page.screenshot({ path: testInfo.outputPath('after-settings-1600x950.png'), fullPage: true })

  await page.setViewportSize({ width: 360, height: 640 })
  await expect(row).toBeVisible()
  await expect(page.getByRole('region', { name: 'Settings', exact: true })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.screenshot({ path: testInfo.outputPath('after-settings-360x640.png'), fullPage: true })
  await input.press('Escape')
  await expect(input).toHaveValue('8')
  await expect(input).not.toHaveAttribute('aria-invalid', 'true')
  await expect(row.getByRole('alert')).toHaveCount(0)
})

test('widget validation stays associated with its field', async ({ page }, testInfo) => {
  await installStartup(page)
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('/')
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  await openNumericWidget(page)
  const editor = page.getByTestId('widget-editor')
  const input = editor.getByRole('textbox', { name: 'count', exact: true })
  await input.fill('not a number')
  await expect(editor.getByRole('alert')).toContainText('Not a number')
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await page.screenshot({ path: testInfo.outputPath('after-widget-1366x768.png'), fullPage: true })
  await input.press('Escape')
})
