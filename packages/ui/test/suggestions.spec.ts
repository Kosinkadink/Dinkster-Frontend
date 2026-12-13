import { expect, test } from '@playwright/test'

test('suggestions keep typing focus through navigation, composition, acceptance and status changes', async ({ page }) => {
  await page.goto('/#suggestions')
  const prompt = page.getByRole('combobox', { name: 'Prompt', exact: true })
  const list = page.getByRole('listbox', { name: 'Text suggestions', exact: true })
  await prompt.click()
  await expect(list.getByRole('option')).toHaveCount(3)
  await expect(prompt).toBeFocused()
  await prompt.press('ArrowDown')
  await expect(list.getByRole('option', { selected: true })).toHaveText('Quiet landscapeLoRA')
  await prompt.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(prompt).toHaveValue('embedding:')
  await expect(list).toBeVisible()
  await prompt.press('Enter')
  await expect(prompt).toHaveValue('Quiet landscape')
  await expect(list).toHaveCount(0)
  await expect(prompt).toBeFocused()
  await prompt.fill('embedding:')
  await list.getByRole('option').first().click()
  await expect(prompt).toHaveValue('Portrait lighting')
  await expect(prompt).toBeFocused()
  await expect(list).toHaveCount(0)
  await prompt.fill('embedding:')
  await prompt.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(prompt).toBeFocused()

  const example = page.getByRole('combobox', { name: 'Example', exact: true })
  for (const [label, message] of [
    ['Loading', 'Loading suggestions...'],
    ['Empty', 'No suggestions.'],
    ['Error', 'Suggestions could not be loaded.'],
  ] as const) {
    await example.click()
    await page.getByRole('option', { name: label, exact: true }).click()
    await prompt.click()
    await expect(list).toHaveAttribute('aria-busy', String(label === 'Loading'))
    await expect(page.getByTestId('suggestion-surface')).toContainText(message)
    if (label === 'Error') {
      const status = page.getByTestId('suggestion-surface').getByRole('status')
      await expect(status).toMatchAriaSnapshot('- status: Suggestions could not be loaded.')
      await expect(status.locator('svg[aria-hidden="true"]')).toBeVisible()
      await expect(page.getByTestId('suggestion-surface').getByRole('button')).toHaveCount(0)
    }
    await expect(prompt).toBeFocused()
    await prompt.press('Escape')
  }
  await example.click()
  await page.getByRole('option', { name: 'Long list', exact: true }).click()
  await prompt.click()
  for (let index = 0; index < 39; index++) await prompt.press('ArrowDown')
  await expect(list.getByRole('option', { selected: true })).toHaveText('Portrait lighting 40Embedding')
  await expect(list.getByRole('option').last()).toBeInViewport()
  await prompt.press('Tab')
  await expect(prompt).toHaveValue('Portrait lighting 40')
  await expect(prompt).toBeFocused()
  await expect(list).toHaveCount(0)
})
