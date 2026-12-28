import { readFileSync } from 'node:fs'
import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'
import { serveSavedVideo } from './saved-video.js'

test('node preview Info keeps its anchor and controls while reading file details', async ({ page }, testInfo) => {
  if (testInfo.project.use.browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  }
  const png = readFileSync(new URL('../fixtures/media-overlay/visible-2s.png', import.meta.url))
  const video = readFileSync(new URL('../fixtures/media-overlay/visible-2s.webm', import.meta.url))
  await page.route(/\/api\//, route => route.fulfill({ status: 404, json: { error: 'isolated Info fixture' } }))
  await page.route('/supervisor/status', route => route.fulfill({ status: 502, body: 'isolated fixture' }))
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'info-test', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/api/assets/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/availability')) return route.fulfill({ json: {
      assets: url.searchParams.getAll('digest').map(digest => ({ digest, status: 'available' })),
    } })
    if (url.pathname.endsWith('/access')) return route.fulfill({ json: {
      assets: route.request().postDataJSON().digests.map((digest: string) => ({ digest, status: 'available' })),
    } })
    if (url.pathname.endsWith('/metadata')) return route.fulfill({ json: {
      digest: `blake3:${'b'.repeat(64)}`, metadata: { facts: { duration: 2, fps: 24, frames: 48, width: 320, height: 180 } },
    } })
    if (url.pathname.includes('b'.repeat(64)) && !url.pathname.endsWith('/thumbnail')) return serveSavedVideo(route, 'video/webm', video)
    return route.fulfill({ contentType: 'image/png', body: png })
  })
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 0)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas(['IMAGE', 'VIDEO'].map(kind => ({
      type: `Info${kind}`, displayName: `Info ${kind}`, category: 'test', source: 'v3' as const,
      body: [{ kind: 'input' as const, id: 'file', type: { kind: 'asset' as const, element: { kind: 'concrete' as const, name: kind } },
        widget: { widgetType: 'ASSET', options: { accept: [`${kind.toLowerCase()}/*`] }, default: null } }],
    })))
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'preview-info', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Info', nodes: Object.fromEntries(['IMAGE', 'VIDEO'].map((kind, index) => [kind, {
        id: kind, type: `Info${kind}`, values: { file: { digest: `blake3:${(index ? 'b' : 'a').repeat(64)}`,
          name: `synthetic-${kind.toLowerCase()}.${index ? 'webm' : 'png'}`, size: 1234,
          mediaType: index ? 'video/webm' : 'image/png', virtualPath: `mounts/output/synthetic-${kind.toLowerCase()}` } },
      }])), links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: Object.fromEntries(['IMAGE', 'VIDEO'].map((kind, index) => [kind, {
        position: { x: 60 + index * 520, y: 80 }, size: { width: 480, height: 360 }, previewFolded: false,
      }])) } } },
      ext: { 'dinkster.exposedPreviews': ['IMAGE', 'VIDEO'].map(nodeId => ({ graphId: 'g0', nodeId })) },
    }, 'Preview Info')
    app.dock.setOpen('right', false)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  await page.getByRole('button', { name: 'Hide minimap', exact: true }).click()
  const viewport = page.viewportSize()!
  for (const edge of [false, true]) for (const scale of [1, 0.5, 1.5]) for (const kind of ['IMAGE', 'VIDEO']) {
    await page.evaluate(({ scale, kind }) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find(node => node.id === kind)!
      renderer.setViewport({ x: 30 - node.x * scale, y: 20 - node.y * scale, scale })
    }, { scale, kind })
    const overlay = page.locator(kind === 'IMAGE' ? '.node-output-pager' : '.node-media-overlay[data-node-id="VIDEO"]')
    await expect(overlay).toBeVisible()
    let area = (await overlay.boundingBox())!
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
    const button = overlay.getByRole('button', { name: 'Info', exact: true })
    await expect(button).toHaveCSS('pointer-events', 'auto')
    if (edge) {
      const anchor = (await button.boundingBox())!
      await page.evaluate(({ anchor }) => {
        const renderer = window.__dinksterTest!.renderer!
        const view = renderer.getViewport()
        renderer.setViewport({ ...view,
          x: view.x + window.innerWidth - 24 - anchor.x - anchor.width,
          y: view.y + window.innerHeight - 72 - anchor.y - anchor.height,
        })
      }, { anchor })
      await page.mouse.move(viewport.width - 24 - anchor.width / 2, viewport.height - 72 - anchor.height / 2)
      await expect(button).toBeInViewport()
      await expect.poll(async () => (await button.boundingBox())!.y).toBeGreaterThan(viewport.height * 0.85)
      area = (await overlay.boundingBox())!
    }
    await button.click()
    const info = page.getByRole('dialog', { name: 'Info', exact: true })
    await expect(info).toBeVisible()
    const before = (await info.boundingBox())!
    const anchor = await button.boundingBox()
    const name = `synthetic-${kind.toLowerCase()}.${kind === 'IMAGE' ? 'png' : 'webm'}`
    const filename = info.getByText(name, { exact: true })
    const target = await filename.boundingBox()
    await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2, { steps: 12 })
    await expect(info).toBeVisible()
    const after = (await info.boundingBox())!
    expect(after.x).toBeCloseTo(before.x, 1)
    expect(after.y).toBeCloseTo(before.y, 1)
    expect(await button.boundingBox()).toEqual(anchor)
    expect(after.x).toBeGreaterThanOrEqual(0)
    expect(after.y).toBeGreaterThanOrEqual(0)
    expect(after.x + after.width).toBeLessThanOrEqual(viewport.width)
    expect(after.y + after.height).toBeLessThanOrEqual(viewport.height)
    await filename.click({ clickCount: 3 })
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe(name)
    await page.keyboard.press('ControlOrMeta+c')
    await info.getByText('File details', { exact: true }).click()
    const path = `mounts/output/synthetic-${kind.toLowerCase()}`
    const pathButton = info.getByRole('button', { name: path, exact: true })
    expect((await pathButton.boundingBox())!.width).toBeGreaterThan(anchor!.width)
    await page.screenshot({ path: testInfo.outputPath(`${kind.toLowerCase()}-info-${scale}${edge ? '-edge' : ''}.png`) })
    await page.keyboard.press('Escape')
    await expect(info).toHaveCount(0)
    await page.getByTestId('topbar-search').click()
    const search = page.getByRole('combobox', { name: 'Search Dinkster', exact: true })
    await search.press('ControlOrMeta+v')
    await expect(search).toHaveValue(name)
    await page.keyboard.press('Escape')
    await page.mouse.move(area.x + area.width / 2, area.y + Math.min(5, area.height / 2))
    await button.click()
    await expect(info).toBeVisible()
    await info.getByText('File details', { exact: true }).click()
    await pathButton.click()
    const fullPath = page.getByRole('dialog', { name: path, exact: true })
    await expect(fullPath).toBeVisible()
    await fullPath.getByRole('button', { name: 'Copy', exact: true }).click()
    await expect(fullPath.getByRole('button', { name: 'Copy', exact: true })).toHaveAttribute('data-copy-result', 'copied')
    await page.keyboard.press('Escape')
    await expect(fullPath).toHaveCount(0)
    await expect(info).toBeVisible()
    await button.click()
    await expect(info).toHaveCount(0)
    await page.getByTestId('topbar-search').click()
    await search.press('ControlOrMeta+v')
    await expect(search).toHaveValue(path)
    await page.keyboard.press('Escape')
    await page.mouse.move(area.x + area.width / 2, area.y + Math.min(5, area.height / 2))
    await button.click()
    await expect(info).toBeVisible()
    await page.getByTestId('topbar-search').click()
    await expect(info).toHaveCount(0)
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Escape')
    await page.mouse.move(area.x + area.width / 2, area.y + Math.min(5, area.height / 2))
    await overlay.getByRole('button', { name: 'More', exact: true }).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
  }
})
