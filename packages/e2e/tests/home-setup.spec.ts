import { expect, mockProjectPacks, nativeTest as test } from './fixtures.js'
import { chooseOption } from '../choices.js'

test('Home access appears only with a Desktop launcher and opens the dedicated window', async ({ page }, info) => {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/supervisor/**', route => route.fulfill({ status: 404 }))
  await mockProjectPacks(page)
  await page.route('/api/nodes*', route => route.fulfill({ json: { schemaVersion: 1, epoch: 1, packs: {}, nodes: {} } }))
  await page.goto('/')
  await expect(page.getByTestId('settings-button')).toBeVisible()
  const open = page.getByRole('button', { name: 'Home access', exact: true })
  await expect(open).toHaveCount(0)
  await page.addInitScript(() => Object.assign(window, { dinksterDesktop: { openHomeSetup: async () => { document.title = 'Focused' } } }))
  await page.reload()
  await open.hover()
  await page.screenshot({ path: info.outputPath('launcher.png') })
  await open.click()
  await expect(page).toHaveTitle('Focused')
})

test('Home setup uses only operator metadata and retires stale approval without replay', async ({ page }, info) => {
  const project = { project: 'film', uid: 'ea807444-44cb-4a90-80c9-755298074cca' }
  const saved = { ...project, record: 'sunset', revision: 7 }
  const approval = { ...saved, outputId: 'renders' }
  const state = { dedicated: true, signedIn: false, pending: false, enabled: false, enrollment: null as string | null,
    allowedUid: null as string | null, approved: null as typeof approval | null }
  const writes: unknown[] = []
  const other: string[] = []
  let shared = false
  let compute = true
  let stale = true
  let wrongOwner = false
  let offline = false
  let launches = 0
  let pendingReads = 0
  let statusUnavailable = false
  await page.exposeFunction('startOperator', () => {
    state.pending = true
    if (++launches === 1) throw new Error('Browser refused')
  })
  await page.addInitScript(() => Object.assign(window, { dinksterDesktop: { signInHomeSetup: () => Reflect.get(window, 'startOperator')() } }))
  await page.route(/\/(api|supervisor)\//, route => {
    const request = route.request()
    if (new URL(request.url()).pathname !== '/api/account/home-setup') {
      other.push(request.url())
      return route.fulfill({ status: 403 })
    }
    expect(request.method()).toBe('POST')
    expect(request.headers()['authorization']).toBeUndefined()
    const body = request.postDataJSON()
    if (wrongOwner && body.operation === 'status') return route.fulfill({ status: 403, json: { error: 'home-owner-required' } })
    if (offline && body.operation === 'projects') return route.fulfill({ status: 409, json: { error: 'home-setup-changed' } })
    switch (body.operation) {
      case 'status':
        if (statusUnavailable) return route.fulfill({ status: 503, json: { error: 'home-setup-unavailable' } })
        if (state.pending) pendingReads++
        return route.fulfill({ json: state.signedIn ? state : { ...state, enrollment: null, allowedUid: null, approved: null } })
      case 'projects': return route.fulfill({ json: { projects: [{ ...project, name: 'Film' }] } })
      case 'workflows':
        expect(body).toEqual({ operation: 'workflows', ...project })
        return route.fulfill({ json: { workflows: [{ record: 'sunset', revision: 7, name: 'Sunset' }] } })
      case 'pending-run':
        expect(body).toEqual({ operation: 'pending-run', ...saved })
        return route.fulfill({ json: { challenge: stale ? 'old' : 'fresh', outputId: 'renders', nodes: ['Preview', 'Save'], targetChoices: ['a', 'b'] } })
      case 'shares': return route.fulfill({ json: { teams: [{ id: 'studio', name: 'Studio' }], shares: [
        ...(shared ? [{ id: 'grant', team: 'studio', label: 's***@example.test', ...saved }] : []),
        ...(compute ? [{ id: 'worker', team: 'studio', label: 'l***@example.test', computeLabel: 'Studio', compute: ['paint'] }] : []),
      ] } })
    }
    writes.push(body)
    switch (body.operation) {
      case 'enable': state.enabled = true; break
      case 'enroll': state.enrollment = 'home'; break
      case 'allow-project': state.allowedUid = project.uid; break
      case 'approve-run':
        if (stale) {
          stale = false
          return route.fulfill({ status: 409, json: { error: 'home-setup-changed', message: 'private detail' } })
        }
        state.approved = approval; break
      case 'share': shared = true; break
      case 'unshare':
        if (body.shareId === 'worker') compute = false
        if (body.shareId === 'grant') shared = false
        break
      case 'withdraw-run': state.approved = null; state.allowedUid = null; break
      case 'revoke': state.enrollment = null; state.enabled = false; break
      case 'sign-out': state.signedIn = false; state.pending = false; break
      default: throw new Error('Unexpected operator action')
    }
    return route.fulfill({ json: { ok: true } })
  })
  await page.setViewportSize({ width: 760, height: 820 })
  await page.goto('/?homeSetup=1&dinksterProject=default')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const select = (name: string) => page.getByRole('combobox', { name, exact: true })
  const capture = async (name: string) => {
    await expect(page.getByRole('listbox', { includeHidden: true })).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' })
  }
  await expect(button('Sign in')).toBeVisible()
  await capture('sign-in')
  await button('Sign in').click()
  await expect(button('Cancel sign-in')).toBeVisible()
  await expect.poll(() => pendingReads).toBeGreaterThan(1)
  await expect(page.getByRole('alert')).toContainText('Cancel sign-in')
  await capture('launch-refused')
  statusUnavailable = true
  await button('Refresh').click()
  await expect(page.getByRole('alert')).toContainText('Home is unavailable')
  await expect(button('Sign in')).toHaveCount(0)
  await capture('status-unavailable')
  statusUnavailable = false
  await button('Refresh').click()
  await expect(page.getByRole('alert')).toContainText('Cancel sign-in')
  expect(launches).toBe(1)
  await button('Cancel sign-in').click()
  await expect(button('Sign in')).toBeVisible()
  await button('Sign in').click()
  await expect(button('Cancel sign-in')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await capture('pending')
  state.pending = false; state.signedIn = true
  await expect(button('Enable remote access')).toBeVisible()
  expect(writes).toEqual([{ operation: 'sign-out' }])
  await capture('enable')
  await button('Enable remote access').click()
  await page.getByLabel('Home name').fill('Editing room')
  await capture('enroll')
  await button('Enroll this Home').click()
  await chooseOption(select('Project'), 'Film (film)')
  await capture('project')
  await button('Allow project').click()
  const approve = async () => {
    await chooseOption(select('Saved workflow'), 'Sunset (revision 7)')
    await expect(button('Approve revision')).toBeDisabled()
    await chooseOption(select('Run target'), 'b')
    await page.getByRole('option', { name: 'a', exact: true }).click()
    await page.keyboard.press('Escape')
    await capture('approval')
    await button('Approve revision').click()
  }
  await approve()
  await expect(page.getByRole('alert')).toContainText('Home access changed')
  await expect(page.locator('body')).not.toContainText('private detail')
  await expect(button('Approve revision')).toHaveCount(0)
  await capture('stale')
  await button('Refresh').click()
  await approve()
  await page.getByLabel('Teammate email').fill('sam@example.test')
  await capture('grant')
  await button('Grant run access').click()
  await expect(page.getByText('s***@example.test')).toBeVisible()
  await expect(page.getByText('Compute / Studio')).toBeVisible()
  await expect(page.getByText('film / Sunset (revision 7)')).toBeVisible()
  await button('Revoke compute access').scrollIntoViewIfNeeded()
  await capture('shared')
  offline = true
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expect(button('Stop remote runs')).toBeEnabled()
  await expect(button('Revoke Home access')).toBeEnabled()
  await expect(page.locator('body')).not.toContainText('Sunset')
  await capture('offline')
  offline = false
  wrongOwner = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByRole('alert')).toContainText('Sign in as the owner')
  await expect(page.locator('body')).not.toContainText('s***@example.test')
  await expect(button('Sign in')).toBeVisible()
  await capture('wrong-owner')
  wrongOwner = false
  state.signedIn = false
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button('Sign in')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('s***@example.test')
  await expect(button('Grant run access')).toHaveCount(0)
  await capture('signed-out')
  state.signedIn = true
  await button('Refresh').click()
  for (const label of ['Revoke compute access', 'Revoke run access', 'Withdraw approval', 'Stop remote runs', 'Revoke Home access']) {
    if (label === 'Stop remote runs') {
      await button('Account menu: Signed in').click()
      await page.getByRole('menuitem', { name: 'Sign out' }).click()
    }
    await button(label).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    if (label === 'Revoke compute access') await expect(dialog).toContainText('l***@example.test')
    await capture(label.replaceAll(' ', '-'))
    await dialog.getByRole('button', { name: label }).click()
    await expect(button('Refresh')).toBeEnabled()
    if (label !== 'Stop remote runs') await expect(button(label)).toHaveCount(0)
  }
  expect(writes).toEqual([
    { operation: 'sign-out' },
    { operation: 'enable' }, { operation: 'enroll', name: 'Editing room' }, { operation: 'allow-project', ...project },
    ...['old', 'fresh'].map(challenge => ({ operation: 'approve-run', ...approval, challenge, targets: ['b', 'a'] })),
    { operation: 'share', uid: project.uid, record: saved.record, revision: 7, team: 'studio', email: 'sam@example.test' },
    { operation: 'unshare', shareId: 'worker' },
    { operation: 'unshare', shareId: 'grant' }, { operation: 'withdraw-run' }, { operation: 'sign-out' },
    { operation: 'withdraw-run' }, { operation: 'revoke' },
  ])
  expect(other).toEqual([])
})
