import catalog from '../../core/fixtures/dinkster-nodes-comfy.json' with { type: 'json' }
import { expect, nativeTest as test, openRailPanel, waitForWorkspaceReady } from './fixtures.js'

test('missing node discovery preserves explicit release choice and invalidates stale answers', async ({ page }, info) => {
  let lookups = 0
  const preparations: unknown[] = []
  let applications = 0
  const writes: unknown[] = []
  let installed = false
  let unreadable = false
  let enabled = false
  let response: 'multiple' | 'empty' | 'unavailable' | 'denied' | 'held' = 'multiple'
  let release!: () => void
  let returned!: () => void
  let held = Promise.resolve()
  let done = Promise.resolve()
  const candidates = [{ pack: 'former-provider', version: '9.0' }, { pack: 'current-provider', version: '1.0' }]
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$)))/, route => route.fulfill({ status: 404 }))
  await page.route('**/supervisor/**', route => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/api/principals', route => route.fulfill({ json: [{ principalId: 'alice', kind: 'person', categories: {}, self: true }] }))
  await page.route('**/api/nodes*', route => route.fulfill({ json: { ...catalog, nodes: {}, packs: {} } }))
  await page.route('**/api/library?*', route => route.fulfill({ json: { records: [], cursor: null } }))
  const project = { id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film',
    created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
    environment: { id: 'a'.repeat(32), lastSnapshot: null, lastRunAt: null } }
  await page.route('**/api/environment', route => route.fulfill({ json: { environment: { id: 'a'.repeat(32), snapshot: '1' } } }))
  await page.route('**/api/projects?*', route => route.fulfill({ json: { items: [project], cursor: null } }))
  await page.route('**/api/projects/default', route => {
    if (route.request().method() === 'PATCH') {
      writes.push(route.request().postDataJSON())
      enabled = true
    }
    return route.fulfill({ json: { project: { ...project, revision: enabled ? 2 : 1 } } })
  })
  await page.route('**/api/projects/default/needs', route => route.fulfill({ json: {
    packs: [{ pack: 'saved-untrusted-hint', version: '99.0' }], extra: enabled ? ['current-provider'] : [],
    installed: installed ? [{ pack: 'current-provider', version: '1.0' }] : [],
    unknown: [{ scope: 'local', id: 'readable-unstamped' }], unreadable: unreadable ? [{ scope: 'local', id: 'unreadable' }] : [],
    nodeNeeds: [
      { node: 'image.catalog', pack: null, status: 'unknown', reasons: ['No installed provider.'] },
      { node: 'sound.catalog', pack: null, status: 'unknown', reasons: ['No installed provider.'] },
    ],
  } }))
  await page.route('**/api/packs/install/providers', async route => {
    lookups++
    expect(route.request().postDataJSON()).toEqual({ nodeType: 'image.catalog' })
    const kind = response
    if (kind === 'held') await held
    await route.fulfill(kind === 'unavailable' ? { status: 503, json: { error: 'node-provider-registry-unavailable' } }
      : kind === 'denied' ? { status: 403, json: { error: 'forbidden' } }
      : { json: { nodeType: 'image.catalog', providers: kind === 'empty' ? [] : candidates } }).catch(() => {})
    if (kind === 'held') returned()
  })
  await page.route('**/api/packs/install/prepare', route => {
    preparations.push(route.request().postDataJSON())
    return route.fulfill({ status: 503, json: { error: 'review-unavailable' } })
  })
  await page.route('**/api/packs/install/apply', route => { applications++; return route.fulfill({ status: 500 }) })
  await page.goto('/?dinksterProject=default')
  await waitForWorkspaceReady(page)
  await expect(page.locator('.shell')).toHaveAttribute('aria-busy', 'false')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'provider-discovery', root: 'g0',
      environment: { packs: { 'saved-untrusted-hint': { version: '99.0' } },
        nodes: { 'image.catalog': { pack: 'saved-untrusted-hint', signature: 'old-signature' } } },
      graphs: { g0: { id: 'g0', name: 'Root', nodes: {
        first: { id: 'first', type: 'image.catalog', values: {} }, second: { id: 'second', type: 'image.catalog', values: {} },
        third: { id: 'third', type: 'sound.catalog', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } }, view: { graphs: {} },
    }, 'Missing image')
    await (app as typeof app & { projectNeeds: { checkProjectNeeds(backend: unknown): Promise<void> } })
      .projectNeeds.checkProjectNeeds(app.backendForTab(app.activeTab()!))
  })
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  const find = panel.locator('[data-key="provider:image.catalog"]').getByRole('button', { name: 'Find providers', exact: true })
  const cancel = panel.getByRole('button', { name: 'Cancel', exact: true })
  const review = panel.getByRole('button', { name: 'Review current-provider 1.0', exact: true })
  await expect(panel.getByRole('button', { name: 'Find providers', exact: true })).toHaveCount(2)
  await expect(panel.locator('[data-key="pack:saved-untrusted-hint"]')).toHaveCount(0)
  expect(lookups).toBe(0)
  expect(preparations).toEqual([])
  await panel.screenshot({ path: info.outputPath('missing-node.png') })
  await find.click()
  await expect(review).toBeVisible()
  await expect(review).toHaveAttribute('data-fill', 'outline')
  await expect(review).toHaveAttribute('data-role', 'neutral')
  await expect(panel.getByRole('button', { name: 'Review former-provider 9.0', exact: true })).toBeVisible()
  expect(preparations).toEqual([])
  await panel.screenshot({ path: info.outputPath('provider-choices.png') })
  await cancel.click()
  await expect(review).toHaveCount(0)
  for (const kind of ['empty', 'unavailable', 'denied'] as const) {
    response = kind
    await find.click()
    if (kind === 'empty') await expect(panel).toContainText('The configured registry has no provider for this node.')
    else {
      await expect(panel.locator('.dinkster-problem-details').getByRole('alert')).toBeVisible()
      await expect(panel).not.toContainText('The configured registry has no provider for this node.')
    }
    await panel.screenshot({ path: info.outputPath(`provider-${kind}.png`) })
    await cancel.click()
  }
  for (const change of ['cancel', 'document', 'principal', 'registry', 'tab'] as const) {
    response = 'held'
    held = new Promise<void>(resolve => { release = resolve })
    done = new Promise<void>(resolve => { returned = resolve })
    const before = lookups
    await find.click()
    await expect.poll(() => lookups).toBe(before + 1)
    if (change === 'cancel') {
      await panel.screenshot({ path: info.outputPath('provider-loading.png') })
      await cancel.click()
    }
    else await page.evaluate(async change => {
      const app = window.__dinksterTest!.app
      const tab = app.activeTab()!
      const backend = app.backendForTab(tab)
      if (change === 'principal') (backend.connection.principalGeneration as unknown as { set(value: number): void })
        .set(backend.connection.principalGeneration.get() + 1)
      else if (change === 'registry') backend.registry.set({ ...backend.registry.get()! } as unknown as Parameters<typeof backend.registry.set>[0])
      else if (change === 'document') {
        const outcome = tab.store.dispatch({ command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'first', title: 'Edited during lookup' } })
        if (!outcome.ok) throw new Error('Edit refused')
      }
      else {
        await app.openDocument({ ...tab.store.doc, lineage: 'another-tab' }, 'Another workflow')
        await app.settleWorkflow(app.activeTab()!)
      }
    }, change)
    release()
    await done
    await expect(review).toHaveCount(0)
    expect(preparations).toEqual([])
  }
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    for (const tab of app.tabs.get()) app.closeTab(tab.id)
    await app.createWorkflow()
    await app.settleWorkflow(app.activeTab()!)
    await (app as typeof app & { projectNeeds: { checkProjectNeeds(backend: unknown): Promise<void> } })
      .projectNeeds.checkProjectNeeds(app.backendForTab(app.activeTab()!))
  })
  await expect(panel.getByRole('button', { name: 'Find providers', exact: true })).toHaveCount(2)
  await expect(panel.locator('[data-key="pack:saved-untrusted-hint"]')).toHaveCount(0)
  await panel.screenshot({ path: info.outputPath('closed-saved-needs.png') })
  response = 'multiple'
  await find.click()
  await expect(review).toBeVisible()
  await review.click()
  await expect.poll(() => preparations).toEqual([{ packs: [{ pack: 'current-provider', version: '1.0' }], project: 'default', revision: 1, scope: 'every-project' }])
  await expect(panel.locator('[data-key="provider:sound.catalog"]')).toBeVisible()
  await panel.screenshot({ path: info.outputPath('partial-provider-review.png') })
  installed = true
  unreadable = true
  await find.click()
  await review.click()
  const prompt = page.locator('[data-modal="project-needs"]')
  await expect(prompt).toBeVisible()
  expect(writes).toEqual([])
  await prompt.getByRole('button', { name: 'Enable packs in this project', exact: true }).click()
  await expect(prompt.getByRole('alert')).toContainText("Identify the workflow's missing nodes before reviewing an installation.")
  expect(writes).toEqual([])
  expect(preparations).toHaveLength(1)
  await prompt.screenshot({ path: info.outputPath('installed-provider-blocked.png') })
  await prompt.getByRole('button', { name: 'Close', exact: true }).click()
  unreadable = false
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await (app as typeof app & { projectNeeds: { checkProjectNeeds(backend: unknown): Promise<void> } })
      .projectNeeds.checkProjectNeeds(app.backendForTab(app.activeTab()!))
  })
  await find.click()
  await review.click()
  await expect.poll(() => writes).toEqual([{ revision: 1, patch: { packs: { extra: ['current-provider'] } } }])
  expect(preparations).toHaveLength(1)
  await expect(panel.locator('[data-key="provider:sound.catalog"]')).toBeVisible()
  expect(applications).toBe(0)
  expect(errors).toEqual([])
})
