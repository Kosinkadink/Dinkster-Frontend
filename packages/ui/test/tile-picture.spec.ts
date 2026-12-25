import { expect, test } from '../../e2e/shared-class-test.js'

test.use({ browserName: 'firefox', launchOptions: {} })

test('available tile pictures decode while missing files keep their fallback', async ({ page }) => {
  await page.goto('/#projects')
  await page.evaluate(async () => {
    const fixtureUrl = '/tile-picture.js'
    const fixture = await import(fixtureUrl) as typeof import('./fixtures/tile-picture.js')
    fixture.mount()
  })
  const present = page.getByRole('button', { name: 'Output 1', exact: true })
  const missing = page.getByRole('button', { name: 'Output 2', exact: true })
  await expect(present.locator('img')).toBeVisible()
  await expect.poll(() => present.locator('img').evaluateAll((images) =>
    images.length === 1 && (images[0] as HTMLImageElement).naturalWidth > 0,
  )).toBe(true)
  await expect(missing).toHaveText('File unavailable')
  await expect(present.locator('img')).toBeVisible()
})
