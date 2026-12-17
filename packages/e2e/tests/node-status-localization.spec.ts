import { expect, test } from '../visual.js'
import { evidencePath } from './evidence-output.js'
import { waitForWorkspaceReady } from './fixtures.js'

test('node warnings and reconnecting status follow the app language without reloading', async ({ page }) => {
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.route('/api/**', (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'locale-fixture', schemaWire: 2 }, packs: {},
    nodes: { 'example.warning': { schemaVersion: 2, displayName: 'Example', body: [] } },
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'node-status-locale', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Example', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
        nodes: { example: { id: 'example', type: 'example.warning', values: {} } } } },
      view: { graphs: { g0: { nodes: { example: { position: { x: 160, y: 120 } } } } } },
    }, 'Example')
    app.problems.report(app.activeTab()!.id, [{ severity: 'warning', origin: 'validation', code: 'example.warning',
      message: 'Example diagnostic', anchor: { occurrence: { instancePath: [], node: 'example' } } }])
    const backend = app.backends.get()[0]!
    ;(backend.connection.status as unknown as { set(value: string): void }).set('reconnecting')
    app.backendsTick.update((value) => value + 1)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const badge = () => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'example')
    if (!node) return undefined
    return (renderer.getNodeBadgeLayout(node).find((entry) => entry.badge.id === 'core.problem.warning')?.badge as { glyph: string } | undefined)?.glyph
  })
  const language = (locale: string) => page.evaluate((locale) => {
    const app = window.__dinksterTest!.app as unknown as { settings: { set(key: string, value: string): void } }
    app.settings.set('dinkster.locale', locale)
  }, locale)
  await expect.poll(badge).toBe('Warning')
  await expect(page.getByTestId('status-connection')).toHaveAccessibleName('Local: reconnecting')
  await page.screenshot({ path: evidencePath('issue-1603', 'node-status-en.png'), fullPage: true })
  await language('zh')
  await expect.poll(badge).toBe('\u8b66\u544a')
  await expect(page.getByTestId('status-connection')).toHaveAccessibleName('\u672c\u5730\uff1a\u6b63\u5728\u91cd\u65b0\u8fde\u63a5')
  await page.screenshot({ path: evidencePath('issue-1603', 'node-status-zh.png'), fullPage: true })
  await language('en')
  await expect.poll(badge).toBe('Warning')
  await expect(page.getByTestId('status-connection')).toHaveAccessibleName('Local: reconnecting')
})
