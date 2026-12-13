// @vitest-environment happy-dom

import {
  createSignal as createCoreSignal,
  emptyBoard,
  type CollabConnection,
  type CollabConnectionEvent,
  type CollabSessionDescriptor,
  type SharedSessionStatus,
} from '@dinkster/core'
import { render } from 'solid-js/web'
import { createSignal, Show } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppState, type CollabTabState, type Tab } from '../src/app-state.js'
import type { CollabTransport } from '../src/collab.js'
import { CollabPanel } from '../src/CollabPanel.js'
import { SettingsRegistry } from '../src/settings.js'
import { RequestFailure } from '@dinkster/client'

const flush = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve() }
const nextTask = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await flush() }
const confirmationButton = (root: HTMLElement, label: string): HTMLButtonElement =>
  [...root.querySelectorAll<HTMLButtonElement>('[data-testid="collab-end-confirm"] button')].find((button) => button.textContent === label)!

const unmountPanels: (() => void)[] = []

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(20, 20, 100, 24)] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 100, 24))
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const descriptor = (sessionId = 'session-one', documentId = 'document-one'): CollabSessionDescriptor => ({
  protocolVersion: 1,
  sessionId,
  scope: 'shared',
  documentId,
  revision: 17,
  snapshotRevision: 12,
})

function membership(
  status: ReturnType<typeof createCoreSignal<SharedSessionStatus>>,
  remoteIds: readonly (string | {
    readonly actorId: string
    readonly identity?: { readonly kind: 'human' | 'agent'; readonly displayName?: string; readonly owner?: string; readonly harness?: string }
    readonly proposals?: readonly { readonly id: string; readonly settingId: string; readonly value: boolean | number | string | null; readonly note?: string }[]
  })[] = [],
  session = descriptor(),
): CollabTabState {
  const remotes = createCoreSignal(new Map(remoteIds.map((remote) => {
    const value = typeof remote === 'string' ? { actorId: remote } : remote
    return [value.actorId, value]
  })))
  return {
    descriptor: session,
    baseUrl: 'http://backend.test/a/long/collaboration/path',
    session: { status, doc: { lineage: session.documentId } },
    presence: { remotes, selfIdentity: createCoreSignal(undefined) },
  } as unknown as CollabTabState
}

function mount(options: {
  readonly backend?: boolean
  readonly sessions?: readonly CollabSessionDescriptor[]
  readonly current?: CollabTabState
  readonly list?: () => Promise<readonly CollabSessionDescriptor[]>
  readonly boardList?: () => Promise<readonly CollabSessionDescriptor[]>
  readonly join?: (sessionId: string) => Promise<string | undefined>
  readonly end?: (tabId: string) => Promise<string | undefined>
  readonly tab?: 'none'
} = {}) {
  const tab = {
    id: options.current?.session.doc.lineage ?? 'document-one',
    title: 'A workflow with a deliberately long title that still wraps',
  } as Tab
  const tabs = createCoreSignal<readonly Tab[]>(options.tab === 'none' ? [] : [tab])
  const activeTabId = createCoreSignal<string | undefined>(options.tab === 'none' ? undefined : tab.id)
  const collabTabs = createCoreSignal<ReadonlyMap<string, CollabTabState>>(
    options.current === undefined ? new Map() : new Map([[tab.id, options.current]]),
  )
  const workflowList = options.list ?? (async () => options.sessions ?? [])
  const list = vi.fn((source?: 'workflow' | 'board'): Promise<readonly CollabSessionDescriptor[]> => options.boardList
    ? AppState.prototype.listCollabSessions.call(app, source)
    : workflowList())
  const join = vi.fn(options.join ?? (async () => undefined))
  const leave = vi.fn((tabId: string) => {
    const next = new Map(collabTabs.get())
    next.delete(tabId)
    collabTabs.set(next)
  })
  const end = vi.fn(options.end ?? (async (tabId: string) => {
    leave(tabId)
    return undefined
  }))
  const requestClose = vi.fn()
  const settings = new SettingsRegistry(undefined)
  settings.register({ id: 'canvas.grid.visible', name: 'Show canvas grid', type: 'boolean', defaultValue: true })
  settings.register({ id: 'features.board.enabled', name: 'Enable Boards', type: 'boolean', defaultValue: options.boardList !== undefined })
  const backend = { baseUrl: 'http://collab.test', connection: { principalGeneration: createCoreSignal(0) } }
  const app = {
    tabs,
    activeTabId,
    collabTabs,
    boards: { entries: createCoreSignal([]), discover: options.boardList },
    collabTransport: { list: workflowList },
    backends: createCoreSignal([]),
    backendsTick: createCoreSignal(0),
    collabActorId: 'local-actor-with-a-deliberately-long-identity',
    collabBackend: () => options.backend === false ? undefined : backend,
    listCollabSessions: list,
    joinCollabSession: join,
    leaveCollabSession: leave,
    endCollabSession: end,
    settings,
  } as unknown as AppState
  const root = document.createElement('div')
  document.body.append(root)
  const [open, setOpen] = createSignal(true)
  const unmount = render(() => <Show when={open()}><CollabPanel app={app} requestClose={requestClose} /></Show>, root)
  unmountPanels.push(unmount)
  return { root, app, tabs, activeTabId, collabTabs, list, join, leave, end, requestClose, unmount, setOpen, backend }
}

const productionApps: AppState[] = []

function mountProductionRace() {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  })
  vi.stubGlobal('sessionStorage', undefined)
  let snapshot: unknown
  let snapshotCount = 0
  let currentDescriptor: CollabSessionDescriptor | undefined
  let rejectEnd!: (reason: Error) => void
  let resolveEnd!: () => void
  const pendingEnd = new Promise<void>((resolve, reject) => { resolveEnd = resolve; rejectEnd = reject })
  const connections: Array<{
    closed: boolean
    listeners: Set<(event: CollabConnectionEvent) => void>
  }> = []
  const connect = (): CollabConnection => {
    const state = {
      closed: false,
      listeners: new Set<(event: CollabConnectionEvent) => void>(),
    }
    connections.push(state)
    return {
      sessionId: 'production-watcher-session',
      postOp: async () => ({ kind: 'error', message: 'unexpected operation in management proof' }),
      fetchSnapshot: async () => {
        snapshotCount += 1
        if (snapshot === undefined) throw new Error('missing collaboration fixture snapshot')
        return { revision: 0, document: snapshot }
      },
      fetchOps: async () => ({ kind: 'ops', ops: [] }),
      putSnapshot: async () => ({ kind: 'ok' }),
      sendPresence: () => {},
      onEvent: (listener) => {
        state.listeners.add(listener)
        queueMicrotask(() => {
          if (!state.closed && currentDescriptor !== undefined) {
            listener({ kind: 'connected', descriptor: currentDescriptor })
          }
        })
        return () => state.listeners.delete(listener)
      },
      close: () => { state.closed = true },
    }
  }
  const transport: CollabTransport = {
    create: async (_baseUrl, args) => {
      snapshot = structuredClone(args.snapshot)
      currentDescriptor = {
        ...descriptor('production-watcher-session', args.documentId),
        scope: args.scope,
        ...(args.documentKind === undefined ? {} : { documentKind: args.documentKind }),
        revision: 0,
        snapshotRevision: 0,
      }
      return currentDescriptor
    },
    list: async () => currentDescriptor === undefined ? [] : [currentDescriptor],
    get: async (_baseUrl, sessionId) => sessionId === 'production-watcher-session' ? currentDescriptor : undefined,
    end: () => pendingEnd,
    connect,
  }
  const app = new AppState({ collabTransport: transport })
  productionApps.push(app)
  app.addBackend('http://collab.test', 'Collaboration test', false, 'dinkster')
  const root = document.createElement('div')
  document.body.append(root)
  const requestClose = vi.fn()
  const unmount = render(() => <CollabPanel app={app} requestClose={requestClose} />, root)
  unmountPanels.push(unmount)
  return {
    app,
    root,
    unmount,
    requestClose,
    rejectEnd,
    resolveEnd,
    connectionCount: () => connections.length,
    snapshotCount: () => snapshotCount,
    connectionClosed: (index: number) => connections[index]?.closed,
    emitClosed: () => {
      for (const connection of connections) {
        if (connection.closed) continue
        for (const listener of [...connection.listeners]) listener({ kind: 'session-closed' })
      }
    },
  }
}

afterEach(() => {
  for (const unmount of unmountPanels.splice(0)) unmount()
  vi.useRealTimers()
  for (const app of productionApps.splice(0)) app.dispose()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CollabPanel', () => {
  it('discards the old backend discovery after retargeting and joins only the new backend Board', async () => {
    localStorage.clear()
    sessionStorage.clear()
    const oldList = deferred<void>()
    const boardA = emptyBoard()
    const boardB = emptyBoard()
    let scope = ''
    const sessionFor = (baseUrl: string): CollabSessionDescriptor => ({
      ...descriptor(baseUrl === 'http://discovery-a' ? 'board-a' : 'board-b',
        baseUrl === 'http://discovery-a' ? boardA.lineage : boardB.lineage),
      documentKind: 'board', scope, revision: 0, snapshotRevision: 0,
    })
    const transport: CollabTransport = {
      list: async (baseUrl, requestedScope) => {
        if (baseUrl === 'http://discovery-a') await oldList.promise
        return requestedScope === scope ? [sessionFor(baseUrl)] : []
      },
      get: async (baseUrl, sessionId) => baseUrl === 'http://discovery-b' && sessionId === 'board-b'
        ? sessionFor(baseUrl) : undefined,
      create: async () => { throw new Error('Unexpected publication') },
      end: async () => {},
      connect: () => ({
        sessionId: 'board-b',
        fetchSnapshot: async () => ({ revision: 0, document: boardB }),
        fetchOps: async () => ({ kind: 'ops', ops: [] }),
        putSnapshot: async () => ({ kind: 'ok' }),
        postOp: async () => ({ kind: 'error', message: 'Unexpected edit' }),
        sendPresence: () => {},
        onEvent: (listener) => {
          queueMicrotask(() => listener({ kind: 'connected', descriptor: sessionFor('http://discovery-b') }))
          return () => {}
        },
        close: () => {},
      }),
    }
    const app = new AppState({ collabTransport: transport })
    productionApps.push(app)
    scope = app.boards.scope
    const a = app.addBackend('http://discovery-a', 'A', false, 'dinkster')!
    const b = app.addBackend('http://discovery-b', 'B', false, 'dinkster')!
    const workflow = app.activeTab()!
    app.setTabTarget(workflow.id, a.id)
    app.settings.set('features.board.enabled', true)
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <CollabPanel app={app} requestClose={() => {}} />, root)
    try {
      await flush()
      app.setTabTarget(workflow.id, b.id)
      oldList.resolve()
      await vi.waitFor(() => expect(root.querySelector('[data-session-id="board-b"]')).not.toBeNull())
      expect(root.querySelector('[data-session-id="board-a"]')).toBeNull()
      root.querySelector<HTMLButtonElement>('[data-session-id="board-b"] [data-testid="collab-join"]')!.click()
      await vi.waitFor(() => expect(app.activeTabId.get()).toBe(`page:board:${boardB.lineage}`))
      expect(app.boards.entries.get().map((entry) => entry.session.doc)).toEqual([boardB])
    } finally { oldList.resolve(); unmount() }
  })

  it('discovers, joins, leaves and ends a session-backed Board', async () => {
    const mounted = mountProductionRace()
    const { app, root } = mounted
    app.settings.set('features.board.enabled', true)
    const local = app.boards.open(emptyBoard(), 'References', app.collabBackend()!.baseUrl)
    local.session.dispatch({ command: 'board.item.add', params: { items: [{
      id: 'note', kind: 'note', text: 'Keep this note', rect: { x: 25, y: 40, width: 180, height: 90 },
    }] } })
    const shared = await app.boards.share(local.id)
    app.pages.open(`board:${local.id}`)
    await nextTask()
    expect(root.querySelector('.collab-session-identity h3')?.textContent).toBe('References')
    expect(root.querySelector('[data-testid="collab-status"]')?.textContent).toContain('Shared')
    root.querySelector<HTMLButtonElement>('[data-testid="collab-leave"]')!.click()
    await nextTask()
    expect(app.boards.entries.get()[0]!.shared).toBeUndefined()
    expect(app.boards.entries.get()[0]!.session.doc.items.note).toMatchObject({ text: 'Keep this note' })
    expect(shared.shared!.session.status.get()).toBe('closed')
    app.pages.close(`page:board:${local.id}`)
    app.boards.close(local.id)
    root.querySelector<HTMLButtonElement>('[data-testid="collab-refresh"]')!.click()
    await nextTask()
    expect(root.querySelector('[data-testid="collab-session"]')?.textContent).not.toContain('Board - ')
    expect(root.querySelector('[data-testid="collab-session"] .product-list-row-primary')?.textContent).toBe('References')
    root.querySelector<HTMLButtonElement>('[data-testid="collab-join"]')!.click()
    await nextTask()
    expect(app.activeTabId.get()).toBe(`page:board:${local.id}`)
    expect(root.querySelector('.collab-session-identity h3')?.textContent).toBe('References')
    expect(app.boards.entries.get()[0]!.session.doc.items.note).toMatchObject({ text: 'Keep this note' })
    root.querySelector<HTMLButtonElement>('[data-testid="collab-end"]')!.click()
    expect(root.querySelector('[data-testid="collab-end-confirm"]')).not.toBeNull()
    confirmationButton(root, 'Stop').click()
    mounted.resolveEnd()
    await nextTask()
    expect(app.boards.entries.get()[0]!.shared).toBeUndefined()
    expect(app.boards.entries.get()[0]!.session.doc.items.note).toMatchObject({ text: 'Keep this note' })
    mounted.unmount()
  })

  it('delays first loading, restores known sessions, keeps unchanged rows and isolates principal and failed reads', async () => {
    vi.useFakeTimers()
    const loadingList = deferred<readonly CollabSessionDescriptor[]>()
    let next = loadingList
    const loading = mount({ list: () => next.promise })
    expect(loading.root.querySelector('[data-testid="collab-loading"]')).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(loading.root.querySelector('[data-testid="collab-loading"]')).not.toBeNull()
    expect(loading.root.querySelector('[data-testid="collab-loading"] [role="status"]')).not.toBeNull()
    expect(loading.root.querySelector('[data-testid="collab-loading"]')?.getAttribute('aria-live')).toBe('polite')
    expect(loading.root.querySelector('[data-testid="collab-refresh"]')?.getAttribute('aria-disabled')).toBe('true')
    loadingList.resolve([descriptor()])
    await vi.advanceTimersByTimeAsync(300)
    const first = () => loading.root.querySelector('[data-session-id="session-one"]')
    expect(first()).not.toBeNull()
    loading.setOpen(false)
    next = deferred()
    loading.setOpen(true)
    const retained = first()
    expect(retained).not.toBeNull()
    await vi.advanceTimersByTimeAsync(700)
    expect(first()).toBe(retained)
    expect(loading.root.querySelector('[data-testid="collab-loading"]')).toBeNull()
    next.resolve([descriptor('inserted'), descriptor()])
    await vi.advanceTimersByTimeAsync(0)
    expect(loading.root.querySelectorAll('[data-testid="collab-session"]')).toHaveLength(2)
    expect(first()).toBe(retained)
    next = deferred()
    loading.root.querySelector<HTMLButtonElement>('[data-testid="collab-refresh"]')!.click()
    next.reject(new Error('/private/list-failure'))
    await vi.advanceTimersByTimeAsync(0)
    expect(first()).toBe(retained)
    expect(loading.root.textContent).not.toContain('/private/list-failure')
    loading.setOpen(false)
    next = deferred()
    loading.setOpen(true)
    expect(first()).toBeNull()
    next.resolve([descriptor()])
    await vi.advanceTimersByTimeAsync(0)
    next = deferred()
    loading.backend.connection.principalGeneration.set(1)
    expect(first()).toBeNull()
    const retired = next
    next = deferred()
    loading.backend.connection.principalGeneration.set(2)
    retired.resolve([descriptor('retired')])
    next.resolve([])
    await vi.advanceTimersByTimeAsync(0)
    expect(loading.root.querySelector('[data-session-id="retired"]')).toBeNull()
    expect(loading.root.querySelector('[data-testid="collab-empty"]')?.textContent).toBe('Nobody else is sharing right now.')
    loading.unmount()
    loading.root.remove()
    vi.useRealTimers()

    const unavailable = mount({ backend: false })
    await flush()
    expect(unavailable.list).not.toHaveBeenCalled()
    expect(unavailable.root.querySelector('[data-testid="collab-no-backend"]')?.textContent).toContain('No collaboration backend')
    expect(unavailable.root.querySelector('[data-testid="collab-unshared"]')?.textContent).toContain('Not shared')
    expect(unavailable.root.querySelector('[data-testid="collab-share"]')).toBeNull()
    unavailable.unmount()
    unavailable.root.remove()

    const failed = mount({ list: async () => { throw new RequestFailure('GET', '/api/sessions', 503, 'backend unavailable') } })
    await flush()
    expect(failed.root.querySelector('[data-testid="collab-list-error"]')?.textContent).toContain('Could not load shared workflows')
    expect(failed.root.querySelector('[data-testid="collab-list-error"] [role="alert"]')).not.toBeNull()
    expect(failed.root.querySelector('[data-testid="collab-empty"]')).toBeNull()
  })

  it('publishes either answered session source before its sibling and retains it through failure and recovery', async () => {
    for (const late of ['workflow', 'board'] as const) {
      let answer = deferred<readonly CollabSessionDescriptor[]>()
      const workflow = descriptor('workflow-session')
      const board = { ...descriptor('board-session'), documentKind: 'board' as const, title: 'Shared Board' }
      const mounted = mount({
        list: () => late === 'workflow' ? answer.promise : Promise.resolve([workflow]),
        boardList: () => late === 'board' ? answer.promise : Promise.resolve([board]),
      })
      await nextTask()
      const readyId = late === 'workflow' ? board.sessionId : workflow.sessionId
      const ready = mounted.root.querySelector(`[data-session-id="${readyId}"]`)
      expect(ready).not.toBeNull()
      expect(mounted.root.querySelectorAll('[data-testid="collab-session"]')).toHaveLength(1)
      expect(mounted.root.querySelector('[data-testid="collab-empty"]')).toBeNull()
      answer.reject(new Error('private source error'))
      await nextTask()
      expect(mounted.root.querySelector(`[data-session-id="${readyId}"]`)).toBe(ready)
      expect(mounted.root.querySelector('[data-testid="collab-list-error"]')).not.toBeNull()
      expect(mounted.root.textContent).not.toContain('private source error')
      expect(mounted.root.querySelector('[data-testid="collab-empty"]')).toBeNull()
      answer = deferred()
      mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-list-error"] button')!.click()
      await nextTask()
      expect(mounted.root.querySelector(`[data-session-id="${readyId}"]`)).toBe(ready)
      answer.resolve([late === 'workflow' ? workflow : board])
      await nextTask()
      expect(mounted.root.querySelectorAll('[data-testid="collab-session"]')).toHaveLength(2)
      expect(mounted.root.querySelector(`[data-session-id="${readyId}"]`)).toBe(ready)
      expect(mounted.root.querySelector('[data-testid="collab-list-error"]')).toBeNull()
      mounted.unmount()
      mounted.root.remove()
    }
  })

  it('presents authoritative statuses, long identities, and bounded participant overflow', async () => {
    const status = createCoreSignal<SharedSessionStatus>('live')
    const longSession = descriptor(
      `session-${'s'.repeat(90)}`,
      `document-${'d'.repeat(90)}`,
    )
    const current = membership(status, Array.from({ length: 12 }, (_, index) => `remote-${index}-${'r'.repeat(50)}`), longSession)
    const mounted = mount({ current, sessions: [longSession] })
    await flush()

    expect(mounted.root.querySelector('[data-testid="collab-current-session"]')?.textContent).not.toContain(longSession.sessionId)
    expect(mounted.root.querySelector('[data-testid="collab-session"]')?.textContent).not.toContain(longSession.documentId)
    expect(mounted.root.querySelector('[data-testid="collab-session"]')?.textContent).toContain('A workflow with a deliberately long title')
    expect(mounted.root.querySelectorAll('[data-testid="collab-participant"]')).toHaveLength(12)
    const participants = mounted.root.querySelector<HTMLElement>('[data-testid="collab-participants"]')!
    expect(participants.querySelector('[data-actor-id^="remote-11-"]')?.textContent).toContain('Guest')
    expect(participants.tabIndex).toBe(0)
    expect(participants.getAttribute('aria-label')).toBe('Participants in this collaboration session')

    for (const [next, label] of [
      ['catching-up', 'Receiving changes'],
      ['closed', 'Sharing has ended. Your copy is kept here.'],
      ['error', 'Sharing stopped working. Your copy is kept here.'],
      ['live', 'Shared'],
    ] as const) {
      status.set(next)
      await flush()
      expect(mounted.root.querySelector('[data-testid="collab-current-session"]')!.textContent).toContain(label)
    }
  })

  it('identifies agent participants and who runs them', async () => {
    const current = membership(createCoreSignal<SharedSessionStatus>('live'), [{
      actorId: 'agent-actor-id',
      identity: { kind: 'agent', displayName: 'headless-demo', owner: 'Ada', harness: 'cli' },
    }])
    const mounted = mount({ current })
    await flush()

    const participant = mounted.root.querySelector('[data-testid="collab-participant"]')!
    expect(participant.textContent).toContain('headless-demo')
    expect(participant.textContent).toContain('agent')
    expect(participant.textContent).toContain('run by Ada (cli)')
    expect(participant.textContent).not.toContain('agent-actor-id')
  })

  it('reviews, applies, and locally dismisses agent setting proposals', async () => {
    const current = membership(createCoreSignal<SharedSessionStatus>('live'), [{
      actorId: 'agent-settings',
      identity: { kind: 'agent', displayName: 'settings helper' },
      proposals: [
        { id: 'valid', settingId: 'canvas.grid.visible', value: false, note: 'Reduce visual clutter' },
        { id: 'unknown', settingId: 'future.setting', value: true },
        { id: 'invalid', settingId: 'canvas.grid.visible', value: 7 },
      ],
    }])
    const mounted = mount({ current })
    await flush()

    const cards = mounted.root.querySelectorAll<HTMLElement>('[data-testid="collab-proposal"]')
    expect(cards).toHaveLength(3)
    expect(cards[0]!.textContent).toContain('settings helper')
    expect(cards[0]!.textContent).toContain('Show canvas grid')
    expect(cards[0]!.textContent).not.toContain('canvas.grid.visible')
    expect(cards[0]!.textContent).toContain('now on')
    expect(cards[0]!.textContent).toContain('Show canvas grid: off')
    expect(cards[0]!.textContent).toContain('Reduce visual clutter')

    cards[0]!.querySelector<HTMLButtonElement>('[data-testid="collab-proposal-apply"]')!.click()
    await flush()
    expect(mounted.app.settings.get('canvas.grid.visible')).toBe(false)
    expect(cards[0]!.querySelector('[data-testid="collab-proposal-apply"]')?.textContent).toBe('Applied')

    expect(cards[1]!.textContent).toContain('Not available in this client')
    expect(cards[1]!.querySelector<HTMLButtonElement>('[data-testid="collab-proposal-apply"]')!.disabled).toBe(true)
    expect(cards[2]!.textContent).toContain('Invalid value')
    expect(cards[2]!.querySelector<HTMLButtonElement>('[data-testid="collab-proposal-apply"]')!.disabled).toBe(true)

    cards[0]!.querySelector<HTMLButtonElement>('[data-testid="collab-proposal-dismiss"]')!.click()
    await flush()
    expect(mounted.root.querySelector('[data-proposal-id="valid"]')).toBeNull()
    expect(current.presence.remotes.get().get('agent-settings')?.proposals).toHaveLength(3)
  })

  it('keeps join progress and failures scoped to the exact action', async () => {
    const firstJoin = deferred<string | undefined>()
    const sessions = [descriptor('first'), descriptor('second')]
    const mounted = mount({
      sessions,
      join: (sessionId) => sessionId === 'first' ? firstJoin.promise : Promise.resolve(undefined),
    })
    await flush()

    const joins = mounted.root.querySelectorAll<HTMLButtonElement>('[data-testid="collab-join"]')
    joins[0]!.focus()
    joins[0]!.click()
    expect(joins[0]!.textContent).toContain('Joining')
    expect(joins[0]!.getAttribute('aria-disabled')).toBe('true')
    expect(joins[1]!.getAttribute('aria-disabled')).toBe('false')
    firstJoin.resolve('join request refused')
    await flush()
    expect(mounted.root.querySelector('[role="alert"]')?.textContent).toContain('join request refused')
    expect(document.activeElement).toBe(joins[0])
  })

  it('shows leave progress and moves focus to the truthful local state', async () => {
    const mounted = mount({ current: membership(createCoreSignal<SharedSessionStatus>('live')) })
    await flush()
    const leave = mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-leave"]')!
    leave.click()
    expect(leave.textContent).toContain('Leave')
    expect(leave.getAttribute('aria-busy')).toBe('true')
    await nextTask()

    expect(mounted.leave).toHaveBeenCalledWith('document-one')
    expect(mounted.root.querySelector('[data-testid="collab-unshared"]')).toBe(document.activeElement)
    expect(mounted.root.querySelector('[data-testid="collab-current-session"]')).toBeNull()
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain('You left the collaboration session')
  })

  it('rejoins a live server descriptor through a fresh connection after leaving', async () => {
    const mounted = mountProductionRace()
    await flush()

    await mounted.app.shareActiveTab()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-refresh"]')!.click()
    await nextTask()
    const tabId = mounted.app.activeTab()!.id
    expect(mounted.app.collabFor(tabId)).toBeDefined()
    expect(mounted.root.querySelector('[data-testid="collab-session"]')).not.toBeNull()
    expect(mounted.connectionCount()).toBe(1)
    expect(mounted.snapshotCount()).toBe(1)

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-leave"]')!.click()
    await nextTask()

    expect(mounted.app.collabFor(tabId)).toBeUndefined()
    expect(mounted.connectionClosed(0)).toBe(true)
    expect(mounted.root.querySelector('[data-testid="collab-current-session"]')).toBeNull()
    expect(mounted.root.querySelector('[data-testid="collab-empty"]')).toBeNull()
    expect(mounted.root.querySelectorAll('[data-testid="collab-session"]')).toHaveLength(1)
    expect(mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-join"]')?.disabled).toBe(false)
    expect(mounted.root.querySelector('[data-testid="collab-unshared"]')).toBe(document.activeElement)
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain(
      'You left the collaboration session. The workflow is available locally.',
    )

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-join"]')!.click()
    await nextTask()

    const rejoined = mounted.app.collabFor(tabId)
    expect(mounted.connectionCount()).toBe(2)
    expect(mounted.snapshotCount()).toBe(2)
    expect(mounted.connectionClosed(0)).toBe(true)
    expect(mounted.connectionClosed(1)).toBe(false)
    expect(rejoined?.descriptor.documentId).toBe(tabId)
    expect(rejoined?.session.doc.lineage).toBe(tabId)
    expect(rejoined?.session.status.get()).toBe('live')
    expect(mounted.requestClose).toHaveBeenCalledOnce()
  })

  it('announces membership fallback and restores focus to the local workflow', async () => {
    const mounted = mount({
      current: membership(createCoreSignal<SharedSessionStatus>('live')),
      sessions: [descriptor()],
    })
    await flush()
    mounted.root.querySelector<HTMLElement>('[data-testid="collab-participants"]')!.focus()

    mounted.collabTabs.set(new Map())
    await flush()

    expect(mounted.root.querySelector('[data-testid="collab-unshared"]')).toBe(document.activeElement)
    expect(mounted.root.querySelector('[data-testid="collab-session"]')).toBeNull()
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain(
      'The collaboration session closed. The workflow is available locally.',
    )
  })

  it('keeps remote fallback and an in-flight end failure visible and truthful', async () => {
    const mounted = mountProductionRace()
    await flush()

    await mounted.app.shareActiveTab()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-refresh"]')!.click()
    await nextTask()
    const tabId = mounted.app.activeTab()!.id
    expect(mounted.app.collabFor(tabId)).toBeDefined()
    expect(mounted.root.querySelector('[data-testid="collab-session"]')).not.toBeNull()

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-end"]')!.click()
    await flush()
    confirmationButton(mounted.root, 'Stop').click()
    mounted.emitClosed()
    await nextTask()

    expect(mounted.app.collabFor(tabId)).toBeUndefined()
    expect(mounted.root.querySelector('[data-testid="collab-unshared"]')).toBe(document.activeElement)
    expect(mounted.root.querySelector('[data-testid="collab-session"]')).toBeNull()
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain(
      'The collaboration session closed. The workflow is available locally.',
    )

    mounted.rejectEnd(new RequestFailure('DELETE', '/api/sessions/test', undefined))
    await nextTask()

    expect(mounted.root.querySelector('[data-testid="collab-end-error"]')?.textContent).toContain(
      'The engine did not answer.',
    )
    expect(mounted.root.querySelector('[data-testid="collab-unshared"]')).toBe(document.activeElement)
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain(
      'The end request failed after the collaboration session closed. The workflow is available locally.',
    )
  })

  it('invalidates stale discovery after end and preserves the action success announcement', async () => {
    const firstList = deferred<readonly CollabSessionDescriptor[]>()
    let listCalls = 0
    const current = membership(createCoreSignal<SharedSessionStatus>('live'))
    const mounted = mount({
      current,
      list: () => ++listCalls === 1 ? firstList.promise : Promise.resolve([]),
    })
    await flush()

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-end"]')!.click()
    await flush()
    confirmationButton(mounted.root, 'Stop').click()
    await flush()
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain(
      'The collaboration session ended for everyone. The workflow is available locally.',
    )

    firstList.resolve([descriptor()])
    await nextTask()

    expect(listCalls).toBe(2)
    expect(mounted.root.querySelector('[data-testid="collab-session"]')).toBeNull()
    expect(mounted.root.querySelector('[data-testid="collab-empty"]')).not.toBeNull()
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain(
      'The collaboration session ended for everyone. The workflow is available locally.',
    )
  })

  it('requires end confirmation and retains or restores focus across failure and cancel', async () => {
    const ending = deferred<string | undefined>()
    const mounted = mount({
      current: membership(createCoreSignal<SharedSessionStatus>('live')),
      end: () => ending.promise,
    })
    await flush()

    const end = mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-end"]')!
    end.focus()
    end.click()
    await flush()
    const confirm = confirmationButton(mounted.root, 'Stop')
    expect(document.activeElement).toBe(confirmationButton(mounted.root, 'Cancel'))
    expect(mounted.end).not.toHaveBeenCalled()

    confirm.click()
    expect(confirm.textContent).toBe('Stop')
    expect(confirm.getAttribute('aria-busy')).toBe('true')
    ending.resolve('session owner refused the request')
    await flush()
    expect(mounted.root.querySelector('[role="alert"]')?.textContent).toContain('session owner refused')
    expect(mounted.root.querySelector('[data-testid="collab-end-confirm"]')).not.toBeNull()
    expect(document.activeElement).toBe(confirmationButton(mounted.root, 'Cancel'))

    confirmationButton(mounted.root, 'Cancel').click()
    await flush()
    const restored = mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-end"]')!
    expect(document.activeElement).toBe(restored)
  })

  it('closes after an authoritative join success and announces state changes', async () => {
    const mounted = mount({ sessions: [descriptor()] })
    await flush()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="collab-join"]')!.click()
    await flush()

    expect(mounted.requestClose).toHaveBeenCalledOnce()
    expect(mounted.root.querySelector('[role="status"]')?.textContent).toContain('Joined shared document.')
  })
})
