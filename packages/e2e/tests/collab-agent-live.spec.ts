import { CollabHttpConnection, encodePresence } from '@dinkster/client'
import { connectSharedSession, coreCommandRegistry, type SharedDocumentSession } from '@dinkster/core'
import type { Page } from '@playwright/test'
import { expect, test } from '../visual.js'

const BACKEND = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'
const AGENT = 'live-agent'

const sharedApp = (page: Page) => page.waitForFunction(() => {
  const app = window.__dinksterTest?.app as unknown as { collabBackend(): unknown } | undefined
  const tab = window.__dinksterTest?.app.activeTab()
  return app?.collabBackend() !== undefined && tab !== undefined && 'status' in tab.store
}, null, { timeout: 60_000 })

const nodeTitle = (page: Page, nodeId: string) => page.evaluate((id) => {
  const doc = window.__dinksterTest!.app.activeTab()!.store.doc
  const node = doc.graphs[doc.root]?.nodes[id] as { title?: string } | undefined
  return node === undefined ? 'missing' : (node.title ?? 'untitled')
}, nodeId)

test('two browsers and a live agent edit one shared workflow', async ({ browser }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()])
  const [owner, peer] = await Promise.all(contexts.map((context) => context.newPage()))
  let agent: SharedDocumentSession | undefined
  let ownerTabId: string | undefined
  try {
    await Promise.all([owner!.goto('/'), peer!.goto('/')])
    await Promise.all([sharedApp(owner!), sharedApp(peer!)])
    const shared = await owner!.evaluate(async () => {
      const app = window.__dinksterTest!.app as unknown as {
        activeTab(): { id: string; store: { settle(): Promise<void> } }
        shareActiveTab(): Promise<string | undefined>
        collabFor(tabId: string): { descriptor: { sessionId: string } } | undefined
      }
      await app.activeTab().store.settle()
      const error = await app.shareActiveTab()
      const tabId = app.activeTab().id
      return { error, tabId, sessionId: app.collabFor(tabId)?.descriptor.sessionId }
    })
    expect(shared.error).toBeUndefined()
    ownerTabId = shared.tabId
    const sessionId = shared.sessionId!
    expect(await peer!.evaluate((id) => (window.__dinksterTest!.app as unknown as {
      joinCollabSession(sessionId: string): Promise<string | undefined>
    }).joinCollabSession(id), sessionId)).toBeUndefined()

    // The agent joins as its own process would: the public client over HTTP and WebSocket.
    const connection = new CollabHttpConnection({ baseUrl: BACKEND, sessionId, actorId: AGENT, actorKind: 'agent' })
    agent = await connectSharedSession(connection, coreCommandRegistry(), { actorId: AGENT })
    const graphId = agent.doc.root
    agent.sendPresence(encodePresence({
      graph: graphId, cursor: undefined, selection: [],
      identity: { kind: 'agent', displayName: 'Live agent', harness: 'e2e' },
    }))
    const added = agent.dispatch({ command: 'node.add', params: { graphId, type: 'dinkster.utilities.preview', position: { x: 40, y: 40 } } })
    expect(added.ok).toBe(true)
    await agent.settle()
    const nodeId = Object.keys(agent.doc.graphs[graphId]!.nodes).find((id) => id.endsWith(AGENT))!
    expect(nodeId).toBeDefined()
    for (const page of [owner!, peer!]) await expect.poll(() => nodeTitle(page, nodeId)).toBe('untitled')

    // A browser edit reaches the other browser and the agent.
    await owner!.evaluate(({ graphId, nodeId }) => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setTitle', params: { graphId, nodeId, title: 'Named in a browser' },
    }), { graphId, nodeId })
    await expect.poll(() => nodeTitle(peer!, nodeId)).toBe('Named in a browser')
    await expect.poll(() => (agent!.doc.graphs[graphId]!.nodes[nodeId] as { title?: string }).title).toBe('Named in a browser')

    // A rename in one browser renames the shared workflow for every participant.
    const peerTabId = await peer!.evaluate(() => window.__dinksterTest!.app.activeTab()!.id)
    expect(await peer!.evaluate((id) => window.__dinksterTest!.app.renameTab(id, 'Renamed by a peer'), peerTabId)).toBeUndefined()
    await expect.poll(() => owner!.evaluate(() => window.__dinksterTest!.app.activeTab()!.title)).toBe('Renamed by a peer')
    await expect.poll(() => agent!.title.get()).toBe('Renamed by a peer')
  } finally {
    agent?.close()
    if (ownerTabId !== undefined) {
      await owner!.evaluate((id) => (window.__dinksterTest!.app as unknown as {
        endCollabSession(tabId: string): Promise<string | undefined>
      }).endCollabSession(id), ownerTabId).catch(() => undefined)
    }
    await Promise.allSettled(contexts.map((context) => context.close()))
  }
})
