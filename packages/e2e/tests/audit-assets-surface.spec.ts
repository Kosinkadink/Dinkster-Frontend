import { expect, test } from '../visual.js'
import { focusByTab } from './fixtures.js'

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
