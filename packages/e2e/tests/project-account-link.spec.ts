import type { Page } from '@playwright/test'
import type { AccountStatus } from '@dinkster/client'
import { expect, nativeTest as test } from './fixtures.js'
import { chooseOption } from '../choices.js'

const accountId = '48bb018e-5b17-4e68-bd81-c6412c4bcd72'
const issuer = 'https://identity.example.test'

async function openProjects(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() => window.__dinksterTest?.app.backends.get().length)
  await page.evaluate(async () => {
    const componentPath = '/src/projects-page/ProjectsPage.tsx'
    const rendererPath = '/@id/solid-js/web'
    const stringsPath = '/src/product-strings.tsx'
    const { ProjectsView, processSource } = await import(componentPath)
    const { render } = await import(rendererPath)
    const { AppProductStringsProvider } = await import(stringsPath)
    const connection = window.__dinksterTest!.app.backends.get()[0]!.connection
    const status = await connection.api.identity.account() as AccountStatus
    const host = document.createElement('section')
    host.style.cssText = 'position:fixed;inset:0;z-index:100;background:var(--dinkster-surface-panel)'
    host.dataset['testid'] = 'projects-fixture'
    document.body.append(host)
    render(() => AppProductStringsProvider({ get children() { return ProjectsView({
      source: {
        ...processSource(connection),
        installations: async () => ({ all: [{ root: '/studio', engine: 'main', name: 'Studio' }] }),
        projectInstallation: async () => ({ root: '/studio', preferredEnvironmentId: 'studio' }),
        listWorkflows: async () => [], listOutputs: async () => [],
        outputAvailability: async () => [], definitions: async () => undefined,
        usage: async () => ({ outputs: 0, bytes: 0 }),
      },
      shell: {
        view: () => ({ kind: 'projects', newProject: false }),
        opening: () => undefined,
        selectedProjectId: () => 'default',
        editorProjectName: () => undefined,
        openProject: () => {}, showProjects: () => {}, returnToEditor: () => {}, cancelOpening: () => {},
      },
      accountConnection: status.available ? connection : undefined,
      onSignIn: () => { host.dataset['signInRequested'] = 'true' },
      onOpenWindow: (id: string) => { host.dataset['opened'] = id },
    }) } }), host)
  })
  await expect(page.getByTestId('projects-content')).toBeVisible()
}

async function accountFixture(page: Page) {
  const state = { available: true, signedIn: true, name: 'Film', revision: 7, uid: '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457',
    link: null as { issuer: string; id: string; displayName?: string } | null, refuse: false, writes: 0, wait: undefined as Promise<void> | undefined }
  const project = () => ({ id: 'default', uid: state.uid, name: state.name, created: '2026-01-01T00:00:00Z', revision: state.revision,
    deleted: false, environment: null, accountProject: state.link })
  const sibling = { ...project(), id: 'sibling', name: 'Other project', accountProject: null }
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$)))/, (route) => route.fulfill({ status: 404 }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 503, body: 'No supervisor in account fixture' }))
  await page.route('/memory/**', (route) => route.fulfill({ status: 503, body: 'No memory service in account fixture' }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/principals', (route) => route.fulfill({ json: [
    { principalId: 'local', kind: 'person', categories: {}, self: true },
  ] }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, packs: {}, nodes: {} } }))
  await page.route('/api/environment', (route) => route.fulfill({ json: { environment: null } }))
  await page.route('/api/library?*', (route) => route.fulfill({ json: { records: [], cursor: null } }))
  await page.route('/api/projects?*', (route) => route.fulfill({ json: { items: [project(), sibling], cursor: null } }))
  await page.route('/api/projects/default', (route) => route.fulfill({ json: { project: project() } }))
  await page.route('/api/projects/default/needs', (route) => route.fulfill({ json: { packs: [], installed: [], extra: [], unknown: [] } }))
  await page.route('/api/account', (route) => route.fulfill({ json: { available: state.available, signedIn: state.signedIn,
    canStartSignIn: true, signInUnavailableReason: null, profile: null, signIn: { state: 'idle' } } }))
  await page.route('/api/account/projects', (route) => route.fulfill({ json: { issuer, projects: [{ id: accountId, displayName: 'Film cloud' }] } }))
  await page.route('/api/account/projects/default', async (route) => {
    expect(route.request().method()).toBe('PUT')
    state.writes++
    await state.wait
    if (state.refuse) return route.fulfill({ status: 409, json: { error: 'project-changed', privateDetail: 'do-not-show-private-detail' } })
    const body = route.request().postDataJSON() as { revision: number; accountProject: string | null }
    expect(body.revision).toBe(state.revision)
    expect(Object.keys(body).sort()).toEqual(['accountProject', 'revision'])
    state.link = body.accountProject === null ? null : { issuer, id: body.accountProject, displayName: 'Film cloud' }
    state.revision++
    return route.fulfill({ json: { project: project() } })
  })
  const open = async () => {
    if (!await page.getByTestId('projects-content').isVisible()) await openProjects(page)
    await page.getByRole('button', { name: 'Project actions', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Account link', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Account link', exact: true })
    await expect(dialog.getByText(state.name, { exact: true })).toBeVisible()
    return dialog
  }
  return { state, sibling, open }
}

test('links one library project and saves Not linked while signed out without a second question', async ({ page }, info) => {
  const { state, sibling, open } = await accountFixture(page)
  await page.goto('/?dinksterProject=default')
  await openProjects(page)
  await expect(page.getByTestId('projects-content')).toContainText('Other project')
  await page.screenshot({ path: info.outputPath('configured-list.png') })
  let dialog = await open()
  await expect(dialog).toHaveAttribute('data-size', 'wide')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await page.screenshot({ path: info.outputPath('unlinked.png') })
  await chooseOption(dialog.getByRole('combobox', { name: 'Account project', exact: true }), 'Film cloud')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(state.link).toEqual({ issuer, id: accountId, displayName: 'Film cloud' })
  expect(sibling.accountProject).toBeNull()
  const projects = page.getByTestId('projects-content')
  await expect(projects).toContainText('Account link saved.')
  dialog = await open()
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await expect(dialog).not.toContainText(accountId)
  await expect(dialog).not.toContainText(issuer)
  await page.screenshot({ path: info.outputPath('linked.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('linked-narrow.png') })
  state.signedIn = false
  await page.reload()
  await openProjects(page)
  dialog = await open()
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('combobox')).toHaveText('Film cloud')
  await expect(dialog.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()
  await page.screenshot({ path: info.outputPath('signed-out.png') })
  state.link = { issuer, id: accountId }
  await page.reload()
  await openProjects(page)
  dialog = await open()
  await expect(dialog.getByRole('combobox')).toHaveText('Linked project')
  await expect(dialog.getByRole('combobox')).not.toContainText(accountId)
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByTestId('projects-fixture')).toHaveAttribute('data-sign-in-requested', 'true')
  await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  const choiceBox = await dialog.getByRole('combobox').boundingBox()
  const signInBox = await dialog.getByRole('button', { name: 'Sign in', exact: true }).boundingBox()
  expect(choiceBox).not.toBeNull()
  expect(signInBox).not.toBeNull()
  expect(Math.abs(choiceBox!.y + choiceBox!.height / 2 - signInBox!.y - signInBox!.height / 2)).toBeLessThan(1)
  await page.screenshot({ path: info.outputPath('signed-out-unnamed.png') })
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(dialog).toHaveAttribute('data-size', 'wide')
  await expect.poll(() => dialog.getByRole('combobox').locator('.dinkster-canvas-list-label')
    .evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  const desktopChoice = (await dialog.getByRole('combobox').boundingBox())!
  const desktopLabel = (await dialog.getByText('Account project', { exact: true }).boundingBox())!
  const desktopSignIn = (await dialog.getByRole('button', { name: 'Sign in', exact: true }).boundingBox())!
  for (const box of [desktopLabel, desktopSignIn]) {
    expect(Math.abs(box.y + box.height / 2 - desktopChoice.y - desktopChoice.height / 2)).toBeLessThan(1)
  }
  await page.screenshot({ path: info.outputPath('signed-out-unnamed-wide.png') })
  await chooseOption(dialog.getByRole('combobox'), 'Not linked')
  expect(state.writes).toBe(1)
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(state.link).toBeNull()
  expect(state.writes).toBe(2)
  expect(sibling.accountProject).toBeNull()
  dialog = await open()
  await expect(dialog).toContainText('Sign in to choose')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await page.screenshot({ path: info.outputPath('signed-out-unlinked.png') })
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByTestId('projects-fixture')).toHaveAttribute('data-sign-in-requested', 'true')
})

test('refuses a replaced project and retries save failure without discarding the selection', async ({ page }, info) => {
  const { state, open } = await accountFixture(page)
  await page.goto('/?dinksterProject=default')
  const dialog = await open()
  await chooseOption(dialog.getByRole('combobox'), 'Film cloud')
  const refresh = async () => page.evaluate(async () => {
    const path = '/src/data-invalidation.ts'
    const { dataChanged } = await import(path)
    dataChanged(window.__dinksterTest!.app.backends.get()[0]!.connection, 'projects')
  })
  state.name = 'Film renamed'
  await refresh()
  await expect(page.getByTestId('projects-content')).toContainText('Film renamed')
  await page.screenshot({ path: info.outputPath('same-project-refresh.png') })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('combobox')).toHaveText('Film cloud')
  state.uid = 'ffffffff-ffff-4fff-bfff-ffffffffffff'
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Could not save.')
  expect(state.writes).toBe(0)
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('combobox')).toHaveText('Film cloud')
  await page.screenshot({ path: info.outputPath('refused.png') })
  state.uid = '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457'
  state.refuse = true
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Could not save.')
  expect(state.writes).toBe(1)
  await expect(dialog).not.toContainText('do-not-show-private-detail')
  state.name = 'Film updated again'
  await refresh()
  await expect(page.getByTestId('projects-content')).toContainText(state.name)
  await expect(dialog.getByRole('alert')).toContainText('Could not save.')
  await expect(dialog.getByRole('combobox')).toHaveText('Film cloud')
  await page.screenshot({ path: info.outputPath('same-project-refused-refresh.png') })
  state.refuse = false
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(state.writes).toBe(2)
  await open()
  await chooseOption(dialog.getByRole('combobox'), 'Not linked')
  await page.route('/api/projects?*', (route) => route.fulfill({ json: { items: [
    { id: 'sibling', name: 'Other project', revision: 1, created: '2026-01-01T00:00:00Z', deleted: false },
  ], cursor: null } }))
  await refresh()
  await expect(dialog).toHaveCount(0)
  expect(state.writes).toBe(2)
})

test('retains the editor and prevents duplicate writes while a save is pending', async ({ page }, info) => {
  const { state, open } = await accountFixture(page)
  let finish!: () => void
  state.wait = new Promise<void>((resolve) => { finish = resolve })
  await page.goto('/?dinksterProject=default')
  const dialog = await open()
  await chooseOption(dialog.getByRole('combobox'), 'Film cloud')
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.backendsTick.update((value) => value + 1)
  })
  await expect(dialog.getByRole('combobox')).toHaveText('Film cloud')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => state.writes).toBe(1)
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Saving...', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('combobox')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('pending.png') })
  finish()
  await expect(dialog).toHaveCount(0)
  expect(state.writes).toBe(1)
})

test('offers no default link for an empty account list and Escape returns to Projects', async ({ page }, info) => {
  const { state, open } = await accountFixture(page)
  await page.route('/api/account/projects', (route) => route.fulfill({ json: { issuer, projects: [] } }))
  await page.goto('/?dinksterProject=default')
  const dialog = await open()
  await expect(dialog).toContainText('Your account has no projects yet.')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await page.screenshot({ path: info.outputPath('empty-choices.png') })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('projects-content')).toBeVisible()
  expect(state.writes).toBe(0)
})

test('hides account controls when account services are unconfigured', async ({ page }, info) => {
  const { state } = await accountFixture(page)
  state.available = false
  await page.goto('/?dinksterProject=default')
  await openProjects(page)
  const projects = page.getByTestId('projects-content')
  await expect(projects).toContainText('Other project')
  await projects.getByRole('button', { name: 'Project actions', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Account link', exact: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('unconfigured.png') })
})
