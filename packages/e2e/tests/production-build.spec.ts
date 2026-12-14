import { expect, test } from '../visual.js'

test('development app exposes mutable test handles', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('dinkster-menu-button')).toBeVisible()
  expect(
    await page.evaluate(() => typeof window.__dinksterTest?.syntheticWorkflow),
  ).toBe('function')
})
