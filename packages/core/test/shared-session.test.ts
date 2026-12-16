/**
 * SharedDocumentSession: the multiplayer DocumentSession over the
 * dinkster-collab v1 surface (platform-plan 2.3 tail; joint contract pinned
 * with the backend at protocolVersion 1).
 *
 * Driven through a deterministic in-memory fake of the collab server that
 * mirrors the real semantics: ops accepted only at their exact baseRevision
 * (409 stale-base otherwise), opId-keyed idempotent resubmission, WS
 * delivery of every accepted op, snapshot/ops catch-up, and presence
 * passthrough. The fake emits the WS echo BEFORE the POST response resolves
 * (like a real socket can), so the ack-race ordering is exercised by
 * default.
 */
import { describe, expect, it, vi } from 'vitest'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import {
  COLLAB_PROTOCOL_VERSION,
  connectSharedSession,
  type CollabClientOp,
  type CollabConnection,
  type CollabConnectionEvent,
  type CollabServerOp,
  type CollabSessionDescriptor,
  type FetchOpsOutcome,
  type PostOpOutcome,
  type SessionConflict,
  type SharedDocumentSession,
  type SharedSessionOptions,
} from '../src/commands/shared-session.js'
import { createLocalSession, type SessionOp, type WirePatchOp } from '../src/commands/session.js'
import { DocumentStore, type DocumentCommandEvaluator } from '../src/commands/store.js'
import { planClipboardPaste, serializeSelection, type DinksterClipboardEnvelope } from '../src/clipboard.js'
import type { GraphDef, Json, WorkflowDocument } from '../src/format/document.js'
import { asGraphDefId, asLineageId, asNodeId, asPortId, occurrenceKey } from '../src/ids.js'
import { lifecycleFlattenFingerprint, lifecycleSelectionFingerprint, planFlattenBoundaryRoutes } from '../src/lifecycle/planner.js'
import type { NodeSchema } from '../src/schema/model.js'
import { boundaryOf, boundaryItems } from '../src/format/document.js'

// ---------------------------------------------------------------------------
// Document helpers (same shapes as session.test.ts)
// ---------------------------------------------------------------------------

function graph(partial: Omit<Partial<GraphDef>, 'id'> & { id: string }): GraphDef {
  return {
    name: 'g',
    nodes: {},
    links: {},
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
    ...partial,
    id: asGraphDefId(partial.id),
  }
}

function doc(graphs: Record<string, GraphDef>, root = 'g0'): WorkflowDocument {
  return {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: asLineageId('lin1'),
    root: asGraphDefId(root),
    graphs,
    view: { graphs: {} },
  }
}

const node = (id: string, type = 'X') => ({ id: asNodeId(id), type, values: {} })

// The peer's allocation cursor is seeded above its minted ordinals, exactly
// as a real peer's forward patches would leave it (the actor-cursor
// invariant rejects a foreign node id at or above its actor's cursor).
const baseDoc = () =>
  doc({
    g0: graph({
      id: 'g0',
      nodes: { n1: node('n1'), n2: node('n2') },
      actorCursors: { peer: 1000 },
    }),
  })

const addNode = { command: 'node.add', params: { graphId: 'g0', type: 'X', position: { x: 0, y: 0 } } }
const setTitle = (nodeId: string, title: string) => ({
  command: 'node.setTitle',
  params: { graphId: 'g0', nodeId, title },
})

/** A valid foreign patch: peer adds a node it allocated from its own cursor. */
const foreignAddNode = (id: string): WirePatchOp[] => [
  { op: 'add', path: ['graphs', 'g0', 'nodes', id], value: node(id) as unknown as Json },
]

const foreignRemoveNode = (id: string): WirePatchOp[] => [
  { op: 'remove', path: ['graphs', 'g0', 'nodes', id] },
]

const textDoc = (value = 'hello'): WorkflowDocument =>
  doc({
    g0: graph({
      id: 'g0',
      nodes: { n1: { ...node('n1'), values: { prompt: value } } },
    }),
  })

const spliceText = (offset: number, deleteCount: number, insert: string) => ({
  command: 'text.splice',
  params: { graphId: 'g0', nodeId: 'n1', inputId: 'prompt', offset, deleteCount, insert },
})

const replaceText = (value: string): WirePatchOp[] => [{
  op: 'replace',
  path: ['graphs', 'g0', 'nodes', 'n1', 'values', 'prompt'],
  value,
}]

const IMAGE_SOURCE = `blake3:${'a'.repeat(64)}`
const IMAGE_REPLACEMENT = `blake3:${'b'.repeat(64)}`
const IMAGE_FOREIGN = `blake3:${'c'.repeat(64)}`
const imageRef = (digest: string, name: string) => ({
  digest, name, size: 10, mediaType: 'image/png', virtualPath: '',
})
const imageDoc = (): WorkflowDocument => doc({
  g0: graph({
    id: 'g0',
    nodes: {
      image: { ...node('image', 'LoadImage'), values: { image: imageRef(IMAGE_SOURCE, 'source.png') } },
    },
  }),
})
const imageSchema = {
  type: 'LoadImage', displayName: 'Load Image', category: 'test', source: 'v3' as const, isOutputNode: false,
  body: [{
    kind: 'input' as const,
    id: 'image',
    type: { kind: 'asset' as const, element: { kind: 'concrete' as const, name: 'comfy.IMAGE' } },
    optional: false,
    widget: { widgetType: 'ASSET', options: {} },
  }],
}
const applyImage = {
  command: 'image.applyAsset',
  params: {
    graphId: 'g0', nodeId: 'image', inputId: 'image', expectedSourceDigest: IMAGE_SOURCE,
    asset: imageRef(IMAGE_REPLACEMENT, 'edited.png'),
  },
}

// ---------------------------------------------------------------------------
// Fake collab server + connection
// ---------------------------------------------------------------------------

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

async function until(cond: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return
    await tick()
  }
  throw new Error(`timed out waiting for ${what}`)
}

class FakeConnection implements CollabConnection {
  readonly sessionId = 'sess-1'
  revision: number
  readonly log: CollabServerOp[] = []
  private readonly seen = new Map<string, CollabServerOp>()
  snapshotDoc: unknown
  snapshotRevision: number
  private readonly listeners = new Set<(e: CollabConnectionEvent) => void>()

  /** Emit the WS echo of accepted ops (before the POST response resolves). */
  wsAuto = true
  /** One-shot hook awaited at the top of postOp (gating/fault injection). */
  postHook: ((op: CollabClientOp) => Promise<void> | void) | undefined
  /** Answer this many next posts with 409 patch-conflict: the patch does not apply here. */
  diverging = 0
  /** Force every post to answer 406 protocol-unsupported. */
  protocolBroken = false
  /** Answer 422 with this message for an op it returns one for; nothing is stored. */
  refuse: ((op: CollabClientOp) => string | undefined) | undefined
  /** Answer 403 session-role: this participant may view but not edit. */
  viewOnly = false
  /** Answer 410 resync-required for fetchOps with after < this value. */
  retentionFloor: number | undefined

  readonly postedOps: CollabClientOp[] = []
  snapshotFetches = 0
  readonly sentPresence: Json[] = []
  closed = false

  constructor(document: unknown, revision = 0) {
    this.snapshotDoc = document
    this.snapshotRevision = revision
    this.revision = revision
  }

  emit(event: CollabConnectionEvent): void {
    for (const l of [...this.listeners]) l(event)
  }

  descriptor(): CollabSessionDescriptor {
    return {
      protocolVersion: COLLAB_PROTOCOL_VERSION,
      sessionId: this.sessionId,
      scope: 'local',
      documentId: 'doc-1',
      revision: this.revision,
      snapshotRevision: this.snapshotRevision,
    }
  }

  /** Another actor's op accepted server-side; optionally delivered over WS. */
  appendForeign(actorId: string, patch: readonly WirePatchOp[], deliver = true): CollabServerOp {
    const op: CollabServerOp = {
      opId: `${actorId}#${this.revision + 1}`,
      actorId,
      baseRevision: this.revision,
      revision: ++this.revision,
      patch,
      timestamp: 500,
    }
    this.log.push(op)
    if (deliver) this.emit({ kind: 'op', op })
    return op
  }

  async postOp(op: CollabClientOp): Promise<PostOpOutcome> {
    this.postedOps.push(op)
    if (this.postHook) await this.postHook(op)
    if (this.protocolBroken || op.protocolVersion !== COLLAB_PROTOCOL_VERSION) {
      return { kind: 'protocol-unsupported', supported: [COLLAB_PROTOCOL_VERSION] }
    }
    const dup = this.seen.get(op.opId)
    if (dup) return { kind: 'accepted', op: { ...dup, replayed: true } }
    if (this.diverging > 0) {
      this.diverging--
      return { kind: 'diverged', message: 'the patch does not apply' }
    }
    if (op.baseRevision !== this.revision) return { kind: 'stale-base', revision: this.revision }
    if (this.viewOnly) {
      return { kind: 'forbidden', diagnostic: { version: 1, type: 'collab.denial', code: 'session-role', status: 403,
        message: 'session-role', sessionId: this.sessionId, actorId: op.actorId, opId: op.opId } }
    }
    const refusal = this.refuse?.(op)
    if (refusal !== undefined) return { kind: 'refused', code: 'value-outside-limits', message: refusal }
    const server: CollabServerOp = {
      opId: op.opId,
      actorId: op.actorId,
      baseRevision: op.baseRevision,
      revision: ++this.revision,
      patch: op.patch,
      ...(op.numericCorrections === undefined ? {} : { numericCorrections: op.numericCorrections }),
      timestamp: 1000,
    }
    this.log.push(server)
    this.seen.set(op.opId, server)
    if (this.wsAuto) this.emit({ kind: 'op', op: server })
    return { kind: 'accepted', op: server }
  }

  async fetchSnapshot(): Promise<{ readonly revision: number; readonly document: unknown }> {
    this.snapshotFetches++
    return { revision: this.snapshotRevision, document: this.snapshotDoc }
  }

  async fetchOps(after: number): Promise<FetchOpsOutcome> {
    if (this.retentionFloor !== undefined && after < this.retentionFloor) {
      return { kind: 'resync-required', snapshotRevision: this.snapshotRevision }
    }
    return { kind: 'ops', ops: this.log.filter((o) => o.revision > after) }
  }

  /** The server no longer recognizes this opId (folded past its retained tail). */
  forget(opId: string): void {
    this.seen.delete(opId)
  }

  sendPresence(payload: Json): void {
    this.sentPresence.push(payload)
  }

  onEvent(listener: (event: CollabConnectionEvent) => void): () => void {
    this.listeners.add(listener)
    // Like the real transport: the socket's descriptor frame reaches the first subscriber.
    if (this.listeners.size === 1) listener({ kind: 'connected', descriptor: this.descriptor() })
    return () => this.listeners.delete(listener)
  }

  close(): void {
    this.closed = true
  }
}

interface Harness {
  conn: FakeConnection
  session: SharedDocumentSession
  ops: SessionOp[]
  conflicts: SessionConflict[]
  errors: string[]
}

async function makeShared(
  actorId = 'actorA',
  document = baseDoc(),
  schemaResolverFor?: SharedSessionOptions['schemaResolverFor'],
  commandResolve?: (type: string) => NodeSchema | undefined,
): Promise<Harness> {
  const conn = new FakeConnection(document)
  const conflicts: SessionConflict[] = []
  const errors: string[] = []
  const session = await connectSharedSession(conn, coreCommandRegistry([], commandResolve), {
    actorId,
    clock: () => 42,
    retryDelay: () => tick(),
    onConflict: (c) => conflicts.push(c),
    onError: (m) => errors.push(m),
    onListenerError: () => {}, // resyncs log through here; keep test output clean
    ...(schemaResolverFor !== undefined && { schemaResolverFor }),
  })
  const ops: SessionOp[] = []
  session.onOp((op) => ops.push(op))
  return { conn, session, ops, conflicts, errors }
}

function appendForeignTitles(conn: FakeConnection, from: number, through: number): void {
  for (let revision = from; revision <= through; revision++) {
    conn.appendForeign('peer', [
      revision === 1
        ? { op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: `remote-${revision}` }
        : { op: 'replace', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: `remote-${revision}` },
    ])
  }
}

const nodeIds = (s: SharedDocumentSession): string[] => Object.keys(s.doc.graphs.g0!.nodes)

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('shared DocumentSession', () => {
  it('undoes and redoes an edit that initializes an omitted required choice', async () => {
    const schema: NodeSchema = {
      type: 'X', displayName: 'X', category: '', source: 'v3', isOutputNode: false,
      body: [{ kind: 'choice', id: 'set_by', shared: [], required: true,
        options: [{ key: 'edges', rows: [] }, { key: 'mask', rows: [] }] }],
    }
    const original = baseDoc()
    const { session, conn, conflicts, errors } = await makeShared('actorA', original, () => () => schema, () => schema)
    conn.emit({ kind: 'connected', descriptor: conn.descriptor() })
    try {
      expect(session.dispatch(setTitle('n1', 'Changed')).ok).toBe(true)
      await session.settle()
      const edited = session.doc
      expect(edited.graphs.g0!.nodes.n1!.dynamic).toEqual({ set_by: { selected: 'edges' } })
      expect(session.undo()).toBe(true)
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1).toEqual(original.graphs.g0!.nodes.n1)
      expect(session.redo()).toBe(true)
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1).toEqual(edited.graphs.g0!.nodes.n1)
      expect(session.undo()).toBe(true)
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1).toEqual(original.graphs.g0!.nodes.n1)
      expect(conflicts).toEqual([])
      expect(errors).toEqual([])
    } finally {
      session.close()
    }
  })

  it('undoes an extracted subgraph after opening it while still refusing foreign layout edits', async () => {
    const base = baseDoc()
    const original: WorkflowDocument = { ...base, graphs: { ...base.graphs, g0: {
      ...base.graphs.g0!, nodes: { ...base.graphs.g0!.nodes, outside: node('outside') },
    } }, view: { graphs: { g0: { nodes: { outside: { position: { x: 170, y: 50 } } } } } } }
    const { session, conn, conflicts, errors } = await makeShared('actorA', original)
    expect(session.dispatch({
      command: 'subgraph.extract',
      params: {
        graphId: 'g0', instancePath: [], selection: { nodeIds: ['n1'] },
        selectionFingerprint: lifecycleSelectionFingerprint(session.doc, 'g0', { nodeIds: ['n1'] })!,
        widgetTapSources: [], placementCenter: { x: 0, y: 0 },
        resolvedGeometry: [{ id: 'n1', kind: 'node', x: 0, y: 0, width: 140, height: 80 }],
        name: 'Extracted',
      },
    }).ok).toBe(true)
    await session.settle()
    const extracted = session.doc
    const frame = Object.values(extracted.graphs.g0!.nodes).find((node) => node.type.startsWith('#'))!
    expect(session.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'g0', nodeId: frame.id, open: true,
      neighbours: { outside: { x: 500, y: 50 } } } }).ok).toBe(true)
    await session.settle()
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs.g0!.nodes).toEqual(original.graphs.g0!.nodes)
    expect(session.doc.view.graphs.g0?.nodes[frame.id]).toBeUndefined()
    expect(session.redo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs).toEqual(extracted.graphs)
    expect(conflicts).toEqual([])
    const envelope = JSON.parse(JSON.stringify(
      serializeSelection(session.doc, 'g0', { nodes: [frame.id], reroutes: [] }),
    )) as DinksterClipboardEnvelope
    const pasted = planClipboardPaste(session.doc, 'g0', envelope, { x: 500, y: 300 }, session.allocationActor, true)!
    expect(session.dispatch(pasted.invocation).ok).toBe(true)
    await session.settle()
    const pastedGraphs = session.doc.graphs
    const pastedId = pasted.nodeIds[0]!
    expect(session.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'g0', nodeId: pastedId, open: true } }).ok).toBe(true)
    await session.settle()
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs.g0!.nodes).toEqual(extracted.graphs.g0!.nodes)
    expect(session.doc.view.graphs.g0?.nodes[pastedId]).toBeUndefined()
    expect(session.redo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs).toEqual(pastedGraphs)
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(conflicts).toEqual([])
    expect(session.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'g0', nodeId: frame.id, open: true } }).ok).toBe(true)
    await session.settle()
    conn.appendForeign('peer', [{ op: 'replace', path: ['view', 'graphs', 'g0', 'nodes', frame.id, 'position'], value: { x: 120, y: 85 } }])
    expect(session.undo()).toBe(false)
    expect(session.doc.view.graphs.g0!.nodes[frame.id]!.position).toEqual({ x: 120, y: 85 })
    expect(conflicts).toHaveLength(1)
    expect(errors).toEqual([])
    session.close()
  })

  it('keeps frame navigation outside edit history while sharing size and refusing foreign movement', async () => {
    const document = doc({
      g0: graph({ id: 'g0', nodes: { frame: { ...node('frame'), type: '#body' } } }),
      body: graph({ id: 'body', nodes: { inner: node('inner') } }),
    })
    const { session, conflicts, errors } = await makeShared('actorA', document)
    const open = (open: boolean) => session.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'g0', nodeId: 'frame', open } })
    expect(open(true).ok).toBe(true)
    await session.settle()
    expect(session.canUndo).toBe(false)
    expect(session.dispatch({ command: 'view.setNodeSize', params: { graphId: 'g0', nodeId: 'frame', size: { width: 610, height: 340 } } }).ok).toBe(true)
    await session.settle()
    expect(open(false).ok).toBe(true)
    await session.settle()
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.view.graphs.g0!.nodes.frame!.frame).toEqual({ open: false })
    expect(open(true).ok).toBe(true)
    await session.settle()
    expect(session.redo()).toBe(true)
    await session.settle()
    expect(session.doc.view.graphs.g0!.nodes.frame!.frame).toEqual({ open: true, width: 610, height: 340 })
    expect(conflicts).toEqual([])
    expect(errors).toEqual([])
    session.close()
    const moved = await makeShared('actorA', document)
    expect(moved.session.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { frame: { x: 75, y: 40 } } } }).ok).toBe(true)
    await moved.session.settle()
    expect(moved.session.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'g0', nodeId: 'frame', open: true } }).ok).toBe(true)
    await moved.session.settle()
    expect(moved.session.undo()).toBe(true)
    await moved.session.settle()
    expect(moved.session.doc.view.graphs.g0!.nodes.frame!.position).toBeUndefined()
    expect(moved.session.doc.view.graphs.g0!.nodes.frame!.frame?.open).toBe(true)
    expect(moved.conflicts).toEqual([])
    expect(moved.session.redo()).toBe(true)
    await moved.session.settle()
    expect(moved.session.doc.view.graphs.g0!.nodes.frame!.position).toEqual({ x: 75, y: 40 })
    expect(moved.session.doc.view.graphs.g0!.nodes.frame!.frame?.open).toBe(true)
    moved.conn.appendForeign('peer', [
      { op: 'replace', path: ['view', 'graphs', 'g0', 'nodes', 'frame', 'position'], value: { x: 120, y: 85 } },
    ])
    expect(moved.session.undo()).toBe(false)
    expect(moved.session.doc.view.graphs.g0!.nodes.frame!.position).toEqual({ x: 120, y: 85 })
    expect(moved.conflicts).toHaveLength(1)
    expect(moved.conflicts[0]!.diagnostics[0]!.code).toBe('session.history.stale')
    expect(moved.errors).toEqual([])
    moved.session.close()
  })


  it('serializes incoming confirmations while newer server revisions arrive', async () => {
    const conn = new FakeConnection(baseDoc())
    const first = deferred()
    const second = deferred()
    const requested: number[] = []
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      beforeRemoteDocument: async (_document, revision) => {
        requested.push(revision)
        await (revision === 1 ? first.promise : second.promise)
      },
    })
    conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'First' }])
    await until(() => requested.length === 1)
    conn.appendForeign('peer', [{ op: 'replace', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'Second' }])
    expect(requested).toEqual([1])
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
    first.resolve()
    await until(() => requested.length === 2)
    expect(requested).toEqual([1, 2])
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('First')
    second.resolve()
    await until(() => session.doc.graphs.g0!.nodes.n1!.title === 'Second')
    session.close()
  })

  it.each(['accepted', 'refused', 'closed', 'edited', 'resync-accepted', 'resync-refused'] as const)(
    'confirms incoming ground before publication: %s', async (scenario) => {
      const conn = new FakeConnection(baseDoc())
      const gate = deferred()
      const candidates: { document: WorkflowDocument; current: WorkflowDocument; undo: number }[] = []
      const committed: number[] = []
      const session = await connectSharedSession(conn, coreCommandRegistry(), {
        actorId: 'actorA', retryDelay: tick, onListenerError: () => {},
        beforeRemoteDocument: async (document, _revision, current, history) => {
          candidates.push({ document, current, undo: history.undo.length })
          const attempt = candidates.length
          await gate.promise
          if (scenario.endsWith('refused')) throw new Error('Ownership refused')
          return () => {
            expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('Incoming')
            committed.push(attempt)
          }
        },
      })
      const original = session.doc
      const observed: string[] = []
      const observedBeforeReceipt: string[] = []
      session.document.subscribe((document) => {
        if (document.graphs.g0!.nodes.n1!.title === 'Incoming' && committed.length === 0) observedBeforeReceipt.push('Incoming')
        observed.push(document.graphs.g0!.nodes.n1!.title ?? 'original')
      })
      if (scenario.startsWith('resync-')) {
        conn.snapshotDoc = { ...baseDoc(), graphs: { g0: { ...baseDoc().graphs.g0!, nodes: {
          ...baseDoc().graphs.g0!.nodes, n1: { ...node('n1'), title: 'Incoming' },
        } } } }
        conn.snapshotRevision = 2
        conn.revision = 2
        conn.retentionFloor = 1
        conn.emit({ kind: 'connected', descriptor: conn.descriptor() })
      } else conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'Incoming' }])
      await until(() => candidates.length > 0)
      expect(session.doc).toBe(original)
      expect(observed).toEqual([])
      expect(committed).toEqual([])
      expect(candidates[0]!.document.graphs.g0!.nodes.n1!.title).toBe('Incoming')
      if (scenario === 'closed') session.close()
      if (scenario === 'edited') expect(session.dispatch(setTitle('n2', 'Kept locally')).ok).toBe(true)
      gate.resolve()
      if (scenario.endsWith('refused')) {
        await until(() => session.status.get() === 'error')
        expect(session.doc).toBe(original)
        expect(observed).toEqual([])
        expect(committed).toEqual([])
      } else if (scenario === 'closed') {
        await tick()
        expect(session.status.get()).toBe('closed')
        expect(session.doc).toBe(original)
        expect(committed).toEqual([])
      } else {
        await until(() => session.doc.graphs.g0!.nodes.n1!.title === 'Incoming')
        if (scenario === 'edited') {
          expect(committed[0]).toBe(2)
          expect(committed).not.toContain(1)
          expect(candidates.some((candidate) => candidate.current.graphs.g0!.nodes.n2!.title === 'Kept locally' && candidate.undo === 1)).toBe(true)
          expect(session.doc.graphs.g0!.nodes.n2!.title).toBe('Kept locally')
        } else expect(committed).toEqual([1])
      }
      expect(observedBeforeReceipt).toEqual([])
      session.close()
    },
  )

  it.each(['op', 'resync'] as const)('publishes committed state before reporting a throwing receipt handoff: %s', async (scenario) => {
    const conn = new FakeConnection(baseDoc())
    const errors: string[] = []
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      beforeRemoteDocument: async () => () => { throw new Error('Receipt handoff failed') },
      onError: (message) => errors.push(message), onListenerError: () => {},
    })
    const documents: WorkflowDocument[] = []
    const ops: SessionOp[] = []
    session.document.subscribe((document) => documents.push(document))
    session.onOp((op) => ops.push(op))
    if (scenario === 'resync') {
      conn.snapshotDoc = { ...baseDoc(), graphs: { g0: { ...baseDoc().graphs.g0!, nodes: {
        ...baseDoc().graphs.g0!.nodes, n1: { ...node('n1'), title: 'Incoming' },
      } } } }
      conn.snapshotRevision = 2
      conn.revision = 2
      conn.retentionFloor = 1
      conn.emit({ kind: 'connected', descriptor: conn.descriptor() })
    } else conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'Incoming' }])
    await until(() => session.status.get() === 'error')
    expect(errors.join(' ')).toContain('Receipt handoff failed')
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('Incoming')
    expect(session.document.get()).toBe(session.doc)
    expect(documents).toEqual([session.doc])
    if (scenario === 'op') expect(ops).toHaveLength(1)
    session.close()
  })

  it('stages a shared command without publication and commits it once through shared history', async () => {
    const { session, conn } = await makeShared()
    const original = session.doc
    const prepared = session.prepareDispatch(setTitle('n1', 'admitted'))
    expect(prepared?.ok).toBe(true)
    if (!prepared?.ok) throw new Error('Shared preparation unavailable')
    expect(session.doc).toBe(original)
    expect(conn.postedOps).toHaveLength(0)
    expect(prepared.document.graphs.g0!.nodes.n1!.title).toBe('admitted')
    expect(prepared.currentHistory.undo).toHaveLength(0)
    expect(prepared.history.undo).toHaveLength(1)
    expect(prepared.commit().ok).toBe(true)
    expect(prepared.commit().ok).toBe(false)
    await session.settle()
    expect(conn.postedOps).toHaveLength(1)
    expect(conn.postedOps[0]!.actorId).toBe('actorA')
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('admitted')
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
    session.close()
  })

  it('retains background-captured replay decisions through rebase and Undo', async () => {
    let title = 'captured'
    const commands = coreCommandRegistry([{
      id: 'capture.title',
      prepareForSharedReplay: () => ({ ok: true, params: { title } }),
      run: (_doc, params, tx) => {
        tx.set(['graphs', 'g0', 'nodes', 'n1', 'title'], (params as { title: string }).title)
        return []
      },
    }])
    const conn = new FakeConnection(baseDoc())
    const gate = deferred()
    conn.postHook = () => gate.promise
    const session = await connectSharedSession(conn, commands, { actorId: 'actorA' })
    try {
      const invocation = { command: 'capture.title', params: { title }, actor: 'actorA' }
      const outcome = new DocumentStore(session.doc, commands).dispatch(invocation)
      title = 'later catalog'
      const prepared = await session.prepareDispatchAsync(invocation,
        Object.assign(async () => outcome, { sharedReplayPrepared: true }))
      expect(prepared.ok && prepared.commit().ok).toBe(true)
      conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n2', 'title'], value: 'peer' }])
      gate.resolve()
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('captured')
      expect(session.doc.graphs.g0!.nodes.n2!.title).toBe('peer')
      expect(session.undo()).toBe(true)
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
      expect(session.redo()).toBe(true)
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('captured')
    } finally {
      session.close()
    }
  })

  it.each(['local', 'shared'] as const)('publishes background edits once with grouped Undo and rejects stale or refused results: %s', async (kind) => {
    for (const change of ['none', 'ack', 'edit', 'undo', 'history', 'policy', 'after', 'remote', 'close'] as const) {
      if (kind === 'local' && (change === 'ack' || change === 'remote' || change === 'close')) continue
      const conn = new FakeConnection(baseDoc())
      const ack = deferred()
      if (change === 'ack') conn.postHook = () => ack.promise
      let blocked = false
      const options = { actorId: 'actorA', validateCommit: () => blocked
        ? [{ severity: 'error', origin: 'command', code: 'test.refused', message: 'Not admitted' } as const] : [] }
      const shared = kind === 'shared' ? await connectSharedSession(conn, coreCommandRegistry(), options) : undefined
      const session = shared ?? createLocalSession(baseDoc(), coreCommandRegistry(), options)
      try {
        expect(session.dispatch({ ...setTitle('n1', 'baseline'), historyGroup: { id: 'edit' } }).ok).toBe(true)
        if (change !== 'ack') await shared?.settle()
        const gate = deferred()
        const evaluate: DocumentCommandEvaluator = async (document, invocation) => {
          const { historyGroup: _historyGroup, ...command } = invocation
          const result = new DocumentStore(document, coreCommandRegistry()).dispatch(command)
          await gate.promise
          if (!result.ok) return result
          return structuredClone({ ok: true, forward: result.forward, inverse: result.inverse, diagnostics: result.diagnostics })
        }
        const original = session.doc
        const pending = session.prepareDispatchAsync!({ ...setTitle('n1', 'corrected'), historyGroup: { id: 'edit', continuation: true } }, evaluate)
        expect(session.doc).toBe(original)
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('baseline')
        if (change === 'ack') {
          expect(conn.revision).toBe(0)
          ack.resolve()
          await shared!.settle()
          expect(conn.revision).toBe(1)
        }
        if (change === 'edit') expect(session.dispatch(setTitle('n2', 'newer')).ok).toBe(true)
        if (change === 'undo') expect(session.undo()).toBe(true)
        if (change === 'history') session.clearHistory()
        if (change === 'policy') blocked = true
        if (change === 'remote') {
          conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n2', 'title'], value: 'remote' }])
          await shared!.settle()
        }
        if (change === 'close') shared!.close()
        gate.resolve()
        const prepared = await pending
        if (change === 'after') expect(session.dispatch(setTitle('n2', 'later')).ok).toBe(true)
        const beforeCommit = session.doc
        const history = session.historySnapshot()
        const result = prepared.ok ? prepared.commit() : prepared
        if (change === 'none' || change === 'ack') {
          expect(result.ok).toBe(true)
          expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('corrected')
          expect(session.doc.graphs.g0!.nodes.n2).toBe(original.graphs.g0!.nodes.n2)
          expect(prepared.ok && prepared.commit().ok).toBe(false)
          await shared?.settle()
          expect(session.undo()).toBe(true)
          await shared?.settle()
          expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
          expect(session.canUndo).toBe(false)
          expect(session.redo()).toBe(true)
          await shared?.settle()
          expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('corrected')
          const predicted = session.predictedNodeId('g0')!
          const addition = await session.prepareDispatchAsync!(addNode, evaluate)
          expect(addition.ok && addition.commit().ok).toBe(true)
          expect(session.doc.graphs.g0!.nodes[predicted]?.id).toBe(kind === 'shared' ? 'n0-actorA' : 'n100')
          await shared?.settle()
          expect(session.doc.graphs.g0!.nodes[predicted]?.id).toBe(predicted)
        } else {
          expect(result).toMatchObject({ ok: false, diagnostics: [{ code: change === 'policy' ? 'test.refused' : 'command.candidate.stale' }] })
          expect(session.doc).toBe(beforeCommit)
          expect(session.historySnapshot()).toEqual(history)
          await shared?.settle()
          expect(session.doc.graphs.g0!.nodes.n1!.title).not.toBe('corrected')
        }
      } finally {
        shared?.close()
      }
    }
  })

  it.each(['dispatch', 'prepared'] as const)('refuses a shared local candidate before publication through %s', async (route) => {
    const conn = new FakeConnection(baseDoc())
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      actorId: 'actorA',
      validateCommit: (_current, candidate) => candidate.graphs.g0!.nodes.n1!.title === 'blocked'
        ? [{ severity: 'error', origin: 'command', code: 'test.publication.refused', message: 'Not admitted' }]
        : [],
    })
    try {
      const original = session.doc
      const history = session.historySnapshot()
      const observed: WorkflowDocument[] = []
      session.document.subscribe((document) => observed.push(document))
      const invocation = setTitle('n1', 'blocked')
      const prepared = route === 'prepared' ? session.prepareDispatch(invocation) : undefined
      const outcome = route === 'dispatch' ? session.dispatch(invocation)
        : prepared!.ok ? prepared!.commit() : prepared!
      expect(outcome).toMatchObject({ ok: false, diagnostics: [{ code: 'test.publication.refused' }] })
      await session.settle()
      expect(session.doc).toBe(original)
      expect(session.historySnapshot()).toEqual(history)
      expect(observed).toEqual([])
      expect(conn.postedOps).toEqual([])
      expect(session.dispatch(setTitle('n1', 'allowed')).ok).toBe(true)
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('allowed')
      expect(conn.postedOps).toHaveLength(1)
      expect(session.undo()).toBe(true)
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
    } finally {
      session.close()
    }
  })

  it.each([false, true])('preserves refused shared history while an intention is pending=%s', async (pending) => {
    const conn = new FakeConnection(baseDoc())
    const gate = deferred()
    if (pending) conn.postHook = () => gate.promise
    let refused = false
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      actorId: 'actorA',
      validateCommit: () => refused
        ? [{ severity: 'error', origin: 'command', code: 'test.publication.refused', message: 'Not admitted' }]
        : [],
    })
    try {
      expect(session.dispatch(setTitle('n1', 'kept')).ok).toBe(true)
      if (pending) await until(() => conn.postedOps.length === 1)
      else await session.settle()
      for (const direction of ['undo', 'redo'] as const) {
        const original = session.doc
        const history = session.historySnapshot()
        const posted = conn.postedOps.length
        const observed: WorkflowDocument[] = []
        const off = session.document.subscribe((document) => observed.push(document))
        refused = true
        expect(session[direction]()).toBe(false)
        if (!pending) await session.settle()
        expect(session.doc).toBe(original)
        expect(session.historySnapshot()).toEqual(history)
        expect(conn.postedOps).toHaveLength(posted)
        expect(observed).toEqual([])
        off()
        refused = false
        expect(session[direction]()).toBe(true)
        if (!pending) await session.settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe(direction === 'undo' ? undefined : 'kept')
        expect(conn.postedOps).toHaveLength(pending ? posted : posted + 1)
      }
      gate.resolve()
      await session.settle()
      expect(conn.postedOps).toHaveLength(3)
    } finally {
      gate.resolve()
      session.close()
    }
  })

  it('refuses a pending intention that produces an unadmitted value after rebase', async () => {
    const conn = new FakeConnection(baseDoc())
    const gate = deferred()
    conn.postHook = () => gate.promise
    const commands = new Map(coreCommandRegistry())
    commands.set('copy.title', { id: 'copy.title', run(document, _params, tx) {
      tx.set(['graphs', 'g0', 'nodes', 'n1', 'title'], document.graphs.g0!.nodes.n2!.title ?? 'initial')
      return []
    } })
    const conflicts: SessionConflict[] = []
    const session = await connectSharedSession(conn, commands, {
      actorId: 'actorA',
      validateCommit: (_current, candidate) => candidate.graphs.g0!.nodes.n1!.title === 'blocked'
        ? [{ severity: 'error', origin: 'command', code: 'test.publication.refused', message: 'Not admitted' }]
        : [],
      onConflict: (conflict) => conflicts.push(conflict),
    })
    try {
      expect(session.dispatch({ command: 'copy.title', params: {} }).ok).toBe(true)
      await until(() => conn.postedOps.length === 1)
      const observed: (string | undefined)[] = []
      session.document.subscribe((document) => observed.push(document.graphs.g0!.nodes.n1!.title))
      conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n2', 'title'], value: 'blocked' }])
      expect(session.doc.graphs.g0!.nodes.n2!.title).toBe('blocked')
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
      expect(observed).not.toContain('blocked')
      expect(session.canUndo).toBe(false)
      expect(conflicts).toMatchObject([{ during: 'rebase', diagnostics: [{ code: 'test.publication.refused' }] }])
      gate.resolve()
      await session.settle()
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
    } finally {
      gate.resolve()
      session.close()
    }
  })

  it('refuses prepared shared commands after edits, history clearing, remote changes or close', async () => {
    for (const change of ['edit', 'history', 'remote', 'close'] as const) {
      const { session, conn } = await makeShared()
      session.dispatch(setTitle('n1', 'baseline'))
      await session.settle()
      const prepared = session.prepareDispatch(setTitle('n1', 'stale'))
      expect(prepared?.ok).toBe(true)
      if (!prepared?.ok) throw new Error('Shared preparation unavailable')
      if (change === 'edit') session.dispatch(setTitle('n1', 'newer'))
      if (change === 'history') session.clearHistory()
      if (change === 'remote') {
        conn.appendForeign('peer', [
          { op: 'replace', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'remote' },
        ])
        await session.settle()
      }
      if (change === 'close') session.close()
      const document = session.doc
      expect(prepared.commit().ok).toBe(false)
      expect(session.doc).toBe(document)
      session.close()
    }
  })

  it('re-executes an extract after an unrelated foreign op and drops it after an incident foreign op', async () => {
    const invocation = (document: WorkflowDocument) => ({
      command: 'subgraph.extract',
      params: {
        graphId: 'g0',
        instancePath: [],
        selection: { nodeIds: ['n1'] },
        selectionFingerprint: lifecycleSelectionFingerprint(document, 'g0', { nodeIds: ['n1'] })!,
        widgetTapSources: [],
        placementCenter: { x: 0, y: 0 },
        resolvedGeometry: [{ id: 'n1', kind: 'node', x: 0, y: 0, width: 140, height: 80 }],
        name: 'Extracted',
      },
    })

    const unrelated = await makeShared('actorA')
    const unrelatedGate = deferred()
    unrelated.conn.postHook = () => unrelatedGate.promise
    expect(unrelated.session.dispatch(invocation(unrelated.session.doc)).ok).toBe(true)
    await until(() => unrelated.conn.postedOps.length === 1, 'extract POST held')
    unrelated.conn.appendForeign('peer', [
      { op: 'add', path: ['graphs', 'g1'], value: graph({ id: 'g1', nextOrdinal: 0 }) as unknown as Json },
      { op: 'add', path: ['view', 'graphs', 'g1'], value: { nodes: {} } },
    ])
    unrelatedGate.resolve()
    await unrelated.session.settle()
    expect(unrelated.conflicts).toEqual([])
    expect(unrelated.session.doc.graphs.g2).toBeDefined()
    expect(unrelated.session.doc.graphs.g0!.nodes['n0-actorA']).toMatchObject({ type: '#g2' })
    expect(unrelated.session.doc.graphs.g2!.nodes['n0-actorA']).toMatchObject({ type: 'X' })
    expect(unrelated.conn.log).toHaveLength(2)
    expect(unrelated.conn.postedOps).toHaveLength(2)
    expect(unrelated.conn.postedOps[1]!.baseRevision).toBe(1)
    expect(unrelated.conn.postedOps[1]!.opId).not.toBe(unrelated.conn.postedOps[0]!.opId)

    const incident = await makeShared('actorA')
    const incidentGate = deferred()
    incident.conn.postHook = () => incidentGate.promise
    expect(incident.session.dispatch(invocation(incident.session.doc)).ok).toBe(true)
    await until(() => incident.conn.postedOps.length === 1, 'stale extract POST held')
    incident.conn.appendForeign('peer', [
      { op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'incident edit' },
    ])
    incidentGate.resolve()
    await incident.session.settle()
    expect(incident.conflicts).toHaveLength(1)
    expect(incident.conflicts[0]!.during).toBe('rebase')
    expect(incident.conflicts[0]!.diagnostics.map((diagnostic) => diagnostic.code))
      .toContain('subgraph.lifecycle.stalePlan')
    expect(incident.session.doc.graphs.g1).toBeUndefined()
    expect(incident.conn.log).toHaveLength(1)
  })

  it.each([
    { case: 'authorized flatten replay succeeds after an unrelated foreign op' },
    { case: 'unrelated flatten replay survives an unavailable live resolver', checkResolver: true },
    { case: 'caller mutation cannot change the owned flatten replay invocation', mutateCaller: true },
  ])('$case', async ({ checkResolver, mutateCaller }) => {
    const innerSchema = {
      type: 'X', displayName: 'X', category: 'test', source: 'v3' as const, isOutputNode: false,
      body: [
        { kind: 'input' as const, id: 'value', type: { kind: 'concrete' as const, name: 'X' }, optional: true,
          widget: { widgetType: 'INT', options: {}, controller: 'after_generate' as const } },
        { kind: 'input' as const, id: 'in', type: { kind: 'concrete' as const, name: 'X' }, optional: true },
      ],
    }
    const liveResolver = (type: string) => type === 'X' ? innerSchema : undefined
    const flattenDoc = () => doc({
      g0: graph({
        id: 'g0',
        nodes: {
          occurrence: {
            ...node('occurrence', '#body'),
            values: { input: 7 },
            controllers: { input: 'fixed' },
          },
          unrelated: node('unrelated'),
        },
        boundary: boundaryOf(
          [
            { id: 'unrelatedBoundary', binds: { kind: 'port', node: asNodeId('unrelated'), port: 'in' as never } },
            { id: 'incidentBoundary', binds: { kind: 'port', node: asNodeId('occurrence'), port: 'wired' as never } },
          ],
          [],
        ),
        actorCursors: { peer: 1000 },
      }),
      body: graph({
        id: 'body',
        nodes: { innerPrimary: node('innerPrimary'), innerAdditional: node('innerAdditional') },
        boundary: boundaryOf(
          [
            {
              id: 'input', promoted: true,
              binds: { kind: 'port', node: asNodeId('innerPrimary'), port: 'value' as never },
              alsoBinds: [{ kind: 'port', node: asNodeId('innerAdditional'), port: 'value' as never }],
            },
            {
              id: 'wired',
              binds: { kind: 'port', node: asNodeId('innerPrimary'), port: 'in' as never },
              alsoBinds: [{ kind: 'port', node: asNodeId('innerAdditional'), port: 'in' as never }],
            },
          ],
          [],
        ),
        nextOrdinal: 1,
      }),
    })
    const invocation = (document: WorkflowDocument) => {
      const schemaPlan = planFlattenBoundaryRoutes(
        document.graphs.body!,
        liveResolver,
        document.graphs.g0!.nodes.occurrence!,
        document.graphs.g0!,
      )
      const planEvidence = {
        boundaryPlan: schemaPlan.boundaryPlan,
        statePlan: schemaPlan.statePlan,
        schemaPlanDigest: schemaPlan.schemaPlanDigest,
      }
      return {
        command: 'subgraph.flatten',
        params: {
        graphId: 'g0',
        instancePath: [],
        nodeId: 'occurrence',
        placementCenter: { x: 50, y: 40 },
        resolvedGeometry: {
          occurrence: { id: 'occurrence', kind: 'node', x: 0, y: 0, width: 100, height: 80 },
          body: [
            { id: 'innerPrimary', kind: 'node', x: 0, y: 0, width: 140, height: 80 },
            { id: 'innerAdditional', kind: 'node', x: 180, y: 0, width: 140, height: 80 },
          ],
        },
          boundaryPlan: schemaPlan.boundaryPlan as unknown as Json,
          statePlan: schemaPlan.statePlan as unknown as Json,
          schemaSnapshot: schemaPlan.schemaSnapshot as unknown as Json,
          schemaPlanDigest: schemaPlan.schemaPlanDigest,
          selectionFingerprint: lifecycleFlattenFingerprint(document, 'g0', 'occurrence', planEvidence)!,
        },
      }
    }

    let resolverMayRun = true
    const resolverFactory = () => {
      if (!resolverMayRun) throw new Error('live resolver must not run during shared replay')
      return liveResolver
    }
    const unrelated = await makeShared('actorA', flattenDoc(), resolverFactory)
    const unrelatedGate = deferred()
    unrelated.conn.postHook = () => unrelatedGate.promise
    const callerInvocation = invocation(unrelated.session.doc)
    expect(unrelated.session.dispatch(callerInvocation).ok).toBe(true)
    await until(() => unrelated.conn.postedOps.length === 1, 'flatten POST held')
    if (mutateCaller) {
      callerInvocation.params.schemaPlanDigest = 'caller-mutated'
      callerInvocation.params.statePlan = { status: 'refused' } as unknown as Json
    }
    resolverMayRun = !checkResolver
    unrelated.conn.appendForeign('peer', [
      { op: 'add', path: ['graphs', 'g0', 'boundary', 'body', 0, 'displayName'], value: 'peer edit' },
    ])
    unrelatedGate.resolve()
    await unrelated.session.settle()
    expect(unrelated.conflicts).toEqual([])
    expect(unrelated.session.doc.graphs.g0!.nodes.occurrence).toBeUndefined()
    for (const id of ['n0-actorA', 'n1-actorA']) {
      expect(unrelated.session.doc.graphs.g0!.nodes[id]).toMatchObject({ type: 'X' })
      expect(unrelated.session.doc.graphs.g0!.nodes[id]!.values).toEqual({ value: 7 })
      expect(unrelated.session.doc.graphs.g0!.nodes[id]!.controllers).toEqual({ value: 'fixed' })
    }
    expect(boundaryItems(unrelated.session.doc.graphs.g0!.boundary, 'inputs')[1]!.binds).toEqual({
      kind: 'port', node: 'n1-actorA', port: 'in',
    })
    expect(boundaryItems(unrelated.session.doc.graphs.g0!.boundary, 'inputs')[1]!.alsoBinds).toEqual([{
      kind: 'port', node: 'n0-actorA', port: 'in',
    }])
    expect(unrelated.session.doc.graphs.body).toBeDefined()
    expect(unrelated.conn.log).toHaveLength(2)
    expect(unrelated.conn.postedOps).toHaveLength(2)

    const incident = await makeShared('actorA', flattenDoc(), () => liveResolver)
    const incidentGate = deferred()
    incident.conn.postHook = () => incidentGate.promise
    expect(incident.session.dispatch(invocation(incident.session.doc)).ok).toBe(true)
    await until(() => incident.conn.postedOps.length === 1, 'stale flatten POST held')
    incident.conn.appendForeign('peer', [
      { op: 'add', path: ['surfaces'], value: {
        panel: {
          id: 'panel',
          type: 'core.modePanel',
          config: { bindings: [{ kind: 'node', graphId: 'g0', nodeId: 'occurrence' }] },
        },
      } },
    ])
    incidentGate.resolve()
    await incident.session.settle()
    expect(incident.conflicts).toHaveLength(1)
    expect(incident.conflicts[0]!.during).toBe('rebase')
    expect(incident.conflicts[0]!.diagnostics.map((diagnostic) => diagnostic.code))
      .toContain('subgraph.lifecycle.stalePlan')
    expect(incident.session.doc.graphs.g0!.nodes.occurrence).toBeDefined()
    expect(incident.conn.log).toHaveLength(1)
  })

  it('rejects nested batches loudly without publishing', async () => {
    const { conn, session } = await makeShared()
    const nested = session.dispatch({
      command: 'batch',
      params: { invocations: [{ command: 'batch', params: { invocations: [addNode] } }] },
    })
    expect(nested.ok).toBe(false)
    if (!nested.ok) expect(nested.diagnostics[0]!.code).toBe('batch.nested')
    expect(conn.postedOps).toEqual([])
  })

  it('predicts the first actor-scoped node id before an actor cursor exists', async () => {
    const { session } = await makeShared('actorA')
    const predicted = session.predictedNodeId('g0')
    expect(predicted).toBe('n0-actorA')
    expect(session.dispatch(addNode).ok).toBe(true)
    expect(session.doc.graphs.g0!.nodes[predicted!]).toBeDefined()
  })

  it('predicts from its own cursor when remote cursors and nextOrdinal diverge', async () => {
    const document = doc({
      g0: graph({
        id: 'g0',
        nextOrdinal: 700,
        nodes: { 'n39-peer': node('n39-peer') },
        actorCursors: { peer: 40, actorA: 7 },
      }),
    })
    const { session } = await makeShared('actorA', document)
    const predicted = session.predictedNodeId('g0')
    expect(predicted).toBe('n7-actorA')
    expect(session.dispatch(addNode).ok).toBe(true)
    expect(session.doc.graphs.g0!.nodes[predicted!]).toBeDefined()
    expect(session.predictedNodeId('missing')).toBeUndefined()
  })

  it('rejects a snapshot that fails document load', async () => {
    const conn = new FakeConnection({ format: 'nonsense' })
    await expect(connectSharedSession(conn, coreCommandRegistry())).rejects.toThrow(
      /snapshot failed to load/,
    )
  })

  it('dispatch is optimistic: document updates before the server answers', async () => {
    const { conn, session } = await makeShared()
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    const out = session.dispatch(addNode)
    expect(out.ok).toBe(true)
    expect(nodeIds(session)).toHaveLength(3)
    expect(session.revision).toBe(1) // optimistic: confirmed 0 + pending 1
    gate.resolve()
    await session.settle()
    expect(session.revision).toBe(1) // confirmed 1 + pending 0
  })

  it('stamps its actorId on every invocation: minted ids are actor-scoped', async () => {
    const { session } = await makeShared('actorA')
    session.dispatch(addNode)
    await session.settle()
    const minted = nodeIds(session).find((id) => !['n1', 'n2'].includes(id))
    expect(minted).toMatch(/-actorA$/)
  })

  it('exposes allocationActor so external planners mint the ids dispatch will allocate', async () => {
    const document = {
      ...baseDoc(),
      view: { graphs: { g0: { nodes: { n1: { position: { x: 0, y: 0 } }, n2: { position: { x: 50, y: 0 } } } } } },
    }
    const { session } = await makeShared('actorA', document)
    expect(session.allocationActor).toBe('actorA')
    const envelope = JSON.parse(JSON.stringify(
      serializeSelection(session.doc, 'g0', { nodes: ['n1'], reroutes: [] }),
    )) as DinksterClipboardEnvelope
    // Planned with the session's allocation scope, the plan's ids match the
    // dispatch allocation: the connected-paste batch's dynamic.compact steps
    // find their nodes and the batch commits.
    const plan = planClipboardPaste(session.doc, 'g0', envelope, { x: 5, y: 5 }, session.allocationActor, true)!
    expect(session.dispatch(plan.invocation).ok).toBe(true)
    await session.settle()
    expect(plan.nodeIds.every((id) => session.doc.graphs.g0!.nodes[id] !== undefined)).toBe(true)
    // Planned without the actor, the predicted plain ids diverge from the
    // actor-scoped allocation, so the batch's dynamic.compact steps name
    // nodes that never exist and the batch is refused atomically.
    const unscoped = planClipboardPaste(session.doc, 'g0', envelope, { x: 15, y: 15 }, undefined, true)!
    const docBefore = session.doc
    const revisionBefore = session.revision
    expect(session.dispatch(unscoped.invocation).ok).toBe(false)
    // The refusal is atomic: nothing from the batch landed.
    expect(session.doc).toBe(docBefore)
    expect(session.revision).toBe(revisionBefore)
  })

  it('acks through the WS echo arriving before the POST response, emitting once', async () => {
    const { conn, session, ops } = await makeShared('actorA')
    // wsAuto emits the echo synchronously inside postOp, before the response.
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ actorId: 'actorA', baseRevision: 0, revision: 1, origin: 'node.setTitle' })
    expect(conn.postedOps).toHaveLength(1)
    expect(session.revision).toBe(1)
  })

  it('acks through the POST response when the WS is silent', async () => {
    const { conn, session, ops } = await makeShared('actorA')
    conn.wsAuto = false
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    expect(ops).toHaveLength(1)
    expect(session.revision).toBe(1)
    // Late WS echo of the same op is a duplicate: ignored, not re-applied.
    conn.emit({ kind: 'op', op: conn.log[0]! })
    expect(ops).toHaveLength(1)
    expect(session.revision).toBe(1)
  })

  it('applies a foreign op: document advances, feed emits origin remote', async () => {
    const { conn, session, ops } = await makeShared()
    conn.appendForeign('peer', foreignAddNode('n9-peer'))
    expect(nodeIds(session)).toContain('n9-peer')
    expect(session.revision).toBe(1)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ actorId: 'peer', revision: 1, origin: 'remote' })
  })

  it.each(['buffered descriptor', 'known HTTP revision'] as const)('catches up past the snapshot from a %s', async (baseline) => {
    const conn = new FakeConnection(baseDoc())
    conn.appendForeign('peer', foreignAddNode('n9-peer'), false) // pre-join op; snapshot stays at 0
    const subscribe = conn.onEvent.bind(conn)
    const pending: CollabConnectionEvent[] = baseline === 'buffered descriptor'
      ? [{ kind: 'connected', descriptor: conn.descriptor() }] : []
    conn.onEvent = (listener) => {
      const off = subscribe(listener)
      for (const e of pending.splice(0)) listener(e)
      return off
    }
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      actorId: 'actorA',
      onListenerError: () => {},
    })
    if (baseline === 'known HTTP revision') await session.settle(conn.descriptor().revision)
    else await until(() => session.revision === 1 && session.status.get() === 'live', 'catch-up to the pre-join op')
    expect(session.revision).toBe(1)
    expect(session.status.get()).toBe('live')
    expect(nodeIds(session)).toContain('n9-peer')
    session.close()
  })

  it('a session_closed replayed synchronously at subscription closes the session cleanly', async () => {
    const conn = new FakeConnection(baseDoc())
    const subscribe = conn.onEvent.bind(conn)
    let detached = 0
    conn.onEvent = (listener) => {
      const off = subscribe(listener)
      listener({ kind: 'session-closed' }) // delivered mid-constructor
      return () => {
        detached += 1
        off()
      }
    }
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      actorId: 'actorA',
      onListenerError: () => {},
    })
    expect(session.status.get()).toBe('closed')
    expect(conn.closed).toBe(true)
    // The close ran BEFORE the constructor assigned the unsubscribe; the
    // constructor must detach the late-assigned listener itself, exactly
    // once (a repeated close is idempotent, not a double-detach).
    expect(detached).toBe(1)
    session.close()
    expect(detached).toBe(1)
  })

  it.each([false, true].flatMap((batch) => [undefined, false, true].map((unfolded) => ({ batch, unfolded }))))('preserves editor folds through a wire arrival and shared rebase (batch=$batch, unfolded=$unfolded)', async ({ batch, unfolded }) => {
    const schema: NodeSchema = { type: 'KSampler', displayName: 'Editor', category: '', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'curve', optional: true, type: { kind: 'concrete', name: 'CURVE' },
        widget: { widgetType: 'CURVE', options: { unfolded: true } } }] }
    let available = true
    const initial = baseDoc()
    const editor = unfolded === undefined ? undefined : { unfolded }
    const size = { width: 360, height: 420 }
    const { conn, session } = await makeShared('actorA', {
      ...initial, view: { graphs: { g0: { nodes: { n2: { size, ...(editor === undefined ? {} : { editors: { curve: editor } }) } } } } },
    }, () => () => available ? schema : undefined)
    const gate = deferred()
    conn.postHook = () => { conn.postHook = undefined; return gate.promise }
    const connect = { command: 'link.connect', params: { graphId: 'g0',
      from: { node: 'n1', port: 'out' }, to: { node: 'n2', port: 'curve' } } }
    expect(session.dispatch(batch ? { command: 'batch', params: { invocations: [connect] } } : connect).ok).toBe(true)
    expect(session.doc.view.graphs.g0?.nodes.n2?.editors?.curve).toEqual(editor)
    await until(() => conn.postedOps.length === 1)
    available = false
    conn.appendForeign('peer', foreignAddNode('n9-peer'))
    expect(session.doc.view.graphs.g0?.nodes.n2?.editors?.curve).toEqual(editor)
    gate.resolve()
    await session.settle()
    expect(session.doc.view.graphs.g0?.nodes.n2?.editors?.curve).toEqual(editor)
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.view.graphs.g0?.nodes.n2?.editors?.curve).toEqual(editor)
    expect(session.redo()).toBe(true)
    await session.settle()
    expect(session.doc.view.graphs.g0?.nodes.n2?.editors?.curve).toEqual(editor)
    expect(session.doc.view.graphs.g0?.nodes.n2?.size).toEqual(size)
    session.close()
  })

  it('rebases manual occurrence counts without overriding newly known incoming lengths', async () => {
    const list = { kind: 'list' as const, element: { kind: 'concrete' as const, name: 'STRING' } }
    const source: NodeSchema = { type: 'Texts', displayName: 'Texts', category: '', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'texts', type: list, optional: false, widget: { widgetType: 'LIST', options: {}, default: [] } }] }
    const unpack: NodeSchema = { type: 'Unpack', displayName: 'Unpack', category: '', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'list', type: list, optional: true },
        { kind: 'input', id: 'count', type: { kind: 'concrete', name: 'INT' }, optional: false, listCountOf: 'list',
          widget: { widgetType: 'INT', options: { min: 0, max: 512 }, default: 0 } }] }
    const resolve = (type: string) => type === source.type ? source : type === unpack.type ? unpack : undefined
    const owner = { instancePath: [asNodeId('left')], node: asNodeId('inner') }
    const key = occurrenceKey(owner)
    const initial = doc({ g0: graph({ id: 'g0', nodes: {
      left: node('left', '#g1'), right: node('right', '#g1'),
      source: { ...node('source', 'Texts'), values: { texts: ['a', 'b', 'c'] } },
    } }), g1: graph({ id: 'g1', nodes: { inner: node('inner', 'Unpack') },
      boundary: boundaryOf([{ id: asPortId('list'), binds: { kind: 'port', node: asNodeId('inner'), port: asPortId('list') } }], []) }) })
    for (const { known, introduced } of [{ known: false, introduced: false }, { known: true, introduced: false }, { known: true, introduced: true }]) {
      let available = true
      const start = introduced ? { ...initial, graphs: { ...initial.graphs, g0: { ...initial.graphs.g0!, nodes: {
        left: initial.graphs.g0!.nodes.left!, right: initial.graphs.g0!.nodes.right!,
      } } } } : initial
      const { conn, session, conflicts } = await makeShared('actorA', start, () => (type) => available ? resolve(type) : undefined)
      const gate = deferred()
      conn.postHook = () => { conn.postHook = undefined; return gate.promise }
      expect(session.dispatch({ command: 'occurrence.setListCount', params: { graphId: 'g1', nodeId: 'inner',
        instancePath: ['left'], inputId: 'count', value: 2 } }).ok).toBe(true)
      expect(session.doc.occurrenceListCounts?.[key]?.counts.count).toBe(2)
      await until(() => conn.postedOps.length === 1)
      const foreign = createLocalSession(start, coreCommandRegistry([], resolve), { schemaResolverFor: () => resolve })
      let patch: readonly WirePatchOp[] = []
      foreign.onOp((op) => { patch = op.patch })
      const connect = { command: 'link.connect', params: { graphId: 'g0',
        from: { node: introduced ? 'n100' : 'source', tap: 'texts' }, to: { node: 'left', port: 'list' } } }
      expect(foreign.dispatch(introduced ? { command: 'batch', params: { invocations: [
        { command: 'node.add', params: { graphId: 'g0', type: 'Texts', values: { texts: ['a', 'b', 'c'] }, position: { x: 0, y: 0 } } },
        connect,
      ] } } : known ? connect : setTitle('right', 'Peer title')).ok).toBe(true)
      available = false
      conn.appendForeign('peer', [...patch])
      expect(session.doc.occurrenceListCounts?.[key]?.counts.count).toBe(known ? 3 : 2)
      expect(session.doc.graphs.g1).toEqual({ ...initial.graphs.g1, name: known ? initial.graphs.g1!.name : 'Peer title' })
      gate.resolve()
      await session.settle()
      expect(session.doc.occurrenceListCounts?.[key]?.counts.count).toBe(known ? 3 : 2)
      expect(Object.keys(session.doc.occurrenceListCounts ?? {})).toEqual([key])
      expect(conflicts).toHaveLength(introduced ? 1 : 0)
      session.close()
    }
  })

  it('rebases pending intentions over a foreign op and wins the stale-base race', async () => {
    const { conn, session, ops } = await makeShared('actorA')
    const gate = deferred()
    conn.postHook = (op) => {
      conn.postHook = undefined
      return gate.promise
    }
    session.dispatch(setTitle('n1', 'mine'))
    // Submission starts on a microtask (single-flight marker first), so wait
    // for the POST to actually be in flight before racing it.
    await until(() => conn.postedOps.length === 1, 'first POST in flight')
    // Foreign op lands while our POST is in flight: rebase re-executes the
    // pending intention; the in-flight POST answers 409 stale-base.
    conn.appendForeign('peer', foreignAddNode('n9-peer'))
    expect(nodeIds(session)).toContain('n9-peer') // rebase kept optimistic edit on top
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('mine')
    gate.resolve()
    await session.settle()
    expect(session.revision).toBe(2)
    expect(ops.map((o) => [o.revision, o.origin])).toEqual([
      [1, 'remote'],
      [2, 'node.setTitle'],
    ])
    // The resubmission used a FRESH opId (the rebase re-minted it): reusing
    // the old one would collide with the server's idempotent-resubmit dedup.
    expect(conn.postedOps).toHaveLength(2)
    expect(conn.postedOps[1]!.opId).not.toBe(conn.postedOps[0]!.opId)
    expect(conn.postedOps[1]!.baseRevision).toBe(1)
  })

  it('drops a pending intention the rebase can no longer execute and surfaces the conflict', async () => {
    const { conn, session, conflicts } = await makeShared('actorA')
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    session.dispatch(setTitle('n2', 'doomed'))
    conn.appendForeign('peer', foreignRemoveNode('n2'))
    gate.resolve()
    await session.settle()
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.during).toBe('rebase')
    expect(conflicts[0]!.invocation.command).toBe('node.setTitle')
    expect(nodeIds(session)).toEqual(['n1'])
    expect(session.revision).toBe(1) // only the foreign op; nothing of ours shipped
  })

  it('drops image.applyAsset when a concurrent edit replaces its source AssetRef', async () => {
    const resolve = () => (type: string) => type === imageSchema.type ? imageSchema : undefined
    const { conn, session, conflicts } = await makeShared('actorA', imageDoc(), resolve, resolve())
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    expect(session.dispatch(applyImage).ok).toBe(true)
    await until(() => conn.postedOps.length === 1, 'image apply POST in flight')
    conn.appendForeign('actorB', [{
      op: 'replace',
      path: ['graphs', 'g0', 'nodes', 'image', 'values', 'image'],
      value: imageRef(IMAGE_FOREIGN, 'foreign.png'),
    }])
    gate.resolve()
    await session.settle()
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.during).toBe('rebase')
    expect(conflicts[0]!.invocation.command).toBe('image.applyAsset')
    expect(conflicts[0]!.diagnostics.map((diagnostic) => diagnostic.code)).toContain('image.sourceChanged')
    expect(session.doc.graphs.g0!.nodes.image!.values.image).toEqual(imageRef(IMAGE_FOREIGN, 'foreign.png'))
    expect(session.revision).toBe(1)
  })

  it('keeps the pending FIFO across remote interleaving: both local ops land in order', async () => {
    const { conn, session, ops } = await makeShared('actorA')
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    session.dispatch(setTitle('n1', 'one'))
    session.dispatch(setTitle('n2', 'two'))
    conn.appendForeign('peer', foreignAddNode('n9-peer'))
    gate.resolve()
    await session.settle()
    expect(session.revision).toBe(3)
    expect(ops.map((o) => [o.revision, o.origin])).toEqual([
      [1, 'remote'],
      [2, 'node.setTitle'],
      [3, 'node.setTitle'],
    ])
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('one')
    expect((session.doc.graphs.g0!.nodes.n2 as { title?: string }).title).toBe('two')
  })

  it('transforms a pending text splice over a foreign splice to preserve both edits', async () => {
    const { conn, session } = await makeShared('actorA', textDoc())
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    expect(session.dispatch(spliceText(5, 0, '!')).ok).toBe(true)
    await until(() => conn.postedOps.length === 1, 'text splice POST in flight')
    conn.appendForeign('actorB', replaceText('Xhello'))
    expect(session.doc.graphs.g0!.nodes.n1!.values.prompt).toBe('Xhello!')
    gate.resolve()
    await session.settle()
    expect(session.doc.graphs.g0!.nodes.n1!.values.prompt).toBe('Xhello!')
    expect(conn.log).toHaveLength(2)
  })

  it('transforms a FIFO of pending typing intentions with an old-document cursor', async () => {
    const { conn, session } = await makeShared('actorA', textDoc('abc'))
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    expect(session.dispatch(spliceText(3, 0, '1')).ok).toBe(true)
    expect(session.dispatch(spliceText(4, 0, '2')).ok).toBe(true)
    expect(session.dispatch(spliceText(5, 0, '3')).ok).toBe(true)
    await until(() => conn.postedOps.length === 1, 'typing POST in flight')
    conn.appendForeign('actorB', replaceText('Xabc'))
    expect(session.doc.graphs.g0!.nodes.n1!.values.prompt).toBe('Xabc123')
    gate.resolve()
    await session.settle()
    expect(session.doc.graphs.g0!.nodes.n1!.values.prompt).toBe('Xabc123')
    expect(conn.log).toHaveLength(4)
  })

  it('keeps whole-value clobber semantics for node.setValue during rebase', async () => {
    const { conn, session } = await makeShared('actorA', textDoc())
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    expect(session.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'n1', inputId: 'prompt', value: 'mine' },
    }).ok).toBe(true)
    await until(() => conn.postedOps.length === 1, 'setValue POST in flight')
    conn.appendForeign('actorB', replaceText('theirs'))
    expect(session.doc.graphs.g0!.nodes.n1!.values.prompt).toBe('mine')
    gate.resolve()
    await session.settle()
    expect(session.doc.graphs.g0!.nodes.n1!.values.prompt).toBe('mine')
  })

  it('transforms a pending text splice over a snapshot resync document', async () => {
    const { conn, session } = await makeShared('actorA', textDoc())
    expect(session.dispatch(spliceText(5, 0, '!')).ok).toBe(true)
    conn.snapshotDoc = textDoc('Xhello')
    conn.snapshotRevision = 1
    conn.revision = 1
    conn.emit({
      kind: 'op',
      op: {
        opId: 'actorB#bad',
        actorId: 'actorB',
        baseRevision: 0,
        revision: 1,
        patch: [{ op: 'move', path: ['x'], value: 1 } as unknown as WirePatchOp],
        timestamp: 1,
      },
    })
    await until(() => session.status.get() === 'live' && conn.log.length === 1, 'snapshot rebase and submit')
    await session.settle()
    expect(session.doc.graphs.g0!.nodes.n1!.values.prompt).toBe('Xhello!')
    expect(session.revision).toBe(2)
  })

  it('refuses edits locally once edit right is withdrawn, and the session stays live', async () => {
    const { conn, session, conflicts, errors } = await makeShared('actorA')
    conn.viewOnly = true
    expect(session.dispatch(setTitle('n1', 'refused')).ok).toBe(true)
    await until(() => conflicts.length === 1, 'server refusal')
    expect(session.status.get()).toBe('live')
    expect(session.canEdit.get()).toBe(false)
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBeUndefined()
    const posted = conn.postedOps.length
    const local = session.dispatch(setTitle('n2', 'refused locally'))
    expect(local.ok).toBe(false)
    expect(local.ok ? [] : local.diagnostics.map((d) => d.code)).toEqual(['session.viewOnly'])
    expect(conn.postedOps).toHaveLength(posted)
    conn.viewOnly = false
    conn.emit({ kind: 'session-permissions', canEdit: true })
    expect(session.dispatch(setTitle('n2', 'kept')).ok).toBe(true)
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n2 as { title?: string }).title).toBe('kept')
    expect(errors).toEqual([])
  })

  it('applies a confirmed rename at once, unless a newer title arrived while it was in flight', async () => {
    const { conn, session } = await makeShared('actorA')
    await session.rename('Mine', async (title) => ({ title }))
    expect(session.title.get()).toBe('Mine')
    // Another participant renames while this rename's response is on its way;
    // the host's frames then carry both titles in its order.
    await session.rename('Mine again', async (title) => {
      conn.emit({ kind: 'session-title', title })
      conn.emit({ kind: 'session-title', title: 'Theirs, later' })
      return { title }
    })
    expect(session.title.get()).toBe('Theirs, later')
  })

  it('drops an intention the server refuses, keeps the ones queued after it, and stays live', async () => {
    const { conn, session, conflicts } = await makeShared('actorA')
    const refusal = 'Sampler: steps = 12000 refused. Allowed: 1 to 10000. Nothing stored.'
    conn.refuse = (op) => (JSON.stringify(op.patch).includes('"n1"') ? refusal : undefined)
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    session.dispatch(setTitle('n1', 'refused'))
    await until(() => conn.postedOps.length === 1, 'first POST in flight')
    session.dispatch(setTitle('n2', 'kept'))
    gate.resolve()
    await session.settle()
    expect(session.status.get()).toBe('live')
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.during).toBe('refused')
    expect(conflicts[0]!.invocation.command).toBe('node.setTitle')
    expect(conflicts[0]!.diagnostics[0]!.message).toBe(refusal)
    const nodes = session.doc.graphs.g0!.nodes as Record<string, { title?: string }>
    expect(nodes.n1!.title).toBeUndefined()
    expect(nodes.n2!.title).toBe('kept')
    // The refused op is posted once and never retried; only the kept one is stored.
    expect(conn.postedOps.filter((op) => JSON.stringify(op.patch).includes('"n1"'))).toHaveLength(1)
    expect(conn.log.map((op) => op.patch)).toEqual([
      [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n2', 'title'], value: 'kept' }],
    ])
    // Its history record went with it: one undo takes back the kept edit, and nothing is left.
    expect(session.undo()).toBe(true)
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n2 as { title?: string }).title).toBeUndefined()
    expect(session.undo()).toBe(false)
  })

  it('retries a transport failure idempotently with the SAME opId', async () => {
    const { conn, session } = await makeShared('actorA')
    let failed = false
    conn.postHook = () => {
      if (!failed) {
        failed = true
        throw new Error('network down')
      }
      conn.postHook = undefined
    }
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    expect(conn.postedOps).toHaveLength(2)
    expect(conn.postedOps[1]!.opId).toBe(conn.postedOps[0]!.opId)
    expect(session.revision).toBe(1)
  })

  it('repairs a WS gap through HTTP catch-up without loss or duplication', async () => {
    const { conn, session, ops } = await makeShared()
    conn.appendForeign('peer', foreignAddNode('n8-peer'), false) // missed (reconnect window)
    conn.appendForeign('peer', foreignAddNode('n9-peer')) // delivered: reveals the gap
    await until(() => session.revision === 2, 'catch-up to revision 2')
    expect(nodeIds(session)).toEqual(expect.arrayContaining(['n8-peer', 'n9-peer']))
    expect(ops.map((o) => o.revision)).toEqual([1, 2])
    expect(session.status.get()).toBe('live')
  })

  it('catches up from the reconnect descriptor baseline', async () => {
    const { conn, session } = await makeShared()
    conn.appendForeign('peer', foreignAddNode('n8-peer'), false)
    conn.appendForeign('peer', foreignAddNode('n9-peer'), false)
    conn.emit({ kind: 'disconnected' })
    conn.emit({ kind: 'connected', descriptor: conn.descriptor() })
    await until(() => session.revision === 2, 'catch-up to revision 2')
    expect(nodeIds(session)).toEqual(expect.arrayContaining(['n8-peer', 'n9-peer']))
  })

  it('resyncs from the snapshot when catch-up hits the retention floor (410)', async () => {
    const { conn, session } = await makeShared()
    // Server pruned the log: snapshot is ahead, old ops unavailable.
    conn.snapshotDoc = doc({
      g0: graph({
        id: 'g0',
        nodes: { 'n1': node('n1'), 'n7-peer': node('n7-peer') },
        actorCursors: { peer: 1000 },
      }),
    })
    conn.snapshotRevision = 7
    conn.revision = 7
    conn.retentionFloor = 7
    conn.emit({ kind: 'connected', descriptor: conn.descriptor() })
    await until(() => session.revision === 7, 'resync to revision 7')
    expect(nodeIds(session)).toEqual(['n1', 'n7-peer'])
    expect(session.status.get()).toBe('live')
  })

  it('rejects a malformed foreign op and resyncs instead of applying it', async () => {
    const { conn, session, ops } = await makeShared()
    conn.snapshotDoc = baseDoc()
    conn.snapshotRevision = 1
    conn.emit({
      kind: 'op',
      op: {
        opId: 'peer#1',
        actorId: 'peer',
        baseRevision: 0,
        revision: 1,
        // Dangling-link garbage: applies as JSON but fails the invariant check.
        patch: [{ op: 'remove', path: ['graphs', 'g0'] }],
        timestamp: 1,
      },
    })
    await until(() => session.revision === 1 && session.status.get() === 'live', 'resync')
    expect(nodeIds(session)).toEqual(['n1', 'n2']) // snapshot state, not the bad op
    expect(ops.filter((o) => o.origin === 'remote')).toHaveLength(0)
  })

  it.each([
    ['unknown key', { kind: 'map', surprise: true }],
    ['legacy outputModes', { kind: 'map', outputModes: { items: 'gather' } }],
    ['wrong binding type', { kind: 'map', binding: 17 }],
    ['non-numeric maxIterations', { kind: 'map', maxIterations: 'unbounded' }],
    ['malformed output role', { kind: 'fold', statePorts: ['state'], outputRoles: { result: { kind: 'state' } } }],
  ])('rejects a foreign op with malformed region shape and resyncs: %s', async (_label, region) => {
    const { conn, session, ops } = await makeShared()
    conn.snapshotDoc = baseDoc()
    conn.snapshotRevision = 1
    conn.emit({
      kind: 'op',
      op: {
        opId: 'peer#1',
        actorId: 'peer',
        baseRevision: 0,
        revision: 1,
        patch: [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'region'], value: region as Json }],
        timestamp: 1,
      },
    })
    await until(() => session.revision === 1 && session.status.get() === 'live', 'region shape resync')
    expect(session.doc.graphs.g0!.nodes.n1!.region).toBeUndefined()
    expect(ops.filter((o) => o.origin === 'remote')).toHaveLength(0)
  })

  it('resyncs and resubmits when the server says the patch does not apply', async () => {
    const { conn, session } = await makeShared()
    conn.diverging = 1
    conn.snapshotDoc = doc({ g0: graph({ id: 'g0', nodes: { n1: node('n1'), n2: node('n2'), n3: node('n3') } }) })
    session.dispatch(setTitle('n1', 'mine'))
    await until(() => session.status.get() === 'live' && session.revision === 1, 'resync and resubmit')
    await session.settle()
    expect(nodeIds(session)).toContain('n3') // the server's document, not this client's
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('mine')
  })

  it('re-executes a refused edit on a folded snapshot: a patch-conflict stored nothing', async () => {
    const { conn, session, conflicts } = await makeShared()
    // A peer's commit reached the server but not this client, and the server
    // folded it into its snapshot past the retained tail.
    conn.appendForeign('peer', foreignAddNode('n3'), false)
    conn.snapshotDoc = doc({ g0: graph({ id: 'g0', nodes: { n1: node('n1'), n2: node('n2'), n3: node('n3') } }) })
    conn.snapshotRevision = 1
    conn.retentionFloor = 1
    conn.diverging = 1
    session.dispatch(setTitle('n1', 'mine'))
    await until(() => session.status.get() === 'live' && session.revision === 2, 'resubmitted on the fold')
    await session.settle()
    expect(conflicts).toEqual([])
    expect(conn.log.map((op) => op.actorId)).toEqual(['peer', 'actorA'])
    expect(nodeIds(session)).toContain('n3')
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('mine')
  })

  it('drops an intention the server refuses as patch-conflict again on its own document', async () => {
    const { conn, session, conflicts } = await makeShared()
    conn.diverging = 2
    const joinFetches = conn.snapshotFetches
    session.dispatch(setTitle('n1', 'mine'))
    await until(() => conflicts.length === 1, 'second refusal drops the intention')
    await session.settle()
    expect(conflicts[0]!.during).toBe('refused')
    expect(conflicts[0]!.diagnostics[0]!.code).toBe('session.refused.patch-conflict')
    expect(conn.postedOps).toHaveLength(2)
    expect(conn.snapshotFetches - joinFetches).toBe(1)
    expect(session.status.get()).toBe('live')
    expect(session.doc.graphs.g0!.nodes.n1!.title).not.toBe('mine')
    session.dispatch(setTitle('n1', 'next'))
    await session.settle()
    expect(session.revision).toBe(1)
  })

  it('fails loudly on protocol mismatch: 406 is refusal, never negotiation', async () => {
    const { conn, session, errors } = await makeShared()
    conn.protocolBroken = true
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    expect(session.status.get()).toBe('error')
    expect(errors[0]).toMatch(/protocol version 1 unsupported/)
    const out = session.dispatch(setTitle('n1', 'again'))
    expect(out.ok).toBe(false)
    expect(out.diagnostics[0]!.code).toBe('session.unavailable')
  })

  it('undoes making an occurrence unique and editing its body in one step, but refuses a foreign body edit', async () => {
    const initial = doc({
      g0: graph({ id: 'g0', nodes: { first: node('first', '#body'), second: node('second', '#body') } }),
      body: graph({ id: 'body', nodes: { n1: node('n1') }, boundary: { body: [] } }),
    })
    const { conn, session } = await makeShared('actorA', initial)
    const outcome = session.dispatch({ command: 'batch', params: { invocations: [
      { command: 'occurrence.localize', params: { graphId: 'g0', nodeId: 'first' } },
      { command: 'node.add', params: { graphId: 'g1', type: 'X', position: { x: 10, y: 20 } } },
    ] } })
    expect(outcome.ok).toBe(true)
    await session.settle()
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs).toEqual(initial.graphs)
    expect(session.doc.view).toEqual(initial.view)
    expect(session.redo()).toBe(true)
    await session.settle()
    conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g1', 'nodes', 'n1', 'title'], value: 'Peer edit' }])
    expect(session.undo()).toBe(false)
    expect(session.doc.graphs.g1!.nodes.n1!.title).toBe('Peer edit')
    expect(session.doc.graphs.g0!.nodes.first!.type).toBe('#g1')
    session.close()
  })

  it('undo ships as an ordinary forward op and never rewinds allocation cursors', async () => {
    const { conn, session, ops } = await makeShared('actorA')
    session.dispatch(addNode)
    await session.settle()
    const minted = nodeIds(session).find((id) => !['n1', 'n2'].includes(id))!
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(nodeIds(session)).toEqual(['n1', 'n2'])
    const undoOp = ops[1]!
    expect(undoOp.origin).toBe('session.undo')
    expect(undoOp.revision).toBe(2)
    // Forward-shaped wire ops only: no oldValue, no inverse semantics.
    for (const p of undoOp.patch) expect(p).not.toHaveProperty('oldValue')
    // CO3: the cursor keeps its high-water mark; the next add mints a NEW id.
    const cursorPaths = undoOp.patch.map((p) => p.path.join('/'))
    expect(cursorPaths.every((p) => !p.endsWith('nextOrdinal') && !p.includes('actorCursors'))).toBe(true)
    session.dispatch(addNode)
    await session.settle()
    const reminted = nodeIds(session).find((id) => !['n1', 'n2'].includes(id))!
    expect(reminted).not.toBe(minted)
    expect(session.canRedo).toBe(false) // new dispatch cleared the redo stack
  })

  it('redo replays the forward record as a new op', async () => {
    const { session, ops } = await makeShared('actorA')
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    session.undo()
    await session.settle()
    expect(session.canRedo).toBe(true)
    session.redo()
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('mine')
    expect(ops.map((o) => o.origin)).toEqual(['node.setTitle', 'session.undo', 'session.redo'])
    expect(ops.map((o) => o.revision)).toEqual([1, 2, 3])
  })

  it('drops a history record that no longer applies after a rebase and surfaces the conflict', async () => {
    const { conn, session, conflicts } = await makeShared('actorA')
    session.dispatch(setTitle('n2', 'mine'))
    await session.settle()
    // Peer removes n2: our undo record (un-title n2) can no longer apply.
    conn.appendForeign('peer', foreignRemoveNode('n2'))
    expect(session.canUndo).toBe(false)
    expect(session.historySnapshot().undo).toEqual([])
    expect(session.undo()).toBe(false)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.during).toBe('rebase')
    expect(session.canUndo).toBe(false) // consumed, not retried forever
  })

  it('keeps independent undo history and drops stale redo after foreign edits', async () => {
    const { conn, session } = await makeShared('actorA')
    for (const [node, title] of [['n1', 'first'], ['n2', 'mine'], ['n1', 'second']] as const) {
      expect(session.dispatch(setTitle(node, title)).ok).toBe(true)
      await session.settle()
    }
    conn.appendForeign('peer', [{ op: 'replace', path: ['graphs', 'g0', 'nodes', 'n2', 'title'], value: 'theirs' }])
    expect(session.historySnapshot().undo).toHaveLength(2)
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('first')
    expect(session.undo()).toBe(true)
    await session.settle()
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
    expect(session.doc.graphs.g0!.nodes.n2!.title).toBe('theirs')
    conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'foreign' }])
    expect(session.canRedo).toBe(false)
    expect(session.historySnapshot().redo).toEqual([])
    expect(session.redo()).toBe(false)
    expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('foreign')
  })

  it('keeps late initial values in their insertion undo step across intervening edits and shared rebases', async () => {
    for (const shared of [false, true]) {
      const remote = shared ? await makeShared('actorA') : undefined
      const session = remote?.session ?? createLocalSession(baseDoc(), coreCommandRegistry())
      const settle = async () => { await remote?.session.settle() }
      const id = session.predictedNodeId('g0')!
      const historyGroup = { id: 'initial-file' }
      expect(session.dispatch({ ...addNode, historyGroup }).ok).toBe(true)
      expect(session.dispatch(setTitle('n1', 'unrelated')).ok).toBe(true)
      expect(session.dispatch({ command: 'node.setValue', params: {
        graphId: 'g0', nodeId: id, inputId: 'image', value: imageRef(IMAGE_SOURCE, 'first.png'),
      }, historyGroup: { ...historyGroup, continuation: true } }).ok).toBe(true)
      if (remote) remote.conn.appendForeign('peer', [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n2', 'title'], value: 'peer' }])
      await settle()
      expect(session.doc.graphs.g0!.nodes[id]!.values.image).toEqual(imageRef(IMAGE_SOURCE, 'first.png'))
      expect(session.undo()).toBe(true)
      await settle()
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
      expect(session.doc.graphs.g0!.nodes[id]).toBeDefined()
      expect(session.undo()).toBe(true)
      await settle()
      expect(session.doc.graphs.g0!.nodes[id]).toBeUndefined()
      expect(session.redo()).toBe(true)
      await settle()
      expect(session.doc.graphs.g0!.nodes[id]!.values.image).toEqual(imageRef(IMAGE_SOURCE, 'first.png'))
      expect(session.undo()).toBe(true)
      await settle()
      expect(session.dispatch({ command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'n1', title: 'late' },
        historyGroup: { ...historyGroup, continuation: true } }).ok).toBe(false)
      expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
      if (remote) expect(session.doc.graphs.g0!.nodes.n2!.title).toBe('peer')
      const remoteRevision = remote?.conn.revision
      const completion = await session.prepareDispatchAsync!({ command: 'node.setValue', params: {
        graphId: 'g0', nodeId: id, inputId: 'image', value: imageRef(IMAGE_SOURCE, 'completed.png'),
      }, historyGroup: { ...historyGroup, continuation: true } }, async (document, invocation) => {
        const { historyGroup: _group, ...command } = invocation
        return new DocumentStore(document, coreCommandRegistry()).dispatch(command)
      })
      expect(completion.ok).toBe(true)
      if (!completion.ok) throw new Error('Undone insertion could not complete')
      expect(completion.commit().ok).toBe(true)
      await settle()
      expect(session.doc.graphs.g0!.nodes[id]).toBeUndefined()
      if (remote) expect(remote.conn.revision).toBe(remoteRevision)
      expect(session.redo()).toBe(true)
      await settle()
      expect(session.doc.graphs.g0!.nodes[id]!.values.image).toEqual(imageRef(IMAGE_SOURCE, 'completed.png'))
      expect(session.undo()).toBe(true)
      await settle()
      expect(session.doc.graphs.g0!.nodes[id]).toBeUndefined()
      for (const undone of [0, 1, 2]) {
        expect(session.dispatch({ ...setTitle('n1', 'first'), historyGroup: { id: 'title' } }).ok).toBe(true)
        expect(session.dispatch(setTitle('n1', 'second')).ok).toBe(true)
        for (let index = 0; index < undone; index++) expect(session.undo()).toBe(true)
        await settle()
        const titleCompletion = await session.prepareDispatchAsync!({ ...setTitle('n1', 'corrected first'),
          historyGroup: { id: 'title', continuation: true } }, async (document, invocation) => {
          const { historyGroup: _group, ...command } = invocation
          return new DocumentStore(document, coreCommandRegistry()).dispatch(command)
        })
        expect(titleCompletion.ok).toBe(true)
        if (!titleCompletion.ok) throw new Error('Earlier title could not complete')
        expect(titleCompletion.commit().ok).toBe(true)
        if (remote) remote.conn.appendForeign('peer', [{ op: 'replace', path: ['graphs', 'g0', 'nodes', 'n2', 'title'], value: `peer ${undone}` }])
        await settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe(undone === 2 ? undefined : undone === 1 ? 'corrected first' : 'second')
        for (let index = 0; index < undone; index++) {
          expect(session.redo()).toBe(true)
          await settle()
        }
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('second')
        expect(session.undo()).toBe(true)
        await settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('corrected first')
        expect(session.undo()).toBe(true)
        await settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
        expect(session.redo()).toBe(true)
        await settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('corrected first')
        expect(session.redo()).toBe(true)
        await settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('second')
        if (remote) expect(session.doc.graphs.g0!.nodes.n2!.title).toBe(`peer ${undone}`)
        expect(session.undo()).toBe(true)
        expect(session.undo()).toBe(true)
        await settle()
      }
      for (const undoBeforeReply of remote ? [false, true] : []) {
        if (!remote) throw new Error('Shared session required')
        expect(session.dispatch({ ...setTitle('n1', 'first'), historyGroup: { id: 'refused-title' } }).ok).toBe(true)
        expect(session.dispatch(setTitle('n1', 'second')).ok).toBe(true)
        await settle()
        const gate = deferred()
        remote.conn.postHook = () => gate.promise
        remote.conn.refuse = () => { remote.conn.refuse = undefined; return 'Correction refused' }
        const refused = await session.prepareDispatchAsync!({ ...setTitle('n1', 'refused correction'),
          historyGroup: { id: 'refused-title', continuation: true } }, async (document, invocation) => {
          const { historyGroup: _group, ...command } = invocation
          return new DocumentStore(document, coreCommandRegistry()).dispatch(command)
        })
        expect(refused.ok).toBe(true)
        if (!refused.ok) throw new Error('Correction could not be prepared')
        expect(refused.commit().ok).toBe(true)
        if (undoBeforeReply) expect(session.undo()).toBe(true)
        gate.resolve()
        await settle()
        remote.conn.postHook = undefined
        if (!undoBeforeReply) {
          expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('second')
          expect(session.undo()).toBe(true)
          await settle()
        }
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('first')
        expect(session.undo()).toBe(true)
        await settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBeUndefined()
      }
      if (remote) {
        expect(session.dispatch({ ...setTitle('n1', 'first'), historyGroup: { id: 'concurrent-title' } }).ok).toBe(true)
        expect(session.dispatch(setTitle('n1', 'second')).ok).toBe(true)
        await settle()
        const gate = deferred()
        remote.conn.postHook = () => gate.promise
        const completion = await session.prepareDispatchAsync!({ ...setTitle('n1', 'stale correction'),
          historyGroup: { id: 'concurrent-title', continuation: true } }, async (document, invocation) => {
          const { historyGroup: _group, ...command } = invocation
          return new DocumentStore(document, coreCommandRegistry()).dispatch(command)
        })
        if (!completion.ok) throw new Error('Correction could not be prepared')
        expect(completion.commit().ok).toBe(true)
        remote.conn.appendForeign('peer', [{ op: 'replace', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'peer title' }])
        gate.resolve()
        await settle()
        expect(session.doc.graphs.g0!.nodes.n1!.title).toBe('peer title')
        expect(remote.conflicts.some((conflict) => conflict.diagnostics.some((diagnostic) => diagnostic.code === 'history.completion.conflict'))).toBe(true)
      }
      remote?.session.close()
    }
  })

  it('adopts predecessor history across a same-document handoff: undo and redo replay', async () => {
    const local = createLocalSession(baseDoc(), coreCommandRegistry())
    expect(local.dispatch(setTitle('n1', 'first')).ok).toBe(true)
    expect(local.dispatch(setTitle('n2', 'second')).ok).toBe(true)
    expect(local.undo()).toBe(true) // 'second' now sits on the redo stack
    const { session, ops } = await makeShared('actorA', local.doc)
    session.adoptHistory(local.historySnapshot())
    expect(session.canUndo).toBe(true)
    expect(session.canRedo).toBe(true)
    expect(session.redo()).toBe(true)
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n2 as { title?: string }).title).toBe('second')
    expect(session.undo()).toBe(true)
    expect(session.undo()).toBe(true)
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBeUndefined()
    expect((session.doc.graphs.g0!.nodes.n2 as { title?: string }).title).toBeUndefined()
    // Replays ship as ordinary forward ops, exactly like locally-authored history.
    expect(ops.map((o) => o.origin)).toEqual(['session.redo', 'session.undo', 'session.undo'])
    expect(session.canUndo).toBe(false)
  })

  it('drops adopted history on resync like any other history', async () => {
    const local = createLocalSession(baseDoc(), coreCommandRegistry())
    expect(local.dispatch(setTitle('n1', 'first')).ok).toBe(true)
    const { conn, session } = await makeShared('actorA', local.doc)
    session.adoptHistory(local.historySnapshot())
    expect(session.canUndo).toBe(true)
    // Server pruned the log: catch-up hits the retention floor and resyncs.
    conn.snapshotDoc = doc({
      g0: graph({
        id: 'g0',
        nodes: { n1: node('n1'), n2: node('n2'), 'n7-peer': node('n7-peer') },
        actorCursors: { peer: 1000 },
      }),
    })
    conn.snapshotRevision = 7
    conn.revision = 7
    conn.retentionFloor = 7
    conn.emit({ kind: 'connected', descriptor: conn.descriptor() })
    await until(() => session.revision === local.revision + 7, 'resync while preserving the predecessor revision')
    // History records were computed against pre-resync documents.
    expect(session.canUndo).toBe(false)
    expect(session.canRedo).toBe(false)
  })

  it('refuses external dispatch of the reserved session.patch command', async () => {
    const { session } = await makeShared()
    const out = session.dispatch({ command: 'session.patch', params: { ops: [] } })
    expect(out.ok).toBe(false)
    expect(out.diagnostics[0]!.code).toBe('command.reserved')
  })

  it('relays presence both ways without touching the document', async () => {
    const { conn, session } = await makeShared()
    const seen: [string, Json | undefined][] = []
    session.onPresence((actorId, payload) => seen.push([actorId, payload]))
    session.sendPresence({ cursor: { x: 1, y: 2 } })
    expect(conn.sentPresence).toEqual([{ cursor: { x: 1, y: 2 } }])
    conn.emit({ kind: 'presence', actorId: 'peer', payload: { hover: 'n1' } })
    expect(seen).toEqual([['peer', { hover: 'n1' }]])
    expect(session.revision).toBe(0)
  })

  it('closes on the session-closed broadcast and refuses further dispatch', async () => {
    const { conn, session } = await makeShared()
    conn.emit({ kind: 'session-closed' })
    expect(session.status.get()).toBe('closed')
    expect(conn.closed).toBe(true)
    const out = session.dispatch(addNode)
    expect(out.ok).toBe(false)
    expect(out.diagnostics[0]!.code).toBe('session.unavailable')
  })

  it('recovers from stale-base over HTTP when the WS never delivers the winner', async () => {
    const { conn, session } = await makeShared('actorA')
    conn.wsAuto = false
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    session.dispatch(setTitle('n1', 'mine'))
    await until(() => conn.postedOps.length === 1, 'first POST in flight')
    // The winning foreign op is NEVER delivered over the WS (dropped
    // subscriber): the 409 alone must trigger HTTP catch-up.
    conn.appendForeign('peer', foreignAddNode('n9-peer'), false)
    gate.resolve()
    await until(() => conn.log.length === 2 && session.status.get() === 'live', 'catch-up + resubmit')
    await session.settle()
    expect(session.revision).toBe(2)
    expect(nodeIds(session)).toEqual(expect.arrayContaining(['n1', 'n2', 'n9-peer']))
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('mine')
    expect(conn.postedOps).toHaveLength(2)
    expect(conn.postedOps[1]!.opId).not.toBe(conn.postedOps[0]!.opId)
    expect(conn.postedOps[1]!.baseRevision).toBe(1)
  })

  it('queues a resync requested while catch-up is already running', async () => {
    const { conn, session } = await makeShared()
    // Marker snapshot: only a resync can produce this document.
    conn.snapshotDoc = doc({
      g0: graph({ id: 'g0', nodes: { nSnap: node('nSnap') }, actorCursors: { peer: 1000 } }),
    })
    conn.snapshotRevision = 2
    const fetchGate = deferred()
    const origFetchOps = conn.fetchOps.bind(conn)
    conn.fetchOps = async (after) => {
      conn.fetchOps = origFetchOps
      await fetchGate.promise
      return origFetchOps(after)
    }
    conn.appendForeign('peer', foreignAddNode('n8-peer'), false) // missed
    conn.appendForeign('peer', foreignAddNode('n9-peer')) // gap: catch-up starts, blocks on fetchOps
    // Divergence lands MID catch-up: the request must be queued, not lost.
    conn.emit({
      kind: 'op',
      op: {
        opId: 'peer#bad',
        actorId: 'peer',
        baseRevision: 2,
        revision: 3,
        patch: [{ op: 'move', path: ['x'], value: 1 } as unknown as WirePatchOp],
        timestamp: 1,
      },
    })
    fetchGate.resolve()
    await until(
      () => session.status.get() === 'live' && nodeIds(session).includes('nSnap'),
      'queued resync adopts the snapshot',
    )
    expect(session.revision).toBe(2)
    expect(nodeIds(session)).toEqual(['nSnap'])
  })

  it('rejects a malformed server envelope over the WS and resyncs', async () => {
    const { conn, session, ops } = await makeShared()
    conn.snapshotDoc = baseDoc()
    conn.snapshotRevision = 1
    conn.emit({
      kind: 'op',
      op: {
        opId: 'peer#1',
        actorId: '__proto__', // reserved: never a valid actor id
        baseRevision: 0,
        revision: 1,
        patch: foreignAddNode('n9-peer'),
        timestamp: 1,
      },
    })
    await until(() => session.revision === 1 && session.status.get() === 'live', 'resync')
    expect(nodeIds(session)).toEqual(['n1', 'n2']) // snapshot state, nothing adopted
    expect(ops.filter((o) => o.origin === 'remote')).toHaveLength(0)
  })

  it('fails loudly on a descriptor protocol mismatch at reconnect', async () => {
    const { conn, session, errors } = await makeShared()
    conn.emit({
      kind: 'connected',
      descriptor: { ...conn.descriptor(), protocolVersion: 2 },
    })
    expect(session.status.get()).toBe('error')
    expect(errors[0]).toMatch(/protocol version 2 unsupported/)
  })

  it('resyncs when an HTTP acceptance does not match what was submitted', async () => {
    const { conn, session } = await makeShared('actorA')
    conn.wsAuto = false
    const origPostOp = conn.postOp.bind(conn)
    let tampered = false
    conn.postOp = async (op) => {
      conn.postedOps.push(op)
      if (!tampered) {
        tampered = true
        // Byzantine response: right op, impossible revision. Must never be
        // trusted into confirmed state.
        return {
          kind: 'accepted',
          op: { opId: op.opId, actorId: op.actorId, baseRevision: op.baseRevision, revision: 5, patch: op.patch, timestamp: 1 },
        }
      }
      conn.postOp = origPostOp
      return origPostOp(op)
    }
    session.dispatch(setTitle('n1', 'mine'))
    // Wait for the server to actually append the resubmission (session
    // .revision counts optimistic pending ops, so it is 1 immediately).
    await until(() => conn.log.length === 1 && session.status.get() === 'live', 'resync + resubmit')
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('mine')
    expect(session.revision).toBe(1)
    expect(conn.postedOps.length).toBeGreaterThanOrEqual(2)
  })

  it('refuses an undo that would overwrite a foreign edit to the same value', async () => {
    const { conn, session, conflicts } = await makeShared('actorA')
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    // Peer rewrites the SAME title: our undo record's oldValue is stale.
    conn.appendForeign('peer', [
      { op: 'replace', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'theirs' },
    ])
    expect(session.undo()).toBe(false)
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('theirs')
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.during).toBe('rebase')
    expect(conflicts[0]!.diagnostics[0]!.code).toBe('session.history.stale')
    expect(session.canUndo).toBe(false) // dropped, not retried forever
  })

  it('mints distinct opIds across session instances of the same actor', async () => {
    const a = await makeShared('actorA')
    const b = await makeShared('actorA')
    a.session.dispatch(setTitle('n1', 'one'))
    b.session.dispatch(setTitle('n1', 'two'))
    await a.session.settle()
    await b.session.settle()
    // Same actor, same counter position, different instances: the server's
    // idempotency window must never confuse the two.
    expect(a.conn.postedOps[0]!.opId).not.toBe(b.conn.postedOps[0]!.opId)
  })

  it('drops presence carrying an invalid actor id', async () => {
    const { conn, session } = await makeShared()
    const seen: string[] = []
    session.onPresence((actorId) => seen.push(actorId))
    conn.emit({ kind: 'presence', actorId: '__proto__', payload: { hover: 'n1' } })
    conn.emit({ kind: 'presence', actorId: 'peer' })
    expect(seen).toEqual(['peer'])
  })

  it('rewrites a history record whose inverse changed in a rebase: undo restores the foreign value', async () => {
    const { conn, session } = await makeShared('actorA')
    const gate = deferred()
    conn.postHook = () => {
      conn.postHook = undefined
      return gate.promise
    }
    session.dispatch(setTitle('n1', 'mine')) // recorded inverse: REMOVE title (was absent)
    await until(() => conn.postedOps.length === 1, 'first POST in flight')
    // Foreign actor adds the same title first: after the rebase, the correct
    // inverse is replace mine -> theirs, NOT remove.
    conn.appendForeign('peer', [
      { op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'theirs' },
    ])
    gate.resolve()
    await until(() => conn.log.length === 2, 'resubmission accepted')
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('mine')
    // Undo must restore the peer's value, never delete their edit.
    expect(session.undo()).toBe(true)
    await session.settle()
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('theirs')
  })

  it('removes the history record of a pending intention dropped in a rebase', async () => {
    const { conn, session, conflicts } = await makeShared('actorA')
    session.dispatch(setTitle('n2', 'mine'))
    expect(session.canUndo).toBe(true)
    // Peer removes n2 before our intention is even submitted: the rebase
    // drops it, and its undo record must go with it - a stale record would
    // undo state we never ended up authoring.
    conn.appendForeign('peer', foreignRemoveNode('n2'))
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.during).toBe('rebase')
    expect(session.canUndo).toBe(false)
    await session.settle()
    expect(session.revision).toBe(1) // only the foreign op; nothing local survived
  })

  it('honors a connected descriptor baseline announced while a fetchOps page is in flight', async () => {
    const { conn, session } = await makeShared()
    const gate = deferred()
    const origFetchOps = conn.fetchOps.bind(conn)
    conn.fetchOps = async (after) => {
      conn.fetchOps = origFetchOps
      const page = await origFetchOps(after) // page captured BEFORE the new baseline
      await gate.promise
      return page
    }
    conn.appendForeign('peer', foreignAddNode('n7-peer'), false) // missed
    conn.appendForeign('peer', foreignAddNode('n8-peer')) // gap: sync starts, page in flight
    // Reconnect announces a NEWER baseline while the stale page is pending.
    conn.appendForeign('peer', foreignAddNode('n9-peer'), false)
    conn.emit({ kind: 'connected', descriptor: conn.descriptor() }) // revision 3
    gate.resolve()
    await until(() => session.revision === 3 && session.status.get() === 'live', 'sync to the raised target')
    expect(nodeIds(session)).toEqual(expect.arrayContaining(['n7-peer', 'n8-peer', 'n9-peer']))
  })

  it('fetches the retained tail after resyncing from a checkpoint snapshot behind the head', async () => {
    const { conn, session } = await makeShared()
    conn.snapshotDoc = baseDoc()
    conn.snapshotRevision = 5
    conn.revision = 5
    conn.retentionFloor = 5 // ops <= 5 pruned; 6+ retained
    conn.appendForeign('peer', foreignAddNode('n6-peer'), false)
    conn.appendForeign('peer', foreignAddNode('n7-peer'), false)
    conn.emit({ kind: 'connected', descriptor: conn.descriptor() }) // head 7
    await until(() => session.revision === 7 && session.status.get() === 'live', 'snapshot + tail')
    expect(nodeIds(session)).toEqual(expect.arrayContaining(['n6-peer', 'n7-peer']))
  })

  it('treats a noncontiguous catch-up page as divergence and converges through resync', async () => {
    const { conn, session } = await makeShared()
    const origFetchOps = conn.fetchOps.bind(conn)
    conn.fetchOps = async (after) => {
      conn.fetchOps = origFetchOps
      const page = await origFetchOps(after)
      // Server bug: revision 1 silently missing from the page.
      return page.kind === 'ops' ? { kind: 'ops' as const, ops: page.ops.filter((o) => o.revision !== 1) } : page
    }
    conn.appendForeign('peer', foreignAddNode('n7-peer'), false)
    conn.appendForeign('peer', foreignAddNode('n8-peer'), false)
    conn.appendForeign('peer', foreignAddNode('n9-peer')) // gap: sync starts
    await until(() => session.revision === 3 && session.status.get() === 'live', 'resync convergence')
    expect(nodeIds(session)).toEqual(expect.arrayContaining(['n7-peer', 'n8-peer', 'n9-peer']))
  })

  it('adopts an own op it no longer claims as an external edit instead of resyncing forever', async () => {
    const { conn, session, ops } = await makeShared('actorA')
    // A previous incarnation's op arrives: our actorId, an opId this
    // instance never minted. The log is authoritative - it must apply.
    conn.emit({
      kind: 'op',
      op: {
        opId: 'actorA#previous-incarnation#1',
        actorId: 'actorA',
        baseRevision: 0,
        revision: 1,
        patch: [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'ghost' }],
        timestamp: 1,
      },
    })
    expect(session.revision).toBe(1)
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('ghost')
    expect(ops[0]).toMatchObject({ revision: 1, origin: 'remote' })
    expect(session.status.get()).toBe('live')
  })

  it('keeps a consistent session when onConflict reentrantly dispatches', async () => {
    const conn = new FakeConnection(baseDoc())
    const conflicts: SessionConflict[] = []
    let session!: SharedDocumentSession
    session = await connectSharedSession(conn, coreCommandRegistry(), {
      actorId: 'actorA',
      retryDelay: () => tick(),
      onListenerError: () => {},
      onConflict: (c) => {
        conflicts.push(c)
        // Recovery dispatch from INSIDE the conflict callback: must land on
        // fully consistent post-rebase state, never corrupt the queue.
        session.dispatch(setTitle('n1', 'recovered'))
      },
    })
    session.dispatch(setTitle('n2', 'mine'))
    conn.appendForeign('peer', foreignRemoveNode('n2')) // drops the intention
    await session.settle()
    expect(conflicts).toHaveLength(1)
    expect((session.doc.graphs.g0!.nodes.n1 as { title?: string }).title).toBe('recovered')
    expect(session.revision).toBe(2) // foreign remove + recovery op, nothing else
    expect(session.status.get()).toBe('live')
  })

  it('survives a throwing onConflict without corrupting the rebase', async () => {
    const failures: unknown[] = []
    const conn = new FakeConnection(baseDoc())
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      actorId: 'actorA',
      retryDelay: () => tick(),
      onListenerError: (e) => failures.push(e),
      onConflict: () => {
        throw new Error('observer bug')
      },
    })
    session.dispatch(setTitle('n2', 'mine'))
    conn.appendForeign('peer', foreignRemoveNode('n2'))
    await session.settle()
    expect(session.status.get()).toBe('live')
    expect(nodeIds(session)).toEqual(['n1'])
    expect(failures.length).toBeGreaterThan(0)
    // The session still works after the observer blew up.
    const out = session.dispatch(setTitle('n1', 'still alive'))
    expect(out.ok).toBe(true)
  })

  it('ignores transport events entirely after a protocol failure', async () => {
    const { conn, session, ops } = await makeShared()
    conn.protocolBroken = true
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    expect(session.status.get()).toBe('error')
    const revisionBefore = session.revision
    conn.appendForeign('peer', foreignAddNode('n9-peer'))
    conn.emit({ kind: 'connected', descriptor: conn.descriptor() })
    expect(session.status.get()).toBe('error') // nothing revives a terminal session
    expect(session.revision).toBe(revisionBefore)
    expect(nodeIds(session)).not.toContain('n9-peer')
    expect(ops.filter((o) => o.origin === 'remote')).toHaveLength(0)
  })

  it('never rests below already-confirmed state after resyncing from a stale checkpoint', async () => {
    const { conn, session } = await makeShared()
    conn.appendForeign('peer', foreignAddNode('n7-peer')) // confirmed 1 over WS; no sync ran
    expect(session.revision).toBe(1)
    // Divergence arrives while the retained checkpoint is OLDER than what
    // this client already confirmed: the resync must come back to 1.
    conn.snapshotDoc = baseDoc()
    conn.snapshotRevision = 0
    conn.emit({
      kind: 'op',
      op: {
        opId: 'peer#bad',
        actorId: '__proto__',
        baseRevision: 1,
        revision: 2,
        patch: foreignAddNode('n8-peer'),
        timestamp: 1,
      },
    })
    await until(() => session.revision === 1 && session.status.get() === 'live', 'resync back to the confirmed head')
    expect(nodeIds(session)).toContain('n7-peer')
  })

  it('stays closed when an in-flight sync request rejects after close', async () => {
    const { conn, session } = await makeShared()
    const gate = deferred()
    conn.fetchSnapshot = async () => {
      await gate.promise
      throw new Error('socket torn down by close')
    }
    conn.emit({
      kind: 'op',
      op: {
        opId: 'peer#bad',
        actorId: '__proto__',
        baseRevision: 0,
        revision: 1,
        patch: foreignAddNode('n9-peer'),
        timestamp: 1,
      },
    })
    expect(session.status.get()).toBe('catching-up')
    session.close()
    gate.resolve()
    await tick()
    await tick()
    expect(session.status.get()).toBe('closed') // NOT error
  })

  it('does not duplicate a committed non-idempotent intention across a resync', async () => {
    const { conn, session } = await makeShared('actorA')
    conn.wsAuto = false
    const orig = conn.postOp.bind(conn)
    conn.postOp = async (op) => {
      conn.postOp = orig
      const out = await orig(op) // the REAL node.add commits at revision 1
      if (out.kind !== 'accepted') return out
      // ...but the response lies about the patch, forcing a resync while
      // the commit's fate is ambiguous. The resync remints the pending
      // head - the committed original must still be recognized as OURS.
      return {
        kind: 'accepted',
        op: {
          ...out.op,
          patch: [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'tampered' }],
        },
      }
    }
    session.dispatch(addNode)
    await until(() => session.status.get() === 'live' && session.revision === 1, 'converge on the single commit')
    await session.settle()
    expect(conn.log).toHaveLength(1) // committed exactly ONCE, never resubmitted
    expect(nodeIds(session)).toHaveLength(3)
    expect(session.revision).toBe(1)
  })

  it('drops an ambiguous submitted intention hidden by a checkpoint instead of duplicating it', async () => {
    const { conn, session, conflicts } = await makeShared('actorA')
    conn.wsAuto = false
    const orig = conn.postOp.bind(conn)
    conn.postOp = async (op) => {
      conn.postOp = orig
      const out = await orig(op) // the REAL node.add commits at revision 1
      if (out.kind !== 'accepted') return out
      // A checkpoint compacts the log past the commit BEFORE the resync
      // runs: the committed op's identity is gone. The client cannot tell
      // whether its intention is inside the snapshot - it must drop it
      // rather than re-execute and risk a duplicate.
      conn.snapshotDoc = session.doc // optimistic == confirmed + the commit
      conn.snapshotRevision = 1
      return {
        kind: 'accepted',
        op: {
          ...out.op,
          patch: [{ op: 'add', path: ['graphs', 'g0', 'nodes', 'n1', 'title'], value: 'tampered' }],
        },
      }
    }
    session.dispatch(addNode)
    await until(() => session.status.get() === 'live' && session.revision === 1, 'resync onto the checkpoint')
    await session.settle()
    expect(conn.log).toHaveLength(1) // never resubmitted
    expect(nodeIds(session)).toHaveLength(3) // the committed node exactly once
    expect(conflicts).toHaveLength(1) // the ambiguity is surfaced, not silent
    expect(conflicts[0]!.during).toBe('rebase')
  })

  it('drops an intention whose acknowledgment was lost once the server folds past it', async () => {
    const { conn, session, conflicts } = await makeShared('actorA')
    conn.wsAuto = false
    const orig = conn.postOp.bind(conn)
    conn.postOp = async (op) => {
      conn.postOp = orig
      const out = await orig(op) // the node.add commits at revision 1
      if (out.kind !== 'accepted') return out
      // The server folds the commit into its snapshot past the retained
      // tail, so a retry with the same opId is no longer recognized.
      conn.snapshotDoc = session.doc // optimistic == confirmed + the commit
      conn.snapshotRevision = 1
      conn.retentionFloor = 1
      conn.forget(op.opId)
      return { kind: 'error', message: 'connection reset' } // the response never arrives
    }
    session.dispatch(addNode)
    await until(() => session.status.get() === 'live' && session.revision === 1 && conflicts.length === 1, 'resync onto the fold')
    await session.settle()
    expect(conn.log).toHaveLength(1) // never committed twice
    expect(nodeIds(session)).toHaveLength(3) // the committed node exactly once
    expect(conflicts[0]!.diagnostics[0]!.code).toBe('session.delivery-ambiguous')
  })

  it('does not mutate state when closed while a resync snapshot fetch is in flight', async () => {
    const { conn, session } = await makeShared()
    const gate = deferred()
    const origSnapshot = conn.fetchSnapshot.bind(conn)
    conn.fetchSnapshot = async () => {
      await gate.promise
      return origSnapshot()
    }
    conn.snapshotDoc = doc({ g0: graph({ id: 'g0', nodes: { nSnap: node('nSnap') } }) })
    conn.snapshotRevision = 5
    conn.emit({
      kind: 'op',
      op: {
        opId: 'peer#1',
        actorId: '__proto__',
        baseRevision: 0,
        revision: 1,
        patch: foreignAddNode('n9-peer'),
        timestamp: 1,
      },
    })
    expect(session.status.get()).toBe('catching-up')
    session.close()
    gate.resolve()
    await tick()
    await tick()
    expect(session.status.get()).toBe('closed')
    expect(session.revision).toBe(0) // the fetched snapshot was NOT adopted
    expect(nodeIds(session)).toEqual(['n1', 'n2'])
  })

  it('isolates op listener failures (CO10)', async () => {
    const failures: unknown[] = []
    const conn = new FakeConnection(baseDoc())
    const session = await connectSharedSession(conn, coreCommandRegistry(), {
      actorId: 'actorA',
      onListenerError: (e) => failures.push(e),
    })
    const seen: number[] = []
    session.onOp(() => {
      throw new Error('bad listener')
    })
    session.onOp((op) => seen.push(op.revision))
    session.dispatch(setTitle('n1', 'mine'))
    await session.settle()
    expect(seen).toEqual([1])
    expect(failures).toHaveLength(1)
  })
})

describe('shared history after foreign edits', () => {
  // A rebase replays the whole history only when some record reads where
  // the document or the history changed. A session that always replays is
  // the oracle: both must keep the same records over generated histories.
  it('keeps the same history as a full replay', async () => {
    const start = doc({
      g0: graph({
        id: 'g0',
        nodes: { n1: node('n1'), n2: node('n2'), frame: { ...node('frame'), type: '#body' } },
        actorCursors: { peer: 1000 },
      }),
      body: graph({ id: 'body', nodes: { inner: node('inner') } }),
    })
    const outcomes = { skipped: 0, replayed: 0, dropped: 0 }
    const peerCommands = coreCommandRegistry()
    for (let seed = 1; seed <= 40; seed++) {
      let state = seed
      const pick = (count: number): number => {
        state = (state + 0x6d2b79f5) | 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return (((t ^ (t >>> 14)) >>> 0) % count)
      }
      const fast = await makeShared('actorA', start)
      const oracle = await makeShared('actorA', start)
      const probe = fast.session as unknown as { historyBelowMayNotReplay(...args: unknown[]): boolean }
      const check = probe.historyBelowMayNotReplay.bind(probe)
      probe.historyBelowMayNotReplay = (...args) => {
        const replays = check(...args)
        outcomes[replays ? 'replayed' : 'skipped']++
        return replays
      }
      ;(oracle.session as unknown as { historyBelowMayNotReplay(): boolean }).historyBelowMayNotReplay = () => true
      const both = [fast, oracle]
      const edit = (): Parameters<SharedDocumentSession['dispatch']>[0] => {
        const nodes = nodeIds(fast.session)
        const target = nodes[pick(nodes.length)]!
        const item = `item${pick(4)}`
        switch (pick(9)) {
          case 0: return { command: 'node.setTitle', params: { graphId: 'g0', nodeId: target, title: `t${pick(3)}` } }
          case 1: return { command: 'node.move', params: { graphId: 'g0', positions: { [target]: { x: pick(3) * 40, y: pick(3) * 40 } } } }
          case 2: {
            // Opening a frame pushes a neighbour aside and keeps where it was.
            const open = pick(2) === 0
            const neighbour = target === 'frame' ? nodes[0]! : target
            return { command: 'view.setSubgraphFrame', params: { graphId: 'g0', nodeId: 'frame', open,
              ...(open ? { neighbours: { [neighbour]: { x: 400 + pick(3) * 40, y: 0 } } } : {}) } }
          }
          case 3: return addNode
          case 4: return { command: 'node.remove', params: { graphId: 'g0', nodeIds: [target === 'frame' ? nodes[0]! : target] } }
          case 5: return { command: 'view.createGroup', params: { graphId: 'g0', title: 'g', bounds: { x: 0, y: 0, width: 200, height: 200 } } }
          // App layout items are an array: adding at the front moves every later index.
          case 6: return { command: 'app.layout.add', params: { item: { id: item, kind: 'text', role: 'body', text: 'new' }, index: 0 } }
          case 7: return { command: 'app.layout.setText', params: { id: item, text: `text${pick(3)}` } }
          default: return { command: 'app.layout.remove', params: { id: item } }
        }
      }
      // The peer runs the same commands against the shared document.
      const foreignEdit = (): WirePatchOp[] => {
        // Or it drops the open frame's record of where it pushed neighbours from.
        if (fast.session.doc.view.graphs.g0?.nodes.frame?.frame?.neighbours !== undefined && pick(2) === 0) {
          return [{ op: 'remove', path: ['view', 'graphs', 'g0', 'nodes', 'frame', 'frame', 'neighbours'] }]
        }
        const outcome = new DocumentStore(fast.session.doc, peerCommands).dispatch({ ...edit(), actor: 'peer' })
        return outcome.ok ? outcome.forward as unknown as WirePatchOp[] : []
      }
      for (let step = 0; step < 30; step++) {
        const kind = pick(5)
        // Computed on the settled document, as the server holds it.
        const patch = kind >= 1 ? foreignEdit() : []
        if (kind === 0 || kind === 1) {
          const invocation = edit()
          expect(new Set(both.map(({ session }) => session.dispatch(invocation).ok)).size).toBe(1)
        } else if (kind === 2) {
          const undo = pick(2) === 0
          expect(new Set(both.map(({ session }) => undo ? session.undo() : session.redo())).size).toBe(1)
        }
        if (patch.length > 0) for (const { conn } of both) conn.appendForeign('peer', patch)
        await Promise.all(both.map(({ session }) => session.settle()))
        expect(fast.session.doc).toEqual(oracle.session.doc)
        expect(fast.session.historySnapshot()).toEqual(oracle.session.historySnapshot())
        expect(fast.conflicts.map((conflict) => conflict.diagnostics[0]?.code))
          .toEqual(oracle.conflicts.map((conflict) => conflict.diagnostics[0]?.code))
      }
      outcomes.dropped += fast.conflicts.filter((conflict) => conflict.diagnostics[0]?.code === 'session.history.stale').length
      for (const { session } of both) session.close()
    }
    expect(outcomes.skipped).toBeGreaterThan(0)
    expect(outcomes.replayed).toBeGreaterThan(0)
    expect(outcomes.dropped).toBeGreaterThan(0)
  })
})
