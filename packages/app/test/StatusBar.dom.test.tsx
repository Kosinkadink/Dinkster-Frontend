// @vitest-environment happy-dom
import { render } from 'solid-js/web'
import { createSignal as solidSignal } from 'solid-js'
import { asPromptId, setLocale, type Signal } from '@dinkster/core'
import type { ConnectionStatus, MemoryStatus, ModelDownloadJob, MountDescriptor } from '@dinkster/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AppState } from '../src/app-state.js'
import { StatusBar } from '../src/StatusBar.js'
import { installAssetConsent } from '../src/dialog-requests.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

let app: AppState
let dispose: (() => void) | undefined

afterEach(() => {
  setLocale('en')
  dispose?.(); app.dispose(); vi.restoreAllMocks(); document.body.replaceChildren(); localStorage.clear()
})

it('counts only the focused workflow and opens its explanatory panels without toggling them closed', async () => {
  app = createWorkflowApp(null)
  const backend = app.backends.get()[0]!
  const other = app.addBackend('/other-status-backend', 'Other backend', false, 'dinkster')!
  backend.schemaState.set({ status: 'ready' })
  vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue({ connection: backend.id, hash: 'status-test', schemas: new Map(), diagnostics: [], resolve: () => undefined })
  const status = backend.connection.status as Signal<ConnectionStatus>
  status.set('connected')
  const [problem, setProblem] = solidSignal<{ count: number; severity: 'error'; label: string }>()
  const [setupStatus, setSetupStatus] = solidSignal<'not-set-up' | 'setting-up'>()
  const opened: string[] = []
  const root = document.createElement('div')
  document.body.append(root)
  for (const owner of [backend, other]) {
    vi.spyOn(owner.connection.api.models, "downloads").mockResolvedValue({ instance: 'test', jobs: [] })
    vi.spyOn(owner.connection, 'fetchMountSettings').mockRejectedValue(new Error('Unavailable in fixture'))
    vi.spyOn(owner.connection.api.memory, 'status').mockResolvedValue({ devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: {}, leases: [] })
  }
  dispose = render(() => <StatusBar app={app} backend={() => backend} tab={() => app.activeTab()} problems={problem}
    setupStatus={setupStatus}
    context={() => '2 nodes, 1 selected'} visible={() => true} placement={() => undefined}
    extensions={<span>Extension state</span>} openPanel={(id) => opened.push(id)} openRuns={() => opened.push('workflow')}
    openAppLog={() => opened.push('app-log')} />, root)
  expect(root.querySelector('[data-testid="status-run"]')?.textContent).toContain('Idle')
  backend.supervisor.set({ protocol: 1, state: 'starting' })
  expect(root.querySelector('[data-testid="status-run"]')).toBeNull()
  backend.supervisor.set(undefined)
  expect(root.querySelector('[data-testid="status-run"]')?.textContent).toContain('Idle')
  expect(root.querySelector('[data-testid="status-problems"]')).toBeNull()
  const tab = app.activeTab()!
  const artifact = { snapshot: tab.store.doc, prompt: { first: {}, second: {} }, scope: { kind: 'full' }, provenance: { toSource: {}, toRuntime: {} }, schemaHash: 'test' }
  const ref = { connection: backend.id, prompt: asPromptId('own-run') }
  app.store.register(ref, artifact as never, 100)
  app.store.apply({ kind: 'started', execution: ref, timestamp: 101 })
  app.store.apply({ kind: 'nodeStates', execution: ref, timestamp: 102, snapshot: true, nodes: { first: { state: 'done' }, second: { state: 'running', value: 0.5 } } })
  app.store.register({ connection: backend.id, prompt: asPromptId('queued') }, artifact as never, 103)
  const foreign = { ...artifact, snapshot: { ...artifact.snapshot, lineage: 'another-workflow' } }
  app.store.register({ connection: backend.id, prompt: asPromptId('foreign-queued') }, foreign as never, 104)
  const foreignRunning = { connection: other.id, prompt: asPromptId('foreign-running') }
  app.store.register(foreignRunning, foreign as never, 105)
  app.store.apply({ kind: 'started', execution: foreignRunning, timestamp: 106 })
  await vi.waitFor(() => expect(root.querySelector('[data-testid="status-run"]')?.textContent).toContain('75%'))
  expect(root.querySelector('[data-testid="status-run"]')?.getAttribute('aria-label')).toContain('1 running, 1 queued')
  expect(root.querySelector('[data-testid="status-run"] .dinkster-run-activity')?.getAttribute('aria-label')).toBe('1 running, 1 queued')
  root.querySelector<HTMLButtonElement>('[data-testid="status-run"]')!.click()
  root.querySelector<HTMLButtonElement>('[data-testid="status-connection"]')!.click()
  root.querySelector<HTMLButtonElement>('[data-testid="status-connection"]')!.click()
  setProblem({ count: 3, severity: 'error', label: '3 problems, worst severity error' })
  root.querySelector<HTMLButtonElement>('[data-testid="status-problems"]')!.click()
  expect(opened).toEqual(['workflow', 'backends', 'backends', 'problems'])
  expect(root.textContent).toContain('Extension state')
  backend.supervisor.set({ protocol: 1, state: 'stopped', role: 'home', installations: 0 })
  setSetupStatus('not-set-up')
  app.backendsTick.update((value) => value + 1)
  expect(root.querySelector('[data-testid="status-connection"]')?.textContent).toContain('not set up')
  expect(root.textContent).not.toContain('Loading nodes')
  backend.supervisor.set({ protocol: 1, state: 'stopped', role: 'home', installations: 1 })
  setSetupStatus('setting-up')
  app.backendsTick.update((value) => value + 1)
  expect(root.querySelector('[data-testid="status-connection"]')?.textContent).toContain('setting up')
  setSetupStatus(undefined)
  expect(root.querySelector('[data-testid="status-connection"]')?.textContent).toContain('No engine is running')
  backend.supervisor.set(undefined)
  status.set('disconnected')
  app.backendsTick.update((value) => value + 1)
  expect(root.querySelector('[data-testid="status-connection"]')?.textContent).toContain('disconnected')
  setLocale('zh-CN')
  for (const [state, words] of [
    ['connecting', '\u6b63\u5728\u8fde\u63a5'],
    ['reconnecting', '\u6b63\u5728\u91cd\u65b0\u8fde\u63a5'],
    ['disconnected', '\u5df2\u65ad\u5f00\u8fde\u63a5'],
    ['connected', '\u5df2\u8fde\u63a5'],
  ] as const) {
    status.set(state)
    app.backendsTick.update((value) => value + 1)
    expect(root.querySelector('[data-testid="status-connection"]')?.getAttribute('aria-label')).toBe(`\u672c\u5730\uff1a${words}`)
    if (state !== 'connected') expect(root.querySelector('[data-testid="status-connection"]')?.textContent).toContain(words)
  }
  status.set('reconnecting')
  app.backendsTick.update((value) => value + 1)
  setLocale('fr-FR')
  expect(root.querySelector('[data-testid="status-connection"]')?.getAttribute('aria-label')).toBe('Local: reconnecting')
  setLocale('en')
  status.set('disconnected')
  app.backendsTick.update((value) => value + 1)
  backend.schemaState.set({ status: 'loading' })
  for (const [state, words, dot] of [
    ['stopped', 'No engine is running', 'no-engine'],
    ['starting', 'Dinkster is starting...', 'starting'],
    ['failed', 'Engine failed', 'failed'],
  ] as const) {
    backend.supervisor.set({ protocol: 1, state })
    if (state === 'starting') expect(root.querySelector('[data-testid="status-connection"]')?.textContent).not.toContain(words)
    else expect(root.querySelector('[data-testid="status-connection"]')?.textContent).toContain(words)
    expect(root.querySelector('[data-testid="status-connection"]')?.getAttribute('data-state')).toBe(dot)
    expect(root.querySelector('[data-testid="status-catalog"]')).toBeNull()
  }
  backend.supervisor.set({ protocol: 1, state: 'ready' })
  expect(root.querySelector('[data-testid="status-connection"]')?.getAttribute('aria-label')).toContain('disconnected')
  expect(root.querySelector('[data-testid="status-catalog"]')).toBeNull()
  status.set('connected')
  expect(root.querySelector('[data-testid="status-catalog"]')).toBeNull()
  expect(root.textContent).not.toContain('Idle')
  backend.schemaState.set({ status: 'error', failure: { key: 'catalog.nodesUnavailable', retryable: true } })
  expect(root.querySelector('[data-testid="status-catalog"]')?.textContent).toContain('Nodes not loaded')
})

it('combines connected backend work, opens App log and withdraws stale work on disconnect', async () => {
  app = createWorkflowApp(null)
  const backend = app.backends.get()[0]!
  const other = app.addBackend('/status-tasks-other', 'Other backend', false, 'dinkster')!
  for (const owner of [backend, other]) {
    vi.spyOn(owner.connection, 'fetchSchemas').mockResolvedValue({ connection: owner.id, hash: 'status-test', schemas: new Map(), diagnostics: [], resolve: () => undefined })
    vi.spyOn(owner.connection.api.models, "downloads").mockResolvedValue({ instance: 'test', jobs: [] })
    vi.spyOn(owner.connection, 'fetchMountSettings').mockRejectedValue(new Error('Unavailable in fixture'))
    vi.spyOn(owner.connection.api.memory, 'status').mockResolvedValue({ devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: {}, leases: [] })
    ;(owner.connection.status as Signal<ConnectionStatus>).set('connected')
  }
  let mounts: MountDescriptor[] = []
  let changed = () => {}
  vi.mocked(backend.connection.fetchMountSettings).mockImplementation(async () => ({ mounts, mountChangesAllowed: true }))
  vi.spyOn(backend.connection, 'onMountsChanged').mockImplementation((listener) => { changed = listener; return () => {} })
  const open = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  dispose = render(() => <StatusBar app={app} backend={() => backend} tab={() => app.activeTab()} problems={() => undefined}
    context={() => undefined} visible={() => true} placement={() => undefined} extensions={null}
    openPanel={() => {}} openRuns={() => {}} openAppLog={open} />, root)
  const background = () => root.querySelector<HTMLButtonElement>('[data-testid="status-background"]')
  expect(background()).toBeNull()
  mounts = [{ id: 'browser-reading', mode: 'read', state: 'scanning', scanProgress: {
    filesDone: 1, filesTotal: 2, bytesDone: 21, bytesTotal: 43, elapsedSeconds: 1, waitingForRun: true,
  } }]
  changed()
  await vi.waitFor(() => expect(background()?.textContent).toContain('browser-reading: waiting for the run'))
  mounts = mounts.map((mount) => ({ ...mount, scanProgress: { ...mount.scanProgress!, waitingForRun: false } }))
  changed()
  await vi.waitFor(() => expect(background()?.textContent).toContain('Reading browser-reading: 1 / 2 files'))
  mounts = [{ id: 'browser-reading', mode: 'read', state: 'ready', entryCount: 2 }]
  changed()
  await vi.waitFor(() => expect(background()).toBeNull())
  backend.composition.set({ done: 2, total: 7 })
  other.composition.set({ done: 4, total: 5 })
  await vi.waitFor(() => expect(background()?.textContent).toContain('2 tasks'))
  expect(background()?.getAttribute('aria-label')).toContain('composing packs 2/7')
  expect(background()?.getAttribute('aria-label')).toContain('Other backend: composing packs 4/5')
  background()!.click()
  expect(open).toHaveBeenCalledOnce()
  const requirements = ['first.safetensors', 'second.safetensors'].map((name) => ({ name, kind: 'model/vae' }))
  const jobs: ModelDownloadJob[] = []
  const selection = { ...requirements[0]!, project: 'studio', provider: 'huggingface' as const,
    source: 'https://huggingface.co/example/model', repo: 'example/model', revision: 'a'.repeat(40),
    file: 'weights.safetensors', sha256: 'b'.repeat(64), size: 8192, license: 'test',
    destination: '/models/vae/first.safetensors', mount: 'models' }
  vi.mocked(backend.connection.api.models.downloads).mockImplementation(async () => ({ instance: 'test', jobs: [...jobs] }))
  vi.spyOn(backend.connection.api.models, "planDownload").mockImplementation(async (requirement) => ({ ...selection,
    ...requirement, status: 'consent-required', planId: requirement.name }))
  vi.spyOn(backend.connection.api.models, "startDownload").mockImplementation(async () => {
    const job: ModelDownloadJob = { ...selection, jobId: 'download', status: 'downloading', received: 1536 }
    jobs.push(job)
    return job
  })
  vi.spyOn(backend.connection.api.models, "cancelDownload").mockImplementation(async () => {
    jobs[0] = { ...jobs[0]!, status: 'cancelled' }
    return jobs[0]
  })
  const controller = app.modelDownloads.modelDownloadsFor(backend, 'studio')
  installAssetConsent({ models: requirements, slot: app.assetConsent,
    modelDownloads: { controller, connection: backend.connection, project: 'studio' } })
  await app.assetConsent.get()!.reviewModel!(0)
  await app.assetConsent.get()!.reviewModel!(1)
  await app.assetConsent.get()!.downloadModels!([0, 1])
  expect(background()?.textContent).toContain('4 tasks')
  expect(background()?.getAttribute('aria-label')).toContain('Downloading first.safetensors, 1.5 of 8 KB')
  expect(background()?.getAttribute('aria-label')).toContain('Waiting to download second.safetensors')
  expect(app.assetConsent.get()?.models?.[0]?.job?.received).toBe(1536)
  app.assetConsent.set(undefined)
  expect(background()?.textContent).toContain('4 tasks')
  jobs[0] = { ...jobs[0]!, received: 3072 }
  await controller.refresh()
  expect(background()?.getAttribute('aria-label')).toContain('Downloading first.safetensors, 3 of 8 KB')
  expect(controller.rows.get()[0]?.job?.received).toBe(3072)
  jobs[0] = { ...jobs[0]!, received: 8192 }
  await app.modelDownloads.modelDownloadsFor(backend, 'another-project').refresh()
  expect(background()?.getAttribute('aria-label')).toContain('Downloading first.safetensors, 8 of 8 KB')
  await controller.cancel(requirements[1]!)
  expect(background()?.textContent).toContain('3 tasks')
  expect(background()?.getAttribute('aria-label')).not.toContain('second.safetensors')
  jobs.push({ ...selection, name: 'external.safetensors', jobId: 'external', size: 0, received: 0, status: 'downloading' })
  await controller.refresh()
  expect(background()?.getAttribute('aria-label')).toContain('Downloading external.safetensors, 0 B')
  expect(background()?.getAttribute('aria-label')).not.toMatch(/of 0 B|0 B \/ 0 B/)
  await controller.cancel(requirements[0]!)
  expect(background()?.textContent).toContain('3 tasks')
  expect(background()?.getAttribute('aria-label')).not.toContain('first.safetensors')
  ;(other.connection.status as Signal<ConnectionStatus>).set('disconnected')
  expect(background()?.textContent).toContain('2 tasks')
  expect(background()?.getAttribute('aria-label')).toContain('composing packs 2/7')
  expect(background()?.getAttribute('aria-label')).not.toContain('Other backend')
  jobs[1] = { ...jobs[1]!, status: 'completed' }
  await app.modelDownloads.modelDownloadsFor(backend, 'another-project').refresh()
  expect(background()?.getAttribute('aria-label')).not.toContain('external.safetensors')
  expect(background()?.getAttribute('aria-label')).toContain('composing packs 2/7')
  ;(backend.connection.status as Signal<ConnectionStatus>).set('disconnected')
  expect(background()).toBeNull()
})

it('shows the fullest measured graphics card and omits CPU, unknown and disconnected readings', async () => {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  app = createWorkflowApp(null)
  const backend = app.backends.get()[0]!
  vi.spyOn(backend.connection, 'fetchSchemas').mockResolvedValue({ connection: backend.id, hash: 'status-test', schemas: new Map(), diagnostics: [], resolve: () => undefined })
  const status = backend.connection.status as Signal<ConnectionStatus>
  status.set('connected')
  const governor = (total: number, free: number) => ({ budgetBytes: null, reservedBytes: 0, consumerFootprintBytes: 0, availableBytes: null, consumers: {}, measured: { totalBytes: total, freeBytes: free } })
  const memory: MemoryStatus = { devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, leases: [], memoryGovernor: {
    'cuda:0': governor(1000, 700), 'cuda:1': governor(2000, 200), cpu: governor(10000, 0), 'cuda:2': { ...governor(1000, 0), measured: null },
  } }
  vi.spyOn(backend.connection.api.memory, 'status').mockResolvedValue(memory)
  vi.spyOn(backend.connection.api.models, "downloads").mockResolvedValue({ instance: 'test', jobs: [] })
  vi.spyOn(backend.connection, 'fetchMountSettings').mockRejectedValue(new Error('Unavailable in fixture'))
  const opened: string[] = []
  const root = document.createElement('div')
  document.body.append(root)
  dispose = render(() => <StatusBar app={app} backend={() => backend} tab={() => undefined} problems={() => undefined}
    context={() => undefined} visible={() => true} placement={() => undefined} extensions={null}
    openPanel={(id) => opened.push(id)} openRuns={() => {}} openAppLog={() => {}} />, root)
  await vi.waitFor(() => expect(root.querySelector('[data-testid="status-memory"]')).not.toBeNull())
  const memoryButton = root.querySelector<HTMLButtonElement>('[data-testid="status-memory"]')!
  expect(memoryButton.textContent).toContain('1.8 KB / 2 KB')
  expect(memoryButton.getAttribute('aria-label')).toContain('cuda:0')
  expect(memoryButton.getAttribute('aria-label')).toContain('cuda:1')
  expect(memoryButton.getAttribute('aria-label')).not.toContain('cuda:2')
  memoryButton.click()
  expect(opened).toEqual(['memory'])
  expect(memoryButton.hasAttribute('data-stale')).toBe(false)
  now += 60_000
  await vi.waitFor(() => expect(memoryButton.getAttribute('aria-label')).toContain('Stale'), { timeout: 2000 })
  expect(memoryButton.hasAttribute('data-stale')).toBe(true)
  status.set('disconnected')
  expect(root.querySelector('[data-testid="status-memory"]')).toBeNull()
})

it('does not poll mounts or model downloads while idle', async () => {
  vi.useFakeTimers()
  try {
    app = createWorkflowApp(null)
    const backend = app.backends.get()[0]!
    const status = backend.connection.status as Signal<ConnectionStatus>
    const downloads = vi.spyOn(backend.connection.api.models, "downloads").mockResolvedValue({ instance: 'test', jobs: [] })
    const mounts = vi.spyOn(backend.connection, 'fetchMountSettings').mockResolvedValue({ mounts: [], mountChangesAllowed: true })
    vi.spyOn(backend.connection.api.memory, 'status').mockResolvedValue({
      devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: {}, leases: [],
    })
    status.set('connected')
    const root = document.createElement('div')
    document.body.append(root)
    dispose = render(() => <StatusBar app={app} backend={() => backend} tab={() => undefined} problems={() => undefined}
      context={() => undefined} visible={() => true} placement={() => undefined} extensions={null}
      openPanel={() => {}} openRuns={() => {}} openAppLog={() => {}} />, root)
    await vi.advanceTimersByTimeAsync(0)
    expect(downloads).toHaveBeenCalledTimes(1)
    expect(mounts).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(downloads).toHaveBeenCalledTimes(1)
    expect(mounts).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
