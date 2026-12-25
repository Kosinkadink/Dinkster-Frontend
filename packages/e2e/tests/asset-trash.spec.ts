import { expect, test } from '../visual.js'
import { mockProjectPacks, waitForWorkspaceReady } from './fixtures.js'

test('Trash acts on the selected output and restores without replacing another file', async ({ page }, testInfo) => {
  const digest = `blake3:${'a'.repeat(64)}`
  const location = 'mounts/output/Shots/take_04.png'
  const item = { id: 'b'.repeat(32), mediaType: 'image/png', location, size: 42000, removed: 1798000000, expires: 1798604800 }
  const rights = { delete: true, restore: true, purge: true, configure: true }
  let removed = false
  let conflict = false
  let retained = false
  let seconds: number | null = 604800
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/status', route => route.fulfill({ status: 502 }))
  await page.route('/api/**', route => route.fulfill({ status: 503 }))
  await mockProjectPacks(page)
  await page.route('/api/auth/authority*', route => route.fulfill({ json: { principalId: 'local', local: true, sessionId: null,
    grants: { local: ['assets:read', 'assets:delete', 'assets:restore', 'assets:purge', 'settings:write'] } } }))
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'assets-trash', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/mounts/locations*', route => route.fulfill({ json: { locations: [] } }))
  await page.route(/\/api\/mounts(?:\?|$)/, route => route.fulfill({ json: {
    mounts: [{ id: 'output', name: 'Outputs', mode: 'readwrite', state: 'ready' }], outputMount: 'output', mountChangesAllowed: false,
  } }))
  await page.route(/\/api\/mounts\/(?:[^/]+\/)?entries(?:\?|$)/, route => route.fulfill({ json: {
    entries: (removed ? ['keep.png'] : ['take_04.png', 'keep.png']).map(name => ({ name, digest, size: item.size,
      mediaType: 'image/png', virtualPath: `mounts/output/Shots/${name}` })),
  } }))
  await page.route('/api/assets/**', route => route.fulfill({ contentType: route.request().url().includes('/thumbnail') ? 'image/png' : 'application/octet-stream',
    path: new URL('../fixtures/media-overlay/visible-2s.png', import.meta.url).pathname }))
  await page.route('/api/assets/access', route => route.fulfill({ json: { assets: route.request().postDataJSON().digests.map((key: string) =>
    ({ digest: key, status: key === digest || removed ? 'available' : 'denied' })) } }))
  await page.route(/\/api\/trash\?/, route => route.fulfill({ json: { ...rights, seconds, items: removed ? [item] : [] } }))
  await page.route('/api/trash/retention', route => {
    seconds = route.request().postDataJSON().seconds
    return route.fulfill({ json: { seconds } })
  })
  await page.route('/api/trash/inspect', route => route.fulfill({ json: { ...rights, retained,
    item: route.request().postDataJSON().location === location ? item : null } }))
  await page.route('/api/trash/move', route => {
    expect(route.request().postDataJSON()).toMatchObject({ id: item.id, digest, location, confirmed: !retained })
    removed = true
    return route.fulfill({ json: { item } })
  })
  await page.route('/api/trash/restore', route => {
    if (conflict) return route.fulfill({ status: 409, json: { error: 'location-occupied' } })
    removed = false
    return route.fulfill({ json: { item } })
  })
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page, 0)
  await page.getByTestId('assets-toggle').click()
  const panel = page.getByTestId('assets-overlay')
  const selected = panel.getByRole('option', { name: 'take_04.png', exact: true })
  await selected.click()
  await expect(panel.getByTestId('asset-selection-summary')).toBeVisible()
  const more = panel.getByTestId('asset-selection-summary').getByRole('button', { name: 'More' })
  const move = page.getByRole('menuitem', { name: 'Move to Trash' })
  await more.click()
  await expect(move).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('trash-more.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await more.focus()
  await page.keyboard.press('Shift+Delete')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Permanently delete this file?')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await more.click()
  await move.click()
  await expect(dialog.getByText(/No other copy/)).toBeVisible()
  await expect(dialog.getByText('take_04.png')).toBeVisible()
  await dialog.getByRole('button', { name: 'Move to Trash' }).click()
  await expect(selected).toHaveCount(0)
  await expect(panel.getByRole('option', { name: 'keep.png' })).toBeVisible()
  await panel.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(selected).toBeVisible()
  await panel.getByRole('option', { name: 'keep.png' }).click()
  await more.click()
  await expect(move).toBeDisabled()
  await expect(move).toHaveAccessibleDescription(/cannot verify/)
  await move.hover()
  await expect(page.getByTestId('app-tooltip')).toContainText(/cannot verify/)
  await page.keyboard.press('Escape')
  retained = true
  await selected.click()
  await more.click()
  await move.click()
  await expect(selected).toHaveCount(0)
  await panel.getByRole('button', { name: 'Dismiss notification' }).click()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await panel.evaluate(node => node.addEventListener('animationstart', event => {
    if (event instanceof AnimationEvent && event.animationName.startsWith('panel-')) node.setAttribute('data-motion', event.animationName)
  }))
  const open = panel.getByRole('button', { name: 'Trash', exact: true })
  await open.click()
  const back = panel.getByRole('button', { name: 'Back to assets' })
  await expect(back).toBeFocused()
  await expect(panel).toHaveAttribute('data-motion', 'panel-forward')
  await back.click()
  await expect(open).toBeFocused()
  await expect(panel).toHaveAttribute('data-motion', 'panel-back')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open.click()
  await selected.click()
  const copy = panel.locator('.asset-trash')
  await expect(copy.getByTestId('asset-selection-summary').getByText('320\u00d7180, 41 KB')).toBeVisible()
  await expect(panel).toHaveAttribute('data-motion', 'panel-back')
  await expect(copy).toContainText('Expires')
  await selected.click({ button: 'right' })
  const restore = page.getByRole('menuitem', { name: 'Restore', exact: true })
  await expect(restore).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(restore).toBeHidden()
  await panel.getByText('Trash retention: 7 days').click()
  await panel.getByRole('combobox', { name: 'Keep new Trash items for' }).click()
  await page.getByRole('option', { name: 'Never delete automatically' }).click()
  await panel.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => seconds).toBeNull()
  await expect(copy).toContainText('41 KB')
  await panel.getByRole('button', { name: 'Empty Trash' }).click()
  await expect(dialog.getByText(/cannot undo/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  conflict = true
  const trashMore = copy.getByRole('button', { name: 'More', exact: true })
  await trashMore.click()
  await expect(restore).toBeVisible()
  await restore.click()
  await expect(panel.getByRole('alert')).toContainText('Another file occupies')
  conflict = false
  await trashMore.click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab' }).click()
  await expect(page.locator('.viewer-name')).toHaveText('take_04.png')
  await expect(page.getByTestId('output-viewer-image').locator('img').first()).toBeVisible()
  expect(removed).toBe(true)
  await trashMore.click()
  await restore.click()
  await expect(panel.getByText('Trash is empty')).toBeVisible()
  await expect(page.locator('.viewer-name')).toBeHidden()
  await expect(panel.getByRole('button', { name: 'Empty Trash' })).toBeDisabled()
})
