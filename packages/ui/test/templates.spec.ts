import { expect, test } from '../../e2e/shared-class-test.js'
import { chooseOption } from '../../e2e/choices.js'

test('a narrow page returns from a template to the search and blank workflow', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1000 })
  await page.goto('/#templates')
  const search = page.getByRole('searchbox', { name: 'Search templates' })
  const tiles = page.getByRole('listbox', { name: 'Templates' })
  await expect(tiles).toBeVisible()
  for (const width of [800, 390]) {
    await page.setViewportSize({ width, height: 600 })
    const hovered = tiles.getByRole('option', { name: width === 800 ? /Image to image/ : /Text to image/ })
    await hovered.hover()
    const rail = page.locator('.dinkster-templates-main > .dinkster-scrollbar[data-axis="y"]')
    await expect(rail).toBeVisible()
    await expect.poll(async () => {
      const tile = (await hovered.boundingBox())!
      const bar = (await rail.boundingBox())!
      return tile.x + tile.width <= bar.x
    }).toBe(true)
  }
  await page.setViewportSize({ width: 360, height: 1000 })
  const column = page.locator('.dinkster-templates-main').first()
  await expect.poll(() => column.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 800, height: 1000 })
  await search.fill('inpaint')
  await tiles.getByRole('option', { name: /Inpaint a region/ }).click()
  await expect(page.getByRole('heading', { name: 'Inpaint a region', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('inpaint')
  await expect(tiles.getByRole('option', { name: /Inpaint a region/ })).toBeFocused()
  await tiles.getByRole('option', { name: /Inpaint a region/ }).click()
  await page.getByRole('button', { name: 'Templates', exact: true }).click()
  await expect(search).toHaveValue('inpaint')
  await expect(tiles.getByRole('option', { name: /Inpaint a region/ })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await page.getByRole('button', { name: 'Blank workflow' }).click()
  await expect(page.getByRole('status').last()).toHaveText('Blank workflow opened')
})

test('one click selects a template, a double click or Enter opens it, and the arrow keys move across and down', async ({
  page,
}) => {
  await page.goto('/#templates')
  const tiles = page.getByRole('listbox', { name: 'Templates' })
  const detail = page.getByRole('heading', { level: 2 }).first()
  const status = page.getByRole('status').last()
  await expect(detail).toHaveText('Inpaint a region')

  await tiles.getByRole('option', { name: /Text to image/ }).click()
  await expect(detail).toHaveText('Text to image')
  await expect(status).toHaveText('No action yet')

  // Three tiles to a row at this width: down moves three, right moves one.
  await page.keyboard.press('ArrowDown')
  await expect(detail).toHaveText('Upscale 2x')
  await expect(tiles.getByRole('option', { name: /Upscale 2x/ })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(detail).toHaveText('Text to video')
  await page.keyboard.press('Enter')
  await expect(status).toHaveText('Opened Text to video')

  await tiles.getByRole('option', { name: /Image to image/ }).dblclick()
  await expect(status).toHaveText('Opened Image to image')
  await page.getByRole('button', { name: 'Use template' }).click()
  await expect(status).toHaveText('Opened Image to image')
  await page.getByRole('button', { name: 'Blank workflow' }).click()
  await expect(status).toHaveText('Blank workflow opened')
})

test('a group and the search narrow the tiles, and each group counts its templates', async ({
  page,
}) => {
  await page.goto('/#templates')
  const tiles = page.getByRole('listbox', { name: 'Templates' })
  const makes = page.getByRole('listbox', { name: 'Makes' })
  const families = page.getByRole('listbox', { name: 'Model family' })
  await expect(makes.getByRole('option', { name: 'Video 2' })).toBeVisible()
  await expect(families.getByRole('option', { name: 'No models 3' })).toBeVisible()
  const allCount = await tiles.getByRole('option').count()

  await makes.getByRole('option', { name: /Video/ }).click()
  await expect(tiles.getByRole('option')).toHaveText([/Text to video/, /Image to video/])
  // The selected template is hidden by the group, so the first shown one is explained.
  await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText('Text to video')
  await page.keyboard.press('ArrowDown')
  await expect(makes.getByRole('option', { name: /Audio/ })).toHaveAttribute('aria-selected', 'true')
  await expect(tiles.getByRole('option')).toHaveText([/Song from lyrics/])

  await families.getByRole('option', { name: /SDXL/ }).click()
  await expect(makes.getByRole('option', { selected: true })).toHaveCount(0)
  await expect(tiles.getByRole('option')).toHaveCount(3)

  // A search looks through every template, whatever group was chosen; a group chosen afterwards narrows it.
  const search = page.getByRole('searchbox', { name: 'Search templates' })
  await search.fill('to image')
  await expect(makes.getByRole('option', { name: /All/ })).toHaveAttribute('aria-selected', 'true')
  await expect(tiles.getByRole('option')).toHaveText([/Text to image/, /Image to image/, /Sketch to image/])
  await families.getByRole('option', { name: /SD 1\.5/ }).click()
  await expect(tiles.getByRole('option')).toHaveText([/Text to image/, /Image to image/])
  await search.fill('to image, sketch')
  await expect(families.getByRole('option', { name: /SD 1\.5/ })).toHaveAttribute('aria-selected', 'true')
  await search.fill('')
  await makes.getByRole('option', { name: /Video/ }).click()
  await search.fill('sketch')
  await expect(tiles.getByRole('option')).toHaveText([/Sketch to image/])
  await search.fill('zebra')
  await expect(tiles).toHaveCount(0)
  await expect(page.getByText('No template matches. Try other words or another group.')).toBeVisible()
  await page.getByRole('button', { name: 'Clear template search' }).click()
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await expect(tiles.getByRole('option')).toHaveCount(allCount)
  await expect(page.getByRole('button', { name: 'Clear template search' })).toBeHidden()
})

test('a tile shows what is left to download, then how far it is, and a template without a picture shows its workflow', async ({
  page,
}) => {
  await page.goto('/#templates')
  const tiles = page.getByRole('listbox', { name: 'Templates' })
  const ready = tiles.getByRole('option', { name: /Text to image/ })
  const missing = tiles.getByRole('option', { name: /Inpaint a region/ })
  const downloading = tiles.getByRole('option', { name: /Portrait with a control picture/ })
  const drawn = tiles.getByRole('option', { name: /Run a workflow over a list/ })

  await expect(ready.locator('.dinkster-template-mark')).toHaveCount(0)
  await expect(missing.locator('.dinkster-template-mark')).toHaveText('6.4 GB')
  await expect(downloading.locator('.dinkster-template-mark')).toHaveText('41%')
  const line = await downloading.locator('.dinkster-template-progress').boundingBox()
  const picture = await downloading.locator('.dinkster-template-picture').boundingBox()
  expect(Math.abs(line!.width / picture!.width - 0.41)).toBeLessThan(0.01)
  await expect(drawn.locator('canvas')).toHaveCount(1)
  await expect(drawn.locator('img')).toHaveCount(0)

  // The detail of a template with missing models lists each one and offers their download.
  const needs = page.getByRole('region', { name: 'Needs' })
  await expect(needs).toContainText('1 of 3 on this computer')
  await expect(needs.getByRole('listitem')).toHaveText([
    /sd_xl_base_1\.0\.safetensors.*6\.9 GB.*Here/,
    /sd_xl_inpaint_0\.1\.safetensors.*5\.1 GB.*Missing/,
    /sdxl_vae\.safetensors.*1\.3 GB.*Missing/,
  ])
  await page.getByRole('button', { name: /Download 2 models/ }).click()
  await expect(missing.locator('.dinkster-template-mark')).toHaveText('12%')
  await expect(page.getByRole('button', { name: /Download 2 models/ })).toHaveCount(0)
  const progress = page.locator('.dinkster-template-download')
  await expect(progress).toContainText('Downloading 2 models, 12%')
  await expect(needs.locator('.dinkster-template-model-state')).toHaveText(['Here', 'Downloading', 'Downloading'])
  const track = await progress.locator('.dinkster-template-download-track').boundingBox()
  const filled = await progress.locator('.dinkster-template-progress').boundingBox()
  expect(Math.abs(filled!.width / track!.width - 0.12)).toBeLessThan(0.01)
  await progress.getByRole('button', { name: 'Stop' }).click()
  await expect(progress).toHaveCount(0)
  await expect(missing.locator('.dinkster-template-mark')).toHaveText('6.4 GB')
  await expect(page.getByRole('button', { name: /Download 2 models/ })).toBeVisible()
  await expect(needs.locator('.dinkster-template-model-state')).toHaveText(['Here', 'Missing', 'Missing'])

  // The switch shows the workflow in place of the result.
  const view = page.locator('.dinkster-template-detail .dinkster-template-picture')
  await expect(view.locator('img')).toHaveCount(1)
  await page.getByRole('tab', { name: 'Workflow' }).click()
  await expect(view.locator('canvas')).toHaveCount(1)
  await expect(view.locator('img')).toHaveCount(0)
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('tab', { name: 'Result' })).toHaveAttribute('aria-selected', 'true')
  await expect(view.locator('img')).toHaveCount(1)
})

test('without a model folder the page offers Storage, and without templates it still offers a blank workflow', async ({ page }) => {
  await page.goto('/#templates')
  const state = page.getByRole('combobox', { name: 'State' })
  await chooseOption(state, 'No model folder')
  const needs = page.getByRole('region', { name: 'Needs' })
  await expect(needs).toContainText('0 of 3 on this computer')
  await expect(needs.getByRole('listitem')).toHaveText([
    /sd_xl_base_1\.0\.safetensors.*Missing/,
    /sd_xl_inpaint_0\.1\.safetensors.*Missing/,
    /sdxl_vae\.safetensors.*Missing/,
  ])
  await expect(page.getByRole('button', { name: /Download \d+ models?/ })).toHaveCount(0)
  await expect(page.getByText('No model folder yet', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Open Storage' }).click()
  await expect(page.getByRole('status').last()).toHaveText('Storage opened')

  await chooseOption(state, 'No templates')
  await expect(page.getByRole('listbox', { name: 'Makes' }).getByRole('option')).toHaveText(['All0'])
  await expect(page.getByRole('listbox', { name: 'Model family' })).toHaveCount(0)
  await expect(page.getByText('No templates yet', { exact: true })).toBeVisible()
  await expect(page.locator('.dinkster-template-detail')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Use template' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Blank workflow' }).click()
  await expect(page.getByRole('status').last()).toHaveText('Blank workflow opened')

  await chooseOption(state, 'Ready')
  await expect(page.getByRole('button', { name: /Download 2 models/ })).toBeVisible()
  await expect(needs).toContainText('1 of 3 on this computer')
})
