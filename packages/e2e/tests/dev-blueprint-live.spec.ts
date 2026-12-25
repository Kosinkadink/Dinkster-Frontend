import { chooseLibrarySource, expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('updated sampler blueprints load even when the browser retained their previous bytes', async ({ page }) => {
  // Routing disables the browser cache. Only the old, unversioned URLs have stale bytes.
  await page.route(/\/api\/packs\/dinkster-sampling\/blueprints\/k-sampler(-advanced)?$/, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, body: await response.text() + '\n' })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const canvas = page.getByTestId('graph-canvas')
  for (const [id, name, x, count] of [['k-sampler', 'KSampler', 300, 1], ['k-sampler-advanced', 'KSampler Advanced', 720, 2]] as const) {
    const position = { x, y: 310 }
    await canvas.dblclick({ position })
    await page.getByTestId('palette-search').fill(name)
    await page.locator(`[data-key="entry:blueprint:dinkster-sampling/${id}"]`).click()
    await canvas.click({ position })
    await expect.poll(() => page.evaluate(() => {
      const doc = window.__dinksterTest!.app.activeTab()!.store.doc
      return Object.values(doc.graphs[doc.root]!.nodes).filter(node => node.type.startsWith('#') && doc.graphs[node.type.slice(1)]?.boundary).length
    })).toBe(count)
  }
  const openSearch = async () => {
    await canvas.dblclick({ position: { x: 160, y: 150 } })
    await page.getByTestId('palette-search').fill('KSampler')
    await expect(page.getByRole('option', { name: 'KSampler dinkster-sampling', exact: true })).toBeVisible()
  }
  await openSearch()
  await expect(page.locator('[data-key^="entry:#"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  const source = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const [graphId, graph] = Object.entries(tab.store.doc.graphs).find(([, item]) =>
      Object.values(item.nodes).some(node => node.type === 'dinkster.sampling.prepare_sampling'))!
    const node = Object.values(graph.nodes).find(item => item.type === 'dinkster.sampling.prepare_sampling')!
    const result = await app.dispatchTo(tab, { command: 'node.setValue', params: {
      graphId, nodeId: node.id, inputId: 'steps', value: 77,
    } })
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics))
    return graphId
  })
  await openSearch()
  await expect(page.getByRole('option', { name: 'KSampler Modified copy', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('palette-search').press('Enter')
  await canvas.click({ position: { x: 160, y: 150 } })
  await expect.poll(() => page.evaluate(id => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.entries(doc.graphs).some(([key, graph]) => key !== id && key !== doc.root &&
      Object.values(graph.nodes).some(node => node.values?.steps === 77))
  }, source)).toBe(true)
})

test('saves an inner subgraph as a detached blueprint from its frame menu', async ({ page }, testInfo) => {
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()
    .some((backend) => backend.schemaState.get().status === 'ready'))).toBe(true)
  const name = `Inner tools ${Date.now().toString(36)}`
  expect(await page.evaluate(async (name) => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: `inner-blueprint-${name}`, root: 'root',
    graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        frame: { id: 'frame', type: '#body', values: {} },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
        inner: { id: 'inner', type: '#leaf', values: {} },
      } },
      leaf: { id: 'leaf', name, nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
        content: { id: 'content', type: '#atom', values: {} },
      } },
      atom: { id: 'atom', name: 'Amount', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {}, boundary: { body: [] } },
    },
    view: { graphs: {
      root: { nodes: { frame: { position: { x: 100, y: 120 }, frame: { open: true } } } },
      body: { nodes: { inner: { position: { x: 60, y: 80 } } } },
      leaf: { nodes: { content: { position: { x: 40, y: 60 } } } },
    } },
  }, 'Inner blueprint'), name)).toEqual([])
  const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.source?.nodeId === 'inner'))).toBe(true)
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    renderer.setViewport({ x: 0, y: 0, scale: 1 })
    const node = renderer.getScene().nodes.find((node) => node.source?.nodeId === 'inner')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + node.layout.headerHeight / 2 }
  })
  await page.mouse.click(point.x, point.y)
  await page.mouse.click(point.x, point.y, { button: 'right' })
  const save = page.locator('[data-item-id="core.subgraph.saveBlueprint"]')
  await expect(save).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('inner-blueprint-menu.png') })
  const created = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/library' && response.request().method() === 'POST')
  await save.click()
  const response = await created
  expect(response.status()).toBe(201)
  const record = await response.json() as { id: string; digest: string; name: string }
  expect(record.name).toBe(name)
  const backend = process.env['DINKSTER_NATIVE_BACKEND']!
  const saved = await (await page.request.get(`${backend}/api/assets/${record.digest}`)).json()
  expect(saved.graphs[saved.root].nodes).toEqual(before.graphs.leaf!.nodes)
  expect(saved.graphs.atom).toEqual(before.graphs.atom)
  expect(saved.graphs.body).toBeUndefined()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
  const toast = page.locator('.dinkster-toast-message').filter({ has: page.getByRole('button', { name: 'Show in Library', exact: true }) }).filter({ hasText: name })
  await expect(toast.locator('.dinkster-toast-subject')).toHaveText(name)
  await page.screenshot({ path: testInfo.outputPath('inner-blueprint-saved.png') })
  expect((await page.request.delete(`${backend}/api/library/${record.id}?scope=local`)).ok()).toBe(true)
})

test('imports independent project-owned blueprints without exposing foreign records in search', async ({ page }, testInfo) => {
  const backend = process.env['DINKSTER_NATIVE_BACKEND']!
  const suffix = Date.now().toString(36)
  const sourceProject = `source-${suffix}`
  const emptyProject = `empty-${suffix}`
  const name = `Imported image tools ${suffix}`
  for (const [id, title] of [[sourceProject, 'A source studio'], [emptyProject, 'Z empty studio']]) {
    expect((await page.request.post(`${backend}/api/projects`, { data: { id, name: title } })).ok()).toBe(true)
  }
  const body = await page.request.get(`${backend}/api/packs/dinkster-nodes-dev/blueprints/node-features`)
  expect(body.ok()).toBe(true)
  const document = await body.json()
  const uploaded = await page.request.post(`${backend}/api/assets`, { data: JSON.stringify(document), headers: { 'Content-Type': 'application/octet-stream' } })
  expect(uploaded.ok()).toBe(true)
  const { digest } = await uploaded.json() as { digest: string }
  const createdSource = await page.request.post(`${backend}/api/library`, { data: {
    scope: 'local', project: sourceProject, name, digest, mediaType: 'application/x-dinkster-workflow+json', labels: ['blueprint'],
  } })
  expect(createdSource.status()).toBe(201)
  const source = await createdSource.json() as { id: string; revision: number }
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()
    .some((item) => item.registry.get()?.schemas.has('dev.features.slot')))).toBe(true)
  const canvas = page.getByTestId('graph-canvas')
  await expect(canvas).toBeVisible()
  await page.getByTestId('library-toggle').click()
  const library = page.getByTestId('library-overlay')
  await chooseLibrarySource(page, 'blueprints')
  const open = library.getByRole('button', { name: 'Add from another project', exact: true })
  await expect(open).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('import-empty-library.png') })
  await library.getByRole('button', { name: 'Options', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add from another project', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const row = dialog.locator('.dinkster-row').filter({ hasText: name })
  await expect(row).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('import-dialog-list.png') })
  await page.route('**/api/library', async (route) => {
    if (route.request().method() === 'POST') await route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"copy refused"}' })
    else await route.continue()
  })
  await row.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveText('Could not add this item. Try again.')
  await page.screenshot({ path: testInfo.outputPath('import-copy-refused.png') })
  await page.unroute('**/api/library')
  const copyResponse = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/library' && res.request().method() === 'POST')
  await row.getByRole('button', { name: 'Add', exact: true }).click()
  const firstResponse = await copyResponse
  expect(firstResponse.status()).toBe(201)
  const copy = await firstResponse.json() as { id: string; project: string; revision: number }
  expect(copy.id).not.toBe(source.id)
  expect(copy.project).toBe('default')
  await expect(row).toContainText('Added')
  await expect(row.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0)
  await expect(library.getByTestId('collection-entry').filter({ hasText: name })).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('import-dialog-added.png') })
  await dialog.getByRole('combobox', { name: 'Source project' }).click()
  await page.getByRole('option', { name: 'Z empty studio', exact: true }).click()
  await expect(dialog).toContainText('No saved blueprints in Z empty studio')
  await page.screenshot({ path: testInfo.outputPath('import-empty-project.png') })
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await library.getByRole('button', { name: 'Options', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add from another project', exact: true }).click()
  const duplicateResponse = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/library' && res.request().method() === 'POST')
  await row.getByRole('button', { name: 'Add', exact: true }).click()
  expect((await duplicateResponse).status()).toBe(400)
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveText('Could not add this item. Try again.')
  await page.screenshot({ path: testInfo.outputPath('import-duplicate-refused.png') })
  const secondName = `${name} second copy`
  const renamed = await page.request.patch(`${backend}/api/library/${source.id}`, { data: { scope: 'local', revision: source.revision, name: secondName } })
  expect(renamed.ok()).toBe(true)
  const renamedSource = await renamed.json() as { revision: number }
  const secondResponse = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/library' && res.request().method() === 'POST')
  await row.getByRole('button', { name: 'Add', exact: true }).click()
  const secondCreated = await secondResponse
  expect(secondCreated.status()).toBe(201)
  const second = await secondCreated.json() as { id: string; name: string }
  expect(second.id).toBeTruthy()
  expect(second.name).toBe(secondName)
  expect(new Set([source.id, copy.id, second.id]).size).toBe(3)
  await page.keyboard.press('Escape')
  document.graphs[document.root].nodes.mirror.values.gain = 1.75
  const edited = await page.request.post(`${backend}/api/assets`, { data: JSON.stringify(document), headers: { 'Content-Type': 'application/octet-stream' } })
  expect(edited.ok()).toBe(true)
  const editedDigest = (await edited.json()).digest as string
  const patch = await page.request.patch(`${backend}/api/library/${source.id}`, { data: { scope: 'local', revision: renamedSource.revision, name: 'Foreign tools only', digest: editedDigest } })
  expect(patch.ok()).toBe(true)
  const unchanged = await (await page.request.get(`${backend}/api/library/${copy.id}?scope=local`)).json()
  expect(unchanged.name).toBe(name)
  expect(unchanged.digest).toBe(digest)
  const copiedBody = await (await page.request.get(`${backend}/api/assets/${unchanged.digest}`)).json()
  expect(copiedBody.graphs[copiedBody.root].nodes.mirror.values.gain).toBe(0.5)
  expect((await page.request.delete(`${backend}/api/library/${copy.id}?scope=local`)).ok()).toBe(true)
  expect((await page.request.get(`${backend}/api/library/${source.id}?scope=local`)).ok()).toBe(true)
  expect((await page.request.get(`${backend}/api/library/${second.id}?scope=local`)).ok()).toBe(true)
  await page.reload()
  await expect(canvas).toBeVisible()
  if (await library.isVisible()) await page.getByTestId('library-toggle').click()
  const pendingProvider = await page.evaluateHandle(() => {
    let complete: (() => void) | undefined
    const dispose = window.__dinksterTest!.app.searchRegistry.register({
      id: 'test.pending', label: 'Pending search', priority: -1000,
      query: () => new Promise<never[]>((resolve) => { complete = () => resolve([]) }),
    })
    return { complete: () => complete?.(), dispose }
  })
  await canvas.focus()
  await page.keyboard.press('Control+k')
  const search = page.getByTestId('universal-search-input')
  await search.fill(name)
  await expect(page.locator('[data-group="core.blueprints"]').getByRole('option', { name: new RegExp(name) })).toBeVisible()
  await search.fill('Foreign tools only')
  await expect(page.locator('[data-group="core.blueprints"]').getByRole('option')).toHaveCount(0)
  await search.fill('Add blueprints from another project')
  const command = page.locator('[data-group="core.commands"]').getByRole('option', { name: /Add blueprints from another project/ })
  await command.hover()
  await expect(page.locator('[data-group="searching"]').getByRole('status')).toContainText('Searching pending search')
  await page.mouse.down()
  await pendingProvider.evaluate((provider) => provider.complete())
  await expect(page.locator('[data-group="searching"]').getByRole('status')).toHaveCount(0)
  await page.mouse.up()
  await expect(page.getByTestId('project-import')).toBeVisible()
  await pendingProvider.evaluate((provider) => provider.dispose())
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -10000, y: -10000, scale: 1 }))
  await canvas.dblclick({ position: { x: 100, y: 150 } })
  await page.getByTestId('palette-search').fill(name)
  await expect(page.getByTestId('node-palette').locator(`[data-key="entry:blueprint:saved/${second.id}"]`)).toBeVisible()
  await page.getByTestId('palette-search').fill('Foreign tools only')
  await expect(page.getByTestId('node-palette').locator(`[data-key="entry:blueprint:saved/${source.id}"]`)).toHaveCount(0)
})

test('served dev blueprint copies its graph independently and undoes as one insertion', async ({ page }, testInfo) => {
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()
    .some((backend) => backend.registry.get()?.schemas.has('dev.features.slot') &&
      (backend as unknown as { templatesEnabled: { get(): boolean } }).templatesEnabled.get()))).toBe(true)
  const openTemplate = () => page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find((item) => item.registry.get()?.schemas.has('dev.features.slot'))!
    return app.openTemplate('dinkster-nodes-dev', 'node-features', 'Node Feature Examples', backend.id)
  })
  expect(await openTemplate()).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === 'slot'))).toBe(true)
  const document = () => page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  const before = await document()
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.5 }))
  await page.getByTestId('graph-canvas').dblclick({ position: { x: 600, y: 500 } })
  await page.getByTestId('palette-search').fill('Node Feature Examples')
  await page.locator('.dinkster-search-row').filter({ hasText: 'Node Feature Examples' }).click()
  await page.getByTestId('graph-canvas').click({ position: { x: 600, y: 500 } })
  await expect.poll(async () => Object.keys((await document()).graphs).length).toBe(2)
  const inserted = await document()
  const id = Object.keys(inserted.graphs).find((key) => key !== inserted.root)!
  const copy = inserted.graphs[id]!
  expect(Object.keys(inserted.graphs.root!.nodes)).toHaveLength(9)
  expect(Object.keys(copy.nodes)).toHaveLength(8)
  expect(copy.boundary).toEqual({ body: [] })
  expect(copy.nodes).toEqual(before.graphs.root!.nodes)
  expect(copy.links.image).toEqual({
    id: 'image', from: { node: 'source', port: 'image' }, to: { node: 'mirror', port: 'image' },
  })
  expect(Object.values(inserted.graphs.root!.nodes).filter((node) => node.type === `#${id}`)).toHaveLength(1)
  await page.screenshot({ path: testInfo.outputPath('blueprint-inserted.png') })

  expect(await page.evaluate(async (graphId) => {
    const app = window.__dinksterTest!.app
    return (await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
      graphId, nodeId: 'mirror', inputId: 'gain', value: 1.75,
    } })).ok
  }, id)).toBe(true)
  const edited = await document()
  expect(edited.graphs[id]!.nodes.mirror!.values!.gain).toBe(1.75)
  expect(edited.graphs.root!.nodes.mirror!.values!.gain).toBe(0.5)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await expect.poll(async () => (await document()).graphs[id]!.nodes.mirror!.values!.gain).toBe(0.5)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await expect.poll(async () => Object.keys((await document()).graphs).length).toBe(1)
  const undone = await document()
  expect({ ...undone.graphs.root, actorCursors: undefined })
    .toEqual({ ...before.graphs.root, actorCursors: undefined })
  await page.screenshot({ path: testInfo.outputPath('blueprint-undone.png') })
  expect(await openTemplate()).toBe(true)
  await expect.poll(async () => Object.keys((await document()).graphs.root!.nodes).length).toBe(8)
  expect((await document()).graphs.root).toEqual(before.graphs.root)
  await page.screenshot({ path: testInfo.outputPath('blueprint-template-reopened.png') })
})

test('a saved blueprint is detached, placeable, renameable and removable without changing placed subgraphs', async ({ page, context }, testInfo) => {
  const name = `Image helpers ${Date.now().toString(36)}`
  const renamed = `${name} renamed`
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()
    .map((backend) => ({ state: backend.schemaState.get(), ready: backend.registry.get()?.schemas.has('dev.features.slot') }))))
    .toEqual(expect.arrayContaining([expect.objectContaining({ ready: true })]))
  const backendUrl = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'
  const fixtureResponse = await page.request.get(`${backendUrl}/api/packs/dinkster-nodes-dev/blueprints/node-features`)
  expect(fixtureResponse.ok()).toBe(true)
  const blueprint = await fixtureResponse.text()
  expect(await page.evaluate(async ({ name, blueprint }) => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find((item) => item.registry.get()?.schemas.has('dev.features.slot'))!
    const doc = JSON.parse(blueprint) as import('@dinkster/core').WorkflowDocument
    const body = doc.root
    const root = 'saved-blueprint-test-root'
    const diagnostics = await app.openDocument({
      ...doc, root, lineage: `saved-${name}`,
      graphs: {
        ...doc.graphs,
        [body]: { ...doc.graphs[body]!, name, boundary: { body: [] } },
        [root]: {
          id: root, name: 'Blueprint independence', nodes: { source: { id: 'source', type: `#${body}`, values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        },
      },
      view: { ...doc.view, graphs: {
        ...doc.view.graphs,
        [root]: { nodes: { source: { position: { x: 160, y: 160 } } } },
      } },
    }, 'Blueprint independence')
    app.setTabTarget(app.activeTab()!.id, backend.id)
    return diagnostics
  }, { name, blueprint })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === 'source'))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  const point = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'source')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + node.x + node.layout.width / 2, y: canvas.top + node.y + node.layout.headerHeight / 2 }
  })
  await page.mouse.click(point.x, point.y)
  await page.mouse.click(point.x, point.y, { button: 'right' })
  const save = page.locator('[data-testid=context-menu-item][data-item-id="core.subgraph.saveBlueprint"]')
  await expect(save).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('saved-blueprint-menu.png') })
  const status = page.getByTestId('status-bar')
  const statusBefore = await status.textContent()
  const connectionBefore = await page.getByTestId('status-connection').boundingBox()
  const created = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/library' && response.request().method() === 'POST')
  await save.click()
  const response = await Promise.race([
    created,
    page.waitForFunction(() => window.__dinksterTest!.app.problems.get().some((item) => item.severity === 'error')).then(async () => {
      throw new Error(JSON.stringify(await page.evaluate(() => window.__dinksterTest!.app.problems.get())))
    }),
  ])
  expect(response.status()).toBe(201)
  const record = await response.json() as { id: string; digest: string; project: string }
  expect(record.project).toBe('default')
  const toast = page.locator('.dinkster-toast-message').filter({ has: page.getByRole('button', { name: 'Show in Library', exact: true }) }).filter({ hasText: name })
  await expect(toast.locator('.dinkster-message-copy > span').first()).toHaveText('Saved')
  await expect(toast.locator('.dinkster-toast-subject')).toHaveText(name)
  await expect(toast.getByRole('button', { name: 'Show in Library', exact: true })).toBeVisible()
  const toastBounds = await toast.boundingBox()
  const statusBounds = await status.boundingBox()
  expect(toastBounds).not.toBeNull()
  expect(statusBounds).not.toBeNull()
  expect(toastBounds!.y + toastBounds!.height).toBeLessThanOrEqual(statusBounds!.y)
  await page.screenshot({ path: testInfo.outputPath('saved-blueprint-saved.png') })
  expect(await status.textContent()).toBe(statusBefore)
  expect(await page.getByTestId('status-connection').boundingBox()).toEqual(connectionBefore)
  await expect(status.locator('.transient-status')).toHaveCount(0)
  await toast.getByRole('button', { name: 'Show in Library', exact: true }).click()
  const savedLibrary = page.getByTestId('library-overlay')
  await expect(savedLibrary).toHaveAttribute('data-source', 'blueprints')
  await expect(savedLibrary.getByText(name, { exact: true })).toBeVisible()
  await page.getByTestId('library-toggle').click()
  const bodyResponse = await page.request.get(`${backendUrl}/api/assets/${record.digest}`)
  expect(bodyResponse.ok()).toBe(true)
  const saved = await bodyResponse.json()
  expect(saved.graphs[saved.root].nodes.mirror.values.gain).toBe(0.5)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const body = tab.store.doc.graphs[tab.store.doc.root]!.nodes.source!.type.slice(1)
    return (await app.dispatchTo(tab, { command: 'node.setValue', params: {
      graphId: body, nodeId: 'mirror', inputId: 'gain', value: 1.75,
    } })).ok
  })).toBe(true)
  expect(await (await page.request.get(`${backendUrl}/api/assets/${record.digest}`)).json()).toEqual(saved)

  const canvas = page.getByTestId('graph-canvas')
  await canvas.focus()
  await page.keyboard.press('Control+k')
  const search = page.getByTestId('universal-search-input')
  const blueprints = page.locator('[data-group="core.blueprints"]')
  await search.fill('Node Feature Examples')
  await expect(blueprints.getByRole('option', { name: /Node Feature Examples/ })).toBeVisible()
  await search.fill(name)
  const matches = blueprints.getByRole('option', { name: new RegExp(name) })
  await expect(matches.filter({ hasText: 'Workflow' })).toBeVisible()
  const savedResult = matches.filter({ hasText: 'This project' })
  await expect(savedResult).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('saved-blueprint-ctrl-k.png') })
  await savedResult.click()
  await canvas.click({ position: { x: 650, y: 400 } })
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.keys(doc.graphs[doc.root]!.nodes).length
  })).toBe(2)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await canvas.dblclick({ position: { x: 650, y: 400 } })
  await page.getByTestId('palette-search').fill(name)
  const result = page.getByTestId('node-palette').locator(`[role=option][data-key="entry:blueprint:saved/${record.id}"]`)
  await expect(result).toContainText(name)
  await expect(result).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('saved-blueprint-search.png') })
  await result.click()
  await canvas.click({ position: { x: 650, y: 400 } })
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.keys(doc.graphs[doc.root]!.nodes).length
  })).toBe(2)
  const placed = await page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    const root = doc.graphs[doc.root]!
    const added = Object.values(root.nodes).find((node) => node.id !== 'source')!
    return {
      type: added.type,
      original: doc.graphs[root.nodes.source!.type.slice(1)]!.nodes.mirror!.values!.gain,
      inserted: doc.graphs[added.type.slice(1)]!.nodes.mirror!.values!.gain,
    }
  })
  expect(placed.original).toBe(1.75)
  expect(placed.inserted).toBe(0.5)

  await page.keyboard.press('Control+c')
  await page.mouse.move(point.x + 300, point.y + 300)
  await page.keyboard.press('Control+v')
  await expect.poll(() => page.evaluate((type) => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.graphs[doc.root]!.nodes).filter((node) => node.type === type).length
  }, placed.type)).toBe(2)
  expect(await page.evaluate(async (type) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const nodeId = [...window.__dinksterTest!.controller!.getSelection()][0]!
    const outcome = await app.dispatchTo(tab, { command: 'occurrence.localize', params: {
      graphId: tab.store.doc.root, nodeId,
    } })
    const copy = tab.store.doc.graphs[tab.store.doc.root]!.nodes[nodeId]!
    return { ok: outcome.ok, independent: copy.type !== type,
      gain: tab.store.doc.graphs[copy.type.slice(1)]!.nodes.mirror!.values!.gain }
  }, placed.type)).toEqual({ ok: true, independent: true, gain: 0.5 })

  await page.getByTestId('library-toggle').click()
  const library = page.getByTestId('library-overlay')
  await chooseLibrarySource(page, 'blueprints')
  await library.getByTestId('collection-entry').filter({ hasText: name }).click()
  await expect(library.getByTestId('collection-details')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('saved-blueprint-library.png') })
  await library.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.getByTestId('library-rename-input').fill(renamed)
  await page.screenshot({ path: testInfo.outputPath('saved-blueprint-rename.png') })
  await page.getByTestId('library-rename-input').press('Enter')
  const row = library.getByTestId('collection-entry').filter({ hasText: renamed })
  await expect(row).toHaveCount(1)
  await page.getByTestId('library-toggle').click()
  await expect(library).not.toBeVisible()
  await canvas.dblclick({ position: { x: 650, y: 550 } })
  await page.getByTestId('palette-search').fill(renamed)
  await expect(result).toContainText(renamed)
  await page.keyboard.press('Escape')
  await canvas.focus()
  await page.keyboard.press('Control+k')
  await search.fill(renamed)
  await expect(savedResult).toContainText(renamed)
  await page.keyboard.press('Escape')
  await page.getByTestId('library-toggle').click()
  await chooseLibrarySource(page, 'blueprints')
  await row.click()
  await library.getByRole('button', { name: 'Remove', exact: true }).click()
  const confirm = page.getByRole('button', { name: 'Remove blueprint', exact: true })
  await expect(confirm).toBeVisible()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('saved-blueprint-remove.png') })
  expect((await page.request.get(`${backendUrl}/api/library/${record.id}?scope=local`)).ok()).toBe(true)
  await confirm.click()
  await expect(row).toHaveCount(0)
  await page.getByTestId('library-toggle').click()
  await expect(library).not.toBeVisible()
  await canvas.dblclick({ position: { x: 650, y: 550 } })
  await page.getByTestId('palette-search').fill(renamed)
  await expect(result).toHaveCount(0)
  await page.keyboard.press('Escape')
  await canvas.focus()
  await page.keyboard.press('Control+k')
  await search.fill(renamed)
  await expect(savedResult).toHaveCount(0)
  expect(await page.evaluate((type) => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.graphs[doc.root]!.nodes).some((node) => node.type === type)
  }, placed.type)).toBe(true)
})
