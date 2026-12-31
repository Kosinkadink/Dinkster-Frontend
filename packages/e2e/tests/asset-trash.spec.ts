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
  const linked = { ...item, location: 'mounts/linked/photo.png', id: 'c'.repeat(32) }
  let excluded = false
  let physical = false
  let release!: () => void
  const discovery = new Promise<void>(resolve => { release = resolve })
  let failLocations = false
  await page.route('/api/mounts/locations*', async route => {
    await discovery
    if (failLocations) return route.fulfill({ status: 503 })
    return route.fulfill({ json: { locations: [location, linked.location].map(virtualPath => ({
      storage: 'mount', virtualPath, path: `/fixture/${virtualPath}`, mount: virtualPath.split('/')[1],
    })) } })
  })
  await page.route(/\/api\/mounts(?:\?|$)/, route => route.fulfill({ json: {
    mounts: [{ id: 'output', name: 'Outputs', mode: 'readwrite', state: 'ready' },
      { id: 'linked', name: 'Linked', mode: 'readwrite', state: 'ready' }], outputMount: 'output', mountChangesAllowed: false,
  } }))
  await page.route(/\/api\/mounts\/(?:[^/]+\/)?entries(?:\?|$)/, route => route.fulfill({ json: {
    entries: [...(removed ? ['keep.png'] : ['take_04.png', 'keep.png']).map(name => ({ name, digest, size: item.size,
      mediaType: 'image/png', virtualPath: `mounts/output/Shots/${name}` })),
      ...(!excluded ? [{ name: 'photo.png', digest, size: item.size, mediaType: item.mediaType, virtualPath: linked.location }] : [])]
      .filter(entry => route.request().url().includes('/mounts/entries') || route.request().url().includes(`/${entry.virtualPath.split('/')[1]}/entries`)),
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
  let failInspection = false
  await page.route('/api/trash/inspect', route => {
    const path = route.request().postDataJSON().location
    if (failInspection && path === linked.location) return route.fulfill({ status: 503 })
    return route.fulfill({ json: { ...rights, retained, removeOnly: path === linked.location && !physical,
      configureFolder: path === linked.location, item: path === location ? item : path === linked.location ? linked : null } })
  })
  await page.route('/api/trash/folder', route => {
    expect(route.request().postDataJSON()).toMatchObject({ location: linked.location, id: linked.id, physical: true })
    physical = true
    return route.fulfill({ json: {} })
  })
  await page.route('/api/trash/move', route => {
    if (route.request().postDataJSON().location === linked.location) {
      expect(route.request().postDataJSON()).toMatchObject({ id: linked.id, digest, confirmed: false })
      excluded = true
      return route.fulfill({ json: { item: linked } })
    }
    expect(route.request().postDataJSON()).toMatchObject({ id: item.id, digest, location, confirmed: false })
    removed = true
    return route.fulfill({ json: { item } })
  })
  await page.route('/api/trash/restore', route => {
    if (conflict) return route.fulfill({ status: 409, json: { error: 'location-occupied' } })
    if (route.request().postDataJSON().id === linked.id) {
      excluded = false
      return route.fulfill({ json: { item: linked } })
    }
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
  const dialog = page.getByRole('dialog')
  const place = panel.getByRole('button', { name: 'Place', exact: true })
  await more.click()
  const options = page.getByRole('menuitem', { name: 'Removal options' })
  await expect(options).toBeVisible()
  await expect(move).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('all-menu.png'), animations: 'disabled' })
  await options.click()
  await expect(dialog.getByText(/Checking file location/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Move to Trash|Delete permanently/ })).toHaveCount(0)
  await dialog.screenshot({ path: testInfo.outputPath('checking.png') })
  release()
  await expect(dialog.getByRole('combobox')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  failLocations = true
  await more.press('Delete')
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Move to Trash|Delete permanently/ })).toHaveCount(0)
  await dialog.screenshot({ path: testInfo.outputPath('failed.png') })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  failLocations = false
  await more.press('Shift+Delete')
  await expect(dialog.getByRole('button', { name: 'Move to Trash' })).toBeEnabled()
  failInspection = true
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: linked.location }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Move to Trash|Delete permanently|Remove from library/ })).toHaveCount(0)
  await expect(dialog.getByText(/Folder settings/)).toHaveCount(0)
  failInspection = false
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: location }).click()
  await expect(dialog.getByRole('button', { name: 'Move to Trash' })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(removed).toBe(false)
  await place.click()
  await page.getByRole('menuitemradio', { name: 'Outputs', exact: true }).click()
  await selected.click()
  await more.click()
  await expect(move).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('trash-more.png'), animations: 'disabled' })
  await more.click()
  await expect(move).toHaveCount(0)
  await more.click()
  await expect(move).toBeEnabled()
  await page.keyboard.press('Escape')
  await more.focus()
  await page.keyboard.press('Shift+Delete')
  await expect(dialog.getByText('Permanently delete this file?')).toBeVisible()
  await expect(dialog.getByText(/No other copy/)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('permanent.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await more.focus()
  await page.keyboard.press('Delete')
  await expect(selected).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('undo.png'), animations: 'disabled' })
  await expect(panel.getByRole('option', { name: 'keep.png' })).toBeVisible()
  await panel.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(selected).toBeVisible()
  await place.click()
  await page.getByRole('menuitemradio', { name: 'All', exact: true }).click()
  await selected.click({ button: 'right' })
  await expect(options).toBeVisible()
  await expect(move).toHaveCount(0)
  await options.click()
  await expect(dialog.getByRole('button', { name: 'Move to Trash' })).toBeEnabled()
  await dialog.screenshot({ path: testInfo.outputPath('move.png') })
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: linked.location }).click()
  await expect(dialog.getByText(/original stays on disk/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Delete permanently' })).toHaveCount(0)
  await expect(dialog.locator('footer').getByRole('button', { name: 'Cancel' })).toBeVisible()
  await expect(dialog.locator('footer').getByRole('button', { name: 'Remove from library' })).toBeEnabled()
  await dialog.screenshot({ path: testInfo.outputPath('hide.png') })
  await page.screenshot({ path: testInfo.outputPath('choose.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Remove from library' }).click()
  const photo = panel.getByRole('option', { name: 'photo.png', exact: true })
  await expect(photo).toHaveCount(0)
  await expect(selected).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('removed.png'), animations: 'disabled' })
  await panel.getByRole('button', { name: 'Undo', exact: true }).click()
  await photo.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Removal options' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /Allow moving/ })).toHaveCount(0)
  await expect(move).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('linked.png'), animations: 'disabled' })
  await page.getByRole('menuitem', { name: 'Removal options' }).click()
  await dialog.getByText('Folder settings: mounts/linked').click()
  await dialog.screenshot({ path: testInfo.outputPath('settings.png') })
  const toggle = dialog.getByRole('switch', { name: 'Allow moving originals to Trash' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  const policy = page.getByRole('dialog', { name: 'Allow moving originals to Trash' })
  await expect(policy.getByText('mounts/linked', { exact: true })).toBeVisible()
  await policy.getByRole('button', { name: 'Cancel' }).click()
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await policy.screenshot({ path: testInfo.outputPath('policy.png') })
  await page.screenshot({ path: testInfo.outputPath('folder.png'), animations: 'disabled' })
  await policy.getByRole('button', { name: 'Allow moving originals to Trash' }).click()
  await expect.poll(() => physical).toBe(true)
  await photo.click({ button: 'right' })
  await expect(options).toBeVisible()
  await expect(move).toHaveCount(0)
  await page.keyboard.press('Escape')
  await place.click()
  await page.getByRole('menuitemradio', { name: 'Linked', exact: true }).click()
  await photo.click({ button: 'right' })
  await expect(move).toBeEnabled()
  await page.keyboard.press('Escape')
  await place.click()
  await page.getByRole('menuitemradio', { name: 'Outputs', exact: true }).click()
  await panel.getByRole('option', { name: 'keep.png' }).click()
  await more.click()
  await expect(move).toBeDisabled()
  await expect(move).toHaveAccessibleDescription(/cannot verify/)
  await move.hover()
  await expect(page.getByTestId('app-tooltip')).toContainText(/cannot verify/)
  await page.screenshot({ path: testInfo.outputPath('unverified.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  retained = true
  await selected.click()
  await more.click()
  await page.getByRole('menuitem', { name: 'Open in Dinkster tab' }).click()
  await expect(page.locator('.viewer-name')).toHaveText('take_04.png')
  await more.click()
  await move.click()
  await expect(selected).toHaveCount(0)
  await expect(page.locator('.viewer-name')).toBeHidden()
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
