import { expect, test } from '../../e2e/shared-class-test.js'

test('folder browser keeps keyboard navigation and place menus separate from choosing', async ({
  page,
}) => {
  await page.goto('/#choose-folder')
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const path = dialog.getByRole('textbox', { name: 'Folder path' })
  const breadcrumbs = dialog.getByRole('group', { name: 'Folder path' })
  await expect(path).toHaveCount(0)
  await expect(breadcrumbs).toHaveText('Homesamdinkster')
  const list = dialog.getByRole('group', { name: 'Folders', exact: true })
  await list.focus()
  await expect(
    list.getByRole('button', { name: 'cpu-test', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(
    list.getByRole('button', { name: 'models', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(breadcrumbs).toHaveText('Homesamdinkstermodels')
  await expect(list).toBeFocused()
  await page.keyboard.press('Backspace')
  await expect(breadcrumbs).toHaveText('Homesamdinkster')
  await expect(
    list.getByRole('button', { name: 'cpu-test', exact: true }),
  ).toBeFocused()
  await expect(
    dialog.getByRole('group', { name: 'Places', exact: true }),
  ).toBeVisible()
  await dialog
    .getByRole('group', { name: 'Places', exact: true })
    .getByRole('button')
    .filter({ hasText: '/mnt/fast' })
    .click()
  await expect(breadcrumbs).toHaveText('/mnt/fast')
  await page.setViewportSize({ width: 390, height: 844 })
  const places = dialog.getByRole('combobox', { name: 'Places' })
  await places.click()
  await expect(dialog.getByRole('listbox')).toContainText('212 GB free')
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('listbox')).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await places.click()
  await dialog.getByRole('option').filter({ hasText: 'Home' }).click()
  await expect(breadcrumbs).toHaveText('Home')
  await places.click()
  await dialog.getByRole('heading', { name: 'Choose folder' }).click()
  await expect(dialog.getByRole('listbox')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Type a folder path' }).click()
  await expect(path).toHaveValue('/home')
  await path.press('Escape')
  await expect(path).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await places.click()
  await dialog.getByRole('option').filter({ hasText: '/mnt/fast' }).click()
  await dialog.getByRole('button', { name: 'Type a folder path' }).click()
  await expect(path).toHaveValue('/mnt/fast')
  await path.fill('/missing')
  await path.press('Enter')
  await expect(path).toHaveValue('/missing')
  await expect(dialog.getByRole('alert')).toHaveText(
    'This folder does not exist.',
  )
  await expect(
    list.getByRole('button', { name: 'datasets', exact: true }),
  ).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: 'Choose "fast"', exact: true }),
  ).toBeEnabled()
  await dialog
    .getByRole('button', { name: 'Choose "fast"', exact: true })
    .click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'This folder does not exist.',
  )
  await expect(page.getByLabel('Chosen folder')).toHaveText('')
  await path.fill('/mnt/fast')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(
    dialog.getByRole('button', { name: 'Choose "fast"', exact: true }),
  ).toBeEnabled()
  await path.fill('/mnt/small')
  await path.press('Enter')
  await expect(path).toHaveCount(0)
  await expect(breadcrumbs).toHaveText('/mnt/small')
  await expect(list).toHaveText('No folders here.')
  await dialog.getByRole('button', { name: 'Type a folder path' }).click()
  await path.fill('/discarded')
  await page.keyboard.press('Escape')
  await expect(path).toHaveCount(0)
  await expect(breadcrumbs).toHaveText('/mnt/small')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByLabel('Chosen folder')).toHaveText('')
})
