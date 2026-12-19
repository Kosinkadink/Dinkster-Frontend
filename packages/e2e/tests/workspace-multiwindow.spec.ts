import type { Page } from '@playwright/test'
import { expect, test, waitForWorkspaceReady as waitForCatalog } from './fixtures.js'
import { desktopWindows } from './desktop-windows.js'

test.beforeEach(async ({ context }) => desktopWindows(context))

async function disableSupervisorDiscovery(page: Page): Promise<void> {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
}

async function waitForWorkspaceReady(page: Page): Promise<void> {
  await waitForCatalog(page)
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas(
    ['TestNode', 'NewLocalNode'].map((type) => ({
      type, displayName: type, category: 'test', source: 'v3', isOutputNode: false, body: [],
    })),
  ))
}

const tabIds = (page: Page): Promise<string[]> => page.evaluate(() =>
  window.__dinksterTest!.app.tabs.get().map((tab) => tab.id))

for (const otherWindow of ['changed', 'identical', 'untouched', 'single window'] as const) {
  test(`recovered work opens separately only for a differing edited peer: ${otherWindow}`, async ({ page, context }, testInfo) => {
    await page.goto('/')
    await waitForWorkspaceReady(page)
    // Legacy seed migration edits the authority before the peer opens. Use an
    // already-native document so only the explicit peer edit changes it.
    expect(await page.evaluate(() => window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: crypto.randomUUID(), root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root', nodes: { n0: { id: 'n0', type: 'TestNode', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
      } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 80, y: 120 } } } } } },
    }, 'Recovery'))).toEqual([])
    const source = await page.evaluate(async (otherWindow) => {
      const app = window.__dinksterTest!.app
      const tab = app.activeTab()!
      const moduleUrl = '/src/projects.ts'
      const { scopedStorageKey } = await import(moduleUrl)
      const doc = structuredClone(tab.store.doc)
      const node = Object.values(doc.graphs[doc.root]!.nodes)[0]!
      node.title = 'Recovered edit'
      return { doc, nodeId: node.id, title: tab.title, scope: scopedStorageKey('dinkster.openTabs'),
        recoveredAt: otherWindow === 'changed' ? new Date(2026, 11, 12, 8, 46).getTime() : undefined }
    }, otherWindow)
    const peer = otherWindow === 'single window' ? undefined : await context.newPage()
    if (peer) {
      await peer.goto('/')
      await waitForWorkspaceReady(peer)
      if (otherWindow !== 'untouched') {
        await peer.evaluate(async ({ source, otherWindow }) => {
          const app = window.__dinksterTest!.app
          const tab = app.tabs.get().find((tab) => tab.id === source.doc.lineage)!
          const result = await app.dispatchTo(tab, { command: 'node.setTitle', params: {
            graphId: tab.store.doc.root, nodeId: source.nodeId,
            title: otherWindow === 'identical' ? 'Recovered edit' : 'Other window edit',
          } })
          if (!result.ok) throw new Error(JSON.stringify(result))
        }, { source, otherWindow })
        await expect.poll(() => page.evaluate((source) => {
          const tab = window.__dinksterTest!.app.tabs.get().find((tab) => tab.id === source.doc.lineage)!
          return tab.store.doc.graphs[tab.store.doc.root]!.nodes[source.nodeId]!.title
        }, source)).toBe(otherWindow === 'identical' ? 'Recovered edit' : 'Other window edit')
      }
    }
    // Stage the durable local snapshot left by an interrupted refresh. The
    // surviving browser tab supplies the real SharedWorker authority.
    await page.addInitScript((source) => {
      const marker = 'recovered-work-fixture-applied'
      if (sessionStorage.getItem(marker)) return
      sessionStorage.setItem(marker, 'true')
      sessionStorage.setItem(`${source.scope}.refresh`, JSON.stringify({
        key: `${source.scope}DocumentCandidate.${encodeURIComponent(source.doc.lineage)}`,
        value: JSON.stringify({ v: 1, stageId: 'interrupted-refresh', tab: {
          title: source.title, doc: source.doc, recoveredAt: source.recoveredAt, documentRevision: 999, documentDirty: true,
        } }),
      }))
    }, source)
    await page.reload()
    await waitForWorkspaceReady(page)
    const expectedCopies = otherWindow === 'changed' ? 1 : 0
    const recoveredTabs = () => page.evaluate(() => window.__dinksterTest!.app.tabs.get()
      .filter((tab) => tab.title.endsWith(' (recovered)')).map((tab) => tab.id))
    await expect.poll(recoveredTabs).toHaveLength(expectedCopies)
    expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get()
      .filter((problem) => problem.code === 'workspace.recovery.differingWindow').length)).toBe(expectedCopies)
    expect(await page.evaluate((source) => {
      const tab = window.__dinksterTest!.app.tabs.get().find((tab) => tab.id === source.doc.lineage)!
      return tab.store.doc.graphs[tab.store.doc.root]!.nodes[source.nodeId]!.title
    }, source)).toBe(otherWindow === 'changed' ? 'Other window edit' : 'Recovered edit')
    if (otherWindow === 'changed') {
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()?.title)).toBe(`${source.title} (recovered)`)
      expect(await page.evaluate((source) => {
        const tab = window.__dinksterTest!.app.activeTab()!
        return tab.store.doc.graphs[tab.store.doc.root]!.nodes[source.nodeId]!.title
      }, source)).toBe('Recovered edit')
      await page.getByTestId('status-problems').click()
      await expect(page.getByText(`${source.title} is different from your unsaved version from 8:46 AM. That version is open as "${source.title} (recovered)".`, { exact: true })).toBeVisible()
    }
    await page.screenshot({ path: testInfo.outputPath('recovery.png') })
    if (otherWindow === 'changed') {
      await page.getByRole('button', { name: /Toggle right rail/ }).click()
      await page.evaluate((id) => window.__dinksterTest!.app.activeTabId.set(id), source.doc.lineage)
    }
    for (let refresh = 0; refresh < 2; refresh += 1) {
      await page.reload()
      await waitForWorkspaceReady(page)
      await expect.poll(recoveredTabs).toHaveLength(expectedCopies)
      expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get()
        .filter((problem) => problem.code === 'workspace.recovery.differingWindow').length)).toBe(expectedCopies)
      if (otherWindow === 'changed') {
        expect(await page.evaluate(() => window.__dinksterTest!.app.activeTabId.get())).toBe(source.doc.lineage)
        await expect(page.getByText('Problems with Dinkster', { exact: true })).not.toBeVisible()
        await expect(page.getByTestId('status-problems')).toBeVisible()
      }
    }
    await page.screenshot({ path: testInfo.outputPath('refreshed.png') })
  })
}

// Read durable records independently of the app's in-memory recovery cache.
async function recoveryRecords(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => new Promise<Record<string, string>>((resolve, reject) => {
    const request = indexedDB.open('dinkster-workflow-recovery', 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('records', 'readonly')
      const records: Record<string, string> = {}
      const cursor = transaction.objectStore('records').openCursor()
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (!entry) return
        const [scope, key] = entry.key as string[]
        if (scope === 'dinkster.openTabs') records[key!] = entry.value as string
        entry.continue()
      }
      transaction.oncomplete = () => { database.close(); resolve(records) }
      transaction.onabort = () => { database.close(); reject(transaction.error) }
    }
  }))
}

test('worker saves retain concurrent edits and merge more than sixteen recovery sources without parsing workflows on the page', async ({ page, context }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const peer = await context.newPage()
  await peer.goto('/')
  await waitForWorkspaceReady(peer)
  await expect.poll(() => recoveryRecords(peer)).toHaveProperty(['dinkster.openTabs'])
  const saved = JSON.parse((await recoveryRecords(peer))['dinkster.openTabs']!)
  await page.evaluate(() => {
    const parse = JSON.parse
    const counts = { workflowParses: 0 }
    Object.assign(window, { persistenceCounts: counts })
    JSON.parse = (...args: Parameters<typeof JSON.parse>) => {
      if (args[0].includes('dinkster-workflow')) counts.workflowParses += 1
      return parse(...args)
    }
  })
  const staged = await peer.evaluate(async (saved) => {
    const moduleUrl = '/src/workflow-recovery-storage.ts'
    const { recoveryStorage, writeRecoveryStorage } = await import(moduleUrl)
    const storage = recoveryStorage('dinkster.openTabs')
    return navigator.locks.request('dinkster.openTabs.commit', async () => {
      for (let index = 0; index < 24; index += 1) {
        await writeRecoveryStorage(storage, `dinkster.openTabsCandidate.recovery-${index}`, JSON.stringify({ ...saved, source: index }))
      }
      return Array.from({ length: storage.length }, (_, index) => storage.key(index) as string)
        .filter((key) => key.startsWith('dinkster.openTabsCandidate.recovery-')).length
    })
  }, saved)
  expect(staged).toBe(24)
  await expect.poll(async () => Object.keys(await recoveryRecords(page))
    .filter((key) => key.startsWith('dinkster.openTabsCandidate.recovery-')).length).toBe(0)
  expect(await page.evaluate(() => (window as unknown as {
    persistenceCounts: { workflowParses: number }
  }).persistenceCounts.workflowParses)).toBe(0)
  const editedTabId = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const update = (title: string) => tab.store.dispatch({ command: 'node.setTitle', params: {
      graphId: tab.store.doc.root, nodeId: Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes)[0]!, title,
    } })
    update('First worker snapshot')
    app.flushPersistTabs()
    update('Newer worker snapshot')
    return tab.id
  })
  await expect.poll(async () => (await recoveryRecords(page))['dinkster.openTabs']).toContain('Newer worker snapshot')
  await peer.evaluate((editedTabId) => {
    const app = window.__dinksterTest!.app
    const other = app.tabs.get().find((tab) => tab.id !== editedTabId)!
    app.activeTabId.set(other.id)
  }, editedTabId)
  await peer.reload()
  await waitForWorkspaceReady(peer)
  expect(await peer.evaluate((editedTabId) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((tab) => tab.id === editedTabId)!
    return Object.values(tab.store.doc.graphs[tab.store.doc.root]!.nodes).map((node) => node.title)
  }, editedTabId)).toContain('Newer worker snapshot')
})

test('two windows converge tab operations and restore the durable inventory', async ({ page, context }) => {
  await page.addInitScript(() => localStorage.removeItem('dinkster.openTabs'))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await expect.poll(async () => (await tabIds(page)).length).toBeGreaterThan(0)
  const second = await context.newPage()
  await disableSupervisorDiscovery(second)
  await second.goto('/')
  await waitForWorkspaceReady(second)
  await expect.poll(() => tabIds(second)).toEqual(await tabIds(page))

  const created = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as { createWorkflow(): Promise<{ id: string }> }
    return (await app.createWorkflow()).id
  })
  await expect.poll(() => tabIds(second)).toContain(created)
  await Promise.all([page, second].map((current) => expect.poll(() => current.evaluate((id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((candidate) => candidate.id === id)
    return tab !== undefined && 'status' in tab.store
  }, created)).toBe(true)))

  await second.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      tabs: { get(): readonly unknown[]; set(value: readonly unknown[]): void }
    }
    app.tabs.set([...app.tabs.get()].reverse())
  })
  await expect.poll(async () => await tabIds(page)).toEqual(await tabIds(second))

  await page.evaluate(async (id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((candidate) => candidate.id === id)!
    tab.store.dispatch({
      command: 'node.add',
      params: { graphId: tab.store.doc.root, type: 'TestNode', position: { x: 0, y: 0 } },
    })
    await (tab.store as unknown as { settle(): Promise<void> }).settle()
  }, created)
  await expect.poll(() => second.evaluate((id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((candidate) => candidate.id === id)!
    return Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes).length
  }, created)).toBe(1)

  const committedRevisions = await Promise.all([page, second].map((current, index) => current.evaluate(async ({ id, titleIndex }) => {
    const app = window.__dinksterTest!.app
    const tab = app.tabs.get().find((candidate) => candidate.id === id)!
    const graph = tab.store.doc.graphs[tab.store.doc.root]!
    const nodeId = Object.keys(graph.nodes)[0]!
    tab.store.dispatch({
      command: 'node.setTitle',
      params: { graphId: tab.store.doc.root, nodeId, title: `window-${titleIndex}` },
    })
    await (tab.store as unknown as { settle(): Promise<void> }).settle()
    return tab.store.revision
  }, { id: created, titleIndex: index })))
  // Local submission can settle before a peer receives the committed operation.
  const committedRevision = Math.max(...committedRevisions)
  await Promise.all([page, second].map((current) => expect.poll(() => current.evaluate((id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((candidate) => candidate.id === id)!
    return tab.store.revision
  }, created)).toBe(committedRevision)))
  const documents = await Promise.all([page, second].map((current) => current.evaluate((id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((candidate) => candidate.id === id)!
    return JSON.stringify(tab.store.doc)
  }, created)))
  expect(documents[0]).toBe(documents[1])

  await second.evaluate((id) => {
    const app = window.__dinksterTest!.app as unknown as { closeTab(tabId: string): void }
    app.closeTab(id)
  }, created)
  await expect.poll(() => tabIds(page)).not.toContain(created)
  const expected = await tabIds(page)
  await page.waitForTimeout(500)
  await Promise.all([page.close(), second.close()])

  const reopened = await context.newPage()
  await disableSupervisorDiscovery(reopened)
  await reopened.goto('/')
  await waitForWorkspaceReady(reopened)
  await expect.poll(() => tabIds(reopened)).toEqual(expected)
})

test('pagehide stages the latest document while another window holds the persistence lock', async ({ page, context }) => {
  await page.addInitScript(() => localStorage.removeItem('dinkster.openTabs'))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.waitForTimeout(500)
  const blocker = await context.newPage()
  await disableSupervisorDiscovery(blocker)
  await blocker.goto('/')
  await waitForWorkspaceReady(blocker)
  await blocker.evaluate(async () => {
    const state = globalThis as typeof globalThis & { releasePersistenceLock?: () => void }
    void navigator.locks.request('dinkster.openTabs.commit', async () => {
      await new Promise<void>((resolve) => {
        state.releasePersistenceLock = resolve
      })
    })
    await new Promise<void>((resolve) => {
      const poll = (): void => {
        if (state.releasePersistenceLock) resolve()
        else setTimeout(poll, 0)
      }
      poll()
    })
  })

  const edited = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      createWorkflow(): Promise<{ id: string; store: { doc: { root: string }; dispatch(invocation: unknown): unknown } }>
    }
    const tab = await app.createWorkflow()
    tab.store.dispatch({
      command: 'node.add',
      params: { graphId: tab.store.doc.root, type: 'TestNode', position: { x: 0, y: 0 } },
    })
    return tab.id
  })
  await page.goto('about:blank')
  await expect.poll(async () => {
    for (const [key, raw] of Object.entries(await recoveryRecords(blocker))) {
      if (!key.startsWith('dinkster.openTabsCandidate.')) continue
      const candidate = JSON.parse(raw) as {
        tabs: ReadonlyArray<{ doc: { lineage: string; root: string; graphs: Record<string, { nodes: Record<string, unknown> }> } }>
      }
      const tab = candidate.tabs.find((entry) => entry.doc.lineage === edited)
      if (tab && Object.keys(tab.doc.graphs[tab.doc.root]!.nodes).length === 1) return true
    }
    return false
  }).toBe(true)
  await blocker.evaluate(() => {
    const state = globalThis as typeof globalThis & { releasePersistenceLock?: () => void }
    state.releasePersistenceLock?.()
  })
  await blocker.close()
  const reopened = await context.newPage()
  await disableSupervisorDiscovery(reopened)
  await reopened.goto('/')
  await waitForWorkspaceReady(reopened)
  await expect.poll(() => reopened.evaluate((id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((entry) => entry.id === id)!
    return Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes).length
  }, edited)).toBe(1)
})

test('concurrent dirty pagehide candidates are all reconciled before restart', async ({ page, context }) => {
  await page.addInitScript(() => {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index)
      if (key?.startsWith('dinkster.openTabs')) localStorage.removeItem(key)
    }
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const later = page
  const earlier = await context.newPage()
  await disableSupervisorDiscovery(earlier)
  await earlier.goto('/')
  await waitForWorkspaceReady(earlier)
  await expect.poll(() => tabIds(earlier)).toEqual(await tabIds(later))
  const lineage = (await tabIds(later))[0]!
  await expect.poll(() => recoveryRecords(later)).toHaveProperty(['dinkster.openTabs'])
  const initial = JSON.parse((await recoveryRecords(later))['dinkster.openTabs']!) as {
    tabs: Array<{ doc: { lineage: string }; documentRevision?: number }>
  }
  const initialRevision = initial.tabs.find((tab) => tab.doc.lineage === lineage)!.documentRevision ?? 0

  const blocker = await context.newPage()
  await disableSupervisorDiscovery(blocker)
  await blocker.goto('/')
  await waitForWorkspaceReady(blocker)
  await later.waitForTimeout(500)
  await blocker.evaluate(async () => {
    const state = globalThis as typeof globalThis & { releasePersistenceLock?: () => void }
    void navigator.locks.request('dinkster.openTabs.commit', async () => {
      await new Promise<void>((resolve) => {
        state.releasePersistenceLock = resolve
      })
    })
    await new Promise<void>((resolve) => {
      const poll = (): void => {
        if (state.releasePersistenceLock) resolve()
        else setTimeout(poll, 0)
      }
      poll()
    })
  })
  await blocker.evaluate(async () => {
    const moduleUrl = '/src/workflow-recovery-storage.ts'
    const { recoveryStorage, refreshRecoveryStorage } = await import(moduleUrl)
    const storage = recoveryStorage('dinkster.openTabs')
    await refreshRecoveryStorage(storage)
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index)
      if (key?.startsWith('dinkster.openTabsCandidate.')) storage.removeItem(key)
    }
    await refreshRecoveryStorage(storage)
  })

  const edits = [
    { id: lineage, graphName: 'actual-earlier-B' },
    { id: lineage, graphName: 'actual-later-A' },
  ]
  await Promise.all([earlier, later].map((current) => current.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      disableWorkspaceAuthority(keepLocalTabs: boolean): void
    }
    app.disableWorkspaceAuthority(true)
  })))
  // The last submitted same-lineage stage must win, without bypassing its lock.
  for (const [index, current] of [earlier, later].entries()) {
    await current.evaluate(async ({ id, graphName }) => {
      const app = window.__dinksterTest!.app as unknown as {
        openDocument(document: unknown, title: string): readonly unknown[]
        tabs: { get(): ReadonlyArray<{ id: string; store: { doc: { root: string; graphs: Record<string, { name: string }> } } }> }
      }
      const tab = app.tabs.get().find((entry) => entry.id === id)!
      const replacement = structuredClone(tab.store.doc)
      replacement.graphs[replacement.root]!.name = graphName
      await app.openDocument(replacement, graphName)
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }))
    }, edits[index]!)
  }

  // pagehide must preserve both edits even when locked document staging cannot run.
  for (const edit of edits) {
    await expect.poll(async () => {
      for (const [key, raw] of Object.entries(await recoveryRecords(blocker))) {
        if (!key.startsWith('dinkster.openTabsCandidate.')) continue
        const candidate = JSON.parse(raw) as {
          tabs: ReadonlyArray<{
            doc: { lineage: string; root: string; graphs: Record<string, { name: string }> }
            documentDirty?: true
          }>
        }
        const tab = candidate.tabs.find((entry) => entry.doc.lineage === edit.id)
        if (tab?.documentDirty === true && tab.doc.graphs[tab.doc.root]!.name === edit.graphName) return true
      }
      return false
    }).toBe(true)
  }

  await blocker.evaluate(() => {
    const state = globalThis as typeof globalThis & { releasePersistenceLock?: () => void }
    state.releasePersistenceLock?.()
  })
  await expect.poll(async () => {
    const records = await recoveryRecords(blocker)
    const persisted = JSON.parse(records['dinkster.openTabs']!) as {
      tabs: Array<{
        doc: { lineage: string; root: string; graphs: Record<string, { name: string }> }
        documentRevision?: number
      }>
    }
    const tab = persisted.tabs.find((entry) => entry.doc.lineage === lineage)!
    return {
      name: tab.doc.graphs[tab.doc.root]!.name,
      advanced: (tab.documentRevision ?? 0) > initialRevision,
      candidates: Object.keys(records).filter((key) => key.startsWith('dinkster.openTabsCandidate.')).length,
    }
  }).toEqual({
    name: 'actual-later-A', advanced: true, candidates: 0,
  })
  const committed = JSON.parse((await recoveryRecords(blocker))['dinkster.openTabs']!) as {
    tabs: Array<{ doc: { lineage: string }; documentRevision?: number }>
  }
  const committedRevision = committed.tabs.find((tab) => tab.doc.lineage === lineage)!.documentRevision ?? 0

  await Promise.all([earlier.close(), later.close(), blocker.close()])
  const reopened = await context.newPage()
  await disableSupervisorDiscovery(reopened)
  await reopened.goto('/')
  await waitForWorkspaceReady(reopened)
  await expect.poll(() => reopened.evaluate((id) => {
    const app = window.__dinksterTest!.app as unknown as {
      tabs: { get(): ReadonlyArray<{ id: string; store: { doc: { root: string; graphs: Record<string, { name: string }> } } }> }
    }
    const tab = app.tabs.get().find((entry) => entry.id === id)!
    return tab.store.doc.graphs[tab.store.doc.root]!.name
  }, lineage)).toBe('actual-later-A')
  await expect.poll(async () => {
    const persisted = JSON.parse((await recoveryRecords(reopened))['dinkster.openTabs']!) as {
      tabs: Array<{ doc: { lineage: string }; documentRevision?: number }>
    }
    return persisted.tabs.find((tab) => tab.doc.lineage === lineage)!.documentRevision ?? 0
  }).toBe(committedRevision)
})

test('a reconnect fallback cannot overwrite a fresher document at the same workspace revision', async ({ page, context }) => {
  await page.addInitScript(() => localStorage.removeItem('dinkster.openTabs'))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const stale = await context.newPage()
  await disableSupervisorDiscovery(stale)
  await stale.goto('/')
  await waitForWorkspaceReady(stale)
  await expect.poll(() => tabIds(stale)).toEqual(await tabIds(page))
  // Edit a workflow created empty here: the startup tab set depends on
  // same-origin discovery (a conclusive v1 answer seeds two-node fixture
  // workflows; anything else opens one blank tab), so the node counts
  // asserted below are only stable for a document this test owns.
  const edited = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as { createWorkflow(): Promise<{ id: string }> }
    return (await app.createWorkflow()).id
  })
  await expect.poll(() => tabIds(stale)).toContain(edited)
  await Promise.all([page, stale].map((current) => expect.poll(() => current.evaluate((id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((candidate) => candidate.id === id)
    return tab !== undefined && 'status' in tab.store
  }, edited)).toBe(true)))

  await stale.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      disableWorkspaceAuthority(keepLocalTabs: boolean): void
      enableWorkspaceAuthority(): Promise<void>
    }
    for (let count = 0; count < 3; count += 1) {
      app.disableWorkspaceAuthority(true)
      await app.enableWorkspaceAuthority()
    }
    app.disableWorkspaceAuthority(true)
  })
  await page.evaluate(async (id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((entry) => entry.id === id)!
    tab.store.dispatch({
      command: 'node.add',
      params: { graphId: tab.store.doc.root, type: 'TestNode', position: { x: 0, y: 0 } },
    })
    await (tab.store as unknown as { settle(): Promise<void> }).settle()
  }, edited)
  await page.waitForTimeout(500)
  await stale.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.activeTabId.set(app.activeTabId.get())
  })
  await stale.waitForTimeout(500)
  await expect.poll(async () => {
    const persisted = JSON.parse((await recoveryRecords(page))['dinkster.openTabs']!) as {
      tabs: ReadonlyArray<{ doc: { lineage: string; root: string; graphs: Record<string, { nodes: Record<string, unknown> }> } }>
    }
    const tab = persisted.tabs.find((entry) => entry.doc.lineage === edited)!
    return Object.keys(tab.doc.graphs[tab.doc.root]!.nodes).length
  }).toBe(1)

  await stale.evaluate(async (id) => {
    const app = window.__dinksterTest!.app as unknown as {
      enableWorkspaceAuthority(): Promise<void>
      tabs: { get(): ReadonlyArray<{ id: string; store: { doc: { root: string }; dispatch(invocation: unknown): unknown; settle(): Promise<void> } }> }
    }
    await app.enableWorkspaceAuthority()
    const tab = app.tabs.get().find((entry) => entry.id === id)!
    tab.store.dispatch({
      command: 'node.add',
      params: { graphId: tab.store.doc.root, type: 'TestNode', position: { x: 20, y: 20 } },
    })
    await tab.store.settle()
  }, edited)
  await stale.waitForTimeout(500)

  await Promise.all([page.close(), stale.close()])
  const reopened = await context.newPage()
  await disableSupervisorDiscovery(reopened)
  await reopened.goto('/')
  await waitForWorkspaceReady(reopened)
  await expect.poll(() => reopened.evaluate((id) => {
    const tab = window.__dinksterTest!.app.tabs.get().find((entry) => entry.id === id)!
    return Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes).length
  }, edited)).toBe(2)
})
