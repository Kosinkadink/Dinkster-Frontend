import { CollabHttpConnection, DinksterConnection, encodePresence } from '@dinkster/client'
import { asConnectionId, connectSharedSession, coreCommandRegistry, type SharedDocumentSession } from '@dinkster/core'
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
  let impostor: SharedDocumentSession | undefined
  let ownerTabId: string | undefined
  const identity = new DinksterConnection({ id: asConnectionId('native'), baseUrl: BACKEND, clientId: 'live-spec' }).api.identity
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

    // The agent is its own principal: it cannot write through the browser user's actor.
    const ownerActor = await owner!.evaluate((id) => (window.__dinksterTest!.app as unknown as {
      collabFor(tabId: string): { session: { actorId: string } } | undefined
    }).collabFor(id)?.session.actorId, ownerTabId)
    expect(ownerActor).toBeTruthy()
    impostor = await connectSharedSession(
      new CollabHttpConnection({ baseUrl: BACKEND, sessionId, actorId: ownerActor!, actorKind: 'agent' }),
      coreCommandRegistry(), { actorId: ownerActor! })
    await expect.poll(() => impostor!.doc.graphs[graphId]?.nodes[nodeId] !== undefined).toBe(true)
    expect(impostor.dispatch({ command: 'node.setTitle', params: { graphId, nodeId, title: 'Written as the owner' } }).ok).toBe(true)
    await expect.poll(() => impostor!.status.get()).toBe('error')
    await expect.poll(() => nodeTitle(owner!, nodeId)).toBe('Named in a browser')

    // Switching Edit documents off for the agent stops the agent and not the people.
    await owner!.evaluate(() => (window.__dinksterTest!.app as unknown as {
      openSettings(request: { category: string; id: string }): void
    }).openSettings({ category: 'engine', id: '' }))
    const editSwitch = owner!.getByRole('checkbox', { name: 'Edit documents for Built-in agent', exact: true })
    await expect(editSwitch).toBeChecked()
    await editSwitch.click()
    await expect(editSwitch).not.toBeChecked()
    await expect.poll(async () => (await identity.principals()).find((row) => row.principalId === 'agent:local')?.categories['edit']).toBe(false)
    expect(agent.dispatch({ command: 'node.setTitle', params: { graphId, nodeId, title: 'Named by the agent' } }).ok).toBe(true)
    await expect.poll(() => agent!.status.get()).toBe('error')
    await peer!.evaluate(({ graphId, nodeId }) => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setTitle', params: { graphId, nodeId, title: 'Named by a peer' },
    }), { graphId, nodeId })
    await expect.poll(() => nodeTitle(owner!, nodeId)).toBe('Named by a peer')
  } finally {
    await identity.permissions('agent:local', { edit: true }).catch(() => undefined)
    impostor?.close()
    agent?.close()
    if (ownerTabId !== undefined) {
      await owner!.evaluate((id) => (window.__dinksterTest!.app as unknown as {
        endCollabSession(tabId: string): Promise<string | undefined>
      }).endCollabSession(id), ownerTabId).catch(() => undefined)
    }
    await Promise.allSettled(contexts.map((context) => context.close()))
  }
})
