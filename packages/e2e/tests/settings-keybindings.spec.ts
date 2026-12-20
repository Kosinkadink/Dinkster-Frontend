import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, setShellRegion, waitForWorkspaceReady, mockProjectPacks } from './fixtures.js'
import { chooseOption } from '../choices.js'

const proofDir = process.env['DINKSTER_I18N_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

test.use({ seedWorkflows: false })

test.beforeEach(async ({ page }) => {
  await mockProjectPacks(page)
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'e2e', schemaWire: 2 }, packs: {}, nodes: {},
  } }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page, 0)
  await expect(page.getByTestId('settings-button')).toBeVisible()
})

test('settings opens in a dialog and search spans groups before opening as a tab', async ({ page }) => {
  await page.getByTestId('settings-button').click()
  const dialog = page.getByRole('region', { name: 'Settings', exact: true }).and(page.locator('.dinkster-settings'))
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Control+Comma')
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toHaveCount(1)
  await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('link', { name: 'General', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(dialog.getByRole('link', { name: 'Shortcuts', exact: true })).toBeVisible()
  const search = dialog.getByRole('combobox', { name: 'Search settings', exact: true })
  await expect(search).toBeFocused()
  await dialog.getByRole('link', { name: 'Shortcuts', exact: true }).click()
  const searchTop = (await search.boundingBox())!.y
  const content = dialog.locator('.dinkster-settings-content')
  await content.evaluate((element) => { element.scrollTop = element.scrollHeight })
  expect(await content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  expect((await search.boundingBox())!.y).toBe(searchTop)
  await search.fill('minimap')
  await expect(dialog.getByRole('link').and(dialog.locator('[aria-current]'))).toHaveCount(0)
  await expect(dialog.getByRole('option').and(dialog.locator('[data-key]'))).toHaveCount(7)
  await expect(dialog.getByRole('combobox', { name: 'Size', exact: true })).toBeVisible()
  await expect(dialog.getByRole('switch', { name: 'Bookmark numbers', exact: true })).toBeVisible()
  await search.fill('language')
  await expect(dialog.getByRole('combobox', { name: 'Language', exact: true })).toBeVisible()
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await expect(dialog).toBeVisible()
  await search.fill('language')
  await page.getByRole('button', { name: 'Open as tab', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toHaveCount(1)
  await expect(search).toHaveValue('language')
  await search.press('Escape')
  await expect(dialog.getByRole('link', { name: 'Shortcuts', exact: true })).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('Control+Comma')
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toHaveCount(1)
})

test('canvas wires start unbundled with curves and keep independent opt-ins after reload', async ({ page }) => {
  const openStyle = async () => {
    await page.getByTestId('settings-button').click()
    const dialog = page.getByRole('region', { name: 'Settings', exact: true }).and(page.locator('.dinkster-settings'))
    await dialog.getByRole('combobox', { name: 'Search settings', exact: true }).fill('wire')
    return dialog.getByRole('combobox', { name: 'Wire style', exact: true })
  }
  const style = await openStyle()
  await expect(style).toContainText('Curves')
  const bundle = page.getByRole('switch', { name: 'Bundle nearby wires', exact: true })
  await expect(bundle).not.toBeChecked()
  await bundle.click()
  await chooseOption(style, 'Soft elbows')
  await page.keyboard.press('Escape')
  await page.reload()
  await waitForWorkspaceReady(page, 0)
  await expect(await openStyle()).toContainText('Soft elbows')
  await expect(bundle).toBeChecked()
})

test('captured chord dispatches, conflicts are surfaced, and reset restores the default', async ({ page }) => {
  await page.getByTestId('settings-button').click()
  const dialog = page.getByRole('region', { name: 'Settings', exact: true }).and(page.locator('.dinkster-settings'))
  await dialog.getByRole('link', { name: 'Shortcuts', exact: true }).click()
  const openRow = dialog.locator('[data-command-id="workflow.open"]')
  const capture = openRow.locator('[id="keybinding-workflow.open"]')

  await capture.click()
  await page.keyboard.press('Escape')
  await expect(capture).toHaveAttribute('aria-label', /: ctrl\+o$/)
  await expect(dialog).toBeVisible()
  await capture.click()
  await page.keyboard.down('Control')
  await expect(capture).toHaveAttribute('aria-label', /: ctrl$/)
  await page.keyboard.press('Shift+o')
  await page.keyboard.up('Control')
  await expect(capture).toHaveAttribute('aria-label', /: ctrl\+shift\+o$/)

  await page.getByRole('button', { name: 'Close Settings', exact: true }).click()
  await page.keyboard.press('Control+Shift+o')
  await expect(page.getByRole('tabpanel', { name: 'Library', exact: true })).toBeVisible()
  await page.getByTestId('library-toggle').click()

  await page.getByTestId('settings-button').click()
  await dialog.getByRole('link', { name: 'Shortcuts', exact: true }).click()
  const reboundRow = dialog.locator('[data-command-id="workflow.open"]')
  await capture.click()
  await page.keyboard.press('Control+s')
  await expect(reboundRow.getByRole('status')).toContainText('Save')
  await reboundRow.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(capture).toHaveAttribute('aria-label', /: ctrl\+o$/)
  await expect(reboundRow.getByRole('status')).toHaveCount(0)
  await capture.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Reset to default', exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Remove shortcut', exact: true }).click()
  await expect(reboundRow.locator('.dinkster-setting-none')).toHaveText('None')
  await reboundRow.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Remove shortcut', exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Copy command ID', exact: true }).press('Escape')
  await page.reload()
  await page.getByTestId('settings-button').click()
  const search = dialog.getByRole('combobox', { name: 'Search settings', exact: true })
  await search.fill('workflow.open')
  await expect(dialog.locator('[data-command-id="workflow.open"] .dinkster-setting-none')).toHaveText('None')
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(capture).toHaveAttribute('aria-label', /: ctrl\+o$/)
  await capture.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove shortcut', exact: true }).click()
  await expect(dialog.locator('[data-command-id="workflow.open"] .dinkster-setting-none')).toHaveText('None')
  await expect(search).toHaveValue('workflow.open')
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(capture).toHaveAttribute('aria-label', /: ctrl\+o$/)

  await search.fill('edit.')
  const remove = dialog.locator('[data-command-id="edit.delete"]')
  const boxes = remove.locator('[data-shortcut-capture]')
  await expect(boxes).toHaveText(['Delete', 'Backspace'])
  await expect(dialog.locator('[data-command-id="edit.redo"] kbd')).toHaveText(['Ctrl+Shift+Z', 'Ctrl+Y'])
  if (proofDir) await dialog.screenshot({ path: join(proofDir, 'settings-shortcuts-two.png') })
  await boxes.nth(1).click()
  await page.keyboard.press('Alt+Backspace')
  await expect(boxes).toHaveText(['Delete', 'Alt+Backspace'])
  await boxes.nth(0).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove shortcut', exact: true }).click()
  await expect(boxes).toHaveText(['Alt+Backspace'])
  if (proofDir) await dialog.screenshot({ path: join(proofDir, 'settings-shortcuts-one.png') })
  await boxes.nth(0).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove shortcut', exact: true }).click()
  await expect(remove.locator('.dinkster-setting-none')).toHaveText('None')
  if (proofDir) await dialog.screenshot({ path: join(proofDir, 'settings-shortcuts-none.png') })
  await remove.locator('[data-shortcut-capture]').click()
  await page.keyboard.press('Control+d')
  await expect(boxes).toHaveText(['Ctrl+D'])
  await remove.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(boxes).toHaveText(['Delete', 'Backspace'])
})

test('switch names align with their first line and changing a setting does not move following rows', async ({ page }, info) => {
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 })
    await page.reload()
    await page.getByTestId('settings-button').click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await dialog.getByRole('link', { name: 'Canvas', exact: true }).click()
    await page.evaluate(() => document.fonts.ready)

    for (const id of ['canvas.textSpellcheck', 'canvas.smoothWheelZoom']) {
      const row = dialog.locator(`[data-setting-id="${id}"]`)
      const toggle = row.getByRole('switch')
      await row.scrollIntoViewIfNeeded()
      const measure = () => row.evaluate((element) => {
        const label = element.querySelector('label > span')!
        const range = document.createRange()
        range.selectNodeContents(label)
        const firstLine = range.getClientRects()[0]!
        const control = element.querySelector('[role="switch"]')!.getBoundingClientRect()
        const rows = Array.from(element.closest('.dinkster-settings-content')!.querySelectorAll('[data-setting-id]'))
        return {
          centerOffset: firstLine.y + firstLine.height / 2 - control.y - control.height / 2,
          height: element.getBoundingClientRect().height,
          nextTop: rows[rows.indexOf(element) + 1]!.getBoundingClientRect().top,
        }
      })
      const unchanged = await measure()
      if (width === 1440 && id === 'canvas.textSpellcheck') expect.soft(unchanged.height).toBe(38)
      if (id === 'canvas.textSpellcheck') await page.screenshot({ path: info.outputPath(`canvas-${width}-unchanged.png`) })
      await toggle.click()
      await expect(row).toHaveAttribute('data-modified', 'true')
      const changed = await measure()
      if (id === 'canvas.textSpellcheck') await page.screenshot({ path: info.outputPath(`canvas-${width}-changed.png`) })
      expect.soft(Math.abs(unchanged.centerOffset)).toBeLessThanOrEqual(1)
      expect.soft(Math.abs(changed.centerOffset)).toBeLessThanOrEqual(1)
      expect.soft(changed.height).toBe(unchanged.height)
      expect.soft(changed.nextTop).toBe(unchanged.nextTop)
      await row.getByRole('button', { name: 'Reset', exact: true }).click()
    }

    for (const [group, id, kind] of [
      ['Canvas', 'canvas.scrollBehavior', 'select'],
      ['General', 'tooltips.delayMs', 'number'],
      ['Advanced', 'search.registryUrl', 'text'],
      ['Shortcuts', 'workflow.save', 'shortcut'],
    ] as const) {
      await dialog.getByRole('link', { name: group, exact: true }).click()
      const row = dialog.locator(`[data-setting-id="${id}"]`)
      await row.scrollIntoViewIfNeeded()
      const height = (await row.boundingBox())!.height
      if (kind === 'select') await chooseOption(row.getByRole('combobox'), 'Pan')
      else if (kind === 'shortcut') {
        await row.locator('[data-shortcut-capture]').click()
        await page.keyboard.press('Control+Alt+S')
      } else {
        const input = row.getByRole(kind === 'number' ? 'spinbutton' : 'textbox')
        await input.fill(kind === 'number' ? '650' : 'https://example.org/nodes')
        await input.press('Tab')
      }
      await expect(row).toHaveAttribute('data-modified', 'true')
      expect.soft((await row.boundingBox())!.height).toBe(height)
      if (kind === 'text') await page.screenshot({ path: info.outputPath(`text-${width}-changed.png`) })
      await row.getByRole('button', { name: 'Reset', exact: true }).click()
      expect.soft((await row.boundingBox())!.height).toBe(height)
    }
  }
})

test('a changed setting persists through reload', async ({ page }) => {
  // Grid defaults on, and the live renderer holds the preference.
  const rendererGrid = () => page.evaluate(() => window.__dinksterTest?.renderer?.getGridVisible())
  await expect.poll(rendererGrid).toBe(true)
  await page.getByTestId('settings-button').click()
  await page.getByRole('region', { name: 'Settings', exact: true }).getByRole('link', { name: 'Canvas', exact: true }).click()
  const row = page.locator('[data-setting-id]', { hasText: 'Show dot grid' })
  const toggle = row.getByRole('switch')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await page.getByRole('button', { name: 'Close Settings', exact: true }).click()
  // The toggle must actually reach the renderer, not only localStorage:
  // grid paint itself is pinned by canvas renderer-paint unit tests.
  await expect.poll(rendererGrid).toBe(false)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dinkster.settings'))).toContain('canvas.grid.visible')
  await page.reload()
  await expect.poll(rendererGrid).toBe(false)
  await page.getByTestId('settings-button').click()
  await page.getByRole('region', { name: 'Settings', exact: true }).getByRole('link', { name: 'Canvas', exact: true }).click()
  await expect(page.locator('[data-setting-id]', { hasText: 'Show dot grid' }).getByRole('switch')).toHaveAttribute('aria-checked', 'false')
})

test('frame-rate diagnostics default off and persist with an optional status readout', async ({ page }, info) => {
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'e2e', schemaWire: 2 }, packs: {}, nodes: {},
  } }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.reload()
  await expect(page.getByTestId('frame-rate')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('frame-rate-default-off.png') })
  await page.getByTestId('settings-button').click()
  const dialog = page.getByRole('region', { name: 'Settings', exact: true })
  await dialog.getByRole('link', { name: 'Advanced', exact: true }).click()
  const toggle = dialog.locator('[data-setting-id="diagnostics.frameRate"]').getByRole('switch')
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await page.screenshot({ path: info.outputPath('frame-rate-settings-on.png') })
  await page.getByRole('button', { name: 'Close Settings', exact: true }).click()
  const readout = page.getByTestId('frame-rate')
  const pan = async () => {
    const box = (await page.locator('canvas.graph-canvas').boundingBox())!
    await page.mouse.move(box.x + 200, box.y + 200)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(box.x + 400, box.y + 300, { steps: 80 })
    await expect(readout).toHaveText(/^\d+ FPS \/ slowest \d+\.\d ms \/ work peak \d+\.\d ms$/)
    await expect(readout).not.toHaveAttribute('data-held', '')
    await page.screenshot({ path: info.outputPath('frame-rate-live.png') })
    await page.mouse.up({ button: 'middle' })
  }
  await pan()
  await expect(readout).toHaveText(/^\d+ FPS \/ slowest \d+\.\d ms \/ work peak \d+\.\d ms$/)
  await expect(readout).toHaveAttribute('data-held', '')
  await page.screenshot({ path: info.outputPath('frame-rate-on.png') })
  await page.setViewportSize({ width: 900, height: 700 })
  await expect(readout).toBeVisible()
  await page.screenshot({ path: info.outputPath('frame-rate-narrow.png') })
  await page.reload()
  await expect(readout).toBeVisible()
  await page.getByTestId('settings-button').click()
  const restored = page.getByRole('region', { name: 'Settings', exact: true })
  await restored.getByRole('link', { name: 'Advanced', exact: true }).click()
  const restoredToggle = restored.locator('[data-setting-id="diagnostics.frameRate"]').getByRole('switch')
  await expect(restoredToggle).toBeChecked()
  await restoredToggle.uncheck()
  await page.getByRole('button', { name: 'Close Settings', exact: true }).click()
  await expect(readout).toHaveCount(0)
  await page.reload()
  await expect(readout).toHaveCount(0)
})

test('language setting updates the document language and persists', async ({ page }, testInfo) => {
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
  await page.getByTestId('settings-button').click()
  const dialog = page.getByRole('region', { name: 'Settings', exact: true })
  const row = dialog.locator('[data-setting-id="dinkster.locale"]')
  await chooseOption(row.getByRole('combobox'), 'Chinese')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  const chineseDialog = page.getByRole('region', { name: '\u8bbe\u7f6e', exact: true })
  await expect(chineseDialog).toBeVisible()
  const chineseSearch = chineseDialog.getByRole('combobox', { name: '\u641c\u7d22\u8bbe\u7f6e', exact: true })
  await chineseSearch.fill('\u5c0f\u5730\u56fe')
  await expect(chineseDialog.getByRole('option').and(chineseDialog.locator('[data-key]'))).toHaveCount(7)
  await expect(chineseDialog.getByRole('group', { name: '\u753b\u5e03 - \u5c0f\u5730\u56fe', exact: true })).toHaveCount(1)
  await expect(chineseDialog.locator('.dinkster-search-row-detail')).toHaveCount(0)

  if (proofDir) {
    const settingsScreenshot = join(proofDir, 'settings-dialog-i18n-zh.png')
    await page.screenshot({ path: settingsScreenshot })
    await testInfo.attach('settings-dialog-i18n-zh', { path: settingsScreenshot, contentType: 'image/png' })
  }
  await chineseSearch.fill('')

  const screenshot = proofDir
    ? join(proofDir, 'language-setting-zh.png')
    : testInfo.outputPath('language-setting-zh.png')
  await page.screenshot({ path: screenshot })
  await testInfo.attach('language-setting-zh', { path: screenshot, contentType: 'image/png' })

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
})

test('settings search and controls remain reachable in a narrow viewport', async ({ page }) => {
  for (const side of ['left', 'right', 'bottom'] as const) await setShellRegion(page, side, false)
  await page.setViewportSize({ width: 360, height: 640 })
  await page.getByTestId('settings-button').click()
  const dialog = page.getByRole('region', { name: 'Settings', exact: true })

  const lastCategory = dialog.getByRole('link', { name: 'Advanced', exact: true })
  await lastCategory.scrollIntoViewIfNeeded()
  await expect(lastCategory).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Search settings', exact: true }).fill('minimap')
  const size = dialog.getByRole('combobox', { name: 'Size', exact: true })
  await size.scrollIntoViewIfNeeded()
  await chooseOption(size, 'Large')
  await expect(size).toContainText('Large')
  const lastRow = dialog.getByRole('option').and(dialog.locator('[data-key]')).last()
  await lastRow.scrollIntoViewIfNeeded()
  await expect(lastRow.getByRole('switch')).toBeVisible()

  const containment = await dialog.evaluate((element) => {
    const content = element.querySelector<HTMLElement>('.dinkster-search-list')!
    const controls = Array.from(element.querySelectorAll<HTMLElement>('[role="option"] button, [role="option"] input, [role="option"] select'))
    const dialogRect = element.getBoundingClientRect()
    return {
      contentFits: content.scrollWidth <= content.clientWidth,
      controlsFit: controls.every((control) => {
        const rect = control.getBoundingClientRect()
        return rect.left >= dialogRect.left && rect.right <= dialogRect.right
      }),
      scrollTailFits: (() => {
        const tail = element.querySelector<HTMLElement>('[role="option"]:last-child')?.getBoundingClientRect()
        const contentRect = content.getBoundingClientRect()
        return tail !== undefined && tail.top >= contentRect.top && tail.bottom <= contentRect.bottom
      })(),
      documentFits: document.documentElement.scrollWidth <= window.innerWidth,
    }
  })
  expect(containment).toEqual({ contentFits: true, controlsFit: true, scrollTailFits: true, documentFits: true })
  await dialog.getByRole('combobox', { name: 'Search settings', exact: true }).fill('edit.redo')
  const redo = dialog.locator('[data-command-id="edit.redo"]')
  await expect(redo.locator('kbd')).toHaveText(['Ctrl+Shift+Z', 'Ctrl+Y'])
  if (proofDir) await dialog.screenshot({ path: join(proofDir, 'settings-shortcuts-narrow.png') })
  await redo.locator('[data-shortcut-capture]').nth(1).click()
  await page.keyboard.down('Control')
  await expect(redo.locator('[data-recording="true"] kbd')).toHaveText('Ctrl')
  if (proofDir) await dialog.screenshot({ path: join(proofDir, 'settings-shortcuts-narrow-recording.png') })
  expect(await redo.evaluate((element) => {
    const region = element.closest('.dinkster-settings')!.getBoundingClientRect()
    return {
      boxesAlignWithName: element.querySelector('[data-shortcut-capture]')!.getBoundingClientRect().left === element.querySelector('label')!.getBoundingClientRect().left,
      controlsFit: Array.from(element.querySelectorAll('button')).every((button) => {
        const box = button.getBoundingClientRect()
        return box.left >= region.left && box.right <= region.right
      }),
    }
  })).toEqual({ boxesAlignWithName: true, controlsFit: true })
  await page.keyboard.press('Escape')
  await page.keyboard.up('Control')
  await expect(redo.locator('kbd')).toHaveText(['Ctrl+Shift+Z', 'Ctrl+Y'])
})
