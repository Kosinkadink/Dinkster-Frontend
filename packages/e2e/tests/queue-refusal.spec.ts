import { readFileSync } from 'node:fs'
import { nativeTest as test, expect, mockProjectPacks, waitForWorkspaceReady } from './fixtures.js'

const catalog = JSON.parse(readFileSync(new URL('../../core/fixtures/dinkster-nodes-comfy.json', import.meta.url), 'utf8'))
const workflow = JSON.parse(readFileSync(new URL('../../app/test/fixtures/unresolved-output-dependency.json', import.meta.url), 'utf8'))

for (const width of [1440, 900]) {
  test(`refused Queue explains problems and opens the panel at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 700 })
    await mockProjectPacks(page)
    await page.route('/api/nodes*', (route) => route.fulfill({ json: catalog }))
    await page.route('/api/workflows/plan', (route) => route.fulfill({ json: { packs: [], assets: [], errors: [] } }))
    await page.route('/api/diagnostics', (route) => route.fulfill({ json: { diagnostics: [] } }))
    await page.route('/api/composition', (route) => route.fulfill({ json: {} }))
    await page.routeWebSocket('**/api/events?*', () => {})
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(async (doc) => {
      const app = window.__dinksterTest!.app
      await app.openDocument(doc, 'Blocked workflow')
      app.dock.setOpen('right', false)
    }, workflow)
    const needs = page.getByRole('dialog', { name: 'Project needs', exact: true })
    await expect(needs).toContainText('comfy.Morphology')
    await expect(needs).toContainText('Some workflow needs could not be identified')
    await needs.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(needs).toBeHidden()
    await expect(page.locator('.dinkster-toast-message[data-kind="error"]')).toBeHidden()
    await page.getByTestId('queue-button').click()
    const toast = page.locator('.dinkster-toast-message[data-kind="error"]')
    await expect(toast).toBeVisible()
    await expect(toast).toContainText('Run refused')
    await expect(toast.locator('.dinkster-toast-detail')).toContainText('problems')
    const box = (await toast.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    await page.screenshot({ path: info.outputPath(`queue-refusal-${width}.png`) })
    await toast.getByRole('button', { name: 'Show problems', exact: true }).click()
    await expect(page.getByTestId('problems-panel')).toBeVisible()
    await expect(page.getByTestId('problems-panel').locator('summary[title="comfy.Morphology: not available on backend Local"]')).toContainText('comfy.Morphology: not available on backend Local')
    await expect(toast).toBeHidden()
    await page.screenshot({ path: info.outputPath(`queue-problems-${width}.png`) })
  })
}
