import { expect, test } from '../../e2e/shared-class-test.js'
import axe from 'axe-core'

test('shortened paths reveal and copy their full value without wrapping', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const full = '/home/sam/workspaces/generation-projects/shared-installations/dinkster/nightly'
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/#tooltips')
    const facts = page.getByRole('group', { name: 'Folder paths', exact: true })
    const path = facts.locator('code').first()
    const short = facts.locator('code').last()
    await expect(path).toHaveAttribute('data-tooltip-label', full)
    await expect(path.getByText(/^(\/home(?:\/[^/]+)*\/)?\.\.\..*\/nightly$/).filter({ visible: true })).toBeVisible()
    await path.hover()
    await expect(page.getByRole('tooltip')).toHaveText(full)
    await expect(page.getByRole('tooltip').getByText(full, { exact: true })).toHaveCSS('font-family', /Noto Sans Mono/)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await page.getByRole('button', { name: 'Memory details', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(path).toBeFocused()
    await expect(page.getByRole('tooltip')).toHaveText(full)
    await path.evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
    })
    await page.keyboard.press('Control+c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full)
    await page.keyboard.press('Escape')
    await short.hover()
    await expect(short).not.toHaveAttribute('data-tooltip-label')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    const box = (await path.boundingBox())!
    expect(box.height).toBeLessThanOrEqual(await path.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight)))
    const input = page.getByRole('textbox', { name: 'Editable folder', exact: true })
    const edited = `${full}/${'asymmetric-parent/'.repeat(12)}another-asymmetric-folder`
    await input.fill(edited)
    await expect(input).toHaveValue(edited)
    await input.press('Control+a')
    await input.press('Control+c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(edited)
    await page.getByRole('button', { name: 'Workflow', exact: true }).focus()
    const display = page.locator('.dinkster-path-input-display')
    await expect(display).toBeVisible()
    await expect(display.locator('[aria-hidden="true"]').last()).toHaveText(/^(\/home(?:\/[^/]+)*\/)?\.\.\..*\/another-asymmetric-folder$/)
    await input.hover()
    await expect(page.getByRole('tooltip')).toHaveText(edited)
    await expect(page.getByRole('tooltip').getByText(edited, { exact: true })).toHaveCSS('font-family', /Noto Sans Mono/)
    await input.focus()
    await expect(display).toBeHidden()
    await expect(input).toHaveValue(edited)
    await input.fill('/dk')
    await page.getByRole('button', { name: 'Workflow', exact: true }).focus()
    await expect(display.locator('[aria-hidden="true"]').last()).toHaveText('/dk')
  }
})

test('path fitting keeps whole folders in destination, root, tail, head order', async ({ page }) => {
  await page.goto('/#tooltips')
  await page.evaluate(() => document.fonts.ready)
  const input = page.getByRole('textbox', { name: 'Editable folder', exact: true })
  const display = page.locator('.dinkster-path-input-display .dinkster-path')
  const visible = display.locator(':scope > span').last()
  const linux = '/home/kosin/comfy-vibe-station/lanes/projects-path/live-installations-20261130T1458Z/home/project'
  const windows = 'C:\\Users\\kosin\\workspaces\\installations\\models'
  const cases: readonly [string, number, string][] = [
    [linux, 200, linux],
    [linux, 40, '/home/kosin/.../home/project'],
    [linux, 22, '/home/.../home/project'],
    [linux, 20, '/home/.../project'],
    [linux, 17, '/home/.../project'],
    [linux, 16, '.../home/project'],
    [linux, 11, '.../project'],
    [linux, 9, 'project'],
    [linux, 6, '...ect'],
    [windows, 33, 'C:\\Users\\...\\installations\\models'],
    [windows, 30, 'C:\\Users\\kosin\\...\\models'],
    [windows, 20, 'C:\\Users\\...\\models'],
    [windows, 12, '...\\models'],
    ['alpha/beta/gamma/delta/end', 19, 'alpha/.../delta/end'],
    ['alpha/beta/gamma/delta/end', 24, 'alpha/beta/.../delta/end'],
    ['/unusually-long-first/a/end', 14, '.../a/end'],
    ['/home/kosin/project/', 18, '/home/.../project/'],
    ['/a/b/c/d/e', 10, '/a/b/c/d/e'],
    ['/home/very-long-destination', 12, '...stination'],
  ]
  for (const [value, columns, expected] of cases) {
    await input.fill(value)
    await page.getByRole('button', { name: 'Workflow', exact: true }).focus()
    await display.evaluate((element, width) => {
      const measure = element.querySelector('.dinkster-path-measure')!
      measure.textContent = '0'
      element.style.width = `${measure.getBoundingClientRect().width * width + 0.1}px`
      element.style.maxWidth = 'none'
    }, columns)
    await expect(visible, `${value} at ${columns} columns`).toHaveText(expected)
  }
})

test('installation row cancellation stays separate from pointer and keyboard selection', async ({ page }) => {
  for (const width of [1280, 390]) {
    for (const activation of ['Enter', 'Space', 'pointer']) {
      await page.setViewportSize({ width, height: 1000 })
      await page.goto('about:blank')
      await page.goto('/#projects')
      await page.getByRole('button', { name: 'Installations', exact: true }).click()
      const grid = page.getByRole('grid', { name: 'Installations', exact: true })
      const stable = grid.getByRole('row').filter({ hasText: 'Stable' })
      const nightly = grid.getByRole('row').filter({ hasText: 'Nightly' })
      const detail = page.getByRole('heading', { level: 2 })
      const cancel = grid.getByRole('button', { name: 'Cancel Nightly restore', exact: true })
      await expect(nightly.getByRole('progressbar', { name: 'Nightly restore' })).toHaveAttribute('aria-valuenow', '0.42')
      if (activation === 'Enter') {
        await page.addScriptTag({ content: axe.source })
        expect(await page.evaluate(async () =>
          (await (window as unknown as { axe: typeof axe }).axe.run(document.querySelector('[role="grid"]')!, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
          })).violations.map(({ id }) => id),
        )).toEqual([])
      }
      await expect(stable).toHaveAttribute('aria-selected', 'true')
      await nightly.getByRole('gridcell').first().click()
      await expect(nightly).toHaveAttribute('aria-selected', 'true')
      if (width === 1280) await expect(detail).toHaveText('Nightly')
      await page.keyboard.press('Home')
      await expect(stable.getByRole('gridcell').first()).toBeFocused()
      await expect(stable).toHaveAttribute('aria-selected', 'true')
      if (width === 1280) await expect(detail).toHaveText('Stable')
      await page.keyboard.press('End')
      await expect(nightly.getByRole('gridcell').first()).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(cancel).toBeFocused()
      await page.keyboard.press('ArrowUp')
      await expect(stable.getByRole('gridcell').first()).toBeFocused()
      await expect(nightly).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowRight')
      await expect(cancel).toBeFocused()
      await page.keyboard.press('ArrowLeft')
      await expect(nightly.getByRole('gridcell').first()).toBeFocused()
      await page.keyboard.press('ArrowUp')
      await expect(stable.getByRole('gridcell').first()).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(cancel).toBeFocused()
      if (activation === 'pointer') await cancel.click()
      else await page.keyboard.press(activation)
      await expect(cancel).toBeDisabled()
      await expect(nightly.getByRole('gridcell').first()).toBeFocused()
      await expect(nightly).toContainText('Cancelling restore')
      await expect(stable).toHaveAttribute('aria-selected', 'true')
      if (width === 1280) await expect(detail).toHaveText('Stable')
    }
  }
})

test('Start with keeps its choice across measured-width row and shared dropdown modes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/#projects')
  await page.getByText('Engine templates on', { exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Engine templates on' })).toBeChecked()
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Evening light')
  const row = page.getByRole('radiogroup', { name: 'Start with', exact: true })
  const dropdown = page.getByRole('combobox', { name: 'Start with', exact: true })
  await expect(row).toBeVisible()
  await row.getByRole('radio', { name: 'Empty', exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(row.getByRole('radio', { name: 'Template', exact: true })).toBeChecked()
  await page.setViewportSize({ width: 900, height: 900 })
  await expect(row).toBeVisible()
  await expect(dropdown).toHaveCount(0)

  // The same viewport can need the dropdown when its form has less room.
  const form = page.getByRole('textbox', { name: 'Name', exact: true }).locator('xpath=ancestor::form')
  await form.evaluate((element) => { element.style.maxWidth = '260px' })
  await expect(dropdown).toBeVisible()
  await expect(dropdown).toHaveText('Template')
  await form.evaluate((element) => { element.style.maxWidth = '' })
  await expect(row.getByRole('radio', { name: 'Template', exact: true })).toBeChecked()

  await page.setViewportSize({ width: 390, height: 900 })
  await expect(dropdown).toBeVisible()
  await dropdown.click()
  const options = page.getByRole('listbox', { name: 'Start with', exact: true })
  await expect(options.getByRole('option', { name: 'Template', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Home')
  await page.keyboard.press('Enter')
  await expect(options).toHaveCount(0)
  await expect(dropdown).toHaveText('Empty')
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Evening light')
  await page.setViewportSize({ width: 900, height: 900 })
  await expect(row.getByRole('radio', { name: 'Empty', exact: true })).toBeChecked()
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('status').last()).toHaveText('Created Evening light')
})

test('a form dialog tabs from Cancel to its action and Cancel dismisses it', async ({ page }) => {
  await page.goto('/#projects')
  await page.getByRole('button', { name: 'Project actions' }).click()
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Rename project' })
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  await expect(dialog).toBeVisible()
  await cancel.focus()
  await page.keyboard.press('Tab')
  await expect(save).toBeFocused()
  await cancel.click()
  await expect(dialog).toHaveCount(0)
})

test('a new project picks a template without losing the form and revokes it when templates turn off', async ({ page }) => {
  await page.goto('/#projects')
  await page.getByText('Engine templates on', { exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Engine templates on' })).toBeChecked()
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Evening light')
  await page.getByRole('radiogroup', { name: 'Start with', exact: true }).getByText('Template', { exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Template', exact: true })).toBeChecked()
  const choice = page.getByRole('group', { name: 'Template', exact: true })
  await expect(choice).toContainText('No template selected')
  await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeDisabled()
  await choice.getByRole('button', { name: 'Choose', exact: true }).click()
  const picker = page.getByTestId('templates-gallery')
  await expect(picker.getByRole('heading', { name: 'Choose a template', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(choice).toContainText('No template selected')
  await choice.getByRole('button', { name: 'Choose', exact: true }).click()
  await picker.getByRole('option', { name: /Text to image/ }).click()
  await picker.getByRole('button', { name: 'Use template', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(choice).toContainText('Text to image')
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Evening light')
  await choice.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(picker.getByRole('option', { name: /Text to image/ })).toHaveAttribute('aria-selected', 'true')
  await picker.getByRole('option', { name: /Image to image/ }).click()
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(choice).toContainText('Text to image')
  await choice.getByRole('button', { name: 'Change', exact: true }).click()
  const search = picker.getByRole('searchbox', { name: 'Search templates', exact: true })
  await search.fill('Image to image')
  await picker.getByRole('option', { name: /Image to image/ }).click()
  await search.focus()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(picker).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(choice).toContainText('Text to image')
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Evening light')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('status').last()).toHaveText('Created Evening light from generation/text-to-image')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await choice.getByRole('button', { name: 'Change', exact: true }).click()
  await page.getByText('Engine templates on', { exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Engine templates on' })).not.toBeChecked()
  await expect(picker).toHaveCount(0)
  await expect(choice).toHaveCount(0)
  await expect(page.getByRole('radio', { name: 'Template', exact: true })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: 'Empty', exact: true })).toBeChecked()
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('status').last()).toHaveText('Created Evening light')
})

test('the project list selects by pointer and arrow keys and the detail follows', async ({
  page,
}) => {
  await page.goto('/#projects')
  const list = page.getByRole('listbox', { name: 'Projects' })
  const detail = page.getByRole('heading', { level: 2 })
  await expect(detail).toHaveText('Film grain tests')
  await list.getByRole('option', { name: /Valley matte paintings/ }).click()
  await expect(detail).toHaveText('Valley matte paintings')
  await page.keyboard.press('ArrowDown')
  await expect(detail).toHaveText('Bookshop diorama')
  await expect(
    list.getByRole('option', { name: /Bookshop diorama/ }),
  ).toBeFocused()
  await page.keyboard.press('Home')
  await expect(detail).toHaveText('Film grain tests')
  await page.keyboard.press('End')
  await expect(detail).toHaveText('Default')

  await page.setViewportSize({ width: 390, height: 1000 })
  await page.goto('about:blank')
  await page.goto('/#projects')
  await list.getByRole('option', { name: /Film grain tests/ }).focus()
  await page.keyboard.press('ArrowDown')
  const selected = page
    .getByRole('listbox', { name: 'Projects', includeHidden: true })
    .getByRole('option', { name: /Teapot product shots/, includeHidden: true })
  const back = page.locator('.dinkster-projects-back button')
  await expect(detail).toHaveText('Teapot product shots')
  await expect(selected).toHaveAttribute('aria-selected', 'true')
  await expect(back).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(selected).toBeVisible()
  await expect(selected).toBeFocused()
  await list.getByRole('option', { name: /Bookshop diorama/ }).click()
  await expect(back).toBeFocused()
})

test("each fact's action ends at the right edge of the box that holds the fact", async ({
  page,
}) => {
  await page.goto('/#projects')
  const facts = page.getByRole('group', { name: 'About this project' })
  for (const [fact, action] of [
    ['Outputs', 'Show in folder'],
    ['Runs on', 'Change'],
  ] as const) {
    const term = page.getByRole('term').filter({ hasText: fact })
    const box = facts.locator('dl').filter({ has: term })
    const button = box.getByRole('button', { name: action, exact: true })
    await expect(button).toBeVisible()
    const outer = (await box.boundingBox())!
    const inner = (await button.boundingBox())!
    const termBox = (await term.boundingBox())!
    expect(Math.abs(inner.y + inner.height / 2 - (termBox.y + termBox.height / 2))).toBeLessThan(4)
    expect(outer.x + outer.width - (inner.x + inner.width)).toBeCloseTo(16, 0)
  }
})

test('latest outputs hide and show per project', async ({ page }) => {
  await page.goto('/#projects')
  const outputs = page.getByRole('region', { name: 'Latest outputs' })
  await expect(outputs.getByRole('button', { name: /Output 1/ })).toBeVisible()
  await outputs.getByRole('button', { name: 'Hide', exact: true }).click()
  await expect(outputs.getByText('Hidden on this page')).toBeVisible()
  await expect(outputs.getByRole('button', { name: /Output 1/ })).toHaveCount(0)
  await page.getByRole('option', { name: /Teapot product shots/ }).click()
  await expect(outputs.getByRole('button', { name: /Output 1/ })).toBeVisible()
  await page.getByRole('option', { name: /Film grain tests/ }).click()
  await outputs.getByRole('button', { name: 'Show', exact: true }).click()
  await expect(outputs.getByRole('button', { name: /Output 1/ })).toBeVisible()
})

test('deleting a project asks first, and the default project cannot be deleted', async ({
  page,
}) => {
  await page.goto('/#projects')
  await page.getByRole('button', { name: 'Project actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete "Film grain tests"?' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Project actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await dialog.getByRole('button', { name: 'Delete project' }).click()
  const list = page.getByRole('listbox', { name: 'Projects' })
  const detail = page.getByRole('heading', { level: 2 })
  await expect(list.getByRole('option', { name: /Film grain tests/ })).toHaveCount(0)
  await expect(detail).not.toHaveText('Film grain tests')
  await page.getByText('Deleted projects (3)').click()
  const deleted = page.getByRole('list', { name: 'Deleted projects (3)' })
  await deleted
    .getByRole('listitem')
    .filter({ hasText: 'Film grain tests' })
    .getByRole('button', { name: 'Restore' })
    .click()
  await expect(detail).toHaveText('Film grain tests')
  await expect(
    list.getByRole('option', { name: /Film grain tests/ }),
  ).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('option', { name: /Default/ }).click()
  await page.getByRole('button', { name: 'Project actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeDisabled()
})
