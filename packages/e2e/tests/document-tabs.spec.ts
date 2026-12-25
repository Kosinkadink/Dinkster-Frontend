/**
 * Document tabs: a page kind that opens one tab per document and brings its
 * tabs back after a reload. Uses the test-only note kind that test builds
 * register (packages/app/test/fixtures/note-document.tsx). Client-only.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, appViewTest as test } from './fixtures.js'

const strip = (page: Page): Locator => page.getByTestId('tab-bar')
const tab = (page: Page, title: string): Locator =>
  strip(page).locator('.tab', {
    has: page.locator('.tab-select', { hasText: title }),
  })
const note = (page: Page, title: string): Locator =>
  page.getByRole('tabpanel').getByRole('textbox', { name: title })

const openNote = (page: Page, title: string): Promise<void> =>
  page.evaluate((title) => {
    window.__dinksterTest!.app.pages.open('test-note', title)
  }, title)

test('two document tabs come back after a reload with their text, titles, order, saved state and focus', async ({
  page,
}) => {
  await page.goto('/')
  await expect(strip(page).locator('.tab')).toHaveCount(2)

  await openNote(page, 'Alpha')
  await note(page, 'Alpha').fill('first note')
  await openNote(page, 'Beta')
  await note(page, 'Beta').fill('second note')
  // Save goes to the active document only. Text fields keep their own keys.
  await tab(page, 'Alpha').locator('.tab-select').click()
  await page.keyboard.press('ControlOrMeta+s')
  await expect(tab(page, 'Alpha').locator('.tab-dirty')).toHaveCount(0)
  await expect(tab(page, 'Beta').locator('.tab-dirty')).toHaveCount(1)
  const titles = ['Basic', 'Subgraph', 'Alpha', 'Beta']
  await expect(strip(page).locator('.tab-select')).toHaveText(titles)

  await page.reload()
  await expect(strip(page).locator('.tab-select')).toHaveText(titles)
  await expect(tab(page, 'Alpha').locator('.tab-select')).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(note(page, 'Alpha')).toHaveValue('first note')
  await expect(tab(page, 'Alpha').locator('.tab-dirty')).toHaveCount(0)
  await expect(tab(page, 'Beta').locator('.tab-dirty')).toHaveCount(1)
  await tab(page, 'Beta').locator('.tab-select').click()
  await expect(note(page, 'Beta')).toHaveValue('second note')

  // A closed document stays closed after the next reload.
  await tab(page, 'Beta').click({ button: 'middle' })
  await page
    .getByRole('dialog', { name: 'Close "Beta"?' })
    .getByRole('button', { name: 'Close and discard' })
    .click()
  await page.reload()
  await expect(strip(page).locator('.tab-select')).toHaveText([
    'Basic',
    'Subgraph',
    'Alpha',
  ])
})
