import { expect, test } from '../visual.js'
import { focusByTab } from './fixtures.js'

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
