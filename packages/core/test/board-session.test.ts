import { describe, expect, it, vi } from 'vitest'
import {
  connectSharedBoardSession, createLocalBoardSession, emptyBoard, loadBoard,
  type BoardSession, type CollabClientOp, type CollabConnection,
  type CollabConnectionEvent, type CollabServerOp, type CollabSessionDescriptor, type PostOpOutcome,
} from '../src/index.js'
import { applyOps } from '../src/commands/patch.js'
import type { Json } from '../src/format/document.js'

class Server {
  document = emptyBoard()
  revision = 0
  floor = 0
  loseReply = false
  refuseNext = false
  readonly operations: CollabServerOp[] = []
  readonly clients: { online: boolean; emit: (event: CollabConnectionEvent) => void }[] = []

  descriptor(): CollabSessionDescriptor {
    return { protocolVersion: 1, sessionId: 'board-session', scope: 'project-a',
      documentId: this.document.lineage, documentKind: 'board', revision: this.revision, snapshotRevision: this.revision }
  }

  connect(actorId = 'actor') {
    const listeners = new Set<(event: CollabConnectionEvent) => void>()
    const client = { online: true, emit: (event: CollabConnectionEvent) => {
      if (client.online) for (const listener of listeners) listener(event)
    } }
    this.clients.push(client)
    const connection: CollabConnection = {
      sessionId: 'board-session',
      postOp: async (request: CollabClientOp): Promise<PostOpOutcome> => {
        if (!client.online) throw new Error('disconnected')
        const previous = this.operations.find((operation) => operation.opId === request.opId)
        if (previous !== undefined) return { kind: 'accepted', op: previous }
        if (this.refuseNext) {
          this.refuseNext = false
          return { kind: 'refused', code: 'invalid', message: 'edit refused' }
        }
        if (request.baseRevision !== this.revision) return { kind: 'stale-base', revision: this.revision }
        const next = loadBoard(applyOps(this.document as unknown as Json, request.patch))
        if (next.document === undefined) throw new Error('invalid Board patch')
        this.document = next.document
        this.revision += 1
        const operation = { ...request, revision: this.revision, timestamp: this.revision }
        this.operations.push(operation)
        for (const other of this.clients) other.emit({ kind: 'op', op: operation })
        if (this.loseReply) {
          this.loseReply = false
          throw new Error('response lost after ordering')
        }
        return { kind: 'accepted', op: operation }
      },
      fetchSnapshot: async () => ({ revision: this.revision, document: this.document }),
      fetchOps: async (after) => after < this.floor ? { kind: 'resync-required', snapshotRevision: this.revision }
        : { kind: 'ops', ops: this.operations.filter((operation) => operation.revision > after) },
      putSnapshot: async (revision) => revision === this.revision ? { kind: 'ok' } : { kind: 'conflict' },
      sendPresence: (payload) => {
        if (!client.online) return
        for (const other of this.clients) if (other !== client) other.emit({ kind: 'presence', actorId, payload })
      },
      onEvent: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
      close: () => { client.online = false; listeners.clear() },
    }
    return {
      connection,
      disconnect: () => { client.emit({ kind: 'disconnected' }); client.online = false },
      reconnect: () => { client.online = true; client.emit({ kind: 'connected', descriptor: this.descriptor() }) },
    }
  }
}

function note(session: BoardSession, text: string): string {
  const result = session.dispatch({ command: 'board.item.add', params: { items: [
    { kind: 'note', text, rect: { x: 10, y: 30, width: 100, height: 60 } },
  ] } })
  if (!result.ok) throw new Error(result.diagnostics[0]?.message)
  return result.created[0]!
}

const move = (session: BoardSession, id: string, x: number) =>
  session.dispatch({ command: 'board.item.move', params: { moves: [{ id, x, y: 30 }] } })

async function pair(server: Server) {
  const left = server.connect('a')
  const right = server.connect('b')
  const conflicts: { origin: string; message: string }[] = []
  const options = { retryDelay: async () => {}, onConflict: (value: { origin: string; message: string }) => conflicts.push(value) }
  const a = await connectSharedBoardSession(left.connection, server.descriptor(), { ...options, actorId: 'a' })
  const b = await connectSharedBoardSession(right.connection, server.descriptor(), { ...options, actorId: 'b' })
  const settle = async () => {
    await Promise.all([a.settle(), b.settle()])
    await Promise.all([a.settle(), b.settle()])
  }
  return { a, b, left, right, conflicts, settle }
}

describe('Board sessions', () => {
  it('relays ephemeral peer locations without editing the Board or its history', async () => {
    const server = new Server()
    const { a, b, settle } = await pair(server)
    const original = b.doc
    const seen: { actorId: string; payload: Json | undefined }[] = []
    const unsubscribe = b.onPresence((actorId, payload) => seen.push({ actorId, payload }))
    const location = { graph: 'nested', view: { x: 40, y: -30, w: 800, h: 600 } }
    try {
      a.sendPresence(location)
      await settle()
      expect(seen).toEqual([{ actorId: 'a', payload: location }])
      expect(b.doc).toBe(original)
      expect(server.revision).toBe(0)
      expect(b.canUndo).toBe(false)
      expect(b.canRedo).toBe(false)
      a.sendPresence({ gone: true })
      expect(seen.at(-1)).toEqual({ actorId: 'a', payload: { gone: true } })
      unsubscribe()
      a.sendPresence(location)
      expect(seen).toHaveLength(2)
      b.onPresence((actorId, payload) => seen.push({ actorId, payload }))
      b.close()
      a.sendPresence(location)
      expect(seen).toHaveLength(2)
    } finally { a.close(); b.close() }
  })

  it('undoes fitted card placement once and retains input and manual sizing history locally and when shared', async () => {
    for (const shared of [false, true]) for (const kind of ['workflow', 'blueprint'] as const) {
      const server = new Server()
      const { a, b, settle, conflicts } = await pair(server)
      const session = shared ? a : createLocalBoardSession(emptyBoard())
      const sync = async () => { if (shared) await settle() }
      const fit = (height: number) => expect(session.dispatch({ command: 'board.card.fit', params: { id: 'card', height } }).ok).toBe(true)
      try {
        const original = session.doc
        expect(session.dispatch({ command: 'board.item.add', params: { items: [{
          id: 'card', kind, name: 'Continue', source: { kind: 'library', recordId: 'source' },
          values: { '["g","n","image"]': 'original-file' }, autoSize: true,
          continuedFrom: [{ itemId: 'result', inputKey: '["g","n","image"]' }],
          rect: { x: 344, y: 80, width: 340, height: 188 },
        }] } }).ok).toBe(true)
        fit(374)
        fit(391)
        const placed = session.doc
        // Queue history before shared acknowledgement as the browser can do.
        expect(session.undo()).toBe(true)
        expect(session.doc).toEqual(original)
        expect(session.redo()).toBe(true)
        expect(session.doc).toEqual(placed)
        await sync()
        expect(session.doc).toEqual(placed)
        if (shared) expect(b.doc).toEqual(placed)
        expect(session.dispatch({ command: 'board.card.input', params: {
          id: 'card', input: { graphId: 'g', nodeId: 'n', inputId: 'image' }, value: 'other-file',
        } }).ok).toBe(true)
        await sync()
        fit(426)
        await sync()
        const edited = session.doc
        expect(session.undo()).toBe(true)
        await sync()
        expect(session.doc).toEqual(placed)
        expect(session.redo()).toBe(true)
        await sync()
        expect(session.doc).toEqual(edited)
        const rect = { x: 344, y: 80, width: 380, height: 210 }
        expect(session.dispatch({ command: 'board.item.resize', params: { id: 'card', rect } }).ok).toBe(true)
        await sync()
        const manual = session.doc
        expect(session.dispatch({ command: 'board.card.fit', params: { id: 'card', height: 300 } }).ok).toBe(false)
        expect(session.undo()).toBe(true)
        await sync()
        expect(session.doc).toEqual(edited)
        expect(session.redo()).toBe(true)
        await sync()
        expect(session.doc).toEqual(manual)
        expect(conflicts).toEqual([])
        if (shared) {
          expect(session.undo()).toBe(true)
          await sync()
          server.refuseNext = true
          fit(440)
          expect(session.undo()).toBe(true)
          await sync()
          expect(session.doc).toEqual(placed)
          expect(session.redo()).toBe(true)
          await sync()
          expect(session.doc).toEqual(edited)
          expect(conflicts.map((conflict) => conflict.origin)).toEqual(['board.card.fit'])
          server.refuseNext = true
          expect(session.dispatch({ command: 'board.card.input', params: {
            id: 'card', input: { graphId: 'g', nodeId: 'n', inputId: 'image' }, value: 'rejected-file',
          } }).ok).toBe(true)
          fit(450)
          expect(session.undo()).toBe(true)
          await sync()
          expect(session.doc).toEqual(edited)
          expect(session.undo()).toBe(true)
          await sync()
          expect(session.doc).toEqual(placed)
        }
      } finally { a.close(); b.close() }
    }
  })

  it('delivers a run once across concurrent replay and remembers removal and undo after reopening', async () => {
    const server = new Server()
    const { a, b, left, right, settle, conflicts } = await pair(server)
    const delivered = (id: string, job = 'native-run-one') => ({
      command: 'board.run.add' as const, params: { job, card: 'card', items: [{
        id, kind: 'picture' as const, rect: { x: 410, y: 37, width: 280, height: 175 },
        asset: { digest: `blake3:${'a'.repeat(64)}`, mediaType: 'image/png', name: 'Saved picture',
          origin: { kind: 'produced', job, node: 'save' } },
      }] },
    })
    try {
      expect(a.dispatch({ command: 'board.item.add', params: { items: [{
        id: 'card', kind: 'workflow', name: 'Rain', source: { kind: 'library', recordId: 'saved' },
        values: {}, rect: { x: 17, y: 37, width: 340, height: 240 },
      }] } }).ok).toBe(true)
      await settle()
      left.disconnect()
      right.disconnect()
      expect(a.dispatch(delivered('result-left')).ok).toBe(true)
      expect(b.dispatch(delivered('result-right')).ok).toBe(true)
      left.reconnect()
      right.reconnect()
      await settle()
      expect(a.doc).toEqual(b.doc)
      expect(a.doc.order).toEqual(['card', 'result-left'])
      expect(a.doc.runs).toEqual({ 'native-run-one': { card: 'card', items: ['result-left'] } })
      expect(conflicts).toEqual([])
      expect(a.dispatch({ command: 'board.run.add', params: { job: 'native-empty', card: 'card', items: [] } }).ok).toBe(true)
      await settle()
      expect(a.undo()).toBe(true)
      await settle()
      expect(a.doc.order).toEqual(['card'])
      const beforeReplay = a.revision
      expect(a.dispatch(delivered('result-replayed')).ok).toBe(true)
      await settle()
      expect(a.revision).toBe(beforeReplay)
      expect(a.redo()).toBe(true)
      await settle()
      expect(a.doc.order).toEqual(['card', 'result-left'])
      expect(b.dispatch({ command: 'board.item.remove', params: { ids: ['result-left'] } }).ok).toBe(true)
      await settle()
      const reopened = createLocalBoardSession(JSON.parse(JSON.stringify(a.doc)))
      expect(reopened.dispatch(delivered('result-reopened')).ok).toBe(true)
      expect(reopened.doc.order).toEqual(['card'])
      const next = delivered('next-result', 'native-run-two')
      expect(reopened.dispatch(next).ok).toBe(true)
      expect(reopened.undo()).toBe(true)
      expect(reopened.dispatch(next).ok).toBe(true)
      expect(reopened.doc.order).toEqual(['card'])
      expect(reopened.redo()).toBe(true)
      expect(reopened.doc.order).toEqual(['card', 'next-result'])
      expect(reopened.doc.runs?.['native-run-one']).toEqual({ card: 'card', items: ['result-left'] })
      expect(reopened.doc.runs?.['native-empty']).toEqual({ card: 'card', items: [] })
    } finally { a.close(); b.close() }
  })

  it('preserves another editor\'s card input when undoing a local input change', async () => {
    const server = new Server()
    const a = await connectSharedBoardSession(server.connect().connection, server.descriptor(), { retryDelay: async () => {} })
    const b = await connectSharedBoardSession(server.connect().connection, server.descriptor(), { retryDelay: async () => {} })
    try {
      expect(a.dispatch({ command: 'board.item.add', params: { items: [{
        id: 'card', kind: 'workflow', name: 'Rain', source: { kind: 'library', recordId: 'saved' },
        values: {}, rect: { x: 0, y: 0, width: 340, height: 240 },
      }] } }).ok).toBe(true)
      await a.settle()
      expect(a.dispatch({ command: 'board.card.input', params: {
        id: 'card', input: { graphId: 'g0', nodeId: 'node', inputId: 'prompt' }, value: 'Rain at night',
      } }).ok).toBe(true)
      expect(b.dispatch({ command: 'board.card.input', params: {
        id: 'card', input: { graphId: 'g0', nodeId: 'node', inputId: 'count' }, value: 4,
      } }).ok).toBe(true)
      expect(a.dispatch({ command: 'board.card.controller', params: {
        id: 'card', key: '["g0","node","prompt"]', mode: 'fixed',
      } }).ok).toBe(true)
      expect(b.dispatch({ command: 'board.card.controller', params: {
        id: 'card', key: '["g0","node","count"]', mode: 'increment',
      } }).ok).toBe(true)
      await Promise.all([a.settle(), b.settle()])
      expect(b.doc.items['card']).toMatchObject({ controllers: {
        '["g0","node","prompt"]': 'fixed', '["g0","node","count"]': 'increment',
      } })
      expect(b.doc.items['card']).toMatchObject({ values: {
        '["g0","node","prompt"]': 'Rain at night', '["g0","node","count"]': 4,
      } })
      expect(a.undo()).toBe(true)
      await a.settle()
      expect(a.doc.items['card']).toMatchObject({ controllers: { '["g0","node","count"]': 'increment' } })
      const modes = a.doc.items['card']!
      expect('controllers' in modes && Object.hasOwn(modes.controllers ?? {}, '["g0","node","prompt"]')).toBe(false)
      expect(a.undo()).toBe(true)
      await a.settle()
      expect(a.doc).toEqual(b.doc)
      expect(a.doc.items['card']).toMatchObject({ values: { '["g0","node","count"]': 4 } })
      const item = a.doc.items['card']!
      expect('values' in item && Object.hasOwn(item.values, '["g0","node","prompt"]')).toBe(false)
      expect(a.redo()).toBe(true)
      await a.settle()
      expect(a.redo()).toBe(true)
      await a.settle()
      expect(a.doc).toEqual(b.doc)
      expect(b.doc.items['card']).toMatchObject({ controllers: {
        '["g0","node","prompt"]': 'fixed', '["g0","node","count"]': 'increment',
      } })
      expect(b.doc.items['card']).toMatchObject({ values: {
        '["g0","node","prompt"]': 'Rain at night', '["g0","node","count"]': 4,
      } })
    } finally { a.close(); b.close() }
  })

  it('creates and edits notes without randomUUID, retaining identities through undo and shared replay', async () => {
    const crypto = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    try {
      const local = createLocalBoardSession(emptyBoard())
      const first = note(local, 'First')
      const second = note(local, 'Second')
      expect(second).not.toBe(first)
      expect(local.dispatch({ command: 'board.note.edit', params: { id: first, text: 'Edited locally' } }).ok).toBe(true)
      expect(local.doc.items[first]).toMatchObject({ id: first, text: 'Edited locally' })
      expect(local.undo()).toBe(true)
      expect(local.doc.items[first]).toMatchObject({ id: first, text: 'First' })
      expect(local.redo()).toBe(true)
      expect(local.doc.items[first]).toMatchObject({ id: first, text: 'Edited locally' })

      const server = new Server()
      const a = await connectSharedBoardSession(server.connect().connection, server.descriptor(), { retryDelay: async () => {} })
      const b = await connectSharedBoardSession(server.connect().connection, server.descriptor(), { retryDelay: async () => {} })
      try {
        expect(a.actorId).not.toBe(b.actorId)
        server.loseReply = true
        const left = note(a, 'Left')
        const right = note(b, 'Right')
        await Promise.all([a.settle(), b.settle()])
        expect(left).not.toBe(right)
        expect(new Set(server.document.order)).toEqual(new Set([left, right]))
        expect(server.document.items[left]).toMatchObject({ id: left, text: 'Left' })
        expect(server.document.items[right]).toMatchObject({ id: right, text: 'Right' })
        expect(a.dispatch({ command: 'board.note.edit', params: { id: left, text: 'Shared edit' } }).ok).toBe(true)
        await a.settle()
        expect(b.doc.items[left]).toMatchObject({ id: left, text: 'Shared edit' })
        expect(a.undo()).toBe(true)
        await a.settle()
        expect(b.doc.items[left]).toMatchObject({ id: left, text: 'Left' })
        expect(a.redo()).toBe(true)
        await a.settle()
        expect(a.doc).toEqual(server.document)
        expect(b.doc).toEqual(server.document)
        expect(server.document.items[left]).toMatchObject({ id: left, text: 'Shared edit' })
      } finally { a.close(); b.close() }
    } finally { vi.unstubAllGlobals() }
  })

  it('allocates non-recycled item identities locally', () => {
    const session = createLocalBoardSession(emptyBoard())
    const first = note(session, 'First')
    session.dispatch({ command: 'board.item.remove', params: { ids: [first] } })
    const second = note(session, 'Second')
    expect(second).not.toBe(first)
    expect(session.undo()).toBe(true)
    expect(session.redo()).toBe(true)
    expect(session.doc.order).toEqual([second])
  })

  it('rebases concurrent additions without changing returned ids, and undoes each without removing the other', async () => {
    const server = new Server()
    const { a, b, settle } = await pair(server)
    const first = note(a, 'Left')
    const second = note(b, 'Right')
    await settle()
    expect(first).not.toBe(second)
    expect(server.document.order).toEqual([first, second])
    expect(a.doc).toEqual(server.document)
    expect(b.doc).toEqual(server.document)
    expect(a.undo()).toBe(true)
    await settle()
    expect(b.doc.order).toEqual([second])
    expect(b.undo()).toBe(true)
    await settle()
    expect(server.document.order).toEqual([])
    expect(a.redo()).toBe(true)
    expect(b.redo()).toBe(true)
    await settle()
    expect(new Set(server.document.order)).toEqual(new Set([first, second]))
    expect(a.doc).toEqual(b.doc)
    a.close(); b.close()
  })

  it('owns pending caller input and carries a section member once through concurrent moves', async () => {
    const server = new Server()
    const { a, b, left, settle } = await pair(server)
    const addition = a.dispatch({ command: 'board.item.add', params: { items: [
      { kind: 'section', name: 'Section', rect: { x: 0, y: 0, width: 300, height: 200 } },
      { kind: 'note', text: 'Member', rect: { x: 20, y: 40, width: 100, height: 60 } },
    ] } })
    if (!addition.ok) throw new Error('setup refused')
    const [section, member] = addition.created as [string, string]
    await settle()
    left.disconnect()
    const moves = [{ id: section, x: 500, y: 30 }]
    a.dispatch({ command: 'board.item.move', params: { moves } })
    moves[0]!.x = 999
    b.dispatch({ command: 'board.note.edit', params: { id: member, text: 'Foreign text' } })
    await b.settle()
    left.reconnect()
    await settle()
    expect(server.document.items[section]!.rect.x).toBe(500)
    expect(server.document.items[member]).toMatchObject({ sectionId: section, text: 'Foreign text', rect: { x: 520, y: 70 } })
    expect(a.undo()).toBe(true)
    await settle()
    expect(b.doc.items[member]).toMatchObject({ sectionId: section, text: 'Foreign text', rect: { x: 20, y: 40 } })
    a.close(); b.close()
  })

  it('refuses an undo over a foreign move, then allows it after that move is undone', async () => {
    const server = new Server()
    const { a, b, settle, conflicts } = await pair(server)
    const id = note(a, 'Move me')
    await settle()
    move(a, id, 140)
    await settle()
    move(b, id, 260)
    await settle()
    expect(a.undo()).toBe(false)
    expect(a.doc.items[id]!.rect.x).toBe(260)
    expect(conflicts.at(-1)?.origin).toBe('board.undo')
    expect(b.undo()).toBe(true)
    await settle()
    expect(a.doc.items[id]!.rect.x).toBe(140)
    expect(a.undo()).toBe(true)
    await settle()
    expect(server.document.items[id]!.rect.x).toBe(10)
    a.close(); b.close()
  })

  it('rebases queued undo and redo against the remote value beneath the pending move', async () => {
    const server = new Server()
    const { a, b, left, settle, conflicts } = await pair(server)
    const id = note(a, 'Move me')
    await settle()
    left.disconnect()
    move(a, id, 100)
    expect(a.undo()).toBe(true)
    move(b, id, 200)
    await b.settle()
    left.reconnect()
    await settle()
    expect(server.document.items[id]!.rect.x).toBe(200)
    expect(a.doc).toEqual(b.doc)
    expect(conflicts).toEqual([])
    expect(a.redo()).toBe(true)
    await settle()
    expect(b.doc.items[id]!.rect.x).toBe(100)
    expect(a.undo()).toBe(true)
    await settle()
    expect(b.doc.items[id]!.rect.x).toBe(200)
    a.close(); b.close()
  })

  it('restores refused history actions and cancels dependent queued history without losing accepted edits', async () => {
    const server = new Server()
    const { a, b, settle } = await pair(server)
    const id = note(a, 'Move me')
    await settle()
    move(a, id, 100)
    await settle()
    server.refuseNext = true
    expect(a.undo()).toBe(true)
    expect(a.redo()).toBe(true)
    await settle()
    expect(b.doc.items[id]!.rect.x).toBe(100)
    expect(a.canRedo).toBe(false)
    expect(a.undo()).toBe(true)
    await settle()
    expect(b.doc.items[id]!.rect.x).toBe(10)
    server.refuseNext = true
    expect(a.redo()).toBe(true)
    await settle()
    expect(b.doc.items[id]!.rect.x).toBe(10)
    expect(a.canRedo).toBe(true)
    expect(a.redo()).toBe(true)
    await settle()
    expect(b.doc.items[id]!.rect.x).toBe(100)
    a.close(); b.close()
  })

  it('drops a disconnected move after a foreign deletion, and resyncs from a pruned checkpoint', async () => {
    const server = new Server()
    const { a, b, left, settle, conflicts } = await pair(server)
    const id = note(a, 'Removed remotely')
    await settle()
    left.disconnect()
    move(a, id, 100)
    b.dispatch({ command: 'board.item.remove', params: { ids: [id] } })
    const survivor = note(b, 'Survivor')
    await b.settle()
    left.reconnect()
    await settle()
    expect(a.doc.order).toEqual([survivor])
    expect(conflicts.some((conflict) => conflict.origin === 'board.item.move')).toBe(true)
    left.disconnect()
    move(b, survivor, 450)
    await b.settle()
    server.floor = server.revision
    left.reconnect()
    await settle()
    expect(a.doc).toEqual(server.document)
    expect(a.doc.items[survivor]!.rect.x).toBe(450)
    expect(a.canUndo).toBe(false)
    a.close(); b.close()
  })

  it('recovers a lost accepted response once, and removes refused edits without poisoning the next command', async () => {
    const server = new Server()
    const { a, b, settle, conflicts } = await pair(server)
    server.loseReply = true
    const id = note(a, 'Exactly once')
    await settle()
    expect(server.revision).toBe(1)
    expect(server.document.order).toEqual([id])
    server.refuseNext = true
    move(a, id, 100)
    await settle()
    expect(a.doc.items[id]!.rect.x).toBe(10)
    expect(conflicts.at(-1)?.message).toBe('edit refused')
    move(a, id, 350)
    await settle()
    expect(b.doc.items[id]!.rect.x).toBe(350)
    expect(server.revision).toBe(2)
    a.close(); b.close()
  })
})
