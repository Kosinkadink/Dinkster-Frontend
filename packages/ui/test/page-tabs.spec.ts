import { expect, test } from '../../e2e/shared-class-test.js'

test('the dirty dot and close icon share a pixel-aligned target in the tab row', async ({
  page,
}) => {
  await page.goto('/#page-tabs')
  await page.getByRole('textbox', { name: 'Board note' }).fill('Frame 43')
  const tab = page
    .locator('.tab')
    .filter({ has: page.getByRole('tab', { name: 'Board, unsaved changes' }) })
  const close = tab.getByRole('button', { name: 'Close Board', exact: true })
  const dot = (await tab.locator('.tab-dirty').boundingBox())!
  const button = (await close.boundingBox())!
  const icon = (await close.locator('svg').boundingBox())!
  const title = (await tab.locator('.tab-title').boundingBox())!
  const plus = (await page
    .getByRole('button', { name: 'New workflow', exact: true })
    .boundingBox())!
  expect(button.width).toBeGreaterThanOrEqual(32)
  expect(button.height).toBeGreaterThanOrEqual(32)
  expect(icon.x + icon.width / 2).toBe(dot.x + dot.width / 2)
  expect(icon.y + icon.height / 2).toBe(dot.y + dot.height / 2)
  expect(icon.y + icon.height / 2).toBe(title.y + title.height / 2)
  expect(icon.y + icon.height / 2).toBe(plus.y + plus.height / 2)
  expect(icon.x).toBe(Math.round(icon.x))
  expect(icon.y).toBe(Math.round(icon.y))
  await close.hover()
  await expect(tab.locator('.tab-dirty')).toBeHidden()
  await expect(close).toHaveCSS('opacity', '1')
  expect(await close.boundingBox()).toEqual(button)
  expect(await tab.locator('.tab-title').boundingBox()).toEqual(title)
  await page.mouse.move(0, 0)
  await page.getByRole('tab', { name: 'Board, unsaved changes' }).focus()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await expect(close).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab')).toHaveText(['Diner shot', 'Templates'])
})

test('pages open once, documents open again, and each keeps its data across selection', async ({
  page,
}) => {
  await page.goto('/#page-tabs')
  const tabs = page.getByRole('tab')
  await expect(tabs).toHaveText(['Diner shot', 'Templates', 'Board'])
  await page.getByRole('textbox', { name: 'Board note' }).fill('Frame 43')
  await expect(
    page.getByRole('tab', { name: 'Board, unsaved changes' }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Open Templates', exact: true })
    .click()
  await expect(page.getByRole('tabpanel')).toContainText('Image templates')
  await expect(tabs).toHaveCount(3)
  await page.getByRole('button', { name: 'Open Board', exact: true }).click()
  await expect(tabs).toHaveText(['Diner shot', 'Templates', 'Board', 'Board'])
  await expect(page.getByRole('textbox', { name: 'Board note' })).toHaveValue(
    'Frame 12',
  )
  await page.getByRole('tab', { name: 'Board, unsaved changes' }).click()
  await expect(page.getByRole('textbox', { name: 'Board note' })).toHaveValue(
    'Frame 43',
  )
  await page.getByRole('button', { name: 'Save note', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Save note', exact: true }),
  ).toBeDisabled()
  await expect(
    page.getByRole('tab', { name: 'Board', exact: true }),
  ).toHaveCount(2)
})

test('a template or blank workflow replaces the page in the same active position', async ({
  page,
}) => {
  await page.goto('/#page-tabs')
  await page.getByRole('tab', { name: 'Templates', exact: true }).click()
  await page
    .getByRole('button', { name: 'Use example template', exact: true })
    .click()
  await expect(page.getByRole('tab')).toHaveText([
    'Diner shot',
    'Teapot shots',
    'Board',
  ])
  await expect(
    page.getByRole('tab', { name: 'Teapot shots', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel')).toContainText(
    'Workflow editor example',
  )
  await page
    .getByRole('button', { name: 'Open Templates', exact: true })
    .click()
  await page
    .getByRole('button', { name: 'Blank workflow', exact: true })
    .click()
  await expect(page.getByRole('tab')).toHaveText([
    'Diner shot',
    'Teapot shots',
    'Board',
    'Untitled',
  ])
  await expect(
    page.getByRole('tab', { name: 'Untitled', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
})

test('pages omit workflow-only actions, close by keyboard, and close when disabled', async ({
  page,
}) => {
  await page.goto('/#page-tabs')
  await page
    .getByRole('tab', { name: 'Templates', exact: true })
    .click({ button: 'right' })
  await expect(
    page.getByRole('menuitem', { name: 'Close', exact: true }),
  ).toBeVisible()
  await expect(
    page
      .getByRole('menuitem')
      .filter({ hasText: /Share|Duplicate|Live previews|Queue/ }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(
    page.getByRole('tab', { name: 'Templates', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(
    page.getByRole('tab', { name: 'Board', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('Delete')
  await expect(page.getByRole('tab')).toHaveText(['Diner shot', 'Templates'])
  await expect(
    page.getByRole('tab', { name: 'Templates', exact: true }),
  ).toBeFocused()
  await page.getByText('Templates enabled', { exact: true }).click()
  await expect(
    page.getByRole('checkbox', { name: 'Templates enabled', exact: true }),
  ).not.toBeChecked()
  await expect(page.getByRole('tab')).toHaveText(['Diner shot'])
  await expect(
    page.getByRole('button', { name: 'Open Templates', exact: true }),
  ).toBeDisabled()
  await expect(page.getByRole('tabpanel')).toContainText('Diner shot')
  await page
    .getByRole('tab', { name: 'Diner shot', exact: true })
    .click({ button: 'right' })
  await expect(
    page.getByRole('menuitem', { name: 'Duplicate', exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('menuitem', { name: 'Share', exact: true }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')
})
