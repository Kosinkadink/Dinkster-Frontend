import { expect, test, type Locator, type Page } from '../../e2e/shared-class-test.js'

const example = (page: Page, id: string) => page.getByTestId(id)
const field = (search: Locator) => search.getByRole('combobox', { name: 'Search Dinkster' })
const current = (search: Locator) => search.locator('[role="option"][aria-selected="true"]')

test('Up and Down move through scrolling sections and wrap at both ends', async ({ page }) => {
  await page.goto('/#search')
  const search = example(page, 'search-typed')
  await field(search).focus()
  await expect(current(search)).toHaveText(/Image Batch to List/)
  await page.keyboard.press('ArrowDown')
  await expect(current(search)).toHaveText(/Gradient Image/)
  await page.keyboard.press('ArrowDown')
  await expect(current(search)).toHaveText(/Image List to Batch/)
  for (let step = 0; step < 5; step += 1) await page.keyboard.press('ArrowDown')
  await expect(current(search)).toHaveText(/Image to video\s*Blueprint/)
  await expect(field(search)).toHaveAttribute('aria-activedescendant', (await current(search).getAttribute('id'))!)

  for (let step = 0; step < 8; step += 1) await page.keyboard.press('ArrowUp')
  await expect(current(search)).toHaveText(/Image Stats/)
  await page.keyboard.press('ArrowUp')
  await expect(current(search)).toHaveText(/Image to video\s*Edited/)
  await page.keyboard.press('ArrowDown')
  await expect(current(search)).toHaveText(/Image Stats/)
})

test('Show all opens a section in place, a command runs, and a switch row flips', async ({ page }) => {
  await page.goto('/#search')
  const search = example(page, 'search-typed')
  await field(search).focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const nodes = search.locator('[data-group="nodes"]')
  const section = nodes.locator('.dinkster-search-section-rows')
  const collapsedHeight = (await section.boundingBox())!.height
  await nodes.getByRole('button', { name: 'Show all' }).click()
  expect((await section.boundingBox())!.height).toBeGreaterThan(collapsedHeight)
  await expect(nodes.getByRole('button', { name: 'Show fewer' })).toBeVisible()
  await expect(search.getByRole('group', { name: /^Nodes/ }).getByRole('option')).toHaveCount(8)
  await expect(current(search)).toHaveText(/Image List to Batch/)

  const switchRow = search.getByRole('option', { name: /Live previews/ })
  const toggle = switchRow.getByRole('switch', { name: 'Live previews' })
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await switchRow.hover()
  await expect(switchRow).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('search-typed-chosen')).toHaveText('Nothing chosen yet')

  await page.setViewportSize({ width: 390, height: 700 })
  await switchRow.scrollIntoViewIfNeeded()
  const location = switchRow.getByText('Runs', { exact: true })
  expect(await location.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await page.setViewportSize({ width: 1280, height: 900 })

  const before = example(page, 'search-before')
  await field(before).focus()
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('ArrowDown')
  await expect(current(before)).toHaveText(/Run workflow/)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('search-before-chosen')).toHaveText('Chose Run workflow')
})

test('Tab and Shift+Tab step through the kinds, and a kind narrows the list to itself', async ({ page }) => {
  await page.goto('/#search')
  const search = example(page, 'search-typed')
  const selectedKind = search.getByRole('tab', { selected: true })
  await field(search).focus()
  await expect(selectedKind).toHaveText('All')
  await page.keyboard.press('Tab')
  await expect(selectedKind).toHaveText('Nodes 8')
  await expect(field(search)).toBeFocused()
  await expect(search.getByRole('group')).toHaveCount(1)
  await expect(search.getByRole('option')).toHaveCount(8)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(selectedKind).toHaveText('Tabs 1')
  await expect(search.getByRole('option')).toHaveText([/Image to video\s*Edited/])
  await page.keyboard.press('Tab')
  await expect(selectedKind).toHaveText('All')
})

test('the preview floats beside the list on a node or blueprint row and is gone on any other row', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/#search')
  const search = example(page, 'search-typed')
  const preview = search.getByTestId('search-preview')
  await field(search).focus()
  await expect(preview.getByRole('heading')).toHaveText('Image Batch to List')
  await expect(preview.locator('canvas[data-ready]')).toBeVisible()
  const list = (await search.getByRole('listbox').boundingBox())!
  const panel = (await preview.boundingBox())!
  expect(panel.x).toBeGreaterThanOrEqual(list.x + list.width)
  const results = (await search.locator('.dinkster-search-group').first().boundingBox())!
  expect(Math.abs(panel.y - results.y)).toBeLessThanOrEqual(1)

  await search.getByRole('option', { name: /Upscale image 2x\s*Blueprint/ }).hover()
  await expect(preview.getByRole('heading')).toHaveText('Upscale image 2x')
  expect((await preview.boundingBox())!.y).toBe(panel.y)
  for (const name of [/Live previews/, /Image to video\s*Film grain tests/, /Image to video\s*Edited/]) {
    await search.getByRole('option', { name }).hover()
    await expect(preview).toHaveCount(0)
  }
  await search.getByRole('option', { name: /Gradient Image/ }).hover()
  await expect(preview.getByRole('heading')).toHaveText('Gradient Image')
})

test('floating node previews stay whole and return to the results after a shorter row', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/#search')
  const search = example(page, 'search-typed')
  const preview = search.getByTestId('search-preview')
  await field(search).fill('Gradient Image')
  await field(search).focus()
  await search.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await expect(preview.locator('canvas[data-ready]')).toBeVisible()
  const textSize = await preview.getByRole('heading').evaluate((element) => getComputedStyle(element).fontSize)
  const originalDrawing = (await preview.locator('canvas').boundingBox())!.height
  await page.setViewportSize({ width: 1600, height: 300 })
  await search.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await expect(preview).toHaveAttribute('data-fits', 'true')
  await expect.poll(() => preview.evaluate((element) => {
    const box = element.getBoundingClientRect()
    return box.top >= 8 && box.bottom <= 292
  })).toBe(true)
  expect((await preview.locator('canvas').boundingBox())!.height).toBeLessThan(originalDrawing)
  expect(await preview.getByRole('heading').evaluate((element) => getComputedStyle(element).fontSize)).toBe(textSize)
  await field(search).fill('Image Batch to List')
  await expect(preview.getByRole('heading')).toHaveText('Image Batch to List')
  await expect.poll(async () => {
    const results = (await search.locator('.dinkster-search-group').first().boundingBox())!
    const panel = (await preview.boundingBox())!
    return Math.abs(panel.y - Math.max(8, Math.min(results.y, 292 - panel.height)))
  }).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width: 1600, height: 900 })
  await search.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await expect.poll(async () => {
    const results = (await search.locator('.dinkster-search-group').first().boundingBox())!
    return Math.abs((await preview.boundingBox())!.y - results.y)
  }).toBeLessThanOrEqual(1)
  await expect(field(search)).toBeFocused()
  expect(await preview.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe('none')
})

test('the typed words are marked in each result title', async ({ page }) => {
  await page.goto('/#search')
  const search = example(page, 'search-typed')
  await expect(search.getByRole('option', { name: /Gradient Image/ }).locator('.dinkster-search-row-title > mark')).toHaveText('Image')
  await field(search).fill('to vid')
  await expect(search.getByRole('option', { name: /Image to video\s*Blueprint/ }).locator('.dinkster-search-row-title > mark')).toHaveText(['to', 'vid'])
})

test('the floating preview narrows to 240 px and is hidden when that does not fit beside the list in the window', async ({ page }) => {
  const seen: string[] = []
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/#search')
  const search = example(page, 'search-typed')
  const preview = search.getByTestId('search-preview')
  await field(search).focus()
  await expect(preview).toHaveCount(1)
  for (const width of [1600, 1330, 1240, 800, 390, 1600]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    const room = await preview.evaluate((element) => document.documentElement.clientWidth - 8 - element.getBoundingClientRect().left)
    if (room < 240) {
      await expect(preview).toBeHidden()
      const tabs = search.getByRole('tablist')
      const rail = search.locator('.dinkster-search-tabs ~ .dinkster-scrollbar[data-axis="x"]')
      if (width === 390) {
        await expect(rail).toBeVisible()
        const tab = (await tabs.getByRole('tab', { selected: true }).boundingBox())!
        expect(tab.y + tab.height).toBeLessThanOrEqual((await rail.boundingBox())!.y)
      }
      seen.push('hidden')
    } else {
      await expect(preview).toBeVisible()
      await expect.poll(async () => Math.round((await preview.boundingBox())!.width)).toBe(Math.round(Math.min(320, room)))
      const box = (await preview.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8)
      seen.push(room < 320 ? 'narrowed' : 'full')
    }
  }
  expect(seen).toEqual(['full', 'narrowed', 'hidden', 'hidden', 'hidden', 'full'])
  expect(errors).toEqual([])
})
