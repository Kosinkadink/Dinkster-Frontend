import { expect, test } from '../../e2e/shared-class-test.js'
import axe from 'axe-core'

test('installation fact help opens by click or keyboard and dismisses without hover tips', async ({ page }) => {
  await page.goto('/#projects')
  await page.getByRole('button', { name: 'Installations', exact: true }).click()
  const facts = page.getByRole('group', { name: 'About this installation', exact: true })
  const help = facts.getByRole('button', { name: 'Context help', exact: true })
  const tip = page.getByRole('tooltip')
  const explanation = 'Installed software, including any shared software store. Models, outputs and workflows are not counted.'
  await page.clock.install()
  for (const installation of ['Stable', 'Nightly']) {
    await page.getByRole('gridcell').filter({ has: page.getByText(installation, { exact: true }) }).click()
    await help.hover()
    await page.clock.fastForward(2000)
    await expect(tip).toHaveCount(0)
    await help.click()
    await expect(help).toHaveAttribute('aria-expanded', 'true')
    await expect(tip).toHaveText(explanation)
    await page.clock.fastForward(2000)
    await expect(tip).toHaveCount(1)
    await help.click()
    await expect(tip).toHaveCount(0)
    for (const key of ['Enter', 'Space']) {
      await help.focus()
      await help.press(key)
      await expect(tip).toHaveText(explanation)
      await page.keyboard.press('Escape')
      await expect(tip).toHaveCount(0)
      await expect(help).toBeFocused()
    }
    await help.click()
    await facts.getByText('Engine host', { exact: true }).click()
    await expect(tip).toHaveCount(0)
    await expect(help).toHaveAttribute('aria-expanded', 'false')
  }
})

test('path disclosures preserve their label and copy the whole value without changing editable paths', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const full = '/home/sam/workspaces/generation-projects/shared-installations/dinkster/nightly'
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/#tooltips')
    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
    const facts = page.getByRole('group', { name: 'Folder paths', exact: true })
    const path = facts.locator('code').first()
    const trigger = facts.getByRole('button', { name: full, exact: true })
    await trigger.evaluate((element) => { element.style.width = '220px' })
    await expect(path.locator('[aria-hidden="true"]')).toHaveText('.../dinkster/nightly')
    const gap = await trigger.evaluate((element) => {
      const label = element.querySelector('.dinkster-path [aria-hidden="true"]')!
      const range = document.createRange()
      range.selectNodeContents(label)
      return element.querySelector('.dinkster-icon')!.getBoundingClientRect().left - range.getBoundingClientRect().right
    })
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(4.5)
    await trigger.evaluate((element) => { element.style.width = '' })
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(path.getByText(/^(\/home(?:\/[^/]+)*\/)?\.\.\..*\/nightly$/).filter({ visible: true })).toBeVisible()
    const label = (await path.textContent())!
    await page.getByRole('button', { name: 'Workflow overview', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(trigger).toBeFocused()
    await trigger.press('Enter')
    const disclosure = page.getByRole('dialog', { name: full, exact: true })
    await expect(disclosure).toBeVisible()
    await expect(trigger).toHaveCSS('border-color', 'rgb(50, 230, 197)')
    await expect(disclosure.locator('code')).toHaveText(full)
    await expect(disclosure.locator('code')).toHaveCSS('font-family', /Noto Sans Mono/)
    const copy = disclosure.getByRole('button', { name: 'Copy', exact: true })
    await expect(copy).toBeFocused()
    await expect(copy).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const copyGap = await copy.evaluate((button) => {
      const label = button.querySelector('[role="status"]')!
      const range = document.createRange()
      range.selectNodeContents(label)
      return range.getBoundingClientRect().left - button.querySelector('.dinkster-icon')!.getBoundingClientRect().right
    })
    expect(copyGap).toBeGreaterThanOrEqual(0)
    expect(copyGap).toBeLessThanOrEqual(8.5)
    await copy.click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full)
    await expect(copy).toHaveText('Copy')
    await expect(path).toHaveText(label)
    const box = (await disclosure.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    await page.keyboard.press('Escape')
    await expect(disclosure).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await trigger.click()
    await expect(disclosure).toBeVisible()
    await trigger.click()
    await expect(disclosure).toHaveCount(0)
    await trigger.click()
    await page.getByRole('button', { name: 'Workflow', exact: true }).click()
    await expect(disclosure).toHaveCount(0)
    await path.evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
    })
    await page.keyboard.press('Control+c')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full)
    const line = (await path.boundingBox())!
    expect(line.height).toBeLessThanOrEqual(await path.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight)))
    await facts.getByRole('button', { name: '/dk', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '/dk', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    for (const value of [
      'C:\\Users\\sam\\workspaces\\shared-installations\\dinkster\\models',
      '/models/this-destination-folder-name-is-longer-than-the-disclosure-on-small-screens-and-still-needs-to-be-copied-in-full',
    ]) {
      await facts.getByRole('button', { name: value, exact: true }).click()
      const detail = page.getByRole('dialog', { name: value, exact: true })
      await expect(detail.locator('code')).toHaveText(value)
      await detail.getByRole('button', { name: 'Copy', exact: true }).click()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value)
      expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
      await page.keyboard.press('Escape')
    }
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

test('a long path disclosure stays inside a short viewport and Escape keeps its containing dialog open', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 390, height: 480 })
  await page.goto('/#tooltips')
  const value = `/studio/${`archive/${'W'.repeat(90)}/paintings/`.repeat(40)}models`
  await page.getByRole('textbox', { name: 'Editable folder', exact: true }).fill(value)
  await page.getByRole('button', { name: 'Path in a dialog', exact: true }).click()
  const parent = page.getByRole('dialog', { name: 'Path in a dialog', exact: true })
  const trigger = parent.getByRole('button', { name: value, exact: true })
  await trigger.click()
  const detail = page.getByRole('dialog', { name: value, exact: true })
  const bounds = (await detail.boundingBox())!
  expect(bounds.y).toBeGreaterThanOrEqual(0)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(480)
  const text = detail.locator('.dinkster-pointer-choice-message')
  expect(await text.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  for (const fraction of [0, 0.37, 1]) {
    await text.evaluate((element, fraction) => { element.scrollTop = (element.scrollHeight - element.clientHeight) * fraction }, fraction)
    const rail = (await detail.locator('.dinkster-scrollbar[data-axis="y"]').boundingBox())!
    const parts = await text.locator('.dinkster-path-component').evaluateAll((elements) => elements.map(element => element.getBoundingClientRect().right))
    expect(Math.max(...parts)).toBeLessThanOrEqual(rail.x)
  }
  await text.evaluate((element) => { element.scrollTop = 0 })
  await text.hover()
  await page.mouse.wheel(0, 400)
  await expect.poll(() => text.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await detail.getByRole('button', { name: 'Copy', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value)
  await page.keyboard.press('Escape')
  await expect(detail).toHaveCount(0)
  await expect(parent).toBeVisible()
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(parent).toHaveCount(0)
})

test('download folder choices keep their field width when paths have free-space details', async ({ page }) => {
  for (const width of [390, 720]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/?downloadState=ready#model-downloads')
    const dialog = page.getByRole('dialog', { name: 'Download models', exact: true })
    const chooser = dialog.getByRole('combobox', { name: 'Save to', exact: true })
    await chooser.evaluate((element) => { element.style.width = '180px' })
    await chooser.click()
    const list = page.getByRole('listbox')
    const fieldBounds = (await chooser.boundingBox())!
    const listBounds = (await page.locator('.dinkster-select-list').boundingBox())!
    expect(Math.abs(listBounds.width - fieldBounds.width)).toBeLessThanOrEqual(1)
    const portable = list.getByRole('option').filter({ hasText: 'Portable models' })
    await expect(portable).toContainText('/media/portable/models')
    await expect(portable).toContainText('200 MB free')
    await portable.click()
    await expect(chooser).toHaveText('Portable models')
    await expect(list).toHaveCount(0)
  }
})

test('folder choices keep names closed, show whole paths open and copy through a separate plain path', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const unix = '/studio/client-projects/retained-source-footage/portrait-session/archive/checkpoints'
  const windows = 'C:\\Users\\sam\\workspaces\\shared-installations\\dinkster\\models'
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('about:blank')
    await page.goto('/#tooltips')
    const chooser = page.getByRole('combobox', { name: 'Folder choices', exact: true })
    const path = page.locator('.dinkster-path-field[data-plain] > button')
    await expect(chooser).toHaveText('Portraits')
    const choiceBounds = (await chooser.boundingBox())!
    const pathBounds = (await path.boundingBox())!
    expect(pathBounds.y).toBeGreaterThanOrEqual(choiceBounds.y + choiceBounds.height)
    expect(pathBounds.width).toBeGreaterThanOrEqual(choiceBounds.width - 1)
    await chooser.click()
    const options = page.getByRole('listbox').getByRole('option')
    await expect(options.nth(0)).toHaveText(`Portraits${unix}`)
    await expect(options.nth(1)).toHaveText(`Models${windows}`)
    await expect(options.nth(2)).toHaveText('Ask each time')
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true')
    await expect(options.locator('button')).toHaveCount(0)
    for (const option of await options.all()) {
      expect(await option.evaluate((row) => {
        const bounds = row.getBoundingClientRect()
        return [...row.querySelectorAll('.dinkster-canvas-list-label, .dinkster-select-path')].every((text) => {
          const content = text.getBoundingClientRect()
          return content.top >= bounds.top && content.bottom <= bounds.bottom && text.scrollWidth <= text.clientWidth
        })
      })).toBe(true)
    }
    await options.nth(1).click()
    await expect(chooser).toHaveText('Models')
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await expect(path).toHaveCSS('border-width', '0px')
    await expect(path).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await path.click()
    await page.mouse.move(width - 1, 999)
    await expect(path).toHaveCSS('color', 'rgb(50, 230, 197)')
    const popup = page.getByRole('dialog', { name: windows, exact: true })
    await popup.getByRole('button', { name: 'Copy', exact: true }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(windows)
    await page.keyboard.press('Escape')
    await expect(path).toBeFocused()
    await chooser.focus()
    await chooser.press('ArrowDown')
    await chooser.press('End')
    await chooser.press('Enter')
    await expect(chooser).toHaveText('Ask each time')
    await expect(path).toHaveCount(0)
  }
})

test('path fitting keeps whole trailing folders before adding the leading folders', async ({ page }) => {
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
    [linux, 20, '.../home/project'],
    [linux, 17, '.../home/project'],
    [linux, 16, '.../home/project'],
    [linux, 11, '.../project'],
    [linux, 9, 'project'],
    [linux, 6, '...ect'],
    [windows, 33, 'C:\\Users\\...\\installations\\models'],
    [windows, 30, '...\\installations\\models'],
    [windows, 20, 'C:\\Users\\...\\models'],
    [windows, 12, '...\\models'],
    ['alpha/beta/gamma/delta/end', 19, '.../gamma/delta/end'],
    ['alpha/beta/gamma/delta/end', 24, '.../beta/gamma/delta/end'],
    ['/unusually-long-first/a/end', 14, '.../a/end'],
    ['/home/kosin/project/', 18, '.../kosin/project/'],
    ['/a/b/c/d/e', 10, '/a/b/c/d/e'],
    ['/home/very-long-destination', 12, '...stination'],
  ]
  for (const [value, columns, expected] of cases) {
    await input.fill(value)
    await page.getByRole('button', { name: 'Workflow', exact: true }).focus()
    await display.evaluate((element, width) => {
      element.style.width = `calc(${width}ch + 0.1px)`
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

test('latest outputs fit their tiles and hide and show per project', async ({ page }) => {
  await page.goto('/#projects')
  const outputs = page.getByRole('region', { name: 'Latest outputs' })
  const picture = outputs.getByRole('button', { name: /Output 1/ }).locator('img')
  await expect(picture).toBeVisible()
  await picture.evaluate((image: HTMLImageElement) => image.decode())
  await expect(picture).toHaveCSS('object-fit', 'contain')
  expect(await picture.evaluate((image) => {
    const tile = image.closest('button')!
    return [tile.clientWidth - image.clientWidth, tile.clientHeight - image.clientHeight]
  })).toEqual([0, 0])
  await outputs.getByRole('button', { name: 'Hide', exact: true }).click()
  await expect(outputs.getByRole('button', { name: 'Show', exact: true })).toBeVisible()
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
  await expect(page.getByText(/Deleted projects/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Restore', exact: true })).toHaveCount(0)
  await page.getByRole('option', { name: /Default/ }).click()
  await page.getByRole('button', { name: 'Project actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0)
})
