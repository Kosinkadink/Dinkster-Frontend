import { expect, test } from '../visual.js'
import { focusByTab } from './fixtures.js'

test('collection thumbnails retain appended rows and cancel previews outside the viewport', async ({ page, request }) => {
  await page.goto('/')
  const mainModule = await (await request.get('/src/main.tsx')).text()
  const renderModule = mainModule.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  await page.addStyleTag({ content: '#thumbnail-proof .collection-items { height:160px;flex:none;overflow:auto } #thumbnail-proof .collection-entry { min-height:100px }' })
  await page.evaluate(async (renderModule) => {
    const { render } = await import(renderModule)
    const module = '/src/CollectionPanel.tsx'
    const { CollectionPanel } = await import(module)
    const imageModule = '/src/CollectionImage.tsx'
    const { CollectionImage } = await import(imageModule)
    const host = document.createElement('section')
    host.id = 'thumbnail-proof'
    host.className = 'dinkster-root'
    host.style.cssText = 'position:fixed;inset:80px 24px auto;width:492px;height:400px;z-index:1000'
    host.dataset.started = ''
    host.dataset.cancelled = ''
    document.body.append(host)
    const entries = Array.from({ length: 20 }, (_, index) => ({
      id: String(index), title: `Picture ${index}`,
      thumbRender: (signal: AbortSignal) => new Promise<string>((resolve) => {
        host.dataset.started += `${index},`
        signal.addEventListener('abort', () => { host.dataset.cancelled += `${index},` }, { once: true })
        host.addEventListener('resolve-preview', () => resolve(`data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')}`), { once: true })
      }),
    }))
    const dispose = render(() => CollectionPanel({
      sources: [{ id: 'pictures', label: 'Pictures', page: async (req: { cursor?: string }) => req.cursor
        ? { items: entries.slice(10) } : { items: entries.slice(0, 10), cursor: 'more' } }],
      defaultMode: 'list',
    }), host)
    host.addEventListener('dispose-preview', dispose, { once: true })
    host.addEventListener('show-eager-preview', () => {
      const detail = document.createElement('div')
      detail.style.cssText = 'position:fixed;bottom:24px;left:24px;width:100px;height:100px'
      host.append(detail)
      const disposeDetail = render(() => CollectionImage({
        entry: { thumbRender: (signal: AbortSignal) => {
          host.dataset.started += 'detail,'
          signal.addEventListener('abort', () => { host.dataset.cancelled += 'detail,' }, { once: true })
          return new Promise(() => {})
        } },
        class: 'detail-preview', alt: 'Selected picture', fallback: 'Preview', loading: 'eager',
      }), detail)
      host.addEventListener('dispose-preview', disposeDetail, { once: true })
    }, { once: true })
  }, new URL(renderModule!, page.url()).href)
  const host = page.locator('#thumbnail-proof')
  const first = host.locator('[data-entry="0"]')
  await expect(host).toHaveAttribute('data-started', /(^|,)0,/)
  await expect(host).not.toHaveAttribute('data-started', /(^|,)9,/)
  await host.getByTestId('collection-more').click()
  await expect(host.locator('[data-entry]')).toHaveCount(20)
  expect((await host.getAttribute('data-started'))!.split(',').filter((id) => id === '0')).toHaveLength(1)
  const last = host.locator('[data-entry="19"]')
  await last.scrollIntoViewIfNeeded()
  await expect(host).toHaveAttribute('data-cancelled', /(^|,)0,/)
  await expect(host).toHaveAttribute('data-started', /(^|,)19,/)
  await host.dispatchEvent('resolve-preview')
  await expect(last.locator('img')).toBeVisible()
  await expect(first.locator('img')).toHaveCount(0)
  await first.scrollIntoViewIfNeeded()
  await expect.poll(async () => (await host.getAttribute('data-started'))!.split(',').filter((id) => id === '0').length).toBe(2)
  await host.dispatchEvent('show-eager-preview')
  await expect(host).toHaveAttribute('data-started', /(^|,)detail,/)
  await host.evaluate((element) => { element.style.display = 'none' })
  await expect(host).toHaveAttribute('data-cancelled', /(^|,)detail,/)
  await host.dispatchEvent('dispose-preview')
  expect((await host.getAttribute('data-cancelled'))!.split(',').filter((id) => id === '0')).toHaveLength(2)
})

test('asset folder paths omit whole folders at desktop and phone widths', async ({ page, request }) => {
  await page.goto('/')
  const mainModule = await (await request.get('/src/main.tsx')).text()
  const renderModule = mainModule.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  const paths = [
    '/mnt/renders/campaigns/evening-portraits-from-the-mountain-cabin/portrait.png',
    'C:\\renders\\campaigns\\evening-portraits-from-the-mountain-cabin\\portrait.png',
  ]
  await page.evaluate(async ({ renderModule, paths }) => {
    const { render } = await import(renderModule)
    const module = '/src/FolderPath.tsx'
    const { FolderPath } = await import(module)
    const host = document.createElement('section')
    host.id = 'asset-path-proof'
    host.className = 'dinkster-root'
    host.style.cssText = 'position:fixed;top:80px;left:24px;width:min(calc(100% - 48px),492px);z-index:1000'
    document.body.append(host)
    render(() => paths.map((value) => FolderPath({ value })), host)
  }, { renderModule: new URL(renderModule!, page.url()).href, paths })
  await page.evaluate(() => document.fonts.ready)
  const codes = page.locator('#asset-path-proof code')
  const check = expect.configure({ soft: true })
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [index, pattern] of [
      /^\/mnt(?:\/renders(?:\/campaigns)?\/\.\.\.|\/\.\.\.(?:\/campaigns)?)(?:\/evening-portraits-from-the-mountain-cabin)?\/portrait\.png$/,
      /^C:\\renders(?:\\campaigns)?\\\.\.\.(?:\\evening-portraits-from-the-mountain-cabin)?\\portrait\.png$/,
    ].entries()) {
      const code = codes.nth(index)
      await check.poll(() => code.evaluate((element) => element.lastElementChild?.textContent ?? element.textContent), { message: `${paths[index]} at ${width}px` })
        .toMatch(pattern)
      await expect(code).toHaveAttribute('data-tooltip-label', paths[index]!)
    }
  }
})

test('navigation help follows keyboard activation and dock switching', async ({ page }) => {
  await page.goto('/')
  const assetsToggle = page.getByTestId('assets-toggle')
  const tooltip = page.getByTestId('app-tooltip')
  await focusByTab(page, assetsToggle)
  await expect(tooltip).toHaveText('Assets\nBrowse assets across mounted sources')
  await page.keyboard.press('Enter')
  await expect(tooltip).toBeHidden()
  await expect(assetsToggle).toHaveAttribute('aria-pressed', 'true')

  await assetsToggle.hover()
  await expect(tooltip).toHaveText('Assets\nBrowse assets across mounted sources')
  await page.getByTestId('library-toggle').click()
  await expect(tooltip).toBeHidden()
  await page.getByTestId('graph-canvas').hover({ position: { x: 8, y: 8 } })
  await page.getByTestId('library-toggle').hover()
  const libraryHelp = 'Library\nBrowse packs, templates, and saved workflows'
  await expect(page.getByTestId('library-toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(tooltip).toHaveText(libraryHelp)
  await page.getByTestId('library-toggle').click()
  await page.getByTestId('graph-canvas').hover({ position: { x: 8, y: 8 } })
  await page.getByTestId('library-toggle').hover()
  await expect(page.getByTestId('library-toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(tooltip).toHaveText(libraryHelp)
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()
})
