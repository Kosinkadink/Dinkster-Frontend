import { expect, nativeTest as test, openRailPanel, waitForWorkspaceReady } from './fixtures.js'


test('save destination writes the selected relative prefix through the real backend', async ({ page, request }, testInfo) => {
  const mountsResponse = await request.get(`${process.env['DINKSTER_NATIVE_BACKEND']}/api/mounts`)
  expect(mountsResponse.ok()).toBe(true)
  const settings = await mountsResponse.json() as { mounts: Array<{ id: string; mode: string; state: string }> }
  const writable = settings.mounts.filter((mount) => mount.mode === 'readwrite' && mount.state === 'ready')
  expect(writable.length).toBeGreaterThan(0)
  const chosenMount = writable[writable.length - 1]!.id
  await page.goto('/')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected', { timeout: 20_000 })
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'save-target-live', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Save destination', nodes: {
        gradient: { id: 'gradient', type: 'dev.image.gradient', values: { width: 3, height: 2 } },
        save: { id: 'save', type: 'dev.image.save_pgm', values: {} },
        gallery: { id: 'gallery', type: 'dev.gallery.assets', values: {} },
      }, links: { image: { id: 'image', from: { node: 'gradient', port: 'image' }, to: { node: 'save', port: 'image' } } }, nets: {}, reroutes: {}, nextOrdinal: 4 } },
      view: { graphs: { g0: { nodes: {
        gradient: { position: { x: 40, y: 100 } }, save: { position: { x: 420, y: 100 } }, gallery: { position: { x: 800, y: 100 } },
      } } } },
    } as never, 'Save destination')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const box = (id: string) => page.locator(`.node-editor-space-overlay[data-node-id="${id}"] .dinkster-canvas-target-box`)
  const open = async (id: string, inputId: string) => {
    const point = await page.evaluate(({ id, inputId }) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((entry) => entry.id === id)!
      const row = node.layout.rows.find((entry) => entry.kind === 'widget' && entry.inputId === inputId)!
      const bounds = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: bounds.left + node.x + node.layout.width / 2, y: bounds.top + node.y + row.y + row.height / 2 }
    }, { id, inputId })
    await page.mouse.click(point.x, point.y)
    await expect(box(id)).toBeVisible()
  }
  let editing = 'save'
  const capture = async (name: string) => {
    const path = testInfo.outputPath(`${name}.png`)
    await box(editing).screenshot({ path })
    await testInfo.attach(name, { path, contentType: 'image/png' })
  }
  await open('save', 'target')
  await expect(page.locator('[data-editor-mode="raw"]')).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((problem) => problem.message.includes('SAVE_TARGET')))).toEqual([])
  let mount = box('save').locator('.dinkster-canvas-target-choice')
  let prefixBox = box('save').getByRole('textbox', { name: 'Name', exact: true })
  await expect(mount).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('button', { name: 'Clear destination' })).toHaveCount(0)
  await capture('save-target-default')
  await mount.click()
  await page.getByRole('listbox', { name: 'Mount options', exact: true }).getByRole('option', { name: chosenMount, exact: true }).click()
  await expect(mount).toContainText(chosenMount)
  await prefixBox.fill('../escape')
  await expect(prefixBox).toHaveAttribute('aria-invalid', 'true')
  await capture('save-target-invalid')
  const prefix = `editor-proof/session-${Date.now()}`
  await prefixBox.fill(prefix)
  await capture('save-target-edited')
  const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.save!.values)
  // Enter stores the draft and leaves the in-node editor open.
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.save!.values.target)).toEqual({ mount: chosenMount, prefix })
  await expect(box('save')).toBeVisible()
  await page.evaluate(async () => { const app = window.__dinksterTest!.app; await app.queueSelection(app.activeTab()!, ['save']) })
  await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  const result = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const execution = [...app.store.executions.get().values()].sort((a, b) => b.queuedAt - a.queuedAt)[0]!
    const artifact = execution.artifact as typeof execution.artifact & { provenance: { toSource: Record<string, string>; outputAliases?: Record<string, Record<string, string>> } }
    const runtimeId = Object.keys(artifact.provenance.toSource).find((id) => artifact.provenance.toSource[id] === 'save')!
    const backend = app.backendForTab(app.activeTab()!)
    if (backend.protocol !== 'dinkster') throw new Error('Expected native backend')
    const values = (backend.connection as unknown as import('@dinkster/client').DinksterConnection).values()
    return Promise.all(['path', 'digest'].map(async (output) => {
      const peek = await values.peek({ jobId: execution.ref.prompt, nodeId: runtimeId, outputId: artifact.provenance.outputAliases?.[runtimeId]?.[output] ?? output })
      if (!peek.available) throw new Error('Saved output unavailable')
      return peek.descriptor.value
    }))
  })
  expect(result[0]).toMatch(new RegExp(`^mounts/${chosenMount}/${prefix}_\\d+\\.pgm$`))
  expect(result[1]).toBe('blake3:e406c3047d1c2460457e21d4a3efde41e812eb249fc80646ed5a4761d22b4da8')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.save!.values)).toEqual(before)
  // Project default stores the name without a mount.
  await open('gallery', 'destination')
  editing = 'gallery'
  mount = box('gallery').locator('.dinkster-canvas-target-choice')
  prefixBox = box('gallery').getByRole('textbox', { name: 'Name', exact: true })
  await mount.click()
  await page.getByRole('listbox', { name: 'Mount options', exact: true }).getByRole('option').first().click()
  await expect(mount).toContainText('Project default')
  await prefixBox.fill('gallery/proof')
  await capture('save-target-project-default')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.gallery!.values.destination)).toEqual({ prefix: 'gallery/proof' })
})

test('two viewers see missing save targets fixed and restored together in one undo step', async ({ page, browser }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const peerContext = await browser.newContext({ baseURL: new URL(page.url()).origin })
  const peer = await peerContext.newPage()
  let sharedTab: string | undefined
  try {
    await peer.goto('/')
    await waitForWorkspaceReady(peer)
    const opened = await page.evaluate(async () => window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: crypto.randomUUID(), root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Shared save targets', nodes: {
        gradient: { id: 'gradient', type: 'dev.image.gradient', values: { width: 3, height: 2 } },
        first: { id: 'first', type: 'dev.image.save_pgm', values: { target: { mount: 'absent-archive', prefix: 'portraits/first' } } },
        second: { id: 'second', type: 'dev.image.save_pgm', values: { target: { mount: 'absent-clips', prefix: 'clips/second' } } },
      }, links: {
        firstImage: { id: 'firstImage', from: { node: 'gradient', port: 'image' }, to: { node: 'first', port: 'image' } },
        secondImage: { id: 'secondImage', from: { node: 'gradient', port: 'image' }, to: { node: 'second', port: 'image' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 4 } },
      view: { graphs: { g0: { nodes: {
        gradient: { position: { x: 40, y: 100 } }, first: { position: { x: 420, y: 100 } }, second: { position: { x: 420, y: 400 } },
      } } } },
    }, 'Shared save targets'))
    expect(opened).toEqual([])
    const shared = await page.evaluate(async () => {
      const app = window.__dinksterTest!.app as NonNullable<typeof window.__dinksterTest>['app'] & {
        collabFor(tab: string): { descriptor: { sessionId: string } } | undefined
      }
      const error = await app.shareActiveTab()
      const tab = app.activeTab()!
      return { error, tab: tab.id, session: app.collabFor(tab.id)?.descriptor.sessionId }
    })
    expect(shared.error).toBeUndefined()
    sharedTab = shared.tab
    expect(shared.session).toBeTruthy()
    expect(await peer.evaluate((session) =>
      (window.__dinksterTest!.app as unknown as { joinCollabSession(id: string): Promise<string | undefined> }).joinCollabSession(session), shared.session!)).toBeUndefined()
    await openRailPanel(page, 'Problems')
    // The offer is one problem referring to both nodes; its line sits in the first node's block.
    const problem = page.getByTestId('problems-panel').getByTestId('problem-box-line')
      .filter({ has: page.getByTestId('problem-box-apply-problem-fix') }).first()
    const action = problem.getByRole('button', { name: 'Use project default for all', exact: true })
    await expect(action).toBeVisible()
    const offeredRevision = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
    expect(await peer.evaluate(() => {
      const app = window.__dinksterTest!.app
      return app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'first', inputId: 'target', value: { mount: 'absent-archive', prefix: 'portraits/peer' },
      } })
    })).toMatchObject({ ok: true })
    for (const viewer of [page, peer]) {
      await expect.poll(() => viewer.evaluate(() => {
        const store = window.__dinksterTest!.app.activeTab()!.store
        return { revision: store.revision, target: store.doc.graphs.g0!.nodes.first!.values.target }
      })).toEqual({ revision: offeredRevision + 1, target: { mount: 'absent-archive', prefix: 'portraits/peer' } })
    }
    await expect(action).toHaveCount(0)
    const recheck = problem.getByRole('button', { name: 'Check again', exact: true })
    await expect(recheck).toBeVisible()
    await expect(problem).toContainText('Could not apply this fix. The workflow changed.')
    expect(await page.evaluate(() => {
      const store = window.__dinksterTest!.app.activeTab()!.store
      return { revision: store.revision, targets: ['first', 'second'].map((node) => store.doc.graphs.g0!.nodes[node]!.values.target) }
    })).toEqual({ revision: offeredRevision + 1, targets: [
      { mount: 'absent-archive', prefix: 'portraits/peer' }, { mount: 'absent-clips', prefix: 'clips/second' },
    ] })
    await recheck.click()
    await expect(action).toBeVisible()
    const beforeRevision = offeredRevision + 1
    await action.click()
    for (const viewer of [page, peer]) {
      await expect.poll(() => viewer.evaluate(() => {
        const store = window.__dinksterTest!.app.activeTab()!.store
        return {
          revision: store.revision,
          targets: ['first', 'second'].map((node) => store.doc.graphs.g0!.nodes[node]!.values.target),
        }
      })).toEqual({ revision: beforeRevision + 1, targets: [{ prefix: 'portraits/peer' }, { prefix: 'clips/second' }] })
    }
    await expect(action).toHaveCount(0)
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
    for (const viewer of [page, peer]) {
      await expect.poll(() => viewer.evaluate(() => {
        const store = window.__dinksterTest!.app.activeTab()!.store
        return {
          revision: store.revision,
          targets: ['first', 'second'].map((node) => store.doc.graphs.g0!.nodes[node]!.values.target),
        }
      })).toEqual({ revision: beforeRevision + 2, targets: [
        { mount: 'absent-archive', prefix: 'portraits/peer' },
        { mount: 'absent-clips', prefix: 'clips/second' },
      ] })
    }
  } finally {
    if (sharedTab !== undefined) {
      const error = await page.evaluate((tab) =>
        (window.__dinksterTest!.app as unknown as { endCollabSession(id: string): Promise<string | undefined> }).endCollabSession(tab), sharedTab)
      expect(error).toBeUndefined()
    }
    await peerContext.close()
  }
})

test('a chosen finished run shows a saved file that is not a picture as a tile that opens it', async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const text = `A diner at night, ${Date.now()}.`
  await page.evaluate(async (text) => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'saved-text-tile', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Saved text', nodes: {
        save: { id: 'save', type: 'dinkster.text.save_text', values: { text } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { save: { position: { x: 80, y: 100 } } } } } },
    } as never, 'Saved text')
  }, text)
  await expect(page.getByTestId('queue-button')).toBeEnabled({ timeout: 15_000 })
  await page.getByTestId('queue-button').click()
  const row = page.getByTestId('execution-row').first()
  await expect(row.locator('.output-file-tile')).toBeVisible({ timeout: 30_000 })
  const tile = row.locator('.output-file-tile')
  await expect(tile).toHaveCount(1)
  await expect(tile).toHaveText('TXT')
  await expect(tile).toHaveAccessibleName(/^Open .+\.txt$/)
  // The engine serves bytes untyped; the tile hands them to a new tab typed as text, so the tab shows the file.
  const [opened] = await Promise.all([page.waitForEvent('popup'), tile.click()])
  await expect.poll(() => opened.url(), { timeout: 15_000 }).toMatch(/^blob:/)
  await expect(opened.locator('body')).toHaveText(text)
  await opened.close()
})
