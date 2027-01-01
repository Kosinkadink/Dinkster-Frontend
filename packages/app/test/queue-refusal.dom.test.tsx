import { prepareWorkflowApp } from './fixtures/workflow-app.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { asPromptId, diag, type DinksterNodesPayload } from '@dinkster/core'
import { buildDinksterRegistry } from '@dinkster/client'
import { App } from '../src/App.js'
import { AppState, GLOBAL_PROBLEMS_OWNER } from '../src/app-state.js'
import { setPanelOpen } from '../src/panel-location.js'

vi.mock('../src/CanvasHost.js', async (original) => ({
  ...await original<typeof import('../src/CanvasHost.js')>(),
  CanvasHost: () => <div data-testid="canvas-stub" />,
}))

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

async function fixture(clean = false) {
  const app = prepareWorkflowApp(new AppState())
  const backend = app.backends.get()[0]!
  const payload: DinksterNodesPayload = {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'queue-test', schemaWire: 2 },
    nodes: {
      EmptyImage: {
        schemaVersion: 2, nodeType: 'EmptyImage', displayName: 'Empty Image', category: 'test',
        body: [
          ...['width', 'height', 'batch_size', 'color'].map((id) => ({
            kind: 'input' as const, id, type: { kind: 'concrete' as const, types: ['INT'] }, required: false,
          })),
          { kind: 'output', id: 'out0', type: { kind: 'concrete', types: ['IMAGE'] } },
        ],
      },
      PreviewImage: {
        schemaVersion: 2, nodeType: 'PreviewImage', displayName: 'Preview Image', category: 'test', outputNode: true,
        body: [{ kind: 'input', id: 'images', type: { kind: 'concrete', types: ['IMAGE'] }, required: true }],
      },
    },
  }
  backend.registry.set(buildDinksterRegistry(backend.id, payload))
  const doc = JSON.parse(readFileSync(resolve('test/fixtures/unresolved-output-dependency.json'), 'utf8'))
  if (clean) {
    delete doc.graphs.g0.nodes.n1
    delete doc.graphs.g0.links.l1
    doc.graphs.g0.links.l0.to = { node: 'n2', port: 'images' }
  }
  await app.openDocument(doc, 'Queue feedback')
  const root = document.createElement('div')
  document.body.append(root)
  dispose = render(() => <App app={app} />, root)
  const queue = root.querySelector<HTMLButtonElement>('[data-testid="queue-button"]')!
  expect(queue.disabled).toBe(false)
  return { app, backend, root, queue }
}

it('keeps Problems current when held lookup answers change without a workflow edit', async () => {
  const { app, backend, root } = await fixture(true)
  try {
    let cap = 9
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ answer: cap }), {
      headers: { 'content-type': 'application/json' },
    }))
    backend.registry.set(buildDinksterRegistry(backend.id, {
      schemaVersion: 1, epoch: 2, dinkster: { version: 'lookup-problems', schemaWire: 2 }, nodes: {
        Width: {
          displayName: 'Width', body: [
            { kind: 'input', id: 'width', type: { kind: 'concrete', types: ['INT'] }, default: 17 },
            { kind: 'input', id: 'cap', type: { kind: 'concrete', types: ['INT'] }, default: 9,
              automatic: { lookup: 'test.cap', args: [] } },
          ],
          validate: [{ check: { formula: 'width <= cap' }, message: 'Width exceeds cap.', fixLabel: 'Use the cap',
            fix: [{ step: 'set', field: 'width', value: { formula: 'cap' } }] }],
        },
      },
    }))
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'lookup-problems', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nodes: { width: { id: 'width', type: 'Width', values: { width: 17 } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } }, view: { graphs: {} } }, 'Lookup problems')
    setPanelOpen(app.panels, app.dock, 'problems', 'right', true)
    const tab = app.activeTab()!
    const original = tab.store.doc
    const panel = () => root.querySelector('[data-testid="problems-panel"]')!
    const call = { nodeType: 'Width', node: 'width', function: 'test.cap', args: [] }
    await backend.lookups.request(call)
    await vi.waitFor(() => expect(panel().textContent).toContain('Width exceeds cap.'))
    cap = 20
    await backend.lookups.request(call, { refresh: true })
    await vi.waitFor(() => expect(panel().textContent).not.toContain('Width exceeds cap.'))
    cap = 4
    await backend.lookups.request(call, { refresh: true })
    await vi.waitFor(() => expect(panel().textContent).toContain('Width exceeds cap.'))
    expect(tab.store.doc).toBe(original)
  } finally {
    app.dispose()
    vi.unstubAllGlobals()
  }
})

it('restores Run only after both the supervisor and catalog recover', async () => {
  const { app, backend, root } = await fixture(true)
  try {
    const queue = () => root.querySelector<HTMLButtonElement>('[data-testid="queue-button"]')
    expect(queue()?.disabled).toBe(false)
    backend.schemaState.set({ status: 'loading' })
    backend.supervisor.set({ protocol: 1, state: 'ready' })
    await vi.waitFor(() => expect(root.querySelector('[data-testid="engine-run-control"]')).not.toBeNull())
    expect(queue()).toBeNull()
    backend.schemaState.set({ status: 'ready' })
    expect(queue()?.disabled).toBe(false)
    backend.supervisor.set({ protocol: 1, state: 'stopped' })
    expect(root.querySelector('[data-testid="engine-start"]')?.textContent).toBe('Start engine')
    expect(queue()).toBeNull()
    backend.schemaState.set({ status: 'loading' })
    backend.supervisor.set({ protocol: 1, state: 'starting' })
    expect(root.querySelector('[data-testid="engine-run-control"]')?.textContent).toContain('Starting')
    backend.supervisor.set({ protocol: 1, state: 'ready' })
    expect(queue()).toBeNull()
    backend.schemaState.set({ status: 'ready' })
    expect(queue()?.disabled).toBe(false)
    backend.supervisor.set(undefined)
    expect(root.querySelector('[data-testid="engine-run-control"]')).toBeNull()
    expect(queue()?.disabled).toBe(false)
  } finally { app.dispose() }
})

it('refuses a managed Home run without an explicitly selected target while keeping the document', async () => {
  const { app, backend, root } = await fixture(true)
  try {
    backend.supervisor.set({ protocol: 1, role: 'home', state: 'ready' })
    const tab = app.activeTab()!
    const original = tab.store.doc
    await app.queue(tab)
    expect(app.problems.get().find((problem) => problem.code === 'submit.targetRequired')?.message)
      .toBe('Choose Run once or Remember here in Projects before running.')
    expect(root.textContent).toContain('Choose Run once or Remember here in Projects before running.')
    expect(tab.store.doc).toBe(original)
  } finally { app.dispose() }
})

it('keeps recovery storage failures in Problems until the edit is protected', async () => {
  const { app, root } = await fixture(true)
  try {
    setPanelOpen(app.panels, app.dock, 'problems', 'right', true)
    app.flushPersistTabs(true)
    await vi.waitFor(() => expect(localStorage.getItem('dinkster.openTabs')).not.toBeNull())
    const original = localStorage.getItem('dinkster.openTabs')
    const tab = app.activeTab()!
    expect((await app.dispatchTo(tab, { command: 'node.setTitle', params: {
      graphId: 'g0', nodeId: 'n0', title: 'Keep my unsaved edit',
    } })).ok).toBe(true)
    const write = localStorage.setItem.bind(localStorage)
    let blocked = true
    const writes = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (blocked && key.startsWith('dinkster.openTabs')) throw new DOMException('Storage full', 'QuotaExceededError')
      write(key, value)
    })
    const notice = () => root.querySelector('[data-testid="problems-panel"] [data-key="workflow-recovery"]')
    app.flushPersistTabs(true)
    await vi.waitFor(() => expect(notice()).not.toBeNull())
    expect(notice()!.textContent).toContain('Save it to keep them.')
    expect(notice()!.querySelector('button')?.textContent).toBe('Save')
    expect(root.querySelector('[data-testid="recovery-storage-error"]')).toBeNull()
    // A refused write waits for the next edit or save; it is not tried again on a timer.
    const refused = writes.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 1300))
    expect(writes.mock.calls.length).toBe(refused)
    expect(localStorage.getItem('dinkster.openTabs')).toBe(original)
    expect(tab.store.doc.graphs.g0!.nodes.n0!.title).toBe('Keep my unsaved edit')
    app.problems.report(GLOBAL_PROBLEMS_OWNER, [diag('warning', 'validation', 'unrelated', 'Keep this advisory')])
    app.flushPersistTabs(true)
    await vi.waitFor(() => expect(notice()).not.toBeNull())
    blocked = false
    app.flushPersistTabs(true)
    await vi.waitFor(() => {
      expect(notice()).toBeNull()
      const saved = JSON.parse(localStorage.getItem('dinkster.openTabs')!)
      expect(saved.tabs.find((entry: { doc: { lineage: string } }) => entry.doc.lineage === tab.id).doc).toEqual(tab.store.doc)
    })
    expect(app.problems.get().some((problem) => problem.code === 'unrelated')).toBe(true)
  } finally { app.dispose() }
})

it('pressing Queue on an invalid graph shows the Problems summary and opens its hidden panel', async () => {
  const { app, root, queue } = (await fixture())
  app.dock.setOpen('right', false)
  app.problems.report(GLOBAL_PROBLEMS_OWNER, [
    diag('warning', 'validation', 'warning.one', 'First advisory'),
    diag('warning', 'validation', 'warning.two', 'Second advisory'),
    diag('info', 'validation', 'info.one', 'First note'),
    diag('info', 'validation', 'info.two', 'Second note'),
    diag('info', 'validation', 'info.three', 'Third note'),
  ])
  expect(root.querySelector('.dinkster-toast-message[data-kind="error"]')).toBeNull()
  expect(app.dock.state.get().zones.right.open).toBe(false)
  queue.click()
  await vi.waitFor(() => expect(root.querySelector('.dinkster-toast-message[data-kind="error"]')).not.toBeNull())
  const toast = root.querySelector('.dinkster-toast-message[data-kind="error"]')!
  expect(app.problems.get().some((problem) => problem.severity === 'error')).toBe(true)
  expect(toast.textContent).toContain('Run refused')
  expect(app.problems.get().find((problem) => problem.code === 'schema.unresolvedType')?.severity).toBe('warning')
  // The missing-node advisory and compile error count alongside the two reported warnings; notes do not.
  expect(toast.querySelector('.dinkster-toast-detail')?.textContent).toBe('4 problems')
  expect(toast.querySelector('.dinkster-toast-lifetime')).toBeNull()
  const open = [...toast.querySelectorAll('button')].find((button) => button.textContent === 'Show problems')!
  open.click()
  await vi.waitFor(() => expect(root.querySelector('[data-testid="problems-panel"]')).not.toBeNull())
  expect(app.dock.state.get().zones.right.open).toBe(true)
  expect(root.querySelector('[data-testid="problems-panel"]')!.closest('[role="tabpanel"]')!.hasAttribute('hidden')).toBe(false)
  expect(root.querySelector('.dinkster-toast-message[data-kind="error"]')).toBeNull()
})

it('holds Run through admission, including a second queue command, then accepts a deliberate next run', async () => {
  const { app, backend, queue } = await fixture(true)
  const tab = app.activeTab()!
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let jobs = 0
  vi.spyOn(backend.connection, 'submit').mockImplementation(async () => {
    const prompt = asPromptId(`run-${++jobs}`)
    await pending
    return { ok: true, execution: { connection: backend.id, prompt } }
  })
  queue.click()
  expect(queue.disabled).toBe(true)
  await vi.waitFor(() => expect(queue.textContent).toContain('Submitting'))
  const repeat = app.queue(tab)
  release()
  await repeat
  await vi.waitFor(() => expect(queue.disabled).toBe(false))
  expect(app.executionsForTab(tab)).toHaveLength(1)
  queue.click()
  await vi.waitFor(() => expect(app.executionsForTab(tab)).toHaveLength(2))
})

it('queues a clean graph and shows only reported node counts in its finished run details', async () => {
  const { app, backend, root, queue } = (await fixture(true))
  app.problems.report(GLOBAL_PROBLEMS_OWNER, [diag('warning', 'validation', 'advisory', 'Not a queue blocker')])
  const tab = app.activeTab()!
  expect(app.compileTab(tab)?.ok).toBe(true)
  const execution = { connection: backend.id, prompt: asPromptId('queue-clean') }
  vi.spyOn(backend.connection, 'submit').mockResolvedValue({
    ok: true, execution,
  })
  queue.click()
  await vi.waitFor(() => expect(app.executionsForTab(tab)).toHaveLength(1))
  expect(root.querySelector('.dinkster-toast-message[data-kind="error"]')).toBeNull()
  app.store.apply({ kind: 'started', execution, timestamp: 1000 })
  app.store.apply({ kind: 'completed', execution, timestamp: 31000 })
  setPanelOpen(app.panels, app.dock, 'runs', 'right', true)
  await vi.waitFor(() => expect(root.querySelector('[data-testid="chosen-run"]')).not.toBeNull())
  root.querySelector<HTMLButtonElement>('[data-testid="runs-panel"] button[aria-label="More for Queue feedback"]')!.click()
  const details = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === 'Details')!
  expect(details).toBeDefined()
  details.click()
  const facts = () => root.querySelector('[data-testid="chosen-run-details"]')!
  expect(facts().textContent).toContain('30s')
  expect([...facts().querySelectorAll('dt')].map((label) => label.textContent)).not.toContain('Nodes')
  app.store.apply({ kind: 'nodeStates', execution, timestamp: 32000, nodes: {
    n0: { state: 'done' }, n1: { state: 'cached' }, n2: { state: 'cached' },
  } })
  await vi.waitFor(() => expect(facts().textContent).toContain('1 node ran, 2 from cache'))
})

it('keeps repeated operation feedback in the shared stack without inserting it into the status row', async () => {
  const { app, root } = await fixture(true)
  const row = root.querySelector('[data-testid="status-bar"]')!
  const before = row.textContent
  app.showTransientStatus('Saved')
  app.showTransientStatus('Saved')
  app.showTransientStatus('Download started')
  await vi.waitFor(() => expect(root.querySelectorAll('.dinkster-toast-message')).toHaveLength(3))
  expect([...root.querySelectorAll('.dinkster-toast-message')].map((element) => element.textContent)).toEqual([
    'Saved', 'Saved', 'Download started',
  ])
  expect(row.textContent).toBe(before)
  expect(row.querySelector('.dinkster-toast-message')).toBeNull()
  root.querySelector<HTMLButtonElement>('.dinkster-toast-message button')!.click()
  await vi.waitFor(() => expect(root.querySelectorAll('.dinkster-toast-message')).toHaveLength(2))
  expect(app.toastNotifications.get().map((item) => item.message)).toEqual(['Saved', 'Download started'])
  app.dispose()
})

it.each([undefined, 'Connection lost'])('shows sharing progress and its result as toasts: %s', async (error) => {
  const { app, root } = await fixture(true)
  let finish!: (error: string | undefined) => void
  vi.spyOn(app, 'shareActiveTab').mockReturnValue(new Promise((resolve) => { finish = resolve }))
  root.querySelector(`[data-testid="tab-bar"] [data-tab-id="${app.activeTab()!.id}"]`)!.dispatchEvent(
    new MouseEvent('contextmenu', { clientX: 20, clientY: 20, bubbles: true, cancelable: true }),
  )
  const share = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === 'Share')!
  expect(share).toBeDefined()
  vi.useFakeTimers()
  try {
    share.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    await vi.advanceTimersByTimeAsync(0)
    const progress = root.querySelector('.dinkster-toast-message')!
    expect(progress.textContent).toContain('Sharing...')
    expect(progress.querySelector('.dinkster-toast-subject')?.textContent).toBe('Queue feedback')
    expect(progress.querySelector('.dinkster-toast-lifetime')).toBeNull()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(root.querySelector('.dinkster-toast-message')).toBe(progress)
    app.showTransientStatus('Another operation')
    finish(error)
    await vi.advanceTimersByTimeAsync(0)
    expect(progress.querySelector('.dinkster-message-copy > span:first-child')?.textContent).toBe(
      error === undefined ? 'Shared' : 'Share failed: Connection lost',
    )
    expect([...root.querySelectorAll('.dinkster-toast-message')]).toHaveLength(2)
    expect(root.querySelector('.dinkster-toast-message')).toBe(progress)
    expect(progress.querySelector('.dinkster-toast-lifetime') !== null).toBe(error === undefined)
    expect(root.querySelector('[data-testid="status-bar"]')?.textContent).not.toContain('Sharing')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(progress.hasAttribute('data-leaving')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(progress.hasAttribute('data-leaving')).toBe(error === undefined)
    await vi.advanceTimersByTimeAsync(200)
    expect(progress.isConnected).toBe(error !== undefined)
  } finally {
    app.dispose()
    vi.useRealTimers()
  }
})
