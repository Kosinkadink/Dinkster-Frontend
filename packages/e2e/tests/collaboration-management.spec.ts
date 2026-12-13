import { expect, nativeTest as test, waitForWorkspaceReady, type Page, type Route } from './fixtures.js'
import { emptyBoard, type BoardDocument } from '@dinkster/core'

const evidenceDir = process.env['DINKSTER_COLLAB_EVIDENCE_DIR'] ?? '/tmp/dinkster-42-evidence'
const longSessionId = `session-${'s'.repeat(90)}`
const longDocumentId = `document-${'d'.repeat(90)}`

const session = (sessionId = 'session-one', documentId = 'document-one') => ({
  protocolVersion: 1,
  sessionId,
  scope: 'shared',
  documentId,
  revision: 17,
  snapshotRevision: 12,
})

async function appReady(page: Page): Promise<void> {
  await page.goto('/')
  await page.waitForFunction(() => window.__dinksterTest?.app !== undefined)
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    if (!app.backends.get().some((backend) => backend.protocol === 'dinkster')) {
      app.addBackend('http://collab.test', 'Collaboration test', false, 'dinkster')
    }
  })
}

async function openCollaboration(page: Page): Promise<void> {
  await page.getByTestId('collab-button').click()
  await expect(page.getByTestId('collab-panel')).toBeVisible()
}

async function shareFromActiveTabMenu(page: Page): Promise<void> {
  await page.locator('[data-tab-id]').filter({ has: page.locator('[aria-selected="true"]') }).click({ button: 'right' })
  const share = page.locator('[data-item-id="workflow.share"]')
  await expect(share).toBeVisible()
  await expect(share).toHaveText(/Share/)
  await share.click()
}

async function routeSessions(page: Page, handler: (route: Route) => Promise<void> | void): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith('/api/sessions') && url.searchParams.get('scope') === 'shared',
    handler,
  )
}

async function installCurrentSession(page: Page, initialStatus: 'live' | 'catching-up' | 'closed' | 'error' = 'live'): Promise<void> {
  await page.evaluate(({ initialStatus, longSessionId, longDocumentId }) => {
    const signal = <T>(initial: T) => {
      let value = initial
      const listeners = new Set<(next: T) => void>()
      return {
        get: () => value,
        set: (next: T) => { value = next; for (const listener of [...listeners]) listener(next) },
        subscribe: (listener: (next: T) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
      }
    }
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string; store: { doc: { root: string } } } | undefined
      collabTabs: { set(value: ReadonlyMap<string, unknown>): void }
    }
    const tab = app.activeTab()!
    const status = signal(initialStatus)
    const remotes = signal(new Map(Array.from({ length: 14 }, (_, index) => {
      const actorId = `remote-${index}-${'r'.repeat(52)}`
      return [actorId, { actorId, graph: tab.store.doc.root, selection: [], reroutes: [] }]
    })))
    const presence = {
      remotes,
      selfIdentity: signal(undefined),
      setLocal: () => {},
      blur: () => {},
      dispose: () => {},
    }
    const entry = {
      descriptor: {
        protocolVersion: 1,
        sessionId: longSessionId,
        scope: 'shared',
        documentId: longDocumentId,
        revision: 17,
        snapshotRevision: 12,
      },
      baseUrl: 'http://backend.test/a/deliberately/long/collaboration/path',
      session: { status, doc: { lineage: tab.id } },
      presence,
    }
    app.collabTabs.set(new Map([[tab.id, entry]]))
    ;(window as unknown as { __collabFixture: unknown }).__collabFixture = { app, tabId: tab.id, status }
  }, { initialStatus, longSessionId, longDocumentId })
}

async function installProductionCollabTransport(page: Page): Promise<void> {
  await page.evaluate(() => {
    type FixtureEvent =
      | { readonly kind: 'connected'; readonly descriptor: FixtureDescriptor }
      | { readonly kind: 'session-closed' }
    type FixtureDescriptor = {
      readonly protocolVersion: 1
      readonly sessionId: string
      readonly scope: string
      readonly documentId: string
      readonly revision: number
      readonly snapshotRevision: number
    }
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const sessionId = 'production-watcher-session'
    let snapshot: unknown
    let descriptor: FixtureDescriptor | undefined
    let rejectEnd!: (reason: Error) => void
    const pendingEnd = new Promise<void>((_resolve, reject) => { rejectEnd = reject })
    let snapshotCount = 0
    let revision = 0
    const connections: Array<{
      closed: boolean
      listeners: Set<(event: FixtureEvent) => void>
    }> = []
    const connect = () => {
      const state = {
        closed: false,
        listeners: new Set<(event: FixtureEvent) => void>(),
      }
      connections.push(state)
      return {
        sessionId,
        postOp: async (op: {
          readonly opId: string
          readonly actorId: string
          readonly baseRevision: number
          readonly patch: readonly unknown[]
        }) => ({
          kind: 'accepted' as const,
          op: { ...op, revision: ++revision, timestamp: 1000 },
        }),
        fetchSnapshot: async () => {
          snapshotCount += 1
          if (snapshot === undefined) throw new Error('missing collaboration fixture snapshot')
          return { revision: 0, document: snapshot }
        },
        fetchOps: async () => ({ kind: 'ops' as const, ops: [] }),
        putSnapshot: async () => ({ kind: 'ok' as const }),
        sendPresence: () => {},
        onEvent: (listener: (event: FixtureEvent) => void) => {
          state.listeners.add(listener)
          queueMicrotask(() => {
            if (!state.closed && descriptor !== undefined) listener({ kind: 'connected', descriptor })
          })
          return () => state.listeners.delete(listener)
        },
        close: () => { state.closed = true },
      }
    }
    const transport = {
      create: async (_baseUrl: string, args: { scope: string; documentId: string; snapshot: unknown }) => {
        snapshot = structuredClone(args.snapshot)
        descriptor = {
          protocolVersion: 1,
          sessionId,
          scope: args.scope,
          documentId: args.documentId,
          revision: 0,
          snapshotRevision: 0,
        }
        return descriptor
      },
      list: async () => descriptor === undefined ? [] : [descriptor],
      get: async (_baseUrl: string, requestedSessionId: string) =>
        requestedSessionId === sessionId ? descriptor : undefined,
      end: async () => pendingEnd,
      connect,
    }
    ;(app as unknown as { collabTransport: typeof transport }).collabTransport = transport
    ;(window as unknown as {
      __collabAuthorityFixture: {
        app: typeof app
        tabId: string
        connectionCount(): number
        snapshotCount(): number
        connectionClosed(index: number): boolean | undefined
        emitClosed(): void
        rejectEnd(reason: Error): void
      }
    }).__collabAuthorityFixture = {
      app,
      tabId: tab.id,
      connectionCount: () => connections.length,
      snapshotCount: () => snapshotCount,
      connectionClosed: (index) => connections[index]?.closed,
      emitClosed: () => {
        for (const connection of connections) {
          if (connection.closed) continue
          for (const listener of [...connection.listeners]) listener({ kind: 'session-closed' })
        }
      },
      rejectEnd,
    }
  })
}

test('sharing opens a collaboration session directly', async ({ page }, info) => {
  await appReady(page)
  await installProductionCollabTransport(page)
  await openCollaboration(page)
  await expect(page.getByTestId('collab-panel')).toContainText('Not shared')
  await page.getByRole('dialog', { name: 'Sharing', exact: true }).screenshot({ path: info.outputPath('sharing-not-shared.png') })
  await page.keyboard.press('Escape')
  const shared = () => page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string }
      collabFor(tabId: string): unknown
    }
    return app.collabFor(app.activeTab()!.id) !== undefined
  })
  await page.screenshot({ path: info.outputPath('share-default.png') })
  await shareFromActiveTabMenu(page)
  await expect.poll(shared).toBe(true)
  await openCollaboration(page)
  await expect(page.getByTestId('collab-current-session')).toBeVisible()
  await page.screenshot({ path: info.outputPath('share-open.png') })
})

test('sharing keeps a local edit undoable with Ctrl+Z', async ({ page }) => {
  await appReady(page)
  await installProductionCollabTransport(page)
  const baseline = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'ShareUndoProof', displayName: 'Share undo proof', category: 'test',
      source: 'v3', isOutputNode: false, body: [] }])
    const tab = app.activeTab()!
    const graphId = tab.store.doc.root
    const count = Object.keys(tab.store.doc.graphs[graphId]!.nodes).length
    const result = await app.dispatchTo(tab, {
      command: 'node.add',
      params: { graphId, type: 'ShareUndoProof', position: { x: 10, y: 20 } },
    })
    if (!result.ok) throw new Error(`node.add refused: ${JSON.stringify(result.diagnostics)}`)
    return count
  })
  await shareFromActiveTabMenu(page)
  await openCollaboration(page)
  await expect(page.getByTestId('collab-current-session')).toBeVisible()
  await expect.poll(() => page.evaluate(() =>
    (window.__dinksterTest!.app.activeTab()!.store as unknown as { canUndo: boolean }).canUndo,
  )).toBe(true)
  await page.getByTestId('modal-close').click()
  await page.keyboard.press('Control+z')

  await expect.poll(() => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes).length
  })).toBe(baseline)
})

test('management list distinguishes loading, empty, unavailable, and failure', async ({ page }) => {
  let release!: () => void
  const loaded = new Promise<void>((resolve) => { release = resolve })
  let fail = false
  await page.route((url) => url.pathname.endsWith('/api/sessions') &&
    ['shared', 'shared:board:default'].includes(url.searchParams.get('scope') ?? ''), async (route) => {
    if (fail) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'fixture unavailable' }) })
      return
    }
    await loaded
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [] }) })
  })
  await appReady(page)
  await openCollaboration(page)
  await expect(page.getByTestId('collab-loading')).toHaveText(['Loading shared workflows', 'Loading Boards'])
  release()
  await expect(page.getByTestId('collab-empty')).toBeVisible()
  await page.screenshot({ path: `${evidenceDir}/after-wide-empty.png`, fullPage: true })

  fail = true
  await page.getByTestId('collab-refresh').click()
  await expect(page.getByTestId('collab-list-error')).toContainText(['Could not load shared workflows', 'Could not load Boards'])
  await expect(page.getByTestId('collab-empty')).toHaveCount(0)
  await page.screenshot({ path: `${evidenceDir}/after-wide-list-error.png`, fullPage: true })

  await page.getByTestId('modal-close').click()
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    ;(app as unknown as { collabBackend: () => undefined }).collabBackend = () => undefined
  })
  await openCollaboration(page)
  await expect(page.getByTestId('collab-no-backend')).toBeVisible()
  await expect(page.getByTestId('collab-backend-unavailable')).toContainText('Connect a Dinkster backend')
  await page.screenshot({ path: `${evidenceDir}/after-wide-no-backend.png`, fullPage: true })
})

test('production watcher keeps remote close truthful when an in-flight end fails', async ({ page }) => {
  await page.clock.install()
  await appReady(page)
  await installProductionCollabTransport(page)
  await shareFromActiveTabMenu(page)
  await openCollaboration(page)
  await expect(page.getByTestId('collab-current-session')).toBeVisible()
  await expect(page.getByTestId('collab-session')).toHaveCount(1)

  await page.getByTestId('collab-end').click()
  await expect(page.getByTestId('collab-end-confirm').getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveAttribute('aria-busy', 'true')
  await page.evaluate(() => {
    const fixture = (window as unknown as {
      __collabAuthorityFixture: { emitClosed(): void }
    }).__collabAuthorityFixture
    fixture.emitClosed()
  })

  await expect.poll(() => page.evaluate(() => {
    const fixture = (window as unknown as {
      __collabAuthorityFixture: {
        app: { collabFor(tabId: string): unknown }
        tabId: string
      }
    }).__collabAuthorityFixture
    return fixture.app.collabFor(fixture.tabId) === undefined
  })).toBe(true)
  await expect(page.getByTestId('collab-current-session')).toHaveCount(0)
  await expect(page.getByTestId('collab-session')).toHaveCount(0)
  await expect(page.getByTestId('collab-unshared')).toBeFocused()
  await expect(page.getByTestId('collab-panel').getByRole('status').first()).toHaveText(
    'The collaboration session closed. The workflow is available locally.',
  )

  await page.evaluate(() => {
    const fixture = (window as unknown as {
      __collabAuthorityFixture: { rejectEnd(reason: Error): void }
    }).__collabAuthorityFixture
    fixture.rejectEnd(new Error('network lost after remote close'))
  })
  await expect(page.getByTestId('collab-end-error')).toHaveText('End failed: The shared session could not be ended.')
  await expect(page.getByTestId('collab-unshared')).toBeFocused()
  await expect(page.getByTestId('collab-panel').getByRole('status').first()).toHaveText(
    'The end request failed after the collaboration session closed. The workflow is available locally.',
  )
  await page.mouse.move(0, 0)
  await page.clock.runFor(5200)
  await expect(page.locator('.dinkster-toast-message')).toHaveCount(0)
  await page.screenshot({ path: `${evidenceDir}/after-remote-close-end-failure.png`, fullPage: true })
})

test('production leave immediately rejoins a live session through a fresh connection', async ({ page }) => {
  await appReady(page)
  await installProductionCollabTransport(page)
  await shareFromActiveTabMenu(page)
  await openCollaboration(page)
  await expect(page.getByTestId('collab-current-session')).toBeVisible()
  await expect(page.getByTestId('collab-session')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => {
    const fixture = (window as unknown as {
      __collabAuthorityFixture: { connectionCount(): number; snapshotCount(): number }
    }).__collabAuthorityFixture
    return [fixture.connectionCount(), fixture.snapshotCount()]
  })).toEqual([1, 1])

  await page.getByTestId('collab-leave').click()

  await expect(page.getByTestId('collab-current-session')).toHaveCount(0)
  await expect(page.getByTestId('collab-empty')).toHaveCount(0)
  await expect(page.getByTestId('collab-session')).toHaveCount(1)
  await expect(page.getByTestId('collab-join')).toBeEnabled()
  await expect(page.getByTestId('collab-unshared')).toBeFocused()
  await expect(page.getByTestId('collab-panel').getByRole('status').first()).toHaveText(
    'You left the collaboration session. The workflow is available locally.',
  )
  await page.screenshot({ path: `${evidenceDir}/after-leave-rejoinable.png`, fullPage: true })

  await expect(page.evaluate(() => {
    const fixture = (window as unknown as {
      __collabAuthorityFixture: { connectionClosed(index: number): boolean | undefined }
    }).__collabAuthorityFixture
    return fixture.connectionClosed(0)
  })).resolves.toBe(true)
  await page.getByTestId('collab-join').click()

  await expect(page.getByTestId('collab-panel')).toHaveCount(0)
  await expect(page.getByTestId('collab-button')).toBeFocused()
  await expect.poll(() => page.evaluate(() => {
    const fixture = (window as unknown as {
      __collabAuthorityFixture: {
        app: {
          collabFor(tabId: string): {
            descriptor: { documentId: string }
            session: { doc: { lineage: string }; status: { get(): string } }
          } | undefined
        }
        tabId: string
        connectionCount(): number
        snapshotCount(): number
        connectionClosed(index: number): boolean | undefined
      }
    }).__collabAuthorityFixture
    const membership = fixture.app.collabFor(fixture.tabId)
    return {
      connectionCount: fixture.connectionCount(),
      snapshotCount: fixture.snapshotCount(),
      firstClosed: fixture.connectionClosed(0),
      secondClosed: fixture.connectionClosed(1),
      documentId: membership?.descriptor.documentId,
      lineage: membership?.session.doc.lineage,
      status: membership?.session.status.get(),
    }
  })).toEqual({
    connectionCount: 2,
    snapshotCount: 2,
    firstClosed: true,
    secondClosed: false,
    documentId: await page.evaluate(() => (window as unknown as {
      __collabAuthorityFixture: { tabId: string }
    }).__collabAuthorityFixture.tabId),
    lineage: await page.evaluate(() => (window as unknown as {
      __collabAuthorityFixture: { tabId: string }
    }).__collabAuthorityFixture.tabId),
    status: 'live',
  })

  await openCollaboration(page)
  await expect(page.getByTestId('collab-current-session')).toBeVisible()
  await expect(page.getByTestId('collab-status')).toHaveText('Shared, 1 person here')
})

test('successful end invalidates in-flight discovery and preserves its announcement', async ({ page }) => {
  let releaseFirstList!: () => void
  let listCalls = 0
  await routeSessions(page, async (route) => {
    listCalls += 1
    if (listCalls === 1) {
      await new Promise<void>((resolve) => { releaseFirstList = resolve })
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sessions: [session(longSessionId, longDocumentId)] }),
      })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [] }) })
  })
  await appReady(page)
  await installCurrentSession(page)
  await page.evaluate(() => {
    const fixture = (window as unknown as { __collabFixture: { app: unknown } }).__collabFixture
    const app = fixture.app as {
      collabTabs: { set(value: ReadonlyMap<string, unknown>): void }
      endCollabSession(tabId: string): Promise<string | undefined>
    }
    app.endCollabSession = async () => {
      app.collabTabs.set(new Map())
      return undefined
    }
  })
  await openCollaboration(page)

  await page.getByTestId('collab-end').click()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByTestId('collab-unshared')).toBeFocused()
  await expect(page.getByTestId('collab-panel').getByRole('status').first()).toHaveText(
    'The collaboration session ended for everyone. The workflow is available locally.',
  )

  releaseFirstList()
  await expect.poll(() => listCalls).toBe(2)
  await expect(page.getByTestId('collab-session')).toHaveCount(0)
  await expect(page.getByTestId('collab-empty')).toBeVisible()
  await expect(page.getByTestId('collab-panel').getByRole('status').first()).toHaveText(
    'The collaboration session ended for everyone. The workflow is available locally.',
  )
})

test('Sharing shows names and suggestions without program identifiers', async ({ page }, info) => {
  await page.route((url) => url.pathname.endsWith('/api/sessions'), (route) => route.fulfill({ json: { sessions:
    route.request().url().includes('shared%3Aboard') ? [] : [{ ...session(), title: 'Film, shot 12' }],
  } }))
  await appReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.renameTab(app.activeTab()!.id, 'Section audit')
  })
  await installCurrentSession(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string; store: { doc: { root: string } } } | undefined
      collabTabs: { get(): ReadonlyMap<string, { presence: { remotes: { set(value: Map<string, unknown>): void } } }> }
    }
    const entry = app.collabTabs.get().get(app.activeTab()!.id)!
    entry.presence.remotes.set(new Map([
      ['agent-private-id', { actorId: 'agent-private-id', graph: app.activeTab()!.store.doc.root, selection: [], reroutes: [],
        identity: { kind: 'agent', displayName: 'assist' }, proposals: [{ id: 'suggestion-private-id', settingId: 'canvas.grid.visible', value: false }] }],
    ]))
  })
  await openCollaboration(page)
  const panel = page.getByTestId('collab-panel')
  await expect(page.getByRole('dialog', { name: 'Sharing', exact: true })).toBeVisible()
  await expect(panel).toContainText('Section audit')
  await expect(panel).toContainText('Film, shot 12')
  await expect(panel).toContainText('assist')
  await expect(page.getByTestId('collab-proposals')).toContainText('off')
  await expect(panel).not.toContainText(/session-one|document-one|agent-private-id|canvas\.grid\.visible|Revision|Backend/)
  await expect(page.getByTestId('collab-leave')).toHaveAttribute('data-role', 'neutral')
  await page.getByRole('dialog', { name: 'Sharing', exact: true }).screenshot({ path: info.outputPath('sharing-names.png') })
  await page.getByTestId('collab-end').click()
  await expect(page.getByTestId('collab-end-confirm')).toContainText('Everyone keeps their own copy.')
  await page.getByRole('dialog', { name: 'Sharing', exact: true }).screenshot({ path: info.outputPath('sharing-stop.png') })
  await page.getByTestId('collab-end-confirm').getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByTestId('collab-end-confirm')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  for (const [firstId, secondId] of [['collab-leave', 'collab-end'], ['collab-proposal-dismiss', 'collab-proposal-apply']]) {
    const [first, second] = await Promise.all([page.getByTestId(firstId!).boundingBox(), page.getByTestId(secondId!).boundingBox()])
    expect(first!.y).toBe(second!.y)
    expect(first!.x + first!.width).toBeLessThanOrEqual(second!.x)
    expect(second!.x + second!.width).toBeLessThanOrEqual(390)
  }
  const [title, people] = await Promise.all([panel.getByRole('heading', { name: 'Section audit', exact: true }).boundingBox(), page.getByTestId('collab-participants').boundingBox()])
  expect(title!.x).toBe(people!.x)
  await page.getByRole('dialog', { name: 'Sharing', exact: true }).screenshot({ path: info.outputPath('sharing-names-narrow.png') })
  await page.getByTestId('collab-end').click()
  await expect(page.getByTestId('collab-end-confirm')).toBeInViewport()
  const popup = page.getByTestId('collab-end-confirm')
  const [cancel, stop, copy] = await Promise.all([
    popup.getByRole('button', { name: 'Cancel', exact: true }).boundingBox(),
    popup.getByRole('button', { name: 'Stop', exact: true }).boundingBox(),
    popup.getByText('Everyone keeps their own copy.', { exact: true }).boundingBox(),
  ])
  expect(cancel!.y).toBe(stop!.y)
  expect(cancel!.x + cancel!.width).toBeLessThanOrEqual(stop!.x)
  expect(copy!.y + copy!.height).toBeLessThanOrEqual(cancel!.y)
  await page.getByRole('dialog', { name: 'Sharing', exact: true }).screenshot({ path: info.outputPath('sharing-stop-narrow.png') })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('collab-end-confirm')).toHaveCount(0)
  const suggestions = panel.locator('summary').filter({ hasText: 'Suggested changes' })
  await suggestions.click()
  await expect(page.getByTestId('collab-proposals')).toBeHidden()
  await suggestions.click()
  const discovery = panel.locator('summary').filter({ hasText: 'Shared by others' })
  await discovery.click()
  await expect(page.getByTestId('collab-join')).toBeHidden()
  await page.getByRole('dialog', { name: 'Sharing', exact: true }).screenshot({ path: info.outputPath('sharing-discovery-folded-narrow.png') })
  await discovery.click()
  await expect(page.getByTestId('collab-join')).toBeVisible()
  await page.getByTestId('collab-proposal-dismiss').click()
  await expect(page.getByTestId('collab-proposals')).toHaveCount(0)
})

test('Sharing keeps a Board name in receiving, ended and failed states', async ({ page }, info) => {
  await page.route((url) => url.pathname.endsWith('/api/sessions'), (route) => route.fulfill({ json: { sessions: [] } }))
  await appReady(page)
  await installCurrentSession(page, 'catching-up')
  await page.evaluate((source) => {
    const document = JSON.parse(source) as BoardDocument
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string }
      collabTabs: { get(): ReadonlyMap<string, { descriptor: object; session: object }> }
      settings: { set(id: string, value: boolean): void }
      collabBackend(): { baseUrl: string }
      boards: {
        open(document: BoardDocument, title: string, baseUrl: string): { id: string }
        entries: { update(change: (entries: readonly { id: string }[]) => readonly { id: string }[]): void }
      }
      pages: { open(id: string): void }
    }
    const membership = app.collabTabs.get().get(app.activeTab()!.id)!
    app.settings.set('features.board.enabled', true)
    const board = app.boards.open(document, 'Poster board', app.collabBackend()!.baseUrl)
    app.boards.entries.update((entries) => entries.map((entry) => entry === board ? {
      ...entry,
      shared: { ...membership, descriptor: { ...membership.descriptor, documentKind: 'board', documentId: board.id },
        session: { ...membership.session, doc: document, close: () => {} } },
    } : entry))
    app.pages.open(`board:${board.id}`)
  }, JSON.stringify(emptyBoard()))
  await openCollaboration(page)
  const dialog = page.getByRole('dialog', { name: 'Sharing', exact: true })
  await expect(dialog).toContainText('Poster board')
  await expect(page.getByTestId('collab-status')).toHaveText('Receiving changes, 15 people here')
  await dialog.screenshot({ path: info.outputPath('sharing-board-receiving.png') })
  for (const status of ['closed', 'error'] as const) {
    await page.evaluate((status) => (window as unknown as {
      __collabFixture: { status: { set(value: string): void } }
    }).__collabFixture.status.set(status), status)
    await expect(dialog).toContainText(status === 'closed'
      ? 'Sharing has ended. Your copy is kept here.' : 'Sharing stopped working. Your copy is kept here.')
    await expect(dialog).toContainText('Poster board')
    await expect(dialog).not.toContainText(/session-|document-|Revision|Backend/)
    await expect(page.getByTestId('collab-participants')).toHaveCount(0)
    await expect(page.getByTestId('collab-end')).toHaveCount(0)
    await expect(page.getByTestId('collab-leave')).toHaveText(status === 'closed' ? 'Close' : 'Leave')
    await dialog.screenshot({ path: info.outputPath(`sharing-board-${status}.png`) })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('collab-leave')).toHaveAttribute('data-role', 'neutral')
  await expect(dialog.locator('.dinkster-panel-message[data-kind="warning"]')).toContainText('Sharing stopped working.')
  await dialog.screenshot({ path: info.outputPath('sharing-board-error-narrow.png') })
})
