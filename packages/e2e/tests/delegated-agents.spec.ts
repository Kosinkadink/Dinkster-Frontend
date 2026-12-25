import { mkdir } from 'node:fs/promises'
import type { PermissionCategory } from '@dinkster/client'
import { expect, test } from '../visual.js'

test('auth-off principals retain permission toggles through the production decoder', async ({ page, request }, testInfo) => {
  const categories = {
    edit: true, execute: true, read: true, assets: true,
    assetDelete: false, assetRestore: false, assetPurge: false,
    settings: false, queue: false, operate: false, share: false,
  } satisfies Record<PermissionCategory, boolean>
  const keys = Object.keys(categories)
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'fixture', schemaWire: 2 }, nodes: {} } }))
  await page.route('**/api/sessions?*', (route) => route.fulfill({ json: { sessions: [] } }))
  await page.route('**/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('**/api/principals', (route) => route.fulfill({ json: [
    { principalId: 'local', kind: 'human', local: true, self: true, scopes: ['local'], categories },
    { principalId: 'agent:local', kind: 'agent', local: true, ownerId: 'local', categories: { ...categories, execute: false } },
  ] }))
  const changes: unknown[] = []
  await page.route('**/api/principals/*/permissions', (route) => {
    const change = route.request().postDataJSON() as Record<string, boolean>
    changes.push(change)
    return route.fulfill({ json: { ...categories, ...change } })
  })
  let delegationRequests = 0
  await page.route('**/api/auth/delegations', (route) => {
    delegationRequests += 1
    return route.fulfill({ status: 403, json: { error: 'authenticated-human-session-required' } })
  })
  await page.goto('/')
  await page.waitForFunction(() => window.__dinksterTest?.app !== undefined)
  const main = await (await request.get('/src/main.tsx')).text()
  const renderModule = main.match(/from "([^"]*solid-js_web[^"]*)"/)?.[1]
  expect(renderModule).toBeDefined()
  await page.evaluate(async ({ renderModule, clientModule }) => {
    const { render } = await import(renderModule)
    const { DinksterConnection } = await import(clientModule)
    const panelModule = '/src/AgentPermissionsPanel.tsx'
    const stringsModule = '/src/product-strings.tsx'
    const { AgentPermissionsPanel } = await import(panelModule)
    const { AppProductStringsProvider } = await import(stringsModule)
    const host = document.createElement('section')
    host.id = 'local-controls'
    host.style.cssText = 'position:absolute;inset:24px auto auto 24px;box-sizing:border-box;width:calc(100% - 48px);max-width:760px;padding:24px;background:var(--dinkster-surface-panel);z-index:10000;container-type:inline-size'
    document.body.append(host)
    const connection = new DinksterConnection({ id: 'native', baseUrl: '', clientId: 'human' })
    render(() => AppProductStringsProvider({ get children() {
      return AgentPermissionsPanel({ connection, backendLabel: 'Local (authentication off)' })
    } }), host)
  }, {
    renderModule: new URL(renderModule!, page.url()).href,
    clientModule: `/@fs${new URL('../../client/src/dinkster-connection.ts', import.meta.url).pathname}`,
  })
  const controls = page.locator('#local-controls')
  await expect(controls.getByTestId('agent-permission-toggle')).toHaveCount(keys.length * 2)
  await expect(controls.getByText('Built-in agent', { exact: true })).toBeVisible()
  await expect(controls.getByTestId('connect-agent')).toHaveCount(0)
  expect(delegationRequests).toBe(0)
  const evidence = process.env['DINKSTER_DELEGATION_EVIDENCE_DIR'] ?? testInfo.outputPath('screenshots')
  await mkdir(evidence, { recursive: true })
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
  const descriptions = controls.getByTestId('agent-permissions-capabilities').locator('li')
  const description = (key: PermissionCategory) => descriptions.nth(keys.indexOf(key))
  await expect(descriptions).toHaveCount(keys.length)
  await expect(description('edit')).toHaveText('Edit documents: Create, edit and delete shared workflows.')
  await expect(description('share')).toContainText('Change who can access workflows you own')
  await expect(description('execute')).toContainText('Cancel jobs and delete run history.')
  await expect(description('execute')).toContainText('Use stored secrets without revealing their values.')
  await expect(description('read')).toContainText('Read cached data and trim the cache.')
  await expect(description('assetDelete')).toContainText('This does not grant permanent deletion.')
  await expect(description('assetRestore')).toContainText('without overwriting existing files.')
  await expect(description('assetPurge')).toContainText('empty accessible Trash items.')
  await expect(description('operate')).toContainText("only while the agent's owner is an operator")
  await expect(description('operate')).toContainText('does not override the other switches')
  await expect(description('operate')).toContainText('never allows person-only actions')
  for (const locale of ['en', 'zh']) {
    await page.evaluate((locale) => window.__dinksterTest!.app.settings.set('dinkster.locale', locale), locale)
    await expect(description('operate')).toContainText(locale === 'en' ? 'person-only actions' : '\u4ec5\u9650\u672c\u4eba\u6267\u884c\u7684\u64cd\u4f5c')
    await expect(description('execute')).toContainText(locale === 'en' ? 'Use stored secrets' : '\u4f7f\u7528\u5df2\u5b58\u50a8\u7684\u5bc6\u94a5')
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await controls.evaluate((host) => host.scrollWidth <= host.clientWidth)).toBe(true)
      await controls.screenshot({ path: `${evidence}/permissions-${locale}-dark-${width}.png` })
    }
  }
  const toggle = controls.getByTestId('agent-permissions-row').nth(1).locator('[data-category="operate"]')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('dinkster.locale', 'en'))
  const sharing = controls.getByRole('checkbox', { name: 'Manage sharing for Built-in agent', exact: true })
  await expect(sharing).toHaveAttribute('aria-checked', 'false')
  await sharing.click()
  await expect.poll(() => changes).toEqual([{ operate: true }, { share: true }])
  await expect(sharing).toHaveAttribute('aria-checked', 'true')
  await expect(controls.getByRole('checkbox', { name: 'Manage sharing for All your agents', exact: true })).toHaveAttribute('aria-checked', 'false')
  const move = controls.getByRole('checkbox', { name: 'Move outputs to Trash for Built-in agent', exact: true })
  await expect(move).toHaveAttribute('aria-checked', 'false')
  await move.click()
  await expect.poll(() => changes).toEqual([{ operate: true }, { share: true }, { assetDelete: true }])
  await expect(move).toHaveAttribute('aria-checked', 'true')
  for (const label of ['Restore outputs', 'Delete outputs permanently']) {
    await expect(controls.getByRole('checkbox', { name: `${label} for Built-in agent`, exact: true })).toHaveAttribute('aria-checked', 'false')
  }
  await expect(descriptions).toHaveCount(keys.length)
})
