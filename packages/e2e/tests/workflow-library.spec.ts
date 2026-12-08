/**
 * Workflow-library write paths against the real Dinkster backend. The UI owns
 * save, browse, and reopen; the bridge is used only for deterministic setup
 * and a document command whose persisted result can be asserted exactly.
 */
import { chooseLibrarySource, expect, openRailPanel, selectProductOption, waitForWorkspaceReady, nativeTest as test, type Page } from './fixtures.js'

const uniqueName = (label: string): string =>
  `e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`

/**
 * Library routes (/api/library, /api/assets) exist only on a NATIVE Dinkster
 * backend, not on the ComfyUI backend the rest of the suite requires. The
 * suite must stay runnable without one, so these tests skip (loudly, not
 * silently pass) when no native server answers.
 */
const NATIVE_BACKEND = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'

async function openNamedCopy(page: Page, title: string): Promise<void> {
  const failures = await page.evaluate(async (name) => {
    const app = window.__dinksterTest!.app
    const source = app.activeTab()!
    const owner = app.backendForTab(source)
    const doc = structuredClone(source.store.doc) as unknown as {
      lineage: string
      root: string
      graphs: Record<string, {
        nodes: Record<string, unknown>
      }>
      view: { graphs: Record<string, {
        nodes: Record<string, unknown>
      }> }
    }
    // A distinct lineage prevents this fixture from replacing the startup tab.
    doc.lineage = name
    doc.graphs[doc.root]!.nodes.n0 ??= {
      id: 'n0',
      type: 'dev.image.gradient',
      values: { width: 8, height: 8 },
    }
    doc.view.graphs[doc.root]!.nodes.n0 ??= { position: { x: 120, y: 120 } }
    const diagnostics = (await app.openDocument(doc, name))
    const opened = app.activeTab()
    if (diagnostics.length === 0 && opened !== undefined) {
      app.setTabTarget(opened.id, owner.id)
    }
    return diagnostics
  }, title)
  expect(failures).toEqual([])
  await page.waitForFunction(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)
}

async function waitForDocumentToSettle(page: Page): Promise<void> {
  await expect(async () => {
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
    await page.waitForTimeout(500)
    const after = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
    expect(after).toBe(before)
  }).toPass({ timeout: 15_000 })
}

async function openWorkflows(page: Page): Promise<void> {
  await page.getByTestId('library-toggle').click()
  const library = page.getByTestId('library-overlay')
  await expect(library).toBeVisible()
  await chooseLibrarySource(page, 'workflows')
}

function workflowRow(page: Page, title: string) {
  return page.getByTestId('library-overlay').getByTestId('collection-entry').filter({ hasText: title })
}

async function targetNativeBackend(page: Page): Promise<void> {
  await waitForWorkspaceReady(page)
  const alreadyNative = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()
    return tab !== undefined && app.backendForTab(tab).protocol === 'dinkster'
  })
  if (!alreadyNative) {
    await page.getByTestId('status-connection').click()
    await page.getByRole('button', { name: 'Add backend', exact: true }).click()
    await page.getByTestId('backend-url-input').fill(NATIVE_BACKEND)
    await page.getByTestId('backend-add').click()
    await expect(page.getByTestId('tab-target')).toBeVisible()
    await selectProductOption(page, page.getByTestId('tab-target'), NATIVE_BACKEND)
  }
  await expect.poll(() => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()
    if (tab === undefined) return undefined
    const backend = app.backendForTab(tab)
    return `${backend.protocol}:${backend.schemaState.get().status}`
  }), { timeout: 15_000 }).toBe('dinkster:ready')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected')
  await expect(page.getByTestId('composition-progress')).not.toBeVisible()
}

async function saveWorkflow(page: Page): Promise<void> {
  const save = page.locator('[data-testid=context-menu-item][data-item-id="workflow.save"]')
  // Wait for the response and the app's save chain so the link and dirty
  // state are committed before the test issues another action.
  if (!(await save.isVisible())) {
    const file = page.locator('[data-item-id="appMenu.file"]')
    if (!(await file.isVisible())) await page.getByTestId('dinkster-menu-button').click()
    await file.hover()
  }
  await expect(save).toBeVisible()
  await expect(save).not.toHaveClass(/disabled/)
  await Promise.all([
    page.waitForResponse(
      (candidate) =>
        new URL(candidate.url()).pathname.startsWith('/api/library') &&
        ['POST', 'PATCH'].includes(candidate.request().method()),
      { timeout: 15_000 },
    ),
    save.click(),
  ])
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string } | undefined
      saveChains: Map<string, Promise<boolean>>
    }
    const tab = app.activeTab()
    const saving = tab === undefined ? undefined : app.saveChains.get(tab.id)
    if (saving !== undefined) await saving
  })
}

async function saveWorkflowUntilClean(page: Page): Promise<void> {
  const dirty = page.locator('.tab.active .tab-dirty')
  // A document change during an in-flight save is intentionally not marked
  // clean. Save the newer revision just as a user would after that race.
  await expect(async () => {
    await saveWorkflow(page)
    await expect(dirty).not.toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 30_000 })
}

test.beforeEach(async ({ page }) => {
  try {
    const probe = await fetch(`${NATIVE_BACKEND}/api/library?scope=local`, { signal: AbortSignal.timeout(2000) })
    test.skip(!probe.ok, `native Dinkster backend at ${NATIVE_BACKEND} did not serve /api/library`)
  } catch {
    test.skip(true, `no native Dinkster backend reachable at ${NATIVE_BACKEND} (set DINKSTER_NATIVE_BACKEND)`)
  }
  await page.goto('/')
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
})

test('imports independent workflows from another project without opening them or exposing foreign records', async ({ page }, testInfo) => {
  const suffix = Date.now().toString(36)
  const sourceProject = `source-${suffix}`
  const sourceTitle = `Source studio ${suffix}`
  const destination = `destination-${suffix}`
  const name = `Imported workflow ${suffix}`
  for (const [id, title] of [[sourceProject, sourceTitle], [destination, `Destination studio ${suffix}`]]) {
    expect((await page.request.post(`${NATIVE_BACKEND}/api/projects`, { data: { id, name: title } })).ok()).toBe(true)
  }
  const template = await page.request.get(`${NATIVE_BACKEND}/api/packs/dinkster-nodes-dev/templates/node-features`)
  expect(template.ok()).toBe(true)
  const document = await template.json()
  const uploaded = await page.request.post(`${NATIVE_BACKEND}/api/assets`, { data: JSON.stringify(document), headers: { 'Content-Type': 'application/octet-stream' } })
  expect(uploaded.ok()).toBe(true)
  const { digest } = await uploaded.json() as { digest: string }
  const created = await page.request.post(`${NATIVE_BACKEND}/api/library`, { data: {
    scope: 'local', project: sourceProject, name, digest, mediaType: 'application/x-dinkster-workflow+json', labels: ['workflow'],
  } })
  expect(created.status()).toBe(201)
  const source = await created.json() as { id: string; revision: number }
  await page.goto(`/?dinksterProject=${destination}`)
  await targetNativeBackend(page)
  await openWorkflows(page)
  const library = page.getByTestId('library-overlay')
  const open = library.getByRole('button', { name: 'Add from another project', exact: true })
  const options = library.getByRole('button', { name: 'Options', exact: true })
  await expect(open).toHaveCount(1)
  await expect(workflowRow(page, name)).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('workflow-import-empty.png') })
  await options.click()
  await expect(page.getByRole('menuitem', { name: 'Add from another project', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('workflow-import-toolbar.png') })
  await page.keyboard.press('Escape')
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Add workflows from another project' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Source project' }).click()
  await page.getByRole('option', { name: sourceTitle, exact: true }).click()
  const row = dialog.locator('.dinkster-row').filter({ hasText: name })
  await expect(row).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('workflow-import-list.png') })
  const tabsBefore = await page.evaluate(() => window.__dinksterTest!.app.tabs.get().map((tab) => tab.id))
  const copied = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/library' && response.request().method() === 'POST')
  await row.getByRole('button', { name: 'Add', exact: true }).click()
  const response = await copied
  expect(response.status()).toBe(201)
  const copy = await response.json() as { id: string; project: string; name: string; revision: number }
  expect(copy.id).not.toBe(source.id)
  expect(copy.project).toBe(destination)
  expect(copy.name).toBe(name)
  await expect(row).toContainText('Added')
  await expect(workflowRow(page, name)).toHaveCount(1)
  expect(await page.evaluate(() => window.__dinksterTest!.app.tabs.get().map((tab) => tab.id))).toEqual(tabsBefore)
  await page.screenshot({ path: testInfo.outputPath('workflow-import-added.png') })
  await page.keyboard.press('Escape')
  const copyName = `${name} edited`
  const renamed = await page.request.patch(`${NATIVE_BACKEND}/api/library/${copy.id}`, { data: { scope: 'local', revision: copy.revision, name: copyName } })
  expect(renamed.ok()).toBe(true)
  const renamedCopy = await renamed.json() as { revision: number }
  await options.click()
  await page.getByRole('menuitem', { name: 'Add from another project', exact: true }).click()
  await dialog.getByRole('combobox', { name: 'Source project' }).click()
  await page.getByRole('option', { name: sourceTitle, exact: true }).click()
  const copiedAgain = page.waitForResponse((answer) => new URL(answer.url()).pathname === '/api/library' && answer.request().method() === 'POST')
  await row.getByRole('button', { name: 'Add', exact: true }).click()
  const secondResponse = await copiedAgain
  expect(secondResponse.status()).toBe(201)
  const second = await secondResponse.json() as { id: string }
  expect(second.id).toEqual(expect.any(String))
  expect(second.id).not.toBe('')
  expect(new Set([source.id, copy.id, second.id]).size).toBe(3)
  await page.keyboard.press('Escape')
  document.graphs[document.root].nodes.mirror.values.gain = 1.75
  const changed = await page.request.post(`${NATIVE_BACKEND}/api/assets`, { data: JSON.stringify(document), headers: { 'Content-Type': 'application/octet-stream' } })
  const changedDigest = (await changed.json()).digest as string
  expect((await page.request.patch(`${NATIVE_BACKEND}/api/library/${source.id}`, { data: { scope: 'local', revision: source.revision, name: 'Foreign workflow only', digest: changedDigest } })).ok()).toBe(true)
  const unchanged = await (await page.request.get(`${NATIVE_BACKEND}/api/library/${copy.id}?scope=local`)).json()
  expect(unchanged.name).toBe(copyName)
  expect(unchanged.digest).toBe(digest)
  const destinationBody = await (await page.request.get(`${NATIVE_BACKEND}/api/assets/${unchanged.digest}`)).json()
  destinationBody.graphs[destinationBody.root].nodes.mirror.values.gain = 0.25
  const destinationUpload = await page.request.post(`${NATIVE_BACKEND}/api/assets`, { data: JSON.stringify(destinationBody), headers: { 'Content-Type': 'application/octet-stream' } })
  const destinationDigest = (await destinationUpload.json()).digest as string
  expect((await page.request.patch(`${NATIVE_BACKEND}/api/library/${copy.id}`, { data: { scope: 'local', revision: renamedCopy.revision, digest: destinationDigest } })).ok()).toBe(true)
  const sourceAfter = await (await page.request.get(`${NATIVE_BACKEND}/api/library/${source.id}?scope=local`)).json()
  expect(sourceAfter.name).toBe('Foreign workflow only')
  expect(sourceAfter.digest).toBe(changedDigest)
  expect((await (await page.request.get(`${NATIVE_BACKEND}/api/library/${second.id}?scope=local`)).json()).digest).toBe(digest)
  await library.locator(`[data-entry="${copy.id}"]`).click()
  await expect(library).not.toBeVisible()
  await expect(page.locator('.tab.active .tab-select')).toHaveText(copyName)
  expect(await page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return doc.graphs[doc.root]!.nodes.mirror!.values['gain']
  })).toBe(0.25)
  expect((await page.request.delete(`${NATIVE_BACKEND}/api/library/${copy.id}?scope=local`)).ok()).toBe(true)
  expect((await page.request.get(`${NATIVE_BACKEND}/api/library/${source.id}?scope=local`)).ok()).toBe(true)
  expect((await page.request.get(`${NATIVE_BACKEND}/api/library/${second.id}?scope=local`)).ok()).toBe(true)
  await page.reload()
  await targetNativeBackend(page)
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+k')
  const search = page.getByTestId('universal-search-input')
  await search.fill(name)
  await expect(page.locator('[data-group="core.workflows"]').getByRole('option', { name: new RegExp(name) })).toBeVisible()
  const foreignQuery = page.waitForResponse((answer) => new URL(answer.url()).pathname === '/api/library' && new URL(answer.url()).searchParams.get('q') === 'Foreign workflow only')
  await search.fill('Foreign workflow only')
  await foreignQuery
  await expect(page.locator('[data-group="core.workflows"]').getByRole('option')).toHaveCount(0)
  await search.fill('Add workflows from another project')
  await page.locator('[data-group="core.commands"]').getByRole('option', { name: /Add workflows from another project/ }).click()
  await expect(dialog).toBeVisible()
})

test.describe('shared native library', () => {
  test.use({ seedWorkflows: false })

  test('peer engine publications refresh an open collection without replacing a dirty tab', async ({ page }, testInfo) => {
    const peer = process.env['DINKSTER_SHARED_LIBRARY_PEER']
    test.skip(peer === undefined, 'requires a second real engine sharing the native library')
    const title = uniqueName('published-by-peer')
    await page.evaluate(() => window.__dinksterTest!.app.createWorkflow())
    await targetNativeBackend(page)
    await openNamedCopy(page, uniqueName('unsaved-local-work'))
    await waitForDocumentToSettle(page)
    await expect(page.locator('.tab.active .tab-dirty')).toBeVisible()
    const original = await page.evaluate(() => {
      const tab = window.__dinksterTest!.app.activeTab()!
      return { id: tab.id, title: tab.title, doc: structuredClone(tab.store.doc) }
    })
    await openWorkflows(page)
    await expect(workflowRow(page, title)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('shared-library-before.png') })

    const upload = await page.request.post(`${peer!}/api/assets`, {
      data: JSON.stringify(original.doc),
    })
    expect(upload.status()).toBe(201)
    const { digest } = await upload.json() as { digest: string }
    const published = await page.request.post(`${peer!}/api/library`, {
      data: { scope: 'local', name: title, digest, mediaType: 'application/x-dinkster-workflow+json', labels: ['workflow'] },
    })
    expect(published.status()).toBe(201)
    const record = await published.json() as { id: string; revision: number }
    await expect(workflowRow(page, title)).toHaveCount(1)

    const renamed = `${title}-renamed`
    const patched = await page.request.patch(`${peer!}/api/library/${record.id}`, {
      data: { scope: 'local', revision: record.revision, name: renamed },
    })
    expect(patched.status()).toBe(200)
    await expect(workflowRow(page, renamed)).toHaveCount(1)
    await expect(workflowRow(page, title).filter({ hasNotText: renamed })).toHaveCount(0)
    expect(await page.evaluate(() => {
      const tab = window.__dinksterTest!.app.activeTab()!
      return { id: tab.id, title: tab.title, doc: structuredClone(tab.store.doc) }
    })).toEqual(original)
    await expect(page.locator('.tab.active .tab-dirty')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('shared-library-after.png') })
    await testInfo.attach('Before peer publication', { path: testInfo.outputPath('shared-library-before.png'), contentType: 'image/png' })
    await testInfo.attach('After peer publication and rename', { path: testInfo.outputPath('shared-library-after.png'), contentType: 'image/png' })
  })
})

test('save new workflow, patch the same record, and reopen modified content', async ({ page }) => {
  const title = uniqueName('save-patch-open')
  await targetNativeBackend(page)
  await openNamedCopy(page, title)
  await waitForDocumentToSettle(page)

  await expect(page.locator('.tab.active .tab-dirty')).toBeVisible()
  await saveWorkflowUntilClean(page)

  await openWorkflows(page)
  await expect(workflowRow(page, title)).toHaveCount(1)
  await page.getByTestId('library-toggle').click()

  const persistedPosition = { x: 431, y: 287 }
  const changed = await page.evaluate((position) => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return (tab.store as unknown as {
      dispatch(invocation: { command: string; params: unknown }): { ok: boolean }
    }).dispatch({
      command: 'node.move',
      params: { graphId: tab.store.doc.root, positions: { n0: position } },
    }).ok
  }, persistedPosition)
  expect(changed).toBe(true)
  await expect(page.locator('.tab.active .tab-dirty')).toBeVisible()

  await saveWorkflowUntilClean(page)
  await openWorkflows(page)
  // A linked tab must PATCH its original record, never POST a duplicate.
  await expect(workflowRow(page, title)).toHaveCount(1)
  await page.getByTestId('library-toggle').click()

  await page.locator('.tab.active').hover()
  await page.locator('.tab.active').getByTestId('tab-close').click()
  // Library browsing follows the active tab's backend, just like save does.
  await targetNativeBackend(page)
  await openWorkflows(page)
  await workflowRow(page, title).click()
  await expect(page.getByTestId('library-overlay')).not.toBeVisible()
  await expect(page.locator('.tab.active .tab-select')).toHaveText(title)
  await expect(page.locator('.tab.active .tab-dirty')).not.toBeVisible()
  expect(await page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return {
      node: doc.graphs[doc.root]!.nodes.n0?.id,
      position: doc.view.graphs[doc.root]!.nodes.n0!.position,
    }
  })).toEqual({ node: 'n0', position: persistedPosition })
})

test('failed new save surfaces a Problem, stays dirty, and retries successfully', async ({ page }) => {
  const title = uniqueName('save-retry')
  await targetNativeBackend(page)
  await openNamedCopy(page, title)
  await waitForDocumentToSettle(page)

  const createRoute = '**/api/library*'
  let failureInjected = false
  await page.route(createRoute, async (route) => {
    if (route.request().method() === 'POST') {
      failureInjected = true
      await route.fulfill({ status: 500, body: 'injected save failure' })
    } else {
      await route.continue()
    }
  })
  await saveWorkflow(page)
  expect(failureInjected).toBe(true)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.problems.get().some((problem) => problem.code === 'library.saveFailed'),
  )).toBe(true)
  await openRailPanel(page, 'Problems')
  await expect(page.getByTestId('problems-panel')).toContainText('The workflow could not be saved. The engine reported an error.')
  await expect(page.locator('.tab.active .tab-dirty')).toBeVisible()

  await page.getByTestId('bottom-panel-toggle').click()
  await selectProductOption(page, page.getByTestId('log-scope'), 'app')
  await expect(page.getByTestId('log-panel')).toContainText('POST /api/library failed: 500')

  await page.unroute(createRoute)
  await saveWorkflowUntilClean(page)
  await openWorkflows(page)
  await expect(workflowRow(page, title)).toHaveCount(1)
})

test('saved workflows and blueprints drag from the library onto a Board at the drop point with one undo', async ({ page }, testInfo) => {
  await page.evaluate(() => localStorage.setItem('dinkster.theme', 'dark'))
  await page.reload()
  await targetNativeBackend(page)
  const title = uniqueName('Board source')
  await openNamedCopy(page, title)
  await saveWorkflowUntilClean(page)
  const saved = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return { tab: app.activeTabId.get(), document: structuredClone(app.activeTab()!.store.doc) }
  })
  const blueprintBody = await page.request.get(`${NATIVE_BACKEND}/api/packs/dinkster-nodes-dev/blueprints/node-features`)
  expect(blueprintBody.ok()).toBe(true)
  const uploaded = await page.request.post(`${NATIVE_BACKEND}/api/assets`, {
    data: await blueprintBody.text(), headers: { 'Content-Type': 'application/octet-stream' },
  })
  expect(uploaded.ok()).toBe(true)
  const blueprintName = `${title} blueprint`
  const blueprint = await page.request.post(`${NATIVE_BACKEND}/api/library`, { data: {
    scope: 'local', project: 'default', name: blueprintName, digest: (await uploaded.json()).digest,
    mediaType: 'application/x-dinkster-workflow+json', labels: ['blueprint'],
  } })
  expect(blueprint.ok()).toBe(true)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.settings.set('features.board.enabled', true)
    ;(app.commands.get('board.new') as { id: string; run(): void }).run()
  })
  await openWorkflows(page)
  const board = page.locator('.dinkster-board').first()
  const bounds = (await board.boundingBox())!
  const drop = { x: Math.round(bounds.width * 0.63), y: Math.round(bounds.height * 0.41) }
  const screen = { x: bounds.x + drop.x, y: bounds.y + drop.y }
  for (const [source, name, kind] of [['workflows', title, 'workflow'], ['blueprints', blueprintName, 'blueprint']] as const) {
    if (source === 'blueprints') {
      const library = page.getByTestId('library-overlay')
      await chooseLibrarySource(page, 'blueprints')
    }
    const row = workflowRow(page, name)
    await expect(row).toBeVisible()
    await expect(row).toHaveAttribute('draggable', 'true')
    await row.dragTo(board, { targetPosition: drop })
    const card = board.locator('.dinkster-board-card').filter({ hasText: name })
    await expect(card).toBeVisible()
    const placed = (await card.boundingBox())!
    expect(placed.x + placed.width / 2).toBeCloseTo(screen.x, 0)
    expect(placed.y).toBeCloseTo(screen.y - 94, 0)
    await expect(board.locator(`[data-board-item][data-kind=${kind}]`)).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath(`${kind}-board-drop.png`) })
    await board.press('Control+z')
    await expect(board.locator('.dinkster-board-card')).toHaveCount(0)
    await board.press('Control+Shift+z')
    await expect(card).toBeVisible()
    await board.press('Control+z')
    await expect(board.locator('.dinkster-board-card')).toHaveCount(0)
  }
  await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), saved.tab)
  // A library drag is not a file import and must leave the workflow canvas alone.
  const library = page.getByTestId('library-overlay')
  await chooseLibrarySource(page, 'workflows')
  await workflowRow(page, title).dragTo(page.getByTestId('graph-canvas'))
  expect(await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))).toEqual(saved.document)
})

test('wheel scrolling keeps the current Library row, and node help leaves and returns with its row', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto('/')
  await targetNativeBackend(page)
  const prefix = uniqueName('scroll-help')
  const document = await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc))
  const uploaded = await request.post(`${NATIVE_BACKEND}/api/assets`, {
    headers: { 'Content-Type': 'application/octet-stream' }, data: document,
  })
  expect(uploaded.ok()).toBe(true)
  const { digest } = await uploaded.json() as { digest: string }
  // The last record is newest and outside the search, so the first row shows when the search has applied.
  for (const name of [...Array.from({ length: 28 }, (_, index) => `${prefix}-${index}`), uniqueName('outside-search')]) {
    const created = await request.post(`${NATIVE_BACKEND}/api/library`, { data: {
      scope: 'local', project: 'default', name, digest,
      mediaType: 'application/vnd.dinkster.workflow+json', labels: ['workflow'],
    } })
    expect(created.ok()).toBe(true)
  }
  await openWorkflows(page)
  const library = page.getByTestId('library-overlay')
  await library.getByTestId('collection-search').fill(prefix)
  const rows = library.getByTestId('collection-entry')
  await expect(rows.first()).toContainText(prefix)
  await rows.first().focus()
  await page.keyboard.press('ArrowDown')
  const row = rows.nth(1)
  await expect(row).toHaveAttribute('aria-selected', 'true')
  const list = library.getByTestId('collection-items')
  const box = (await list.boundingBox())!
  // Wheel on the list's gutter keeps the keyboard-focused row current.
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2)
  await page.mouse.wheel(0, 650)
  await expect.poll(async () => (await row.boundingBox())!.y + (await row.boundingBox())!.height).toBeLessThan(box.y)
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await expect(library.getByTestId('library-detail-rail')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('library-row-out.png') })
  await page.mouse.wheel(0, -650)
  await expect(row).toBeInViewport()
  await page.getByTestId('library-toggle').click()
  await expect(library).toBeHidden()
  const canvas = page.getByTestId('graph-canvas')
  const canvasBox = (await canvas.boundingBox())!
  // The empty canvas's centered template button is not a node-search target.
  await canvas.dblclick({ position: { x: canvasBox.width / 4, y: canvasBox.height / 4 } })
  const search = page.getByTestId('node-palette')
  const current = search.locator('[role="option"][aria-selected="true"]')
  const preview = search.getByTestId('search-preview')
  await expect(preview).toBeVisible()
  const nodeTitle = await preview.getByRole('heading').textContent()
  const results = search.getByRole('listbox')
  const resultsBox = (await results.boundingBox())!
  await page.mouse.move(resultsBox.x + resultsBox.width / 2, resultsBox.y + 20)
  await page.mouse.wheel(0, 650)
  await expect(current).not.toBeInViewport()
  await expect(preview).toBeHidden()
  await page.screenshot({ path: testInfo.outputPath('node-row-out.png') })
  await page.mouse.wheel(0, -650)
  await expect(preview).toBeVisible()
  await expect(preview.getByRole('heading')).toHaveText(nodeTitle!)
  expect((await preview.boundingBox())!.y).toBeGreaterThanOrEqual((await search.boundingBox())!.y)
  await page.screenshot({ path: testInfo.outputPath('node-row-back.png') })
})

test.describe('project of a saved workflow', () => {
  test.use({ seedWorkflows: false })

  test('a workflow saved in a project other than Default is recorded in that project, and saving again keeps it there', async ({ page }, testInfo) => {
    const project = `p-${uniqueName('save-project')}`.slice(0, 64).toLowerCase()
    const title = uniqueName('project-workflow')
    const registered = await fetch(`${NATIVE_BACKEND}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: project, name: 'Saved elsewhere' }),
    })
    expect(registered.ok).toBe(true)
    const ids = async (scope: string) => {
      const response = await fetch(`${NATIVE_BACKEND}/api/library?scope=local&project=${scope}`)
      return ((await response.json()) as { records: { id: string }[] }).records.map((record) => record.id)
    }
    // Ctrl+S, as a user saves; each save waits for the library's answer.
    const save = async (method: 'POST' | 'PATCH') => {
      const answered = page.waitForResponse((response) =>
        new URL(response.url()).pathname.startsWith('/api/library') && response.request().method() === method)
      await page.keyboard.press('Control+s')
      expect((await answered).ok()).toBe(true)
    }
    await page.goto(`/?dinksterProject=${project}`)
    await targetNativeBackend(page)
    // Catalog readiness can precede project restoration, which suppresses shortcuts.
    await expect(page.locator('.shell')).toHaveAttribute('aria-busy', 'false')
    await page.evaluate((name) => {
      const app = window.__dinksterTest!.app
      return app.renameTab(app.activeTab()!.id, name)
    }, title)
    await page.screenshot({ path: testInfo.outputPath('project-before-save.png') })
    await save('POST')
    const saved = await ids(project)
    expect(saved).toHaveLength(1)
    expect(await ids('default')).not.toContain(saved[0])

    // A second save patches the same record, which stays in the project.
    await save('PATCH')
    expect(await ids(project)).toEqual(saved)
    expect(await ids('default')).not.toContain(saved[0])
    await openWorkflows(page)
    await expect(workflowRow(page, title)).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath('project-after-save.png') })
  })
})
