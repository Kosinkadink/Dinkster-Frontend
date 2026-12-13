/**
 * App collaboration lifecycle (docs/collaboration.md): sharing a tab swaps
 * it onto a SharedDocumentSession, joining stands a discovered session up as
 * a tab, leaving falls back to a local session over the current document,
 * and closing/replacing a shared tab disposes its transport. Driven through
 * an in-memory CollabTransport whose fake server mirrors the real semantics
 * (exact-baseRevision acceptance, WS-style broadcast to every subscriber,
 * catch-up above the snapshot, session_closed on end), so two AppStates
 * genuinely converge through the same machinery the HTTP adapter drives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COLLAB_PROTOCOL_VERSION,
  DINKSTER_SCHEMA_WIRE_VERSION,
  asConnectionId,
  asGraphDefId,
  asLinkId,
  asNodeId,
  asPortId,
  coreCommandRegistry,
  diag,
  emptyBoard,
  isValidActorId,
  planOccurrenceLinkMutation,
  type CollabClientOp,
  type CollabDocumentKind,
  type CollabConnection,
  type CollabConnectionEvent,
  type CollabServerOp,
  type CollabSessionDescriptor,
  type DinksterNodesPayload,
  type FetchOpsOutcome,
  type Json,
  type NodeSchema,
  type PostOpOutcome,
  type PutSnapshotOutcome,
  type SharedDocumentSession,
  type WorkflowDocument,
} from '@dinkster/core'
import { buildDinksterRegistry } from '@dinkster/client'
import { SharedWorkerDocumentAuthority, type WorkerPortLike } from '../src/shared-worker-authority.js'
import { SharedWorkerTabAuthority } from '../src/workspace-worker-authority.js'
import { connectSharedWorkerSession } from '../src/shared-worker-connection.js'
import seedBasic from '../../core/fixtures/workflows/seed-basic.json'
import seedSubgraph from '../../core/fixtures/workflows/seed-subgraph.json'
import { AppState, type Tab } from '../src/app-state.js'
import { bindBrowserActor, COLLAB_ACTOR_ID_KEY, COLLAB_SCOPE, stableActorId, type CollabTransport } from '../src/collab.js'
import { APP_EDITOR_KIND, GRAPH_EDITOR_KIND } from '../src/editors.js'
import { flattenInvocation } from '../src/subgraph-lifecycle.js'
import { prepareWorkflowApp } from './fixtures/workflow-app.js'
import { BoardWorkspace } from '../src/board-workspace.js'
import { activeProjectId } from '../src/projects.js'

// AppState builds its WS url from the page origin; give the node test env one.
;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

async function until(cond: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return
    await tick()
  }
  throw new Error(`timed out waiting for ${what}`)
}

// ---------------------------------------------------------------------------
// In-memory collab server + transport
// ---------------------------------------------------------------------------

interface ServerSession {
  readonly sessionId: string
  readonly scope: string
  readonly documentId: string
  readonly documentKind?: CollabDocumentKind
  title?: string
  snapshot: unknown
  snapshotRevision: number
  revision: number
  readonly log: CollabServerOp[]
  readonly seen: Map<string, CollabServerOp>
  readonly connections: Set<FakeConn>
}

class FakeConn implements CollabConnection {
  readonly sessionId: string
  closed = false
  private announced = false
  private readonly listeners = new Set<(e: CollabConnectionEvent) => void>()

  constructor(
    private readonly server: FakeCollabServer,
    private readonly session: ServerSession,
    readonly actorId: string,
  ) {
    this.sessionId = session.sessionId
    session.connections.add(this)
  }

  emit(event: CollabConnectionEvent): void {
    for (const l of [...this.listeners]) l(event)
  }

  async postOp(op: CollabClientOp): Promise<PostOpOutcome> {
    if (op.protocolVersion !== COLLAB_PROTOCOL_VERSION) {
      return { kind: 'protocol-unsupported', supported: [COLLAB_PROTOCOL_VERSION] }
    }
    // Joint actorId pin (backend 8f392f3/f18e957 rejects with a 400): the
    // app must never send one, so the fake fails the test loudly instead of
    // accepting what the real server would refuse.
    if (!isValidActorId(op.actorId)) throw new Error(`op with pin-violating actorId ${JSON.stringify(op.actorId)}`)
    const dup = this.session.seen.get(op.opId)
    if (dup) return { kind: 'accepted', op: { ...dup, replayed: true } }
    if (op.baseRevision !== this.session.revision) {
      this.server.staleBases++
      return { kind: 'stale-base', revision: this.session.revision }
    }
    const server: CollabServerOp = {
      opId: op.opId,
      actorId: op.actorId,
      baseRevision: op.baseRevision,
      revision: ++this.session.revision,
      patch: op.patch,
      ...(op.numericCorrections === undefined ? {} : { numericCorrections: op.numericCorrections }),
      timestamp: 1000,
    }
    this.session.log.push(server)
    this.session.seen.set(op.opId, server)
    // WS-style fan-out to every subscriber, the poster included (the
    // session dedupes its own echo by revision).
    for (const conn of [...this.session.connections]) conn.emit({ kind: 'op', op: server })
    return { kind: 'accepted', op: server }
  }

  async fetchSnapshot(): Promise<{ readonly revision: number; readonly document: unknown }> {
    return { revision: this.session.snapshotRevision, document: this.session.snapshot }
  }

  async fetchOps(after: number): Promise<FetchOpsOutcome> {
    return { kind: 'ops', ops: this.session.log.filter((o) => o.revision > after) }
  }

  async putSnapshot(revision: number, document: WorkflowDocument): Promise<PutSnapshotOutcome> {
    // Backend rule: a checkpoint must ADVANCE the retained snapshot and may
    // not claim a revision the session has not reached (409 conflict).
    if (revision <= this.session.snapshotRevision || revision > this.session.revision) return { kind: 'conflict' }
    this.session.snapshot = document
    this.session.snapshotRevision = revision
    return { kind: 'ok' }
  }

  sendPresence(payload: Json): void {
    // Backend semantics: presence relays to OTHER subscribers only, never
    // stored, never echoed back to the sender.
    if (this.closed) return
    for (const conn of [...this.session.connections]) {
      if (conn !== this) conn.emit({ kind: 'presence', actorId: this.actorId, payload })
    }
  }

  onEvent(listener: (event: CollabConnectionEvent) => void): () => void {
    this.listeners.add(listener)
    if (!this.announced) {
      // Descriptor-first WS contract: 'connected' announces the session's
      // current revision, which triggers catch-up above the snapshot.
      this.announced = true
      queueMicrotask(() => {
        if (!this.closed) this.emit({ kind: 'connected', descriptor: this.server.descriptorOf(this.session) })
      })
    }
    return () => this.listeners.delete(listener)
  }

  close(): void {
    this.closed = true
    this.session.connections.delete(this)
  }
}

class FakeCollabServer {
  private n = 0
  readonly sessions = new Map<string, ServerSession>()
  readonly createCalls: { baseUrl: string; scope: string; documentId: string }[] = []
  readonly endedSessions: string[] = []
  /** How many ops were refused stale-base (a real concurrency collision). */
  staleBases = 0

  descriptorOf(s: ServerSession): CollabSessionDescriptor {
    return {
      protocolVersion: COLLAB_PROTOCOL_VERSION,
      sessionId: s.sessionId,
      scope: s.scope,
      documentId: s.documentId,
      ...(s.documentKind === undefined ? {} : { documentKind: s.documentKind }),
      ...(s.title === undefined ? {} : { title: s.title }),
      canEdit: true,
      revision: s.revision,
      snapshotRevision: s.snapshotRevision,
    }
  }

  createSession(scope: string, documentId: string, snapshot: unknown, documentKind?: CollabDocumentKind): ServerSession {
    const session: ServerSession = {
      sessionId: `sess-${++this.n}`,
      scope,
      documentId,
      ...(documentKind === undefined ? {} : { documentKind }),
      snapshot,
      snapshotRevision: 0,
      revision: 0,
      log: [],
      seen: new Map(),
      connections: new Set(),
    }
    this.sessions.set(session.sessionId, session)
    return session
  }

  readonly transport: CollabTransport = {
    create: async (baseUrl, args) => {
      this.createCalls.push({ baseUrl, scope: args.scope, documentId: args.documentId })
      const session = this.createSession(args.scope, args.documentId, args.snapshot, args.documentKind)
      if (args.title !== undefined) session.title = args.title
      return this.descriptorOf(session)
    },
    list: async (_baseUrl, scope) =>
      [...this.sessions.values()].filter((s) => s.scope === scope).map((s) => this.descriptorOf(s)),
    get: async (_baseUrl, sessionId) => {
      const s = this.sessions.get(sessionId)
      return s === undefined ? undefined : this.descriptorOf(s)
    },
    rename: async (_baseUrl, sessionId, title) => {
      const session = this.sessions.get(sessionId)!
      session.title = title
      for (const connection of session.connections) connection.emit({ kind: 'session-title', title })
      return this.descriptorOf(session)
    },
    end: async (_baseUrl, sessionId) => {
      const s = this.sessions.get(sessionId)
      if (s === undefined) return
      this.endedSessions.push(sessionId)
      this.sessions.delete(sessionId)
      for (const conn of [...s.connections]) conn.emit({ kind: 'session-closed' })
    },
    connect: ({ sessionId, actorId }) => {
      const s = this.sessions.get(sessionId)
      if (s === undefined) throw new Error(`connect: unknown session ${sessionId}`)
      return new FakeConn(this, s, actorId)
    },
  }
}

describe('Board workspace collaboration', () => {
  beforeEach(() => { vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { href: 'http://collab/' } })) })

  it.each([GRAPH_EDITOR_KIND, APP_EDITOR_KIND].flatMap((editorKind) =>
    [false, true].map((crossBackend) => ({ editorKind, crossBackend }))))(
    'follows once while preserving an open $editorKind document, crossBackend=$crossBackend', async ({ editorKind, crossBackend }) => {
    const server = new FakeCollabServer()
    const a = makeApp(server)
    const b = makeApp(server)
    for (const app of [a, b]) {
      const backend = app.backends.get().find((candidate) => candidate.baseUrl === 'http://collab')!
      vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({
        id: 'saved', scope: 'local', name: 'Inside', digest: `blake3:${'a'.repeat(64)}`,
        mediaType: 'application/x-dinkster-workflow+json', labels: ['workflow'],
        created: 1, modified: 2, revision: 1,
      })
      vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(seedSubgraph))
      expect(await app.openFromLibrary('saved', backend.id)).toBe(true)
    }
    expect(await a.shareActiveTab()).toBeUndefined()
    const local = a.boards.open(emptyBoard(), 'References', 'http://collab')
    expect(local.session.dispatch({ command: 'board.item.add', params: { items: [{
      id: 'card', kind: 'workflow', name: 'Inside', source: { kind: 'library', recordId: 'saved' },
      values: {}, rect: { x: 17, y: 29, width: 340, height: 188 },
    }] } }).ok).toBe(true)
    const shared = await a.boards.share(local.id)
    const joined = await b.boards.join(shared.shared!.descriptor.sessionId)
    if (crossBackend) {
      const backend = b.addBackend('http://other-workflow', 'Other workflow', false, 'dinkster', false)!
      b.setTabTarget(activeTab(b).id, backend.id)
    }
    const alice = activeTab(a)
    b.setTabEditorKind(activeTab(b).id, editorKind)
    let bob = activeTab(b)
    b.renameTab(bob.id, 'Unsaved original title')
    bob = activeTab(b)
    const originalBackend = b.backendForTab(bob)
    alice.graphStack.set(['g0', 'g1'])
    alice.instancePath.set(['n0'])
    const before = joined.session.doc
    const revision = joined.session.revision
    a.publishBoardWorkflowPresence(alice, { x: -173, y: 91, w: 820, h: 410 })
    await until(() => joined.shared!.presence.remotes.get().get(a.collabActorId)?.workflow !== undefined, 'workflow presence')
    const peer = joined.shared!.presence.remotes.get().get(a.collabActorId)!
    expect(peer.workflow).toMatchObject({ source: { kind: 'library', recordId: 'saved' },
      documentId: 'lineage-seed-subgraph', graphStack: ['g0', 'g1'], instancePath: ['n0'] })
    b.activeTabId.set(`page:board:${joined.id}`)
    const tabs = b.tabs.get()
    const document = bob.store.doc
    const store = bob.store
    expect(await b.followBoardWorkflow(joined, 'card', a.collabActorId)).toBe(true)
    expect(b.activeTab()?.id).toBe(bob.id)
    expect(b.activeTab()?.editorKind).toBe(GRAPH_EDITOR_KIND)
    expect(b.activeTab()?.store).toBe(store)
    expect(b.activeTab()?.title).toBe('Unsaved original title')
    expect(b.backendForTab(activeTab(b))).toBe(originalBackend)
    expect(b.collabFor(activeTab(b).id)).toBeUndefined()
    expect(b.tabs.get().map((tab) => tab.id)).toEqual(tabs.map((tab) => tab.id))
    bob = activeTab(b)
    const graphTabs = b.tabs.get()
    expect(bob.store.doc).toBe(document)
    expect(b.boardWorkflowJump.get()).toEqual({ tab: bob, view: {
      graphStack: ['g0', 'g1'], instancePath: ['n0'], view: { x: -173, y: 91, width: 820, height: 410 },
    } })
    const jump = b.boardWorkflowJump.get()
    a.publishBoardWorkflowPresence(alice, { x: 200, y: 300, w: 100, h: 50 })
    await until(() => joined.shared!.presence.remotes.get().get(a.collabActorId)?.view?.x === 200, 'changed peer view')
    expect(b.boardWorkflowJump.get()).toBe(jump)
    a.boards.leave(shared.id)
    expect(joined.shared!.presence.remotes.get().has(a.collabActorId)).toBe(false)
    b.activeTabId.set(`page:board:${joined.id}`)
    expect(await b.followBoardWorkflow(joined, 'card', a.collabActorId)).toBe(true)
    expect(b.activeTab()).toBe(bob)
    expect(bob.store).toBe(store)
    expect(bob.title).toBe('Unsaved original title')
    expect(b.backendForTab(bob)).toBe(originalBackend)
    expect(b.boardWorkflowJump.get()).toBeUndefined()
    expect(joined.session.doc).toBe(before)
    expect(joined.session.revision).toBe(revision)
    expect(joined.session.canUndo).toBe(false)
    b.activeTabId.set(`page:board:${joined.id}`)
    const connection = b.backends.get().find((candidate) => candidate.baseUrl === 'http://collab')!.connection
    vi.mocked(connection.getLibraryRecord).mockResolvedValueOnce(undefined)
    expect(await b.followBoardWorkflow(joined, 'card', a.collabActorId)).toBe(false)
    expect(b.activeTabId.get()).toBe(`page:board:${joined.id}`)
    expect(b.boardWorkflowJump.get()).toBeUndefined()
    vi.mocked(connection.fetchAssetText).mockImplementationOnce(async () => {
      b.activeTabId.set(bob.id)
      return JSON.stringify(seedSubgraph)
    })
    expect(await b.followBoardWorkflow(joined, 'card', a.collabActorId)).toBe(false)
    expect(b.boardWorkflowJump.get()).toBeUndefined()
    expect(b.tabs.get()).toBe(graphTabs)
    expect(bob.store.doc).toBe(document)
  })

  it.each([false, true])('opens an authorized source without trusting a mismatched shared-session hint=%s', async (mismatched) => {
    const server = new FakeCollabServer()
    const a = makeApp(server)
    const b = makeApp(server)
    const aBackend = a.backends.get().find((candidate) => candidate.baseUrl === 'http://collab')!
    const bBackend = b.backends.get().find((candidate) => candidate.baseUrl === 'http://collab')!
    for (const backend of [aBackend, bBackend]) {
      vi.spyOn(backend.connection, 'getLibraryRecord').mockResolvedValue({
        id: 'saved', scope: 'local', name: 'Inside', digest: `blake3:${'a'.repeat(64)}`,
        mediaType: 'application/x-dinkster-workflow+json', labels: ['workflow'],
        created: 1, modified: 2, revision: 1,
      })
      vi.spyOn(backend.connection, 'fetchAssetText').mockResolvedValue(JSON.stringify(seedSubgraph))
    }
    expect(await a.openFromLibrary('saved', aBackend.id)).toBe(true)
    expect(await a.shareActiveTab()).toBeUndefined()
    const alice = activeTab(a)
    const local = a.boards.open(emptyBoard(), 'References', 'http://collab')
    local.session.dispatch({ command: 'board.item.add', params: { items: [{
      id: 'card', kind: 'workflow', name: 'Inside', source: { kind: 'library', recordId: 'saved' },
      values: {}, rect: { x: 17, y: 29, width: 340, height: 188 },
    }] } })
    const shared = await a.boards.share(local.id)
    const joined = await b.boards.join(shared.shared!.descriptor.sessionId)
    a.publishBoardWorkflowPresence(alice, { x: 31, y: -47, w: 700, h: 350 })
    await until(() => joined.shared!.presence.remotes.get().get(a.collabActorId)?.workflow !== undefined)
    if (mismatched) {
      const get = server.transport.get
      server.transport.get = async (baseUrl, id) => {
        const descriptor = await get(baseUrl, id)
        return descriptor ? { ...descriptor, documentId: 'unrelated-workflow' } : undefined
      }
    }
    const prior = activeTab(b)
    const doc = prior.store.doc
    expect(await b.followBoardWorkflow(joined, 'card', a.collabActorId)).toBe(true)
    expect(b.activeTab()?.store.doc.lineage).toBe('lineage-seed-subgraph')
    expect(b.tabs.get()).toHaveLength(2)
    expect(b.tabs.get()).toContain(prior)
    expect(prior.store.doc).toBe(doc)
    expect(b.collabFor(activeTab(b).id) !== undefined).toBe(!mismatched)
    expect(b.boardWorkflowJump.get()?.view.view).toEqual({ x: 31, y: -47, width: 700, height: 350 })
    if (mismatched) {
      b.closeTab(activeTab(b).id)
      const tabs = b.tabs.get()
      let reads = 0
      vi.mocked(bBackend.connection.fetchAssetText).mockImplementation(async () => {
        if (++reads === 2) b.boards.close(joined.id)
        return JSON.stringify(seedSubgraph)
      })
      expect(await b.followBoardWorkflow(joined, 'card', a.collabActorId)).toBe(false)
      expect(reads).toBe(2)
      expect(b.tabs.get()).toBe(tabs)
      expect(b.boardWorkflowJump.get()).toBeUndefined()
    }
  })

  it('imports every media kind as one shared undoable edit without removing a foreign note', async () => {
    const server = new FakeCollabServer()
    const a = makeApp(server)
    const b = makeApp(server)
    const local = a.boards.open(emptyBoard(), 'References', 'http://collab')
    const shared = await a.boards.share(local.id)
    const joined = await b.boards.join(shared.shared!.descriptor.sessionId)
    const connection = a.backends.get().find((backend) => backend.baseUrl === 'http://collab')!.connection
    const files = [new File(['picture'], 'frame.png', { type: 'image/png' }),
      new File(['video'], 'shot.webm', { type: 'video/webm' }), new File(['sound'], 'voice.wav', { type: 'audio/wav' })]
    vi.spyOn(connection, 'uploadMediaAsset').mockImplementation(async (file) => ({
      digest: `blake3:${String(files.indexOf(file) + 1).repeat(64)}`, name: `recorded-${file.name}`,
      size: file.size, mediaType: file.type, virtualPath: `mounts/imports/${file.name}`,
    }))
    const ids = await a.boards.importMedia(shared.id, files.map((file, index) => ({ file,
      ...(index === 0 ? { width: 300, height: 600 } : index === 1 ? { width: 1920, height: 1080, duration: 4 } : { duration: 3 }),
    })), { x: 37, y: 91 }, { mount: 'imports' })
    await shared.shared!.session.settle()
    await until(() => joined.session.doc.order.length === 3)
    expect(ids.map((id) => shared.session.doc.items[id]!.kind)).toEqual(['picture', 'video', 'sound'])
    const boxes = ids.map((id) => shared.session.doc.items[id]!.rect)
    expect(boxes.map((rect) => rect.x)).toEqual([37, 341, 645])
    expect(boxes.map((rect) => rect.y)).toEqual([91, 91, 91])
    for (let index = 0; index < boxes.length; index += 1) {
      const box = boxes[index]!
      for (const other of boxes.slice(index + 1)) {
        expect(box.x + box.width <= other.x || other.x + other.width <= box.x ||
          box.y + box.height <= other.y || other.y + other.height <= box.y).toBe(true)
      }
    }
    expect(shared.session.doc.items[ids[0]!]!.rect).toMatchObject({ width: 280, height: 560 })
    expect(shared.session.doc.items[ids[1]!]!.rect).toMatchObject({ width: 280, height: 157.5 })
    expect(ids.map((id) => shared.session.doc.items[id])).toMatchObject(files.map((file, index) => ({
      asset: { digest: `blake3:${String(index + 1).repeat(64)}`, name: `recorded-${file.name}`, mediaType: file.type },
    })))
    expect(joined.session.doc).toEqual(shared.session.doc)
    joined.session.dispatch({ command: 'board.item.add', params: { items: [{
      id: 'foreign-note', kind: 'note', text: 'Keep this', rect: { x: 500, y: 20, width: 150, height: 80 },
    }] } })
    await joined.shared!.session.settle()
    await until(() => shared.session.doc.items['foreign-note'] !== undefined)
    expect(shared.session.undo()).toBe(true)
    await shared.shared!.session.settle()
    await until(() => joined.session.doc.order.length === 1)
    expect(shared.session.doc.order).toEqual(['foreign-note'])
    expect(joined.session.doc).toEqual(shared.session.doc)
  })

  it('places saved runs around existing items without shifting them and reuses the freed home', async () => {
    const app = makeApp(new FakeCollabServer())
    const entry = app.boards.open(emptyBoard(), 'Results', 'http://collab')
    entry.session.dispatch({ command: 'board.item.add', params: { items: [{
      id: 'card', kind: 'workflow', name: 'Rain', source: { kind: 'library', recordId: 'saved' },
      values: {}, rect: { x: 17, y: 29, width: 340, height: 188 },
    }, { id: 'note', kind: 'note', text: 'Keep this here',
      rect: { x: 685, y: 29, width: 200, height: 240 } }, {
      id: 'section', kind: 'section', name: 'Background', rect: { x: 0, y: 0, width: 1400, height: 1200 },
    }] } })
    const connection = app.backends.get().find((backend) => backend.baseUrl === entry.baseUrl)!.connection
    vi.spyOn(connection, 'checkAssetAvailability').mockImplementation(async (digests) =>
      digests.map((digest) => ({ digest, status: 'available' })))
    const assets = Array.from({ length: 4 }, (_, index) => ({ digest: `blake3:${String(index + 1).repeat(64)}`,
      name: `Saved ${index}`, mediaType: 'image/png', width: 160, height: 320 }))
    const held = app.boards.reserveResultPlaces(entry.id, 'card', 1)
    expect(held).toEqual([{ x: 381, y: 29, width: 280, height: 175 }])
    const note = entry.session.doc.items['note']
    const source = { project: activeProjectId(), baseUrl: entry.baseUrl, assets,
      run: { job: 'first', card: 'card', places: held } }
    const ids = await app.boards.placeMedia(entry.id, source, held[0]!)
    expect(ids.map((id) => entry.session.doc.items[id]!.rect)).toEqual([
      { x: 381, y: 29, width: 87.5, height: 175 },
      { x: 381, y: 293, width: 87.5, height: 175 },
      { x: 685, y: 293, width: 87.5, height: 175 },
      { x: 381, y: 492, width: 87.5, height: 175 },
    ])
    expect(entry.session.doc.items['note']).toEqual(note)
    const later = app.boards.reserveResultPlaces(entry.id, 'card', 1)
    expect(later).toHaveLength(4)
    expect(later[0]).toEqual({ x: 381, y: 691, width: 87.5, height: 175 })
    for (const id of ids) entry.session.dispatch({ command: 'board.item.move', params: {
      moves: [{ id, x: -600, y: entry.session.doc.items[id]!.rect.y }],
    } })
    expect(app.boards.reserveResultPlaces(entry.id, 'card', 1)[0]).toEqual({ x: 381, y: 29, width: 87.5, height: 175 })
    expect(app.boards.reserveResultPlaces(entry.id, 'card', 1, [{ x: 381, y: 29, width: 280, height: 175 }])[0]!.y).toBe(228)
    entry.session.dispatch({ command: 'board.item.remove', params: { ids } })
    expect(app.boards.reserveResultPlaces(entry.id, 'card', 1)).toHaveLength(4)
    expect(app.boards.reserveResultPlaces(entry.id, 'card', 1)[0]).toEqual({ x: 381, y: 293, width: 280, height: 175 })
    app.dispose()
  })

  it('records checked run deliveries once and never restores removed results on reopening', async () => {
    const app = makeApp(new FakeCollabServer())
    const entry = app.boards.open(emptyBoard(), 'Results', 'http://collab')
    entry.session.dispatch({ command: 'board.item.add', params: { items: [{
      id: 'card', kind: 'workflow', name: 'Rain', source: { kind: 'library', recordId: 'saved' },
      values: {}, rect: { x: 17, y: 29, width: 340, height: 240 },
    }] } })
    const connection = app.backends.get().find((backend) => backend.baseUrl === entry.baseUrl)!.connection
    let missing = true
    vi.spyOn(connection, 'checkAssetAvailability').mockImplementation(async (digests) =>
      digests.map((digest, index) => ({ digest, status: missing && index === 1 ? 'missing' : 'available' })))
    const source = { project: activeProjectId(), baseUrl: entry.baseUrl,
      run: { job: 'native-run', card: 'card' }, assets: [
        { digest: `blake3:${'1'.repeat(64)}`, name: 'Rain', mediaType: 'video/mp4', origin: { job: 'native-run', node: 'save-video' } },
        { digest: `blake3:${'2'.repeat(64)}`, name: 'Sound', mediaType: 'audio/wav', origin: { job: 'native-run', node: 'save-sound' } },
      ] }
    const point = { x: 410, y: 29 }
    await expect(app.boards.placeMedia(entry.id, source, point)).rejects.toThrow('nothing was placed')
    expect(entry.session.doc.order).toEqual(['card'])
    expect(entry.session.doc.runs).toBeUndefined()
    missing = false
    const ids = await app.boards.placeMedia(entry.id, source, point)
    expect(ids.map((id) => entry.session.doc.items[id]!.kind)).toEqual(['video', 'sound'])
    expect(entry.session.doc.runs).toEqual({ 'native-run': { card: 'card', items: ids } })
    expect(entry.session.doc.items[ids[1]!]).toMatchObject({ asset: { origin: { job: 'native-run', node: 'save-sound' } } })
    expect(await app.boards.placeMedia(entry.id, source, point)).toEqual([])
    expect(await app.boards.placeMedia(entry.id, { ...source, assets: [], run: { job: 'empty-run', card: 'card' } }, point)).toEqual([])
    expect(entry.session.doc.runs?.['empty-run']).toEqual({ card: 'card', items: [] })
    expect(entry.session.undo()).toBe(true)
    expect(entry.session.doc.order).toEqual(['card'])
    expect(entry.session.redo()).toBe(true)
    expect(entry.session.doc.order).toEqual(['card', ...ids])
    entry.session.dispatch({ command: 'board.item.remove', params: { ids } })
    const snapshot = JSON.parse(JSON.stringify(entry.session.doc))
    app.boards.close(entry.id)
    const reopened = app.boards.open(snapshot, 'Reopened', entry.baseUrl)
    // A replay needs neither availability nor source bytes after delivery was recorded.
    missing = true
    expect(await app.boards.placeMedia(reopened.id, source, point)).toEqual([])
    expect(reopened.session.doc.order).toEqual(['card'])
    expect(reopened.session.doc.runs?.['native-run']?.items).toEqual(ids)
    await expect(app.boards.placeMedia(reopened.id, { ...source, baseUrl: 'http://other' }, point)).rejects.toThrow('project and backend')
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.mocked(connection.checkAssetAvailability).mockImplementation(async (digests) => {
      await gate
      return digests.map((digest) => ({ digest, status: 'available' }))
    })
    const late = app.boards.placeMedia(reopened.id, { ...source, run: { job: 'next-run', card: 'card' } }, point)
    reopened.session.dispatch({ command: 'board.item.remove', params: { ids: ['card'] } })
    release()
    await expect(late).rejects.toThrow('no item')
    expect(reopened.session.doc.order).toEqual([])
    expect(reopened.session.doc.runs?.['next-run']).toBeUndefined()
  })

  it('owns placed Assets, preserves their recorded origin and proportions, and refuses a mixed missing batch', async () => {
    const app = makeApp(new FakeCollabServer())
    const entry = app.boards.open(emptyBoard(), 'References', 'http://collab')
    const connection = app.backends.get().find((backend) => backend.baseUrl === 'http://collab')!.connection
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let missing = false
    vi.spyOn(connection, 'checkAssetAvailability').mockImplementation(async (digests) => {
      await gate
      return digests.map((digest, index) => ({ digest, status: missing && index === 1 ? 'missing' : 'available' }))
    })
    const assets = [{ digest: `blake3:${'1'.repeat(64)}`, name: 'Portrait', mediaType: 'image/png',
      width: 300, height: 600, origin: { kind: 'produced' } },
    { digest: `blake3:${'2'.repeat(64)}`, name: 'Sound', mediaType: 'audio/wav' }]
    const source = { project: activeProjectId(), baseUrl: entry.baseUrl, assets }
    await expect(app.boards.placeMedia(entry.id, { ...source, project: 'other-project' }, { x: 17, y: 29 })).rejects.toThrow('project and backend')
    await expect(app.boards.placeMedia(entry.id, { ...source, baseUrl: 'http://elsewhere' }, { x: 17, y: 29 })).rejects.toThrow('project and backend')
    const placing = app.boards.placeMedia(entry.id, source, { x: 17, y: 29 })
    assets[0]!.origin!.kind = 'changed by caller'
    release()
    const ids = await placing
    expect(entry.session.doc.items[ids[0]!]).toMatchObject({ asset: { origin: { kind: 'produced' } }, rect: { x: 17, y: 29, width: 280, height: 560 } })
    expect(entry.session.undo()).toBe(true)
    const before = entry.session.doc
    missing = true
    await expect(app.boards.placeMedia(entry.id, source, { x: 17, y: 29 })).rejects.toThrow('nothing was placed')
    expect(entry.session.doc).toBe(before)
    expect(entry.session.doc.order).toEqual([])
  })

  it.each(['failure', 'close', 'reopen', 'dispose', 'replace', 'cancel'] as const)('never places a partial or retired import on %s', async (action) => {
    const app = makeApp(new FakeCollabServer())
    const entry = app.boards.open(emptyBoard(), 'References', 'http://collab')
    const connection = app.backends.get().find((backend) => backend.baseUrl === 'http://collab')!.connection
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const waiting = new Promise<void>((resolve) => { started = resolve })
    let signal: AbortSignal | undefined
    vi.spyOn(connection, 'uploadMediaAsset').mockImplementation(async (file, options) => {
      if (file.name === 'second.png') {
        signal = options.signal
        started()
        await gate
        if (action === 'failure') throw new Error('upload refused')
      }
      return { digest: `blake3:${'1'.repeat(64)}`, name: file.name, size: file.size,
        mediaType: file.type, virtualPath: `mounts/imports/${file.name}` }
    })
    const abort = new AbortController()
    const importing = app.boards.importMedia(entry.id, ['first.png', 'second.png'].map((name) => ({ file: new File(['image'], name, { type: 'image/png' }) })), { x: 17, y: 29 }, { mount: 'imports' }, abort.signal)
    const rejected = expect(importing).rejects.toThrow()
    await waiting
    let replacement = entry
    if (action === 'close' || action === 'reopen') {
      app.boards.close(entry.id)
      expect(signal?.aborted).toBe(true)
      if (action === 'reopen') replacement = app.boards.open(entry.session.doc, 'Reopened', entry.baseUrl)
    } else if (action === 'dispose') {
      app.dispose()
      expect(signal?.aborted).toBe(true)
    } else if (action === 'replace') replacement = await app.boards.share(entry.id)
    else if (action === 'cancel') { abort.abort(); expect(signal?.aborted).toBe(true) }
    release()
    await rejected
    expect(entry.session.doc.order).toEqual([])
    expect(replacement.session.doc.order).toEqual([])
  })

  it('uses native Board imports before browser caps and follows the owning engine byte policy', async () => {
    const app = makeApp(new FakeCollabServer())
    const entry = app.boards.open(emptyBoard(), 'References', 'http://collab')
    const backend = app.backends.get().find((candidate) => candidate.baseUrl === entry.baseUrl)!
    const registry = backend.registry.get()!
    backend.registry.set({ ...registry, uploadLimits: { 'media/video': 7 } })
    const native = { digest: `blake3:${'a'.repeat(64)}`, name: 'accepted-native.mp4', size: 1024 ** 3 + 1,
      mediaType: 'video/mp4', virtualPath: 'mounts/plates/scene/accepted-native.mp4' }
    let useNative = true
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { href: 'http://collab/' }, dinksterDesktop: {
      fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: false }),
      importFile: async () => useNative ? { status: 'imported', asset: native }
        : { status: 'refused', reason: 'not-native-file' },
    } }))
    const file = new File(['12345678'], 'chosen.mp4', { type: 'video/mp4' })
    Object.defineProperty(file, 'size', { value: native.size })
    const placed = await app.boards.importMedia(entry.id, [{ file, width: 1920, height: 1080 }],
      { x: 17, y: 29 }, { mount: 'plates', folder: 'scene' })
    expect(entry.session.doc.items[placed[0]!]).toMatchObject({ kind: 'video',
      asset: { digest: native.digest, name: native.name }, rect: { x: 17, y: 29, width: 280, height: 157.5 } })
    const before = entry.session.doc
    useNative = false
    const bytes = new File(['12345678'], 'streamed.mp4', { type: 'video/mp4' })
    await expect(app.boards.importMedia(entry.id, [{ file: bytes }], { x: 17, y: 29 }, { mount: 'plates' }))
      .rejects.toThrow('This engine takes videos up to 7 B')
    expect(entry.session.doc).toBe(before)
    backend.registry.set({ ...registry, uploadLimits: null })
    vi.spyOn(backend.connection, 'uploadMediaAsset').mockResolvedValue({ ...native, size: bytes.size, name: 'accepted-stream.mp4' })
    const streamed = await app.boards.importMedia(entry.id, [{ file: bytes }], { x: 41, y: 53 }, { mount: 'plates' })
    expect(entry.session.doc.items[streamed[0]!]).toMatchObject({ kind: 'video', asset: { name: 'accepted-stream.mp4' },
      rect: { x: 41, y: 53 } })
  })

  it('shares and joins a Board, isolates project discovery, and leaves with the latest document', async () => {
    const server = new FakeCollabServer()
    const a = makeApp(server)
    const b = makeApp(server)
    const document = emptyBoard()
    const local = a.boards.open(document, 'References', 'http://collab')
    expect(local.session.dispatch({ command: 'board.item.add', params: { items: [{
      id: 'note-1', kind: 'note', text: 'Original', rect: { x: 10, y: 20, width: 120, height: 80 },
    }] } }).ok).toBe(true)
    const shared = await a.boards.share(document.lineage)
    const sessionId = shared.shared!.descriptor.sessionId
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(false)
    expect(a.boards.recovery().find((entry) => entry.document.lineage === document.lineage)?.document)
      .toEqual(shared.session.doc)
    expect(b.settings.get('features.board.enabled')).toBe(true)
    b.settings.set('features.board.enabled', false)
    expect(await b.listCollabSessions()).toEqual([])
    expect(await b.joinCollabSession(sessionId, 'board')).toBe('Boards are disabled')
    expect(b.boards.entries.get()).toEqual([])
    b.settings.set('features.board.enabled', true)
    expect((await b.listCollabSessions()).map((session) => session.sessionId)).toEqual([sessionId])
    expect(await b.joinCollabSession(sessionId, 'board')).toBeUndefined()
    const joined = b.boards.entries.get()[0]!
    expect(joined.title).toBe('References')
    expect(b.activeTabId.get()).toBe(`page:board:${document.lineage}`)
    expect(b.collabBackend()?.baseUrl).toBe('http://collab')
    expect(b.activeTab()).toBeUndefined()
    expect(await b.boards.join(sessionId)).toBe(joined)
    expect((await b.boards.discover()).map((session) => session.sessionId)).toEqual([sessionId])
    const titleTab = b.pages.tabs().find((tab) => tab.id === `page:board:${document.lineage}`)!
    const snapshot = joined.session.doc
    await a.boards.rename(document.lineage, 'Alice references')
    expect(joined.title).toBe('Alice references')
    expect(titleTab.title).toBe('Alice references')
    expect(b.pages.tabs()).toContain(titleTab)
    await b.boards.rename(document.lineage, 'Bob references')
    expect(shared.title).toBe('Bob references')
    expect(joined.session.doc).toBe(snapshot)
    expect((await a.boards.discover())[0]?.title).toBe('Bob references')
    const peer = [...server.sessions.get(sessionId)!.connections].find((connection) => connection.actorId === b.collabActorId)!
    peer.emit({ kind: 'session-permissions', canEdit: false })
    expect(b.boards.canRename(document.lineage)).toBe(false)
    await expect(b.boards.rename(document.lineage, 'Not allowed')).rejects.toThrow('cannot be renamed')
    expect(joined.title).toBe('Bob references')
    peer.emit({ kind: 'session-permissions', canEdit: true })
    const rename = server.transport.rename!
    server.transport.rename = async () => { throw new Error('Server refused') }
    await expect(b.boards.rename(document.lineage, 'Not saved')).rejects.toThrow('Server refused')
    expect(titleTab.title).toBe('Bob references')
    server.transport.rename = rename
    const otherProject = new BoardWorkspace({
      transport: server.transport, project: 'another-project', actorId: 'other',
      backend: () => 'http://collab', mediaConnection: () => undefined, uploadLimits: () => undefined, onConflict: () => undefined,
    })
    try {
      expect(await otherProject.discover()).toEqual([])
      await expect(otherProject.join(sessionId)).rejects.toThrow('does not belong')
      expect(shared.session.dispatch({ command: 'board.note.edit', params: { id: 'note-1', text: 'Shared text' } }).ok).toBe(true)
      await until(() => joined.session.doc.items['note-1']?.kind === 'note' && joined.session.doc.items['note-1'].text === 'Shared text')
      b.boards.leave(document.lineage)
      const left = b.boards.entries.get()[0]!
      expect(left.shared).toBeUndefined()
      expect(left.session.doc).toEqual(shared.session.doc)
      expect(left.session.canUndo).toBe(false)
      expect(joined.shared!.session.status.get()).toBe('closed')
      a.boards.close(document.lineage)
      expect((await a.boards.join(sessionId)).title).toBe('Bob references')
      await a.boards.end(document.lineage)
      expect(a.boards.entries.get()[0]!.shared).toBeUndefined()
      expect(server.sessions.size).toBe(0)
      a.dispose()
      expect(shared.shared!.session.status.get()).toBe('closed')
    } finally { otherProject.dispose() }
  })

  it.each(['document', 'name'] as const)('keeps edits and removes an unadopted publication when the Board %s changes during creation', async (change) => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    const document = emptyBoard()
    const entry = app.boards.open(document, 'References', 'http://collab')
    const create = server.transport.create
    let release!: () => void
    const admission = new Promise<void>((resolve) => { release = resolve })
    server.transport.create = async (baseUrl, args) => { await admission; return create(baseUrl, args) }
    const sharing = app.boards.share(entry.id)
    if (change === 'name') await app.boards.rename(entry.id, 'Keep this name')
    else entry.session.dispatch({ command: 'board.item.add', params: { items: [{
        id: 'note-1', kind: 'note', text: 'Keep me', rect: { x: 10, y: 20, width: 120, height: 80 },
      }] } })
    release()
    await expect(sharing).rejects.toThrow('Board changed')
    expect(app.boards.entries.get()).toEqual([entry])
    if (change === 'name') expect(entry.title).toBe('Keep this name')
    else expect(entry.session.doc.items['note-1']).toMatchObject({ text: 'Keep me' })
    expect(server.sessions.size).toBe(0)
  })

  it.each(['close', 'close-opened', 'dispose', 'dispose-binding', 'open-another-document'] as const)('cancels an in-flight Board join on %s', async (action) => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    const document = emptyBoard()
    const remote = server.createSession(app.boards.scope, document.lineage, document, 'board')
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const waiting = new Promise<void>((resolve) => { started = resolve })
    const connect = server.transport.connect
    let connection: FakeConn | undefined
    server.transport.connect = (config) => {
      connection = connect(config) as FakeConn
      const fetchSnapshot = connection.fetchSnapshot.bind(connection)
      connection.fetchSnapshot = async () => { started(); await gate; return fetchSnapshot() }
      return connection
    }
    if (action === 'dispose-binding') server.transport.bindActor = async () => { started(); await gate; return 'actor' }
    app.settings.set('features.board.enabled', true)
    const joining = action === 'open-another-document'
      ? app.joinCollabSession(remote.sessionId, 'board') : app.boards.join(remote.sessionId)
    const rejected = action === 'open-another-document' ? undefined : expect(joining).rejects.toThrow('Board changed')
    await waiting
    let disconnected = false
    try {
      if (action === 'close-opened') app.boards.open(document, 'Opened while joining', 'http://collab')
      if (action === 'open-another-document') app.beginDocumentOpen()
      else if (action.startsWith('dispose')) app.dispose()
      else app.boards.close(document.lineage)
      expect(app.boards.entries.get()).toEqual([])
      disconnected = connection === undefined || connection.closed
    } finally { release() }
    if (action === 'open-another-document') expect(await joining).toBe('The board session could not be joined.')
    else { await rejected; expect(disconnected).toBe(true) }
    if (action === 'dispose-binding') expect(connection).toBeUndefined()
    expect(app.boards.entries.get()).toEqual([])
    expect(remote.connections.size).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

// AppStates model separate browser tabs, not Node's process-wide session storage.
const editableApps: AppState[] = []
beforeEach(() => {
  vi.stubGlobal('sessionStorage', undefined)
  vi.stubGlobal('localStorage', fakeStorage())
})
afterEach(() => {
  for (const app of editableApps.splice(0)) app.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const makeApp = (server: FakeCollabServer, withBackend = true): AppState => {
  const app = prepareWorkflowApp(new AppState({ collabTransport: server.transport }))
  editableApps.push(app)
  if (withBackend) {
    const backend = app.backends.get().find((candidate) => candidate.baseUrl === 'http://collab') ??
      app.addBackend('http://collab', 'collab', false, 'dinkster')!
    app.setTabTarget(activeTab(app).id, backend.id)
  }
  installSeedFlattenRegistry(app)
  return app
}

const activeTab = (app: AppState): Tab => {
  const tab = app.activeTab()
  if (!tab) throw new Error('no active tab')
  return tab
}

const sharedSession = (app: AppState, tabId: string): SharedDocumentSession => {
  const entry = app.collabFor(tabId)
  if (!entry) throw new Error(`tab ${tabId} is not shared`)
  return entry.session
}

const nodeCount = (tab: Tab): number => Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes).length

const addNode = (app: AppState, tab: Tab, type = 'X') => {
  const backend = app.backendForTab(tab)
  if (backend.registry.get() === undefined) backend.registry.set({ connection: backend.id,
    schemas: new Map(), diagnostics: [], hash: 'collab-test', resolve: () => undefined })
  return app.dispatchTo(tab, { command: 'node.add', params: { graphId: tab.store.doc.root, type, position: { x: 0, y: 0 } } })
}

const planSeedFlatten = (app: AppState, tab: Tab) => flattenInvocation(
  tab.store.doc,
  'g0',
  [],
  'n0',
  { id: 'n0', kind: 'node', x: 80, y: 120, width: 180, height: 100 },
  [{ id: 'n0', kind: 'node', x: 100, y: 100, width: 180, height: 100 }],
  app.backends.get()[0]!.registry.get()!.resolve,
)

const INT = { kind: 'concrete', types: ['INT'] }
const nodesPayload: DinksterNodesPayload = {
  schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
  nodes: {
    'std.math.add_ints': {
      nodeType: 'std.math.add_ints', schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, version: 1,
      displayName: 'Add Ints', category: 'math', description: '', idempotent: true,
      body: [
        { kind: 'input', id: 'a', required: true, type: INT },
        { kind: 'input', id: 'b', required: true, default: 1, type: INT },
        { kind: 'output', id: 'sum', type: INT },
      ],
    },
  },
}

const seedFlattenSchemas: readonly NodeSchema[] = [
  { type: 'X', displayName: 'X', category: 'test', source: 'v3', isOutputNode: false, body: [] },
  {
    type: 'EmptyImage', displayName: 'Empty Image', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'width', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'input', id: 'height', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'input', id: 'batch_size', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'input', id: 'color', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'output', id: 'out0', type: { kind: 'concrete', name: 'IMAGE' }, isList: false },
    ],
  },
  {
    type: 'PreviewImage', displayName: 'Preview Image', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'images', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }],
  },
  {
    type: 'AssetHolder', displayName: 'Asset holder', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'held', type: { kind: 'asset', element: { kind: 'concrete', name: 'DATA' } }, optional: false }],
  },
]

const installSeedFlattenRegistry = (app: AppState): void => {
  const schemas = new Map(seedFlattenSchemas.map((schema) => [schema.type, schema]))
  for (const backend of app.backends.get()) backend.registry.set({
    connection: backend.id,
    hash: 't19-seed-flatten',
    schemas,
    diagnostics: [],
    resolve: (type) => schemas.get(type),
  })
}

// ---------------------------------------------------------------------------

describe('stableActorId', () => {
  it('recovers a squatted identity with exactly one fresh binding attempt', async () => {
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'actor-principal-mismatch' }), { status: 409 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
    const id = await bindBrowserActor('http://fixture', 'session', 'squatted', fetchFn)
    expect(id).not.toBe('squatted')
    expect(isValidActorId(id)).toBe(true)
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchFn.mock.calls[1]![1]!.body as string)).toEqual({ actorId: id })
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ error: 'actor-principal-mismatch' }), { status: 409 }))
    await expect(bindBrowserActor('http://fixture', 'session', 'squatted', refused)).rejects.toMatchObject({ status: 409 })
    expect(refused).toHaveBeenCalledTimes(2)
  })

  const memStorage = (initial?: string) => {
    const map = new Map<string, string>()
    if (initial !== undefined) map.set(COLLAB_ACTOR_ID_KEY, initial)
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      map,
    }
  }

  it('mints a pin-valid id and persists it', () => {
    const storage = memStorage()
    const id = stableActorId(storage)
    expect(isValidActorId(id)).toBe(true)
    expect(storage.map.get(COLLAB_ACTOR_ID_KEY)).toBe(id)
    expect(stableActorId(storage)).toBe(id) // stable across loads
  })

  it('survives unusable storage with a session-only id', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(isValidActorId(stableActorId(throwing))).toBe(true)
    expect(isValidActorId(stableActorId(undefined))).toBe(true)
  })
})

describe('background edit authority', () => {
  it.each([false, true])('settles an accepted batch that removes a node without reporting failure, shared=%s', async (shared) => {
    const app = makeApp(new FakeCollabServer())
    expect((await addNode(app, activeTab(app), 'PreviewImage')).ok).toBe(true)
    if (shared) expect(await app.shareActiveTab()).toBeUndefined()
    const tab = activeTab(app)
    const before = structuredClone(tab.store.doc)
    const graphId = before.root
    const nodeId = Object.keys(before.graphs[graphId]!.nodes)[0]!
    expect((await app.dispatchEditInBackground(tab, { command: 'batch', params: { invocations: [
      { command: 'node.setTitle', params: { graphId, nodeId, title: 'Moved' } },
      { command: 'graph.deleteItems', params: { graphId, nodeIds: [nodeId], rerouteIds: [] } },
    ] } })).ok).toBe(true)
    await app.settleWorkflow(tab)
    expect(tab.store.doc.graphs[graphId]!.nodes[nodeId]).toBeUndefined()
    expect(app.editFailure.get()).toBeUndefined()
    const after = structuredClone(tab.store.doc)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(before)
    expect(tab.store.redo()).toBe(true)
    expect(tab.store.doc).toEqual(after)
  })

  it('publishes a checked edit once and refuses candidates after schemas or navigation change', async () => {
    const app = makeApp(new FakeCollabServer())
    const tab = activeTab(app)
    expect((await addNode(app, tab, 'PreviewImage')).ok).toBe(true)
    const graphId = tab.store.doc.root
    const nodeId = Object.keys(tab.store.doc.graphs[graphId]!.nodes)[0]!
    const invocation = { command: 'node.move', params: { graphId, positions: { [nodeId]: { x: 43, y: -27 } } } }
    const before = tab.store.doc
    const candidate = await app.prepareEditInBackground(tab, invocation)
    expect(candidate.ok).toBe(true)
    if (!candidate.ok) return
    expect(tab.store.doc).toBe(before)
    expect(candidate.commit().ok).toBe(true)
    expect(tab.store.doc.view.graphs[graphId]!.nodes[nodeId]!.position).toEqual({ x: 43, y: -27 })
    expect(candidate.commit().ok).toBe(false)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(before)

    const oldSchema = await app.prepareEditInBackground(tab, invocation)
    expect(oldSchema.ok).toBe(true)
    const backend = app.backendForTab(tab)
    backend.registry.set({ ...backend.registry.get()! })
    if (oldSchema.ok) expect(oldSchema.commit().ok).toBe(false)
    expect(tab.store.doc).toEqual(before)

    const pending = app.prepareEditInBackground(tab, invocation)
    tab.instancePath.set([...tab.instancePath.get()])
    expect((await pending).ok).toBe(false)
    expect(tab.store.doc).toEqual(before)

    const queued = [app.dispatchEditInBackground(tab, invocation), app.dispatchEditInBackground(tab, invocation)]
    tab.instancePath.set([...tab.instancePath.get()])
    expect((await Promise.all(queued)).map((outcome) => outcome.ok)).toEqual([true, true])
    expect(tab.store.doc.view.graphs[graphId]!.nodes[nodeId]!.position).toEqual({ x: 43, y: -27 })
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(before)

    const refused = await app.dispatchEditInBackground(tab, { command: 'unknown', params: {} })
    expect(refused.ok).toBe(false)
    expect(tab.store.doc).toEqual(before)
    expect(app.editFailure.get()).toEqual({ tabId: tab.id,
      message: 'Could not apply that change. Nothing changed. Try again.' })
    expect(app.problems.get().filter((problem) => problem.code.startsWith('command.'))).toEqual([])
    app.reportProblems(tab.id, [{ severity: 'error', origin: 'command', code: 'command.candidate.stale', message: 'Prepared command is stale or already consumed' }])
    expect((await app.dispatchEditInBackground(tab, invocation)).ok).toBe(true)
    expect(app.editFailure.get()).toBeUndefined()
    expect(app.problems.get().filter((problem) => problem.code.startsWith('command.'))).toEqual([])
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(before)

    const oldCompanion = await app.prepareEditInBackground(tab, invocation)
    expect(oldCompanion.ok).toBe(true)
    const companion = () => undefined
    app.editCompanions.add(companion)
    if (oldCompanion.ok) expect(oldCompanion.commit().ok).toBe(false)
    app.editCompanions.delete(companion)
    expect(tab.store.doc).toEqual(before)

    const oldPolicy = await app.prepareEditInBackground(tab, invocation)
    expect(oldPolicy.ok).toBe(true)
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    if (oldPolicy.ok) expect(oldPolicy.commit().ok).toBe(false)
    const oldFacts = await app.prepareEditInBackground(tab, invocation)
    expect(oldFacts.ok).toBe(true)
    backend.fileFacts.reset()
    if (oldFacts.ok) expect(oldFacts.commit().ok).toBe(false)
    const changingFacts = app.prepareEditInBackground(tab, invocation)
    backend.fileFacts.reset()
    expect((await changingFacts).ok).toBe(false)
    expect(tab.store.doc).toEqual(before)

    const prepare = app.prepareEditInBackground.bind(app)
    let resets = 0
    const spy = vi.spyOn(app, 'prepareEditInBackground').mockImplementation(async (owner, command, origin, view) => {
      const pending = prepare(owner, command, origin, view)
      if (resets === 0) {
        resets += 1
        backend.fileFacts.reset()
      } else if (resets === 1) {
        resets += 1
        expect((await app.dispatchTo(owner, { command: 'node.setTitle', params: { graphId, nodeId, title: 'Concurrent' } })).ok).toBe(true)
      }
      return pending
    })
    const failures = vi.fn()
    expect((await app.dispatchEditInBackground(tab, invocation, failures)).ok).toBe(true)
    expect(resets).toBe(2)
    expect(spy).toHaveBeenCalledTimes(3)
    expect(failures).not.toHaveBeenCalled()
    expect(tab.store.doc.view.graphs[graphId]!.nodes[nodeId]!.position).toEqual({ x: 43, y: -27 })
    expect(tab.store.doc.graphs[graphId]!.nodes[nodeId]!.title).toBe('Concurrent')
    spy.mockRestore()
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(before)

    backend.keptRegistry.set(backend.registry.get())
    backend.registry.set(undefined)
    const controller = { command: 'node.setController', params: { graphId, nodeId, inputId: 'missing', mode: 'increment' } }
    expect(tab.store.prepareDispatch!(controller).ok).toBe(false)
    expect((await app.prepareEditInBackground(tab, controller)).ok).toBe(false)
    expect(tab.store.doc).toEqual(before)
  })
})

describe('the notice of the editor\'s own fixes in a shared workflow', () => {
  it('reports a confirmed automatic numeric correction before peer limits arrive and keeps peer Undo', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    const limits = (max: number) => ({ ...nodesPayload, nodes: { Numbers: {
      nodeType: 'Numbers', schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION, version: 1,
      displayName: 'Numbers', category: 'test', body: [
      { kind: 'input', id: 'amount', label: 'Amount', type: INT, default: 0,
        widget: { type: 'NUMBER', min: 0, max, step: 4 } },
    ] } } })
    for (const app of [appA, appB]) for (const backend of app.backends.get())
      backend.registry.set(buildDinksterRegistry(backend.id, limits(20)))
    expect(await appA.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'numeric-provenance', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
        n1: { id: 'n1', type: 'Numbers', values: { amount: 16 } },
      } } }, view: { graphs: { g0: { nodes: {} } } },
    }, 'Shared numbers')).toEqual([])
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    for (const backend of appA.backends.get()) backend.registry.set(buildDinksterRegistry(backend.id, limits(13)))
    expect(appA.backendForTab(tabA).registry.get()?.resolve('Numbers')).toBeDefined()
    await until(() => tabB.store.doc.graphs.g0!.nodes.n1!.values.amount === 12, 'confirmed correction before peer limits')
    await sharedSession(appA, tabA.id).settle()
    expect(appA.adjustmentNotices.get().get(tabA.id)?.adjustments).toHaveLength(1)
    expect(appB.adjustmentNotices.get().get(tabB.id)?.adjustments).toHaveLength(1)
    expect(appB.adjustmentNotices.get().get(tabB.id)?.adjustments[0]?.details).toEqual([
      'Amount: 16 to 12',
    ])
    expect(appB.undoAdjustments(tabB.id)).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    await until(() => tabA.store.doc.graphs.g0!.nodes.n1!.values.amount === 16, 'peer Undo')
    for (const backend of appB.backends.get()) backend.registry.set(buildDinksterRegistry(backend.id, limits(13)))
    await sharedSession(appB, tabB.id).settle()
    expect(appB.scanTabNumberFixes(tabB)).toEqual([])
    expect(tabB.store.doc.graphs.g0!.nodes.n1!.values.amount).toBe(16)
    appA.clearAdjustmentNotice(tabA.id)
    appB.clearAdjustmentNotice(tabB.id)
    expect(tabA.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 12 } }).ok).toBe(true)
    await sharedSession(appA, tabA.id).settle()
    await until(() => tabB.store.doc.graphs.g0!.nodes.n1!.values.amount === 12, 'ordinary equal-value edit')
    expect(appB.adjustmentNotices.get().has(tabB.id)).toBe(false)
  })

  it.each([false, true])('refuses numeric notice Undo after a peer changes a correction joined to a personal edit (background %s)', async (background) => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    for (const app of [appA, appB]) for (const backend of app.backends.get()) {
      backend.registry.set(buildDinksterRegistry(backend.id, { ...nodesPayload, nodes: { Numbers: { body: [
        { kind: 'input', id: 'cap', type: INT, default: 20, widget: { type: 'NUMBER', min: 0 } },
        { kind: 'input', id: 'amount', type: INT, default: 0,
          widget: { type: 'NUMBER', min: 0, max: { formula: 'cap' }, step: 4 } },
      ] } } }))
    }
    expect(await appA.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'numeric-notice-collab', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
        n1: { id: 'n1', type: 'Numbers', values: { amount: 16, cap: 20 } },
      } } }, view: { graphs: { g0: { nodes: {} } } },
    }, 'Shared numbers')).toEqual([])
    const tabA = activeTab(appA)
    const edit = (inputId: string, value: number) => ({ command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'n1', inputId, value } })
    if (background) {
      expect(await appA.shareActiveTab()).toBeUndefined()
      await sharedSession(appA, tabA.id).settle()
      const sharedTab = activeTab(appA)
      const connection = [...server.sessions.get(appA.collabFor(tabA.id)!.descriptor.sessionId)!.connections][0]!
      const post = connection.postOp.bind(connection)
      let release!: () => void
      let began!: () => void
      const blocked = new Promise<void>((resolve) => { release = resolve })
      const started = new Promise<void>((resolve) => { began = resolve })
      const hold = vi.spyOn(connection, 'postOp').mockImplementationOnce(async (op) => {
        began()
        await blocked
        return post(op)
      })
      const first = appA.dispatchEditInBackground(sharedTab, edit('cap', 24))
      const second = appA.dispatchEditInBackground(sharedTab, edit('cap', 20))
      let secondAccepted = false
      void second.then(() => { secondAccepted = true })
      await started
      expect((await first).ok).toBe(true)
      expect(sharedTab.store.doc.graphs.g0!.nodes.n1!.values).toEqual({ amount: 16, cap: 24 })
      expect(secondAccepted).toBe(false)
      release()
      expect((await second).ok).toBe(true)
      await sharedSession(appA, tabA.id).settle()
      expect(sharedTab.store.doc.graphs.g0!.nodes.n1!.values).toEqual({ amount: 16, cap: 20 })
      expect(sharedTab.store.undo()).toBe(true)
      expect(sharedTab.store.doc.graphs.g0!.nodes.n1!.values).toEqual({ amount: 16, cap: 24 })
      expect(sharedTab.store.undo()).toBe(true)
      await sharedSession(appA, tabA.id).settle()
      expect(sharedTab.store.doc.graphs.g0!.nodes.n1!.values).toEqual({ amount: 16, cap: 20 })
      hold.mockRestore()
      const outcome = await appA.dispatchEditInBackground(sharedTab, edit('cap', 13))
      expect(outcome.ok, outcome.ok ? undefined : JSON.stringify(outcome.diagnostics)).toBe(true)
      await appA.settleWorkflow(sharedTab)
      await sharedSession(appA, tabA.id).settle()
      expect(sharedTab.store.doc.graphs.g0!.nodes.n1!.values).toEqual({ amount: 12, cap: 13 })
    } else expect((await appA.dispatchEditTo(tabA, edit('cap', 13))).ok).toBe(true)
    expect(appA.undoAdjustments(tabA.id)).toBe(true)
    if (background) await sharedSession(appA, tabA.id).settle()
    else expect(await appA.shareActiveTab()).toBeUndefined()
    expect(appA.scanTabNumberFixes(activeTab(appA)).map((fix) => fix.valueKey)).toEqual([])
    expect(appA.redoAdjustments(tabA.id)).toBe(true)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    await sharedSession(appA, tabA.id).settle()
    const tabB = activeTab(appB)
    await until(() => tabB.store.doc.graphs.g0!.nodes.n1!.values.amount === 12, 'numeric correction')
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('ready')
    expect(tabB.store.dispatch(edit('amount', 8)).ok).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    await until(() => activeTab(appA).store.doc.graphs.g0!.nodes.n1!.values.amount === 8, 'peer numeric edit')
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('refused')
    expect(appA.undoAdjustments(tabA.id)).toBe(false)
    expect(activeTab(appA).store.doc.graphs.g0!.nodes.n1!.values).toEqual({ amount: 8, cap: 13 })
  })

  it('refuses Undo for the whole notice once another person changed an adjusted value, and keeps their value', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    for (const app of [appA, appB]) for (const backend of app.backends.get()) {
      backend.registry.set(buildDinksterRegistry(asConnectionId(backend.id), {
        schemaVersion: 1, epoch: 1, dinkster: { version: 'notice-collab', schemaWire: 2 }, packs: {},
        nodes: { Current: {
          body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 7 }],
          replacements: [{ from: 'Previous', cases: [{ to: 'Current', inputs: { amount: { kind: 'copy', input: 'oldAmount' } } }] }],
        } },
      }))
    }
    expect(await appA.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'notice-collab', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
        n1: { id: 'n1', type: 'Previous', values: { oldAmount: 11 } },
        n2: { id: 'n2', type: 'Previous', values: { oldAmount: 29 } },
      } } },
      view: { graphs: { g0: { nodes: {} } } },
    }, 'Shared upgrade')).toEqual([])
    const tabA = activeTab(appA)
    await until(() => appA.adjustmentNoticeState(tabA.id) === 'ready', 'notice on open')
    expect(await appA.shareActiveTab()).toBeUndefined()
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('ready')
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    await until(() => tabB.store.doc.graphs.g0?.nodes.n2?.type === 'Current', 'peer catch-up')
    expect(tabB.store.dispatch({ command: 'node.setValues', params: { graphId: 'g0', nodeId: 'n2', values: { amount: 30 } } }).ok).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    const sharedA = () => appA.tabs.get().find((tab) => tab.id === tabA.id)!
    await until(() => sharedA().store.doc.graphs.g0!.nodes.n2!.values.amount === 30, 'foreign edit')
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('refused')
    expect(appA.undoAdjustments(tabA.id)).toBe(false)
    expect(sharedA().store.doc.graphs.g0!.nodes.n2!.values).toEqual({ amount: 30 })
    expect(sharedA().store.doc.graphs.g0!.nodes.n1!.type).toBe('Current')
  })

  it.each([
    { oldSchemaServed: false, side: 'input' }, { oldSchemaServed: true, side: 'input' },
    { oldSchemaServed: false, side: 'output' }, { oldSchemaServed: true, side: 'output' },
  ])('refuses notice Undo while a peer wire needs a replacement $side, old schema served=$oldSchemaServed', async ({ oldSchemaServed, side }) => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    const common = [
      { kind: 'input', id: 'sharedIn', type: { kind: 'concrete', types: ['INT'] }, default: 0 },
      { kind: 'output', id: 'sharedOut', type: { kind: 'concrete', types: ['INT'] } },
    ]
    for (const app of [appA, appB]) for (const backend of app.backends.get()) {
      backend.registry.set(buildDinksterRegistry(asConnectionId(backend.id), {
        schemaVersion: 1, epoch: 1, dinkster: { version: 'notice-collab', schemaWire: 2 }, packs: {},
        nodes: {
          ...(oldSchemaServed ? { Previous: { body: [...common,
            { kind: 'input', id: 'oldAmount', type: { kind: 'concrete', types: ['INT'] }, default: 7 },
          ] } } : {}),
          Current: {
            body: [...common,
              { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 7 },
              { kind: 'output', id: 'out', type: { kind: 'concrete', types: ['INT'] } },
            ],
            replacements: [{ from: 'Previous', cases: [{ to: 'Current', inputs: {
              amount: { kind: 'copy', input: 'oldAmount' }, sharedIn: { kind: 'copy', input: 'sharedIn' },
            }, outputs: { sharedOut: 'sharedOut' } }] }],
          },
        },
      } as DinksterNodesPayload))
    }
    expect(await appA.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'notice-peer-wire', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 3,
        links: { original: { id: 'original', from: { node: 'n2', port: 'sharedOut' }, to: { node: 'n1', port: 'sharedIn' } } },
        nets: {}, reroutes: {}, nodes: {
          n1: { id: 'n1', type: 'Previous', values: { oldAmount: 11 } },
          n2: { id: 'n2', type: 'Previous', values: { oldAmount: 29 } },
        },
      } }, view: { graphs: { g0: { nodes: {} } } },
    }, 'Shared upgrade')).toEqual([])
    const tabA = activeTab(appA)
    await until(() => appA.adjustmentNoticeState(tabA.id) === 'ready', 'notice on open')
    expect(await appA.shareActiveTab()).toBeUndefined()
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    const sharedA = () => appA.tabs.get().find((tab) => tab.id === tabA.id)!
    expect(tabB.store.dispatch({ command: 'link.connect', params: { graphId: 'g0',
      from: { node: 'n1', port: side === 'output' ? 'out' : 'sharedOut' },
      to: { node: 'n2', port: side === 'input' ? 'amount' : 'sharedIn' } } }).ok).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    await until(() => Object.keys(sharedA().store.doc.graphs.g0!.links).length === 2, 'foreign wire')
    const before = JSON.stringify(sharedA().store.doc)
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('refused')
    expect(appA.undoAdjustments(tabA.id)).toBe(false)
    expect(JSON.stringify(sharedA().store.doc)).toBe(before)
    const linkId = Object.keys(tabB.store.doc.graphs.g0!.links).find((id) => id !== 'original')!
    expect(tabB.store.dispatch({ command: 'link.disconnect', params: { graphId: 'g0', linkId } }).ok).toBe(true)
    if (oldSchemaServed) expect(tabB.store.dispatch({ command: 'link.connect', params: { graphId: 'g0',
      from: { node: 'n1', port: 'sharedOut' }, to: { node: 'n2', port: 'sharedIn' } } }).ok).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    await until(() => sharedA().store.doc.graphs.g0!.links[linkId] === undefined, 'peer removed replacement wire')
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('ready')
    expect(appA.undoAdjustments(tabA.id)).toBe(true)
    expect(sharedA().store.doc.graphs.g0!.nodes.n1!.type).toBe('Previous')
    expect(sharedA().store.doc.graphs.g0!.links.original).toEqual({ id: 'original',
      from: { node: 'n2', port: 'sharedOut' }, to: { node: 'n1', port: 'sharedIn' } })
    expect(Object.values(sharedA().store.doc.graphs.g0!.links).filter((link) => link.id !== 'original')).toEqual(oldSchemaServed ? [
      expect.objectContaining({ from: { node: 'n1', port: 'sharedOut' }, to: { node: 'n2', port: 'sharedIn' } }),
    ] : [])
  })

  it('protects peer occurrence-local wiring when undoing a replacement', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    const int = { kind: 'concrete', types: ['INT'] }
    for (const app of [appA, appB]) for (const backend of app.backends.get()) {
      backend.registry.set(buildDinksterRegistry(asConnectionId(backend.id), {
        schemaVersion: 1, epoch: 1, dinkster: { version: 'notice-collab', schemaWire: 2 }, packs: {},
        nodes: {
          Source: { body: [{ kind: 'output', id: 'out', type: int }] },
          Previous: { body: [{ kind: 'input', id: 'oldAmount', type: int, default: 7 }, { kind: 'input', id: 'sharedIn', type: int }] },
          Current: { body: [{ kind: 'input', id: 'amount', type: int, default: 7 }, { kind: 'input', id: 'sharedIn', type: int }],
            replacements: [{ from: 'Previous', cases: [{ to: 'Current', inputs: {
              amount: { kind: 'copy', input: 'oldAmount' }, sharedIn: { kind: 'copy', input: 'sharedIn' },
            } }] }] },
        },
      } as DinksterNodesPayload))
    }
    expect(await appA.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'notice-occurrence-wire', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
          use: { id: 'use', type: '#body', values: {} },
        } },
        body: { id: 'body', name: 'body', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
          src: { id: 'src', type: 'Source', values: {} },
          dst: { id: 'dst', type: 'Previous', values: { oldAmount: 29 } },
        }, boundary: { body: [
          { kind: 'output', id: 'feed', binds: { kind: 'port', node: 'src', port: 'out' } },
        ] } },
      }, view: { graphs: {} },
    }, 'Shared occurrence upgrade')).toEqual([])
    const tabA = activeTab(appA)
    await until(() => appA.adjustmentNoticeState(tabA.id) === 'ready', 'notice on open')
    expect(await appA.shareActiveTab()).toBeUndefined()
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    const owner = { instancePath: [], node: asNodeId('use') }
    const from = { kind: 'boundary' as const, occurrence: owner, address: { port: asPortId('feed') },
      route: [{ graph: asGraphDefId('body'), boundaryId: 'feed', binding: { kind: 'port' as const, node: asNodeId('src'), port: asPortId('out') } }] }
    const plan = planOccurrenceLinkMutation(tabB.store.doc, appB.registryForTab(tabB)!.resolve, {
      kind: 'connect', owner, bodyGraph: 'body', from,
      to: { kind: 'body', endpoint: { node: asNodeId('dst'), port: asPortId('amount') } },
    })
    expect(plan.ok, JSON.stringify(plan)).toBe(true)
    if (!plan.ok) throw new Error('occurrence wire was not planned')
    const connected = tabB.store.dispatch(plan.invocation)
    expect(connected.ok, JSON.stringify(connected.diagnostics)).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    const sharedA = () => appA.tabs.get().find((tab) => tab.id === tabA.id)!
    await until(() => JSON.stringify(sharedA().store.doc) === JSON.stringify(tabB.store.doc), 'foreign occurrence wire')
    const before = JSON.stringify(sharedA().store.doc)
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('refused')
    expect(appA.undoAdjustments(tabA.id)).toBe(false)
    expect(JSON.stringify(sharedA().store.doc)).toBe(before)
    const linkId = Object.keys(tabB.store.doc.occurrenceTopologies!.use!.links)[0]!
    const disconnect = planOccurrenceLinkMutation(tabB.store.doc, appB.registryForTab(tabB)!.resolve, {
      kind: 'disconnect', owner, bodyGraph: 'body', link: { kind: 'occurrence', owner, linkId: asLinkId(linkId) },
    })
    expect(disconnect.ok, JSON.stringify(disconnect)).toBe(true)
    if (!disconnect.ok) throw new Error('occurrence disconnect was not planned')
    expect(tabB.store.dispatch(disconnect.invocation).ok).toBe(true)
    const compatible = planOccurrenceLinkMutation(tabB.store.doc, appB.registryForTab(tabB)!.resolve, {
      kind: 'connect', owner, bodyGraph: 'body', from,
      to: { kind: 'body', endpoint: { node: asNodeId('dst'), port: asPortId('sharedIn') } },
    })
    expect(compatible.ok, JSON.stringify(compatible)).toBe(true)
    if (!compatible.ok) throw new Error('compatible occurrence wire was not planned')
    expect(tabB.store.dispatch(compatible.invocation).ok).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    await until(() => JSON.stringify(sharedA().store.doc) === JSON.stringify(tabB.store.doc), 'compatible peer wire')
    const topology = structuredClone(sharedA().store.doc.occurrenceTopologies)
    expect(appA.adjustmentNoticeState(tabA.id)).toBe('ready')
    expect(appA.undoAdjustments(tabA.id)).toBe(true)
    expect(sharedA().store.doc.graphs.body!.nodes.dst).toEqual({ id: 'dst', type: 'Previous', values: { oldAmount: 29 } })
    expect(sharedA().store.doc.occurrenceTopologies).toEqual(topology)
  })
})

describe('share', () => {

  it.each(['option', 'group', 'choice', 'slot'] as const)('shares removed %s data without stripping leftovers', async (part) => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    const asset = { digest: `blake3:${'c'.repeat(64)}`, name: 'old.bin', size: 7,
      mediaType: 'application/octet-stream', virtualPath: '' }
    const candidate: NodeSchema = { type: 'Updated', displayName: 'Updated', category: 'test', source: 'v3',
      isOutputNode: true, body: [part === 'slot'
        ? { kind: 'typeChoice', id: 'mode', type: { kind: 'concrete', name: 'STRING' }, rows: [], required: true,
          variants: [{ key: 'current', type: { kind: 'concrete', name: 'STRING' }, rows: [] }] }
        : { kind: 'choice', id: 'mode', options: [{ key: 'current', rows: [] }], shared: [], required: true }] }
    for (const target of app.backends.get()) target.registry.set({ connection: target.id, schemas: new Map([['Updated', candidate]]),
      diagnostics: [], hash: 'updated-pack', resolve: (type) => type === 'Updated' ? candidate : undefined })
    const before = activeTab(app).store.doc
    const graph = before.graphs[before.root]!
    const dynamic = part === 'group' ? { removed: { members: ['m0'], seq: 1 } }
      : part === 'choice' ? { removed: { selected: 'old' } } : { mode: { selected: 'old' } }
    const incoming: WorkflowDocument = { ...before, graphs: { [before.root]: { ...graph, nodes: {
      n0: { id: asNodeId('n0'), type: 'Updated', dynamic,
        values: { 'removed.file': asset, 'removed.opaque': { ext: { future: 'unreadable' } } } },
    } } } }
    expect(await app.openDocument(incoming, 'Updated pack')).toEqual([])
    const tab = activeTab(app)
    await vi.waitFor(() => expect(app.adjustmentNotices.get().has(tab.id) ||
      app.problems.get().some((entry) => entry.code === 'upgrade.removedDynamicParts')).toBe(true))
    const snapshot = structuredClone(tab.store.doc)
    expect(await app.shareActiveTab()).toBeUndefined()
    expect(app.collabFor(tab.id)).toBeDefined()
    const published = [...server.sessions.values()][0]!.snapshot as WorkflowDocument
    expect(published.graphs).toEqual(snapshot.graphs)
    expect(published.graphs[before.root]!.nodes.n0!.values).toEqual(incoming.graphs[before.root]!.nodes.n0!.values)
    if (part === 'slot') {
      expect(published.graphs[before.root]!.nodes.n0!.dynamic?.mode?.selected).toBe('current')
      expect(app.compileTab(activeTab(app))?.ok).toBe(true)
    }
  })

  it('T19 installs current-document schema authority for both AppState local and adopted shared tabs', async () => {
    const server = new FakeCollabServer()
    const run = async (shared: boolean): Promise<void> => {
      const app = makeApp(server)
      installSeedFlattenRegistry(app)
      expect((await app.openDocument(structuredClone(seedSubgraph), shared ? 'Shared flatten' : 'Local flatten'))).toEqual([])
      if (shared) expect(await app.shareActiveTab()).toBeUndefined()
      const tab = activeTab(app)
      const invocation = planSeedFlatten(app, tab)
      expect(invocation).toBeDefined()

      const outcome = tab.store.dispatch(invocation!)

      expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
      expect(Object.values(tab.store.doc.graphs.g0!.nodes).some((node) => node.type === 'EmptyImage')).toBe(true)
      expect(Object.values(tab.store.doc.graphs.g0!.nodes).some((node) => node.type === '#g1')).toBe(false)
      if (shared) await sharedSession(app, tab.id).settle()
    }

    await run(false)
    await run(true)
  })

  it('commits a shared palette link-drop batch against the predicted node id', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect((await app.openDocument(structuredClone(seedBasic), 'Link-drop source'))).toEqual([])
    expect(await app.shareActiveTab()).toBeUndefined()
    const tab = activeTab(app)
    const graphId = tab.store.doc.root
    const predicted = tab.store.predictedNodeId(graphId)
    expect(predicted).toBe(`n0-${app.collabActorId}`)

    const outcome = tab.store.dispatch({
      command: 'batch',
      params: {
        invocations: [
          {
            command: 'node.add',
            params: { graphId, type: 'PreviewImage', position: { x: 10, y: 20 }, values: {} },
          },
          {
            command: 'link.connect',
            params: {
              graphId,
              from: { node: 'n0', port: 'out0' },
              to: { node: predicted, port: 'images' },
            },
          },
        ],
      } as Json,
    })
    expect(outcome.ok).toBe(true)
    expect(tab.store.doc.graphs[graphId]!.nodes[predicted!]).toBeDefined()
  })

  it('publishes the active tab and swaps it onto a shared session in place', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    const before = activeTab(app)
    const doc = before.store.doc

    expect(await app.shareActiveTab()).toBeUndefined()

    const tab = activeTab(app)
    expect(tab.id).toBe(before.id) // same lineage, replaced in place
    expect(tab.store).not.toBe(before.store)
    expect(tab.store.doc).toEqual(doc) // snapshot round-trip is lossless
    expect(app.collabFor(tab.id)).toBeDefined()
    expect(server.createCalls).toEqual([
      { baseUrl: 'http://collab', scope: COLLAB_SCOPE, documentId: doc.lineage },
    ])
  })

  it('keeps local undo history when sharing the same document', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    const joiner = makeApp(server)
    const local = activeTab(app)
    const baseline = nodeCount(local)
    expect((await addNode(app, local)).diagnostics).toEqual([])
    expect(local.store.canUndo).toBe(true)

    expect(await app.shareActiveTab()).toBeUndefined()

    const shared = activeTab(app)
    expect(shared.store.canUndo).toBe(true)
    const descriptor = app.collabFor(shared.id)!.descriptor
    expect(await joiner.joinCollabSession(descriptor.sessionId)).toBeUndefined()
    const joined = activeTab(joiner)
    expect(joined.store.canUndo).toBe(false)

    expect(shared.store.undo()).toBe(true)
    await sharedSession(app, shared.id).settle()
    await until(() => nodeCount(joined) === baseline, 'shared undo reaching joiner')
    expect(nodeCount(shared)).toBe(baseline)
  })

  it('refuses to share an already-shared tab', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.shareActiveTab()).toBeUndefined()
    expect(await app.shareActiveTab()).toMatch(/already in a shared session/)
    expect(server.createCalls).toHaveLength(1)
  })

})

describe('join and convergence', () => {


  it('two apps discover the same session and converge in both directions', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    expect(appA.collabActorId).not.toBe(appB.collabActorId)

    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)

    const listed = await appB.listCollabSessions()
    expect(listed).toHaveLength(1)
    expect(await appB.joinCollabSession(listed[0]!.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    expect(tabB.store.doc.lineage).toBe(tabA.store.doc.lineage)
    await until(() => nodeCount(tabB) === nodeCount(tabA), 'join catch-up')

    // A -> B
    const baseline = nodeCount(tabA)
    expect((await addNode(appA, tabA)).diagnostics).toEqual([])
    await sharedSession(appA, tabA.id).settle()
    await until(() => nodeCount(tabB) === baseline + 1, 'A edit reaching B')

    // B -> A
    expect((await addNode(appB, tabB)).diagnostics).toEqual([])
    await sharedSession(appB, tabB.id).settle()
    await until(() => nodeCount(tabA) === baseline + 2, 'B edit reaching A')
    expect(tabA.store.doc).toEqual(tabB.store.doc)
  })

  it('joining a session this app is already in focuses the existing tab', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.shareActiveTab()).toBeUndefined()
    const shared = activeTab(app)
    const sessionId = app.collabFor(shared.id)!.descriptor.sessionId
    await app.createWorkflow() // focus elsewhere
    expect(app.activeTab()!.id).not.toBe(shared.id)
    expect(await app.joinCollabSession(sessionId)).toBeUndefined()
    expect(app.activeTab()!.id).toBe(shared.id)
    expect(app.collabTabs.get().size).toBe(1) // no second membership
  })

  it('joining a gone session reports it instead of throwing', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.joinCollabSession('sess-nope')).toMatch(/no longer exists/)
  })
})

describe('leave, end, and disposal', () => {
  it('reports a passive authorization denial as a Problem without requiring an edit', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.shareActiveTab()).toBeUndefined()
    const tab = activeTab(app)
    const session = sharedSession(app, tab.id)
    await until(() => session.status.get() === 'live')
    const serverSession = [...server.sessions.values()][0]!
    const connection = [...serverSession.connections][0]!
    const diagnostic = {
      version: 1 as const, type: 'collab.denial' as const, code: 'capability-required',
      status: 403, message: 'HTTP 403: capability-required', operation: 'session',
      sessionId: connection.sessionId, actorId: connection.actorId,
    }
    Object.assign(connection, { denial: diagnostic })
    connection.emit({ kind: 'denial', diagnostic })
    expect(session.status.get()).toBe('error')
    expect(app.problems.get()).toContainEqual(expect.objectContaining({ code: 'collab.session', message: JSON.stringify(diagnostic) }))
    await expect(session.settle()).rejects.toMatchObject({ diagnostic })
    expect(serverSession.log).toHaveLength(0)
    app.leaveCollabSession(tab.id)
    expect(connection.closed).toBe(true)
  })

  it('leave keeps the current document as a local tab in place', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    expect((await addNode(appA, tabA)).diagnostics).toEqual([])
    await sharedSession(appA, tabA.id).settle()
    const expected = nodeCount(tabA)
    await until(() => nodeCount(tabB) === expected, 'edit reaching B before leave')

    const serverSession = [...server.sessions.values()][0]!
    const connsBefore = serverSession.connections.size
    appB.leaveCollabSession(tabB.id)

    expect(appB.collabFor(tabB.id)).toBeUndefined()
    expect(serverSession.connections.size).toBe(connsBefore - 1) // transport closed
    const local = appB.tabs.get().find((t) => t.id === tabB.id)!
    expect(nodeCount(local)).toBe(expected) // document survives the downgrade
    expect((await addNode(appB, local)).diagnostics).toEqual([]) // and stays editable locally
    // The server session (and A's membership) lives on.
    expect(server.sessions.size).toBe(1)
    expect(appA.collabFor(tabA.id)).toBeDefined()
  })

  it('end deletes the server session for everyone', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    const sessionId = appA.collabFor(tabA.id)!.descriptor.sessionId
    expect(await appB.joinCollabSession(sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    const sessionB = sharedSession(appB, tabB.id)

    expect(await appA.endCollabSession(tabA.id)).toBeUndefined()

    expect(server.endedSessions).toEqual([sessionId])
    expect(server.sessions.size).toBe(0)
    expect(appA.collabFor(tabA.id)).toBeUndefined() // A fell back local
    await until(() => sessionB.status.get() === 'closed', "B's session_closed")
  })

  it('closing a shared tab closes its transport connection', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.shareActiveTab()).toBeUndefined()
    const tab = activeTab(app)
    const serverSession = [...server.sessions.values()][0]!
    expect(serverSession.connections.size).toBe(1)
    app.closeTab(tab.id)
    expect(serverSession.connections.size).toBe(0)
    expect(app.collabFor(tab.id)).toBeUndefined()
    expect(server.sessions.size).toBe(1) // the server session outlives the tab
  })

  it('replacing a shared tab via openDocument disposes its session', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.shareActiveTab()).toBeUndefined()
    const tab = activeTab(app)
    const serverSession = [...server.sessions.values()][0]!
    expect(serverSession.connections.size).toBe(1)
    // Re-open the same document (same lineage) as a plain local tab.
    const diags = (await app.openDocument(JSON.parse(JSON.stringify(tab.store.doc)), tab.title))
    expect(diags).toEqual([])
    expect(serverSession.connections.size).toBe(0)
    expect(app.collabFor(tab.id)).toBeUndefined()
  })

  it('leaving establishes a fresh history baseline (documented decision)', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.shareActiveTab()).toBeUndefined()
    const tab = activeTab(app)
    expect((await addNode(app, tab)).diagnostics).toEqual([])
    await sharedSession(app, tab.id).settle()

    app.leaveCollabSession(tab.id)
    const local = app.tabs.get().find((t) => t.id === tab.id)!
    // Shared history interleaves other actors' ops; pre-leave undo does not
    // survive the downgrade (docs/collaboration.md).
    expect(local.store.canUndo).toBe(false)
    // But history works forward from the new baseline.
    const before = nodeCount(local)
    expect((await addNode(app, local)).diagnostics).toEqual([])
    expect(local.store.canUndo).toBe(true)
    expect(local.store.undo()).toBe(true)
    expect(nodeCount(local)).toBe(before)
  })
})

describe('presence lifecycle', () => {
  it('presence relays to the other membership and never echoes back', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)

    const chA = appA.collabFor(tabA.id)!.presence
    const chB = appB.collabFor(tabB.id)!.presence
    chA.setLocal({ graph: 'root', cursor: { x: 5, y: 6 }, selection: ['n1'] })
    await until(() => chB.remotes.get().size === 1, "A's presence reaching B")
    const seen = chB.remotes.get().get(appA.collabActorId)!
    expect(seen).toMatchObject({ graph: 'root', cursor: { x: 5, y: 6 }, selection: ['n1'] })
    // The fake relays to OTHERS only (backend semantics): A sees nobody.
    expect(chA.remotes.get().size).toBe(0)
  })

  it('leaving broadcasts departure so peers drop the actor immediately', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)

    const chA = appA.collabFor(tabA.id)!.presence
    appB.collabFor(tabB.id)!.presence.setLocal({ graph: 'root', cursor: undefined, selection: [] })
    await until(() => chA.remotes.get().size === 1, "B's presence reaching A")

    // Leave disposes B's channel BEFORE the connection closes, so the gone
    // frame rides the live socket instead of B lingering until A's TTL.
    appB.leaveCollabSession(tabB.id)
    await until(() => chA.remotes.get().size === 0, "B's departure reaching A")
    // And B's own channel is inert after the downgrade to a local tab.
    expect(appB.collabFor(tabB.id)).toBeUndefined()
  })

  it('a session ended REMOTELY falls back local as in leave (docs/collaboration.md pin)', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)

    // A ends for everyone: B's membership must downgrade WITHOUT an explicit
    // leave - the tab survives as an ordinary local tab over the same
    // document.
    expect(await appA.endCollabSession(tabA.id)).toBeUndefined()
    await until(() => appB.collabFor(tabB.id) === undefined, "B's membership downgrade")
    const local = appB.tabs.get().find((t) => t.id === tabB.id)
    expect(local).toBeDefined()
    expect(local!.store.doc.lineage).toBe(tabB.store.doc.lineage)
    // The ender downgraded too, through the explicit path, exactly once.
    expect(appA.collabFor(tabA.id)).toBeUndefined()
    expect(appA.tabs.get().filter((t) => t.id === tabA.id)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------

/** A manually-opened gate for holding a transport call in flight. */
const gate = (): { promise: Promise<void>; open: () => void } => {
  let open!: () => void
  const promise = new Promise<void>((r) => (open = r))
  return { promise, open }
}

describe('lifecycle races', () => {
  it('shares through unchanged authority promotion but refuses edits, replacements and closure without losing history', async () => {
    for (const change of ['none', 'pristine', 'authority-different', 'before-promotion', 'after-promotion', 'undo', 'replace', 'close'] as const) {
      const server = new FakeCollabServer()
      const snapshotRequested = gate()
      const snapshotRelease = gate()
      const connections: FakeConn[] = []
      const connect = server.transport.connect
      server.transport.connect = (args) => {
        const connection = connect(args) as FakeConn
        connections.push(connection)
        const fetchSnapshot = connection.fetchSnapshot.bind(connection)
        connection.fetchSnapshot = async () => {
          snapshotRequested.open()
          await snapshotRelease.promise
          return fetchSnapshot()
        }
        return connection
      }
      let app = makeApp(server)
      expect(await app.openDocument(structuredClone(seedBasic), 'Promotion share')).toEqual([])
      if (change === 'authority-different') {
        app.flushPersistTabs()
        app.dispose()
        app = makeApp(server)
      }
      const original = activeTab(app)
      const baseline = nodeCount(original)
      if (change !== 'pristine' && change !== 'authority-different') {
        expect((await addNode(app, original)).ok).toBe(true)
        expect((await addNode(app, original)).ok).toBe(true)
        expect(original.store.undo()).toBe(true)
      }
      const snapshot = original.store.doc
      const pending = app.shareActiveTab()
      await snapshotRequested.promise

      const edit = async () => {
        const tab = activeTab(app)
        expect((await app.dispatchTo(tab, {
          command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'n0', title: 'Keep this edit' },
        })).ok).toBe(true)
      }
      if (change === 'before-promotion') await edit()
      const factory = (authority: { connect(port: WorkerPortLike): void }) => () => {
        const listeners = [new Set<(event: MessageEvent<unknown>) => void>(), new Set<(event: MessageEvent<unknown>) => void>()]
        const ports = listeners.map((own, side): WorkerPortLike => ({
          postMessage: (message) => {
            const data = structuredClone(message)
            queueMicrotask(() => { for (const listener of listeners[1 - side]!) listener({ data } as MessageEvent<unknown>) })
          },
          addEventListener: (_type, listener) => { own.add(listener) },
        }))
        authority.connect(ports[1]!)
        return ports[0]!
      }
      const documents = factory(new SharedWorkerDocumentAuthority())
      const graph = snapshot.graphs.g0!
      const different: WorkflowDocument = { ...snapshot, graphs: { ...snapshot.graphs, g0: {
        ...graph, nodes: { ...graph.nodes, n0: { ...graph.nodes.n0!, title: 'Established in another window' } },
      } } }
      const peer = change === 'authority-different'
        ? await connectSharedWorkerSession(original.id, snapshot, coreCommandRegistry(), { actorId: 'other' }, documents)
        : undefined
      if (peer) {
        expect(peer.dispatch({ command: 'node.setTitle', params: {
          graphId: 'g0', nodeId: 'n0', title: 'Established in another window',
        } }).ok).toBe(true)
        await peer.settle()
      }
      await app.enableWorkspaceAuthority(documents, factory(new SharedWorkerTabAuthority()))
      const promoted = app.tabs.get().find((tab) => tab.id === original.id)!
      expect(promoted.store).not.toBe(original.store)
      expect((promoted.store as SharedDocumentSession).status.get()).toBe('live')
      if (change === 'authority-different') {
        expect(promoted.store.doc).toEqual(different)
        expect(promoted.store.revision).toBe(1)
      } else if (change !== 'before-promotion') {
        expect(promoted.store.doc).toEqual(snapshot)
        expect(promoted.store.revision).toBe(original.store.revision)
      }
      if (change === 'after-promotion' || change === 'undo') {
        await edit()
        if (change === 'undo') {
          expect(promoted.store.undo()).toBe(true)
          await (promoted.store as SharedDocumentSession).settle()
          expect(promoted.store.doc).toEqual(snapshot)
        }
      }
      if (change === 'replace') expect(await app.openDocument(structuredClone(snapshot), 'Replacement')).toEqual([])
      if (change === 'close') app.closeTab(original.id)
      const kept = app.tabs.get().find((tab) => tab.id === original.id)
      const keptDocument = kept?.store.doc
      const keptHistory = kept?.store.historySnapshot()
      snapshotRelease.open()
      const result = await pending

      if (change === 'none' || change === 'pristine') {
        expect(result, change).toBeUndefined()
        const shared = sharedSession(app, original.id)
        expect(shared.doc).toEqual(snapshot)
        expect(shared.canUndo).toBe(change === 'none')
        expect(shared.canRedo).toBe(change === 'none')
        if (change === 'none') {
          expect(shared.redo()).toBe(true)
          await shared.settle()
          expect(nodeCount(activeTab(app))).toBe(baseline + 2)
          expect(shared.undo()).toBe(true)
          await shared.settle()
          expect(shared.doc).toEqual(snapshot)
          expect(shared.undo()).toBe(true)
          await shared.settle()
          expect(nodeCount(activeTab(app))).toBe(baseline)
        }
        expect(server.sessions.size).toBe(1)
        expect(connections.filter((connection) => !connection.closed)).toHaveLength(1)
        expect(server.endedSessions).toEqual([])
      } else {
        expect(result, change).toBe('The workflow could not be shared.')
        expect(app.collabFor(original.id), change).toBeUndefined()
        const current = app.tabs.get().find((tab) => tab.id === original.id)
        expect(current?.store.doc, change).toEqual(keptDocument)
        expect(current?.store.historySnapshot(), change).toEqual(keptHistory)
        expect(server.sessions.size, change).toBe(0)
        expect(server.endedSessions, change).toHaveLength(1)
        expect(connections.every((connection) => connection.closed), change).toBe(true)
      }
      peer?.close()
      app.dispose()
    }
  })

  it('rechecks the wire-15 mode gate when a collab rebase changes content at the same revision', async () => {
    const server = new FakeCollabServer()
    let holdPosts = false
    const heldPost = new Promise<PostOpOutcome>(() => undefined)
    const appA = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        connect: (config) => {
          const conn = server.transport.connect(config)
          return {
            sessionId: conn.sessionId,
            postOp: (op: CollabClientOp) => holdPosts ? heldPost : conn.postOp(op),
            fetchSnapshot: () => conn.fetchSnapshot(),
            fetchOps: (after: number) => conn.fetchOps(after),
            putSnapshot: (revision: number, document: WorkflowDocument) => conn.putSnapshot(revision, document),
            sendPresence: (payload: Json) => conn.sendPresence(payload),
            close: () => conn.close(),
            onEvent: (listener: (event: CollabConnectionEvent) => void) => conn.onEvent(listener),
          }
        },
      },
    }))
    const backendA = appA.addBackend('http://collab', 'collab', false, 'dinkster')
    if (!backendA || backendA.protocol !== 'dinkster') throw new Error('native backend setup failed')
    for (const backend of appA.backends.get()) {
      backend.registry.set(buildDinksterRegistry(asConnectionId(backend.id), nodesPayload))
    }
    const appB = makeApp(server)
    expect((await appA.openDocument({
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: 'collab-queue-identity',
      root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          n0: { id: 'n0', type: 'std.math.add_ints', values: { a: 3, b: 4 } },
          n1: { id: 'n1', type: 'std.math.add_ints', values: { b: 10 } },
        },
        links: { l2: { id: 'l2', from: { node: 'n0', port: 'sum' }, to: { node: 'n1', port: 'a' } } },
        nets: {}, reroutes: {}, nextOrdinal: 3,
      } },
      view: { graphs: { g0: { nodes: {} } } },
    }, 'collab queue identity'))).toEqual([])
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    appA.setTabTarget(tabA.id, backendA.id)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    await until(() => nodeCount(tabB) === nodeCount(tabA), 'peer catch-up')

    // Establish one clean pending intention and hold its POST. The foreign
    // batch below confirms the same value plus bypass, so rebase dissolves
    // the pending value write: confirmed +1 and pending -1 preserve the
    // exposed numeric revision while publishing a different document object.
    holdPosts = true
    expect(tabA.store.dispatch({
      command: 'node.setValues',
      params: { graphId: 'g0', nodeId: 'n0', values: { a: 65 } },
    }).ok).toBe(true)
    const stableRevision = tabA.store.revision
    const clean = appA.compileTab(tabA)
    expect(clean?.ok, JSON.stringify(clean && !clean.ok ? clean.diagnostics : undefined)).toBe(true)
    if (!clean?.ok) return
    const gateDiagnostic = diag(
      'error',
      'compile',
      'compile.wire15.modesUnsupported',
      'wire-15 mode gate',
      { anchor: { occurrence: { instancePath: [], node: asNodeId('n0') } } },
    )
    vi.spyOn(appA, 'compileTab').mockImplementation(() =>
      tabA.store.doc.graphs.g0!.nodes.n0!.mode === 'bypassed'
        ? { ok: false, diagnostics: [gateDiagnostic] }
        : clean)
    let resolveUpload!: (digest: string) => void
    const upload = new Promise<string>((resolve) => { resolveUpload = resolve })
    const uploadSpy = vi.spyOn(backendA.connection, 'uploadAsset').mockReturnValue(upload)
    const retryWithAssets = vi.fn()
    const submitSpy = vi.spyOn(backendA.connection, 'submit').mockResolvedValue({
      ok: false,
      diagnostics: [],
      assetsMissing: { error: 'assets-missing', assets: [] },
      retryWithAssets,
    })
    const queueing = appA.queue(tabA)
    await until(() => uploadSpy.mock.calls.length === 1, 'source upload')

    expect(tabB.store.dispatch({
      command: 'batch',
      params: { invocations: [
        { command: 'node.setValues', params: { graphId: 'g0', nodeId: 'n0', values: { a: 65 } } },
        { command: 'node.setMode', params: { graphId: 'g0', nodeIds: ['n0'], mode: 'bypassed' } },
      ] },
    }).ok).toBe(true)
    await sharedSession(appB, tabB.id).settle()
    await until(() => tabA.store.doc.graphs.g0!.nodes.n0!.mode === 'bypassed', 'foreign mode rebase')
    expect(tabA.store.revision).toBe(stableRevision)

    resolveUpload('blake3:' + 'a'.repeat(64))
    await queueing
    expect(submitSpy).not.toHaveBeenCalled()
    expect(retryWithAssets).not.toHaveBeenCalled()
    expect(appA.problems.get().map((diagnostic) => diagnostic.code)).toEqual([
      'compile.wire15.modesUnsupported',
    ])
  })

  it('a share overtaken by a local edit aborts and ends the orphan session', async () => {
    const server = new FakeCollabServer()
    const createGate = gate()
    const app = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        create: async (baseUrl, args) => {
          await createGate.promise
          return server.transport.create(baseUrl, args)
        },
      },
    }))
    app.addBackend('http://collab', 'collab', false, 'dinkster')
    const tab = activeTab(app)
    const localStore = tab.store

    const pending = app.shareActiveTab()
    expect((await addNode(app, tab)).diagnostics).toEqual([]) // edit while create is in flight
    createGate.open()

    expect(await pending).toBe('The workflow could not be shared.')
    expect(activeTab(app).store).toBe(localStore) // the local tab is untouched
    expect(app.collabFor(tab.id)).toBeUndefined()
    await until(() => server.endedSessions.length === 1, 'orphan session cleanup')
    expect(server.sessions.size).toBe(0)
  })

  it('a share overtaken by closing the tab aborts without resurrecting it', async () => {
    const server = new FakeCollabServer()
    const createGate = gate()
    const app = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        create: async (baseUrl, args) => {
          await createGate.promise
          return server.transport.create(baseUrl, args)
        },
      },
    }))
    app.addBackend('http://collab', 'collab', false, 'dinkster')
    const tab = activeTab(app)

    const pending = app.shareActiveTab()
    app.closeTab(tab.id)
    createGate.open()

    expect(await pending).toBe('The workflow could not be shared.')
    expect(app.tabs.get().some((t) => t.id === tab.id)).toBe(false) // not resurrected
    expect(app.collabFor(tab.id)).toBeUndefined()
    await until(() => server.endedSessions.length === 1, 'orphan session cleanup')
    expect(server.sessions.size).toBe(0)
  })

  it('a duplicate concurrent share is refused (one server session)', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    const first = app.shareActiveTab()
    const second = app.shareActiveTab()
    expect(await second).toMatch(/already being shared/)
    expect(await first).toBeUndefined()
    expect(server.createCalls).toHaveLength(1)
    expect(server.sessions.size).toBe(1)
  })

  it('a duplicate concurrent join is refused (one membership, one connection)', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    const appB = makeApp(server)
    expect(await appA.shareActiveTab()).toBeUndefined()
    const sessionId = appA.collabFor(activeTab(appA).id)!.descriptor.sessionId

    const first = appB.joinCollabSession(sessionId)
    const second = appB.joinCollabSession(sessionId)
    expect(await second).toMatch(/already in progress/)
    expect(await first).toBeUndefined()
    expect(appB.collabTabs.get().size).toBe(1)
    expect([...server.sessions.values()][0]!.connections.size).toBe(2) // A + B, once each
  })

  it('a stale end completion does not tear down a newer membership', async () => {
    const server = new FakeCollabServer()
    const endGate = gate()
    const app = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        end: async (baseUrl, sessionId) => {
          await endGate.promise
          return server.transport.end(baseUrl, sessionId)
        },
      },
    }))
    app.addBackend('http://collab', 'collab', false, 'dinkster')
    expect(await app.shareActiveTab()).toBeUndefined()
    const tabId = activeTab(app).id
    const doc = activeTab(app).store.doc
    // A second server session over the same document lineage.
    const other = await server.transport.create('http://collab', {
      scope: COLLAB_SCOPE,
      documentId: doc.lineage,
      snapshot: JSON.parse(JSON.stringify(doc)),
    })

    const pendingEnd = app.endCollabSession(tabId) // DELETE held in flight
    app.leaveCollabSession(tabId)
    expect(await app.joinCollabSession(other.sessionId)).toBeUndefined()
    endGate.open()
    expect(await pendingEnd).toBeUndefined()

    // The rejoined membership survives the stale completion.
    const entry = app.collabFor(tabId)
    expect(entry).toBeDefined()
    expect(entry!.descriptor.sessionId).toBe(other.sessionId)
    expect(entry!.session.status.get()).toBe('live')
  })

  it.each([false, true])('simultaneous edits collide on the server and still converge, known foreign schema=%s', async (knownForeign) => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    // B's WS delivery can be held so its next op is genuinely built on a
    // stale base (the fake's synchronous fan-out otherwise lets the client
    // rebase preemptively, and the server-side 409 path is never exercised).
    const hold = { held: false, buffer: [] as (() => void)[] }
    const appB = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        connect: (config) => {
          const conn = server.transport.connect(config)
          return {
            sessionId: conn.sessionId,
            postOp: (op: CollabClientOp) => conn.postOp(op),
            fetchSnapshot: () => conn.fetchSnapshot(),
            fetchOps: (after: number) => conn.fetchOps(after),
            putSnapshot: (revision: number, document: WorkflowDocument) => conn.putSnapshot(revision, document),
            sendPresence: (payload: Json) => conn.sendPresence(payload),
            close: () => conn.close(),
            onEvent: (listener: (e: CollabConnectionEvent) => void) =>
              conn.onEvent((e) => {
                if (hold.held) hold.buffer.push(() => listener(e))
                else listener(e)
              }),
          }
        },
      },
    }))
    appB.addBackend('http://collab', 'collab', false, 'dinkster')
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    await until(() => nodeCount(tabB) === nodeCount(tabA), 'join catch-up')
    const baseline = nodeCount(tabA)
    if (knownForeign) {
      const schema: NodeSchema = { type: 'X', displayName: 'X', category: 'test', source: 'v3', isOutputNode: false, body: [] }
      for (const [app, tab] of [[appA, tabA], [appB, tabB]] as const) {
        const backend = app.backendForTab(tab)
        backend.registry.set({ connection: backend.id, schemas: new Map([['X', schema]]),
          diagnostics: [], hash: 'known-foreign', resolve: (type) => type === 'X' ? schema : undefined })
      }
    }

    // A commits first; B edits without having seen it, so B's op reaches
    // the server on a stale base and must be refused and rebased
    // (server-ordered optimistic concurrency; the server never transforms).
    hold.held = true
    expect((await addNode(appA, tabA)).diagnostics).toEqual([])
    await sharedSession(appA, tabA.id).settle()
    expect((await addNode(appB, tabB, knownForeign ? 'Y' : 'X')).diagnostics).toEqual([])
    await until(() => server.staleBases >= 1, "B's stale-base refusal")
    hold.held = false
    for (const deliver of hold.buffer.splice(0)) deliver()

    await sharedSession(appB, tabB.id).settle()
    await until(
      () => nodeCount(tabA) === baseline + 2 && nodeCount(tabB) === baseline + 2,
      'both edits on both sides',
    )
    expect(tabA.store.doc).toEqual(tabB.store.doc)
  })

  it('shares the complete App View layout and rebases concurrent layout edits', async () => {
    const server = new FakeCollabServer()
    const appA = makeApp(server)
    expect((await appA.openDocument(structuredClone(seedBasic), 'App View source'))).toEqual([])
    const hold = { held: false, buffer: [] as (() => void)[] }
    const appB = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        connect: (config) => {
          const conn = server.transport.connect(config)
          return {
            sessionId: conn.sessionId,
            postOp: (op: CollabClientOp) => conn.postOp(op),
            fetchSnapshot: () => conn.fetchSnapshot(),
            fetchOps: (after: number) => conn.fetchOps(after),
            putSnapshot: (revision: number, document: WorkflowDocument) => conn.putSnapshot(revision, document),
            sendPresence: (payload: Json) => conn.sendPresence(payload),
            close: () => conn.close(),
            onEvent: (listener: (e: CollabConnectionEvent) => void) => conn.onEvent((e) => {
              if (hold.held) hold.buffer.push(() => listener(e))
              else listener(e)
            }),
          }
        },
      },
    }))
    appB.addBackend('http://collab', 'collab', false, 'dinkster')
    const local = activeTab(appA)
    const graphId = local.store.doc.root
    expect(local.store.dispatch({
      command: 'params.expose',
      params: { graphId, nodeId: 'n0', inputId: 'color', label: 'Color' },
    }).ok).toBe(true)
    expect(local.store.dispatch({
      command: 'previews.expose',
      params: { graphId, nodeId: 'n0', label: 'Result' },
    }).ok).toBe(true)
    const add = (item: Json) => local.store.dispatch({ command: 'app.layout.add', params: { item } })
    expect(add({
      id: 'instructions', kind: 'text', role: 'heading', text: 'Portrait instructions',
      x: 0, y: 0, w: 12, h: 2,
    }).ok).toBe(true)
    expect(add({
      id: 'color', kind: 'control', ref: { graphId, nodeId: 'n0', inputId: 'color' },
    }).ok).toBe(true)
    expect(add({
      id: 'controls', kind: 'group', title: 'Controls', children: [],
      x: 0, y: 2, w: 5, h: 3,
    }).ok).toBe(true)
    expect(local.store.dispatch({
      command: 'app.layout.move', params: { id: 'color', parentId: 'controls', index: 0 },
    }).ok).toBe(true)
    expect(add({
      id: 'preview', kind: 'preview', ref: { graphId, nodeId: 'n0' },
      x: 5, y: 2, w: 7, h: 4,
    }).ok).toBe(true)
    expect(local.store.dispatch({
      command: 'app.layout.moveMobile', params: { id: 'preview', index: 0 },
    }).ok).toBe(true)

    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    await until(
      () => JSON.stringify(tabB.store.doc.ext) === JSON.stringify(tabA.store.doc.ext),
      'joined App View data',
    )
    expect(tabB.store.doc.ext?.['dinkster.exposed']).toEqual(tabA.store.doc.ext?.['dinkster.exposed'])
    expect(tabB.store.doc.ext?.['dinkster.exposedPreviews']).toEqual(tabA.store.doc.ext?.['dinkster.exposedPreviews'])
    expect(tabB.store.doc.ext?.['dinkster.appLayout']).toEqual(tabA.store.doc.ext?.['dinkster.appLayout'])

    hold.held = true
    expect(tabA.store.dispatch({
      command: 'app.layout.setText', params: { id: 'instructions', text: 'Shared portrait instructions' },
    }).ok).toBe(true)
    await sharedSession(appA, tabA.id).settle()
    expect(tabB.store.dispatch({
      command: 'app.layout.setGroupTitle', params: { id: 'controls', title: 'Collaborative controls' },
    }).ok).toBe(true)
    await until(() => server.staleBases >= 1, "B's App View stale-base refusal")
    hold.held = false
    for (const deliver of hold.buffer.splice(0)) deliver()

    await sharedSession(appB, tabB.id).settle()
    await until(() => JSON.stringify(tabA.store.doc) === JSON.stringify(tabB.store.doc), 'App View convergence')
    const items = (tabA.store.doc.ext?.['dinkster.appLayout'] as {
      desktop: { items: Array<{ id: string; text?: string; title?: string }> }
    }).desktop.items
    expect(items.find((item) => item.id === 'instructions')?.text).toBe('Shared portrait instructions')
    expect(items.find((item) => item.id === 'controls')?.title).toBe('Collaborative controls')
    expect(tabA.store.doc).toEqual(tabB.store.doc)
  })

  it('drops a stale fixed-id create batch atomically and repairs the losing drill-in navigation', async () => {
    vi.stubGlobal('localStorage', fakeStorage())
    const server = new FakeCollabServer()
    const createPostGate = gate()
    const appA = makeApp(server)
    editableApps.push(prepareWorkflowApp(appA))
    const hold = { held: false, buffer: [] as (() => void)[] }
    const appB = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        connect: (config) => {
          const conn = server.transport.connect(config)
          return {
            sessionId: conn.sessionId,
            postOp: async (op: CollabClientOp) => {
              if (hold.held) await createPostGate.promise
              return conn.postOp(op)
            },
            fetchSnapshot: () => conn.fetchSnapshot(),
            fetchOps: (after: number) => conn.fetchOps(after),
            putSnapshot: (revision: number, document: WorkflowDocument) => conn.putSnapshot(revision, document),
            sendPresence: (payload: Json) => conn.sendPresence(payload),
            close: () => conn.close(),
            onEvent: (listener: (e: CollabConnectionEvent) => void) => conn.onEvent((e) => {
              if (hold.held) hold.buffer.push(() => listener(e))
              else listener(e)
            }),
          }
        },
      },
    }))
    appB.addBackend('http://collab', 'collab', false, 'dinkster')
    editableApps.push(prepareWorkflowApp(appB))
    expect(await appA.shareActiveTab()).toBeUndefined()
    const tabA = activeTab(appA)
    expect(await appB.joinCollabSession(appA.collabFor(tabA.id)!.descriptor.sessionId)).toBeUndefined()
    const tabB = activeTab(appB)
    await until(() => tabB.store.revision === tabA.store.revision, 'join catch-up')
    const root = tabA.store.doc.root
    const winnerNodeId = tabA.store.predictedNodeId(root)!
    const loserNodeId = tabB.store.predictedNodeId(root)!
    expect(winnerNodeId).not.toBe(loserNodeId)

    hold.held = true
    expect((await appA.createEmptySubgraph(tabA, root, { x: 10, y: 20 })).ok).toBe(true)
    const fixedGraphId = tabA.graphStack.get().at(-1)!
    await sharedSession(appA, tabA.id).settle()
    expect((await appB.createEmptySubgraph(tabB, root, { x: 30, y: 40 })).ok).toBe(true)
    expect(tabB.graphStack.get()).toEqual([root, fixedGraphId])
    createPostGate.open()
    await until(() => server.staleBases >= 1, "B's stale create refusal")
    hold.held = false
    for (const deliver of hold.buffer.splice(0)) deliver()
    await sharedSession(appB, tabB.id).settle()
    await until(() => tabA.store.doc === tabB.store.doc || JSON.stringify(tabA.store.doc) === JSON.stringify(tabB.store.doc), 'create convergence')

    expect(tabB.store.doc.graphs[root]!.nodes[winnerNodeId]?.type).toBe(`#${fixedGraphId}`)
    expect(tabB.store.doc.graphs[root]!.nodes[loserNodeId]).toBeUndefined()
    expect(tabB.store.doc.graphs[fixedGraphId]).toEqual(tabA.store.doc.graphs[fixedGraphId])
    expect(tabB.graphStack.get()).toEqual([root])
    expect(tabB.instancePath.get()).toEqual([])
    expect(appB.problems.get()).toContainEqual(expect.objectContaining({
      code: 'collab.conflict.rebase',
      message: 'batch: a concurrent edit makes this change inapplicable',
      data: expect.objectContaining({ diagnostics: expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('already exists') }),
      ]) }),
    }))
  })
})

// ---------------------------------------------------------------------------
// Reload rejoin (docs/collaboration.md "Reload rejoin"): memberships persist
// to localStorage and a fresh AppState re-adopts the live ones at startup.
// ---------------------------------------------------------------------------

const COLLAB_SESSIONS_KEY = 'dinkster.collabSessions'

/** Minimal in-memory localStorage (tab-persistence.test.ts pattern). */
function fakeStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size
    },
  } as Storage
}

describe('reload rejoin', () => {
  const g = globalThis as { localStorage?: Storage }

  beforeEach(() => {
    g.localStorage = fakeStorage()
    g.localStorage.setItem('dinkster.openTabs', JSON.stringify({
      v: 1,
      active: seedBasic.lineage,
      tabs: [{ title: 'Basic', doc: seedBasic }, { title: 'Subgraph', doc: seedSubgraph }],
    }))
  })

  afterEach(() => {
    delete g.localStorage
  })

  const storedSessions = (): unknown[] =>
    (JSON.parse(g.localStorage!.getItem(COLLAB_SESSIONS_KEY) ?? '{"sessions":[]}') as { sessions: unknown[] }).sessions


  it('sharing persists the membership; a fresh app rejoins it and converges', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const tab1 = activeTab(app1)
    const sessionId = app1.collabFor(tab1.id)!.descriptor.sessionId
    expect(storedSessions()).toEqual([
      { sessionId, baseUrl: 'http://collab', documentId: tab1.id, title: tab1.title },
    ])

    // The "reloaded" browser: a fresh AppState over the same storage.
    const app2 = makeApp(server)
    const activeBefore = activeTab(app2).id
    await app2.rejoinCollabSessions()
    const tab2 = app2.tabs.get().find((t) => app2.collabFor(t.id) !== undefined)
    expect(tab2).toBeDefined()
    expect(app2.collabFor(tab2!.id)!.descriptor.sessionId).toBe(sessionId)
    expect(activeTab(app2).id).toBe(activeBefore) // rejoin never steals focus

    // Genuine membership: an edit in the original app lands in the rejoined tab.
    const baseline = nodeCount(tab2!)
    expect((await addNode(app1, tab1)).diagnostics).toEqual([])
    await sharedSession(app1, tab1.id).settle()
    await until(() => nodeCount(app2.tabs.get().find((t) => t.id === tab2!.id)!) === baseline + 1, 'rejoined convergence')
  })

  it('a session that ended while we were away cleans its record silently', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const sessionId = app1.collabFor(activeTab(app1).id)!.descriptor.sessionId
    await server.transport.end('http://collab', sessionId)

    const app2 = makeApp(server)
    await app2.rejoinCollabSessions()
    expect(app2.tabs.get().every((t) => app2.collabFor(t.id) === undefined)).toBe(true)
    expect(storedSessions()).toEqual([])
  })

  it('a session that ends DURING the rejoin join drops the record and leaks nothing', async () => {
    // The probe succeeds, but a session_closed buffered by the transport
    // replays synchronously at subscription (the real connection's
    // pre-first-subscriber buffer) - the session is dead before adoption.
    // Definite outcome: the record must die, not persist as transient.
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()

    const connections: FakeConn[] = []
    const app2 = prepareWorkflowApp(new AppState({
      collabTransport: {
        ...server.transport,
        connect: (args) => {
          const conn = server.transport.connect(args) as FakeConn
          connections.push(conn)
          return {
            sessionId: conn.sessionId,
            postOp: conn.postOp.bind(conn),
            fetchSnapshot: conn.fetchSnapshot.bind(conn),
            fetchOps: conn.fetchOps.bind(conn),
            putSnapshot: conn.putSnapshot.bind(conn),
            sendPresence: conn.sendPresence.bind(conn),
            close: conn.close.bind(conn),
            onEvent: (listener) => {
              const off = conn.onEvent(listener)
              listener({ kind: 'session-closed' })
              return off
            },
          }
        },
      },
    }))
    app2.addBackend('http://collab', 'collab', false, 'dinkster')
    await app2.rejoinCollabSessions()
    expect(app2.tabs.get().every((t) => app2.collabFor(t.id) === undefined)).toBe(true)
    expect(storedSessions()).toEqual([]) // definite, not transient: record dies
    expect(connections).toHaveLength(1)
    expect(connections[0]!.closed).toBe(true) // no leaked transport
  })

  it('a transient probe failure keeps the record for the next reload', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const sessionId = app1.collabFor(activeTab(app1).id)!.descriptor.sessionId

    const app2 = prepareWorkflowApp(new AppState({
      collabTransport: { ...server.transport, get: () => Promise.reject(new Error('backend unreachable')) },
    }))
    await app2.rejoinCollabSessions()
    expect(app2.tabs.get().every((t) => app2.collabFor(t.id) === undefined)).toBe(true)
    expect(storedSessions()).toMatchObject([{ sessionId }])
  })

  it('leaving a session removes its persisted record', async () => {
    const server = new FakeCollabServer()
    const app = makeApp(server)
    expect(await app.shareActiveTab()).toBeUndefined()
    const tab = activeTab(app)
    expect(storedSessions()).toHaveLength(1)
    app.leaveCollabSession(tab.id)
    expect(storedSessions()).toEqual([])
  })

  /**
   * server.transport with get() held until release() or failed with fail()
   * (in-flight race tests).
   */
  const gatedTransport = (server: FakeCollabServer) => {
    let release!: () => void
    let fail!: (e: Error) => void
    const gate = new Promise<void>((res, rej) => {
      release = res
      fail = rej
    })
    return {
      transport: {
        ...server.transport,
        get: async (baseUrl: string, sessionId: string) => {
          await gate
          return server.transport.get(baseUrl, sessionId)
        },
      },
      release,
      fail,
    }
  }

  it('closing the restored tab while the rejoin is in flight never resurrects it', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const tab1 = activeTab(app1)
    const sessionId = app1.collabFor(tab1.id)!.descriptor.sessionId

    const gated = gatedTransport(server)
    const app2 = prepareWorkflowApp(new AppState({ collabTransport: gated.transport }))
    app2.addBackend('http://collab', 'collab', false, 'dinkster')
    const rejoin = app2.rejoinCollabSessions()
    app2.closeTab(tab1.id) // user closes the restored tab while the probe hangs
    gated.release()
    await rejoin

    expect(app2.tabs.get().some((t) => t.id === tab1.id)).toBe(false) // not resurrected
    expect(app2.collabFor(tab1.id)).toBeUndefined()
    expect(storedSessions()).toEqual([]) // definite outcome: the record died
    expect(server.sessions.get(sessionId)!.connections.size).toBe(1) // only app1's; no leak
  })

  it('replacing the restored tab while the rejoin is in flight leaves the replacement untouched', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const tab1 = activeTab(app1)
    const sessionId = app1.collabFor(tab1.id)!.descriptor.sessionId

    const gated = gatedTransport(server)
    const app2 = prepareWorkflowApp(new AppState({ collabTransport: gated.transport }))
    app2.addBackend('http://collab', 'collab', false, 'dinkster')
    const rejoin = app2.rejoinCollabSessions()
    // Replace the restored tab in place (same lineage) with a fresh open of
    // the same seed document it was restored from.
    expect((await app2.openDocument(structuredClone(seedBasic), 'Replaced'))).toEqual([])
    const replacement = app2.tabs.get().find((t) => t.id === tab1.id)!
    gated.release()
    await rejoin

    expect(app2.tabs.get().find((t) => t.id === tab1.id)).toBe(replacement) // untouched
    expect(app2.collabFor(tab1.id)).toBeUndefined()
    expect(storedSessions()).toEqual([])
    expect(server.sessions.get(sessionId)!.connections.size).toBe(1)
  })

  it('an unresolved in-flight membership survives persists that run mid-rejoin', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const tab1 = activeTab(app1)
    const sessionId = app1.collabFor(tab1.id)!.descriptor.sessionId

    const gated = gatedTransport(server)
    const app2 = prepareWorkflowApp(new AppState({ collabTransport: gated.transport }))
    app2.addBackend('http://collab', 'collab', false, 'dinkster')
    const rejoin = app2.rejoinCollabSessions()
    // A second rejoin while the first is in flight single-flights per
    // membership and then persists - which must still WRITE the unresolved
    // record (it has no live entry yet; dropping it here would lose the
    // membership to a crash or reload before the flight settles).
    await app2.rejoinCollabSessions()
    expect(storedSessions()).toMatchObject([{ sessionId, baseUrl: 'http://collab' }])
    gated.release()
    await rejoin
    expect(app2.collabFor(tab1.id)).toBeDefined()
    expect(storedSessions()).toHaveLength(1)
  })

  it('an editor-kind switch during the rejoin does not cancel it and survives adoption', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const tab1 = activeTab(app1)

    const gated = gatedTransport(server)
    const app2 = prepareWorkflowApp(new AppState({ collabTransport: gated.transport }))
    app2.settings.set('features.appView.enabled', true)
    app2.addBackend('http://collab', 'collab', false, 'dinkster')
    const rejoin = app2.rejoinCollabSessions()
    // Switching the projection replaces the Tab OBJECT but keeps the store;
    // the rejoin ownership token is the store, so adoption must proceed.
    app2.setTabEditorKind(tab1.id, APP_EDITOR_KIND)
    gated.release()
    await rejoin
    expect(app2.collabFor(tab1.id)).toBeDefined()
    expect(app2.tabs.get().find((t) => t.id === tab1.id)!.editorKind).toBe(APP_EDITOR_KIND)
  })

  it('explicitly closing the tab kills a transiently-failed pending record', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const tab1 = activeTab(app1)

    const app2 = prepareWorkflowApp(new AppState({
      collabTransport: { ...server.transport, get: () => Promise.reject(new Error('backend unreachable')) },
    }))
    await app2.rejoinCollabSessions()
    expect(storedSessions()).toHaveLength(1) // pending: would retry next reload
    app2.closeTab(tab1.id)
    expect(storedSessions()).toEqual([]) // ... unless the user closed the tab

    const app3 = makeApp(server)
    await app3.rejoinCollabSessions()
    expect(app3.tabs.get().every((t) => app3.collabFor(t.id) === undefined)).toBe(true)
  })

  it('a membership whose tab was not restored is dropped, never adopted into a new tab', async () => {
    const server = new FakeCollabServer()
    const app1 = makeApp(server)
    expect(await app1.shareActiveTab()).toBeUndefined()
    const tab1 = activeTab(app1)
    const sessionId = app1.collabFor(tab1.id)!.descriptor.sessionId

    const app2 = makeApp(server)
    app2.closeTab(tab1.id) // its tab is gone before the startup rejoin runs
    const before = app2.tabs.get().length
    await app2.rejoinCollabSessions()
    expect(app2.tabs.get()).toHaveLength(before) // no appended tab
    expect(app2.tabs.get().every((t) => app2.collabFor(t.id) === undefined)).toBe(true)
    expect(storedSessions()).toEqual([])
    expect(server.sessions.get(sessionId)!.connections.size).toBe(1) // never connected
  })

  it('malformed or wrong-version storage is ignored without blocking startup', async () => {
    const server = new FakeCollabServer()
    g.localStorage!.setItem(COLLAB_SESSIONS_KEY, 'not json')
    const app1 = makeApp(server)
    await expect(app1.rejoinCollabSessions()).resolves.toBeUndefined()
    g.localStorage!.setItem(COLLAB_SESSIONS_KEY, JSON.stringify({ v: 99, sessions: [{ sessionId: 'x', baseUrl: '', title: '' }] }))
    const app2 = makeApp(server)
    await app2.rejoinCollabSessions()
    expect(app2.tabs.get().every((t) => app2.collabFor(t.id) === undefined)).toBe(true)
  })
})
