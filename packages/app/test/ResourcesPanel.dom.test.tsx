import { createSignal as coreSignal } from '@dinkster/core'
import type { ConnectionStatus, DinksterConnection, MemoryStatus } from '@dinkster/client'
import { RequestFailure, RuntimeSettingsError } from '@dinkster/client'
import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { ResourcesPanel } from '../src/ResourcesPanel.js'
import { MemoryStatusController } from '../src/memory-status.js'

const payload: MemoryStatus = {
  devices: {}, queue: { queued: 3, running: ['job-1'], maxRunningJobs: 2, paused: false },
  memoryGovernor: { 'vram:cuda:0': {
    budgetBytes: 8e9, reservedBytes: 0, consumerFootprintBytes: 3e9, availableBytes: 5e9,
    measured: { freeBytes: 5e9, totalBytes: 12e9, torchReservedBytes: 4e9, torchAllocatedBytes: 3.5e9, gpuName: 'Measured GPU' },
    consumers: { models: 3e9 },
  } },
  leases: null,
  consumerDetails: { models: [{ itemId: 'm1', displayName: 'Flux model', bytesByResidency: { 'vram:cuda:0': 3e9, ram: 1e9 } }] },
}

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })

const action = (root: HTMLElement, name: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === name)!
const editLimit = async (root: HTMLElement, name: string, value: string) => {
  root.querySelector<HTMLButtonElement>(`[aria-label^="${name}:"]`)!.click()
  await flush()
  const input = root.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await flush()
}

it('publishes usage before details and limits, keeps it after their failure and continues live updates', async () => {
  let answerDetails!: (value: MemoryStatus) => void
  let failDetails!: (cause: Error) => void
  let answerSettings!: (value: unknown) => void
  let failSettings!: (cause: Error) => void
  let push!: (value: MemoryStatus) => void
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: (details = false) => details ? new Promise<MemoryStatus>((resolve, reject) => { answerDetails = resolve; failDetails = reject }) : Promise.resolve(payload) },
      runtimeSettings: { settings: () => new Promise((resolve, reject) => { answerSettings = resolve; failSettings = reject }) } },
    onMemoryStatus: (listener: (value: MemoryStatus) => void) => { push = listener; return () => {} },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  try {
    expect.soft(root.textContent).not.toContain('Loading resources...')
    await flush()
    const card = root.querySelector('.dinkster-resource-card')
    expect(card).not.toBeNull()
    expect(root.textContent).toContain('6.5 of 11.2 GB')
    expect(root.textContent).not.toContain('Flux model')
    expect(root.textContent).not.toContain('0 models loaded')
    const memoryPart = (name: string) => root.querySelector(`[data-part="${name}"] dd`)?.textContent
    expect(memoryPart('models')).toBe('Loading')
    expect(memoryPart('held')).toBe('477 MB')
    expect(memoryPart('other')).toBe('Loading')
    failDetails(new Error('Details unavailable')); failSettings(new Error('Limits unavailable')); await flush()
    expect(root.querySelector('.dinkster-resource-card')).toBe(card)
    expect(memoryPart('models')).toBe('Not known')
    expect(memoryPart('other')).toBe('Not known')
    expect(card!.querySelectorAll('[role="alert"]')).toHaveLength(1)
    expect(root.querySelector('.dinkster-resource-footer')).toBeNull()
    expect(card!.querySelector('[role="alert"]')?.textContent).toContain('Could not load model details')
    for (const retry of root.querySelectorAll<HTMLButtonElement>('[role="alert"] button')) retry.click()
    await flush()
    answerDetails(payload); await flush()
    expect(root.textContent).toContain('Flux model')
    expect(root.querySelector('.dinkster-resource-footer')?.textContent).not.toContain('Could not load')
    expect(memoryPart('models')).toBe('2.8 GB')
    expect(memoryPart('other')).toBe('3.3 GB')
    expect(root.textContent).not.toContain('Limits')
    answerSettings({ categories: { granted: ['memory-headroom'], available: ['memory-headroom'] }, settings: { 'memory-headroom': { value: 1e9, writable: true } } })
    await flush()
    expect(root.textContent).toContain('Flux model')
    expect(root.textContent).toContain('Limits')
    const first = root.textContent
    await flush()
    expect(root.textContent).toBe(first)
    push({ ...payload, memoryGovernor: { 'vram:cuda:0': { ...payload.memoryGovernor!['vram:cuda:0']!, measured: { freeBytes: 2e9, totalBytes: 12e9, gpuName: 'Measured GPU' } } } })
    await flush()
    expect(root.querySelector('.dinkster-resource-card')).toBe(card)
    expect(root.textContent).toContain('9.3 of 11.2 GB')
    expect(root.textContent).not.toContain('Loading resources...')
    vi.spyOn(connection.api.memory, 'status').mockImplementation(() => new Promise(() => {}))
    ;(connection.status as ReturnType<typeof coreSignal<ConnectionStatus>>).set('disconnected')
    await flush()
    expect(root.textContent).toContain('9.3 of 11.2 GB')
    expect(root.textContent).toContain('Flux model')
  } finally { unmount() }
})

it('matches multi-card limit numbers to headings and applies edits to the matching device', async () => {
  const card = payload.memoryGovernor!['vram:cuda:0']!
  let push: ((next: MemoryStatus) => void) | undefined
  const snapshot = (secondName: string): MemoryStatus => ({ ...payload, memoryGovernor: {
    'vram:cuda:3': { ...card, measured: { ...card.measured!, gpuName: 'NVIDIA RTX PRO 6000' } },
    'vram:cuda:0': { ...card, measured: { ...card.measured!, gpuName: secondName } },
  } })
  const updateRuntimeSetting = vi.fn(async (_category: string, value: unknown) => ({ value, writable: true }))
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: async () => snapshot('NVIDIA RTX PRO 6000') }, runtimeSettings: {
      settings: async () => ({ categories: { granted: ['memory-budgets'], available: ['memory-budgets'] }, settings: { 'memory-budgets': { value: { 'vram:cuda:3': '7G' }, writable: true } } }),
      update: updateRuntimeSetting,
    } },
    onMemoryStatus: (listener: (next: MemoryStatus) => void) => { push = listener; return () => {} },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  for (const secondName of ['NVIDIA RTX PRO 6000', 'Intel Arc B570 Graphics']) {
    push!(snapshot(secondName)); await flush()
    const headings = root.querySelectorAll('.dinkster-resource-card-heading')
    expect(headings[0]!.textContent).toContain('NVIDIA RTX PRO 6000 Card 1 of 2')
    expect(headings[1]!.textContent).toContain(`${secondName} Card 2 of 2`)
    expect(root.querySelector('[aria-label="card 1: 7 GB"]')).not.toBeNull()
    expect(root.querySelector('[aria-label="card 2: auto"]')).not.toBeNull()
  }
  await editLimit(root, 'card 2', '3 GB')
  expect(action(root, 'Apply')).toBeDefined()
  action(root, 'Reset').click(); await flush()
  expect(root.querySelector('[aria-label="card 2: auto"]')).not.toBeNull()
  await editLimit(root, 'card 2', '5 GB')
  action(root, 'Apply').click(); await flush()
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-budgets', { 'vram:cuda:3': '7G', 'vram:cuda:0': 5 * 1024 ** 3 })
  expect(action(root, 'Apply')).toBeUndefined()
  unmount()
})

it('stages typed limits until Apply, resets without writing and keeps a rejected edit retryable', async () => {
  const section = (value: unknown) => ({ value, writable: true, source: 'persisted', mutability: 'on-worker-restart', persistence: { available: true, persisted: true } })
  const updateRuntimeSetting = vi.fn(async (_category: string, value: unknown) => section(value))
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'), api: { memory: { status: async () => payload }, runtimeSettings: {
      settings: async () => ({ categories: { granted: ['memory-headroom'], available: ['memory-headroom'] }, settings: { 'memory-headroom': section(123456789) } }),
      update: updateRuntimeSetting,
    } },
    onMemoryStatus: () => () => {},
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === text)
  const edit = async (value: string) => {
    root.querySelector<HTMLButtonElement>('[aria-label^="always keep free:"]')!.click()
    await flush()
    const input = root.querySelector<HTMLInputElement>('input[aria-label="always keep free"]')!
    expect(input.value).toBe('123456789 B')
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
  }
  expect(button('Apply')).toBeUndefined()
  await edit('768 MB')
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  expect(button('Apply')).toBeDefined()
  expect(root.textContent).not.toContain('Applies the next time the engine starts.')
  button('Reset')!.click(); await flush()
  expect(button('Apply')).toBeUndefined()
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  await edit('768 MB')
  updateRuntimeSetting.mockRejectedValueOnce(new Error('Save refused.'))
  button('Apply')!.click(); await flush()
  expect(button('Apply')).toBeDefined()
  expect(root.textContent).not.toContain('Applies the next time the engine starts.')
  button('Apply')!.click(); await flush()
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-headroom', 805306368)
  expect(button('Apply')).toBeUndefined()
  expect(root.textContent).toContain('Applies the next time the engine starts.')
  unmount()
})

it('publishes the complete detailed snapshot before a held base read and rejects the superseded base', async () => {
  let answerBase!: (value: MemoryStatus) => void
  let answerDetails!: (value: MemoryStatus) => void
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: (details = false) => new Promise<MemoryStatus>((resolve) => {
      if (details) answerDetails = resolve
      else answerBase = resolve
    }) }, runtimeSettings: { settings: async () => ({ categories: { granted: [], available: [] }, settings: {} }) } },
    onMemoryStatus: () => () => {},
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  try {
    await flush()
    answerDetails(payload); await flush()
    expect(root.textContent).toContain('6.5 of 11.2 GB')
    expect(root.textContent).toContain('Flux model')
    answerBase({ ...payload, memoryGovernor: {} }); await flush()
    expect(root.textContent).toContain('6.5 of 11.2 GB')
    expect(root.textContent).toContain('Flux model')
  } finally { unmount() }
})

it('rejects a base response superseded by push and details invalidated by closing', async () => {
  const status = coreSignal<ConnectionStatus>('connected')
  let push: ((next: MemoryStatus) => void) | undefined
  let resolveBase: ((value: MemoryStatus) => void) | undefined
  let resolveDetail: ((value: MemoryStatus) => void) | undefined
  const accepted: MemoryStatus[] = []
  const controller = new MemoryStatusController({ status,
    onMemoryStatus: (listener) => { push = listener; return () => {} },
    api: { memory: { status: (details = false) => new Promise((resolve) => { if (details) resolveDetail = resolve; else resolveBase = resolve }) } },
  }, (next) => accepted.push(next), () => {}, (() => 1) as never, (() => {}) as never, () => 1000)
  push!(payload)
  resolveBase!({ ...payload, queue: { ...payload.queue, queued: 99 } })
  await flush()
  controller.setExpanded('resources', true)
  controller.setExpanded('resources', false)
  resolveDetail!(payload)
  await flush()
  expect(accepted).toEqual([payload])
  controller.dispose()
})

it('ends initial loading after a telemetry failure and retries before recovery', async () => {
  let reject: ((reason: Error) => void) | undefined
  let push: ((next: MemoryStatus) => void) | undefined
  let settingsFailed = true
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: (details = false) => details ? new Promise<MemoryStatus>(() => {}) : new Promise<MemoryStatus>((_resolve, rejectRequest) => { reject = rejectRequest }) }, runtimeSettings: { settings: async () => {
      if (settingsFailed) throw new Error('Settings unavailable')
      return { categories: { granted: [], available: [] }, settings: {} }
    } } },
    onMemoryStatus: (listener: (next: MemoryStatus) => void) => { push = listener; return () => {} },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  expect(root.textContent).not.toContain('Loading resources...')
  reject!(new RequestFailure('GET', '/memory/status', 503, 'Telemetry unavailable.')); await flush()
  expect(root.textContent).toContain('Could not load resources')
  expect(root.querySelectorAll('[role="alert"]')).toHaveLength(1)
  expect(root.textContent).not.toContain('Loading resources...')
  root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
  expect(root.textContent).toContain('Could not load resources')
  expect(root.querySelector('[role="alert"] button')?.getAttribute('aria-busy')).toBe('true')
  expect(root.textContent).not.toContain('Loading resources...')
  const card = payload.memoryGovernor!['vram:cuda:0']!
  const measured = { ...card.measured!, gpuName: 'Intel(R) Arc(TM) B570 Graphics' }
  push!({ ...payload, memoryGovernor: { 'vram:cuda:0': { ...card, measured } } }); await flush()
  expect(root.textContent).toContain('Intel Arc B570 Graphics')
  expect(root.textContent).not.toContain('Intel(R)')
  expect(measured.gpuName).toBe('Intel(R) Arc(TM) B570 Graphics')
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('Could not load settings')
  settingsFailed = false
  root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
  await flush()
  expect(root.querySelector('[role="alert"]')).toBeNull()
  expect(root.textContent).not.toContain('Loading resources...')
  unmount()
})

it.each([
  { models: true, allocator: false, inconsistent: false, expected: 'Models: 2.8 GB, Other memory: 3.7 GB' },
  { models: false, allocator: true, inconsistent: false, expected: 'Held, unused: 477 MB, Other memory: 6.1 GB' },
  { models: false, allocator: false, inconsistent: false, expected: 'Used: 6.5 GB' },
  { models: true, allocator: true, inconsistent: true, expected: 'Used: 6.5 GB' },
])('draws only independently reported parts: $expected', async ({ models, allocator, inconsistent, expected }) => {
  const measured = { freeBytes: 5e9, totalBytes: 12e9, ...(allocator ? { torchReservedBytes: inconsistent ? 12e9 : 4e9, torchAllocatedBytes: 3.5e9 } : {}) }
  const { consumerDetails: _details, ...base } = payload
  const status: MemoryStatus = { ...base, ...(models ? { consumerDetails: payload.consumerDetails! } : {}), memoryGovernor: { 'vram:cuda:0': { ...payload.memoryGovernor!['vram:cuda:0']!, measured } } }
  const connection = { principalGeneration: coreSignal(0), status: coreSignal<ConnectionStatus>('connected'), api: { memory: { status: async () => status }, runtimeSettings: { settings: async () => ({ categories: { granted: ['memory-headroom'], available: ['memory-headroom'] }, settings: { 'memory-headroom': { value: 1e9, writable: true } } }) } }, onMemoryStatus: () => () => {} } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  expect(root.querySelector('svg.dinkster-resource-bar')!.getAttribute('aria-label')).toBe(expected)
  expect(root.querySelector('[aria-label^="always keep free:"]')!.textContent).toContain('954 MB')
  unmount()
})

it('preserves untouched sizes and unnamed budgets when applying a named budget', async () => {
  const configured = { 'vram:cuda:0': '7G', ram: 123456789, disk: 25e9, 'vram:cuda:1': 6e9, custom: 987654321 }
  const status: MemoryStatus = { ...payload, memoryGovernor: { ...payload.memoryGovernor, ram: { ...payload.memoryGovernor!['vram:cuda:0']!, measured: null }, 'vram:cuda:1': { ...payload.memoryGovernor!['vram:cuda:0']!, measured: null } } }
  const updateRuntimeSetting = vi.fn(async (_category: string, value: unknown) => ({ value, writable: true }))
  const connection = { principalGeneration: coreSignal(0), status: coreSignal<ConnectionStatus>('connected'), api: { memory: { status: async () => status }, runtimeSettings: { settings: async () => ({ categories: { granted: ['memory-budgets'], available: ['memory-budgets'] }, settings: { 'memory-budgets': { value: configured, writable: true } } }), update: updateRuntimeSetting } }, onMemoryStatus: () => () => {} } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  expect(root.querySelector('[aria-label="memory limit: 7 GB"]')).not.toBeNull()
  expect(root.querySelector('[aria-label^="system memory:"]')).not.toBeNull()
  expect(root.querySelector('[aria-label^="disk:"]')).not.toBeNull()
  expect(root.textContent).not.toContain('custom')
  expect(root.textContent).not.toContain('vram:cuda:1')
  expect(root.querySelectorAll('.dinkster-resource-card')).toHaveLength(1)
  await editLimit(root, 'memory limit', '7 GB')
  expect(action(root, 'Apply')).toBeUndefined()
  await editLimit(root, 'memory limit', '8 GB')
  expect(action(root, 'Apply')).toBeDefined()
  await editLimit(root, 'memory limit', '7 GB')
  expect(action(root, 'Apply')).toBeUndefined()
  await editLimit(root, 'disk', '1.75 GB')
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  action(root, 'Apply').click(); await flush()
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-budgets', { ...configured, disk: 1879048192 })
  await editLimit(root, 'disk', '2 GB')
  await editLimit(root, 'system memory', 'bad size')
  const invalid = root.querySelector<HTMLInputElement>('input[aria-label="system memory"]')!
  expect(invalid.getAttribute('aria-invalid')).toBe('true')
  expect(root.querySelector(`[id="${invalid.getAttribute('aria-describedby')}"]`)!.textContent).toBe('Enter a size in B, KB, MB, GB or TB.')
  action(root, 'Apply').click(); await flush()
  expect(updateRuntimeSetting).toHaveBeenCalledTimes(1)
  action(root, 'Reset').click(); await flush()
  expect(root.querySelector('[aria-invalid="true"]')).toBeNull()
  expect(action(root, 'Apply')).toBeUndefined()
  await editLimit(root, 'system memory', '2G')
  updateRuntimeSetting.mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'memory-budgets', message: 'Exact budget rejected.' }))
  action(root, 'Apply').click(); await flush()
  expect(root.querySelector('.dinkster-field-error')!.textContent).toBe('Resource settings could not be updated.')
  expect(root.querySelector('[aria-label="system memory: 2 GB"]')).not.toBeNull()
  expect(action(root, 'Apply')).toBeDefined()
  action(root, 'Reset').click(); await flush()
  expect(action(root, 'Apply')).toBeUndefined()
  unmount()
})

it('offers measured-card limits without inventing a reported budget and unloads unmeasured residency', async () => {
  const status: MemoryStatus = { ...payload, memoryGovernor: {
    'vram:cuda:0': { ...payload.memoryGovernor!['vram:cuda:0']!, budgetBytes: null },
    ram: { ...payload.memoryGovernor!['vram:cuda:0']!, measured: null },
  } }
  const updateRuntimeSetting = vi.fn(async (_category: string, value: unknown) => ({ value, writable: true }))
  const unloadMemory = vi.fn(async () => ({ requestedBytes: 3e9, freedBytes: 3e9 }))
  const connection = { principalGeneration: coreSignal(0), status: coreSignal<ConnectionStatus>('connected'), api: { memory: { status: async () => status, trim: unloadMemory }, runtimeSettings: { settings: async () => ({ categories: { granted: ['memory-budgets'], available: ['memory-budgets'] }, settings: { 'memory-budgets': { value: {}, writable: true } } }), update: updateRuntimeSetting } }, onMemoryStatus: () => () => {} } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  expect(root.querySelector('[aria-label="memory limit: auto"]')).not.toBeNull()
  expect(root.querySelector('.dinkster-resource-limit')).toBeNull()
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  await editLimit(root, 'memory limit', '987654321 B')
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  action(root, 'Apply').click(); await flush()
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-budgets', { 'vram:cuda:0': 987654321 })
  const all = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Unload unused')!
  all.click(); await flush()
  expect(unloadMemory.mock.calls).toEqual([['vram:cuda:0'], ['ram']])
  unmount()
})

it('reports known card totals for closed engines without counting system memory', async () => {
  const connection = (memoryGovernor: MemoryStatus['memoryGovernor']) => ({
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: async () => ({ ...payload, memoryGovernor }) }, runtimeSettings: { settings: async () => ({ categories: { granted: [], available: [] }, settings: {} }) } },
    onMemoryStatus: () => () => {},
  }) as unknown as DinksterConnection
  const card = payload.memoryGovernor!['vram:cuda:0']!
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[
    { id: 'local', label: 'Local', connection: connection(null) },
    { id: 'studio', label: 'Studio', connection: connection({
      'vram:cuda:0': card,
      'vram:cuda:1': { ...card, measured: { totalBytes: 24e9, freeBytes: 20e9 } },
      ram: { ...card, measured: { totalBytes: 64e9, freeBytes: 32e9 } },
    }) },
  ]} activeBackendId="local" />, root)
  await flush()
  const studio = root.querySelector('[data-backend="studio"] button')!
  expect(studio.getAttribute('aria-expanded')).toBe('false')
  expect(studio.textContent).toContain('10.2 of 33.5 GB')
  expect(root.querySelector('[data-backend="local"] .dinkster-metadata')!.textContent).toBe('')
  unmount()
})

it('targets a backend repeatedly without collapsing other backends', async () => {
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: async () => ({ ...payload, memoryGovernor: null }) }, runtimeSettings: { settings: async () => ({ categories: { granted: [], available: [] }, settings: {} }) } },
    onMemoryStatus: () => () => {},
  } as unknown as DinksterConnection
  const [focusBackend, setFocusBackend] = createSignal<{ id: string }>()
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }, { id: 'studio', label: 'Studio', connection }]} activeBackendId="local" focusBackend={focusBackend()} />, root)
  const row = (id: string) => root.querySelector(`[data-backend="${id}"]`)!
  const button = (id: string) => row(id).querySelector('button')!
  await flush()
  expect(button('local').getAttribute('aria-expanded')).toBe('true')
  expect(button('studio').getAttribute('aria-expanded')).toBe('false')
  setFocusBackend({ id: 'studio' }); await flush()
  expect(button('studio').getAttribute('aria-expanded')).toBe('true')
  expect(button('local').getAttribute('aria-expanded')).toBe('true')
  button('studio').click(); await flush()
  expect(button('studio').getAttribute('aria-expanded')).toBe('false')
  setFocusBackend({ id: 'studio' }); await flush()
  expect(button('studio').getAttribute('aria-expanded')).toBe('true')
  expect(row('studio').textContent).toContain('Queued3')
  expect(row('studio').textContent).not.toContain('Limits')
  unmount()
})

it('replaces unload only for reported live use and restores it when use ends', async () => {
  let live = false
  let push: ((next: MemoryStatus) => void) | undefined
  const snapshot = (): MemoryStatus => ({ ...payload, consumerDetails: { models: [
    { ...payload.consumerDetails!.models![0]!, inUse: live },
    { itemId: 'unknown', displayName: 'Unsupported model', bytesByResidency: { 'vram:cuda:0': 1e9 } },
  ] } })
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: async () => snapshot() }, runtimeSettings: { settings: async () => ({ categories: { granted: [], available: [] }, settings: {} }) } },
    onMemoryStatus: (listener: (next: MemoryStatus) => void) => { push = listener; return () => {} },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  expect(root.querySelector('[aria-label="Unload Flux model"]')).not.toBeNull()
  expect(root.querySelector('[aria-label="Unload Unsupported model"]')).not.toBeNull()
  live = true; push!(snapshot()); await flush()
  expect(root.querySelector('[aria-label="Unload Flux model"]')).toBeNull()
  expect(root.querySelector('.dinkster-resource-model')!.textContent).toContain('In use')
  expect(root.querySelector('[aria-label="Unload Unsupported model"]')).not.toBeNull()
  expect(root.textContent).toContain('Unload unused')
  live = false; push!(snapshot()); await flush()
  expect(root.querySelector('[aria-label="Unload Flux model"]')).not.toBeNull()
  expect(root.querySelector('.dinkster-resource-model')!.textContent).not.toContain('In use')
  unmount()
})

it('preserves focused model rows across snapshots and immediately unloads the selected residency', async () => {
  let push: ((next: MemoryStatus) => void) | undefined
  const unloadMemory = vi.fn(async () => ({ requestedBytes: 3e9, freedBytes: 3e9 }))
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: async () => payload, trim: unloadMemory }, runtimeSettings: {
      settings: async () => ({ categories: { granted: ['memory-budgets'], available: ['memory-budgets'] }, settings: { 'memory-budgets': { value: {}, writable: true } } }),
      update: async () => { throw new RequestFailure('PUT', '/api/settings', 400, 'Server refused the memory limit.') },
    } },
    onMemoryStatus: (listener: (next: MemoryStatus) => void) => { push = listener; return () => {} },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  expect(root.textContent).toContain('6.5 of 11.2 GB')
  expect(root.querySelector('svg.dinkster-resource-bar')!.getAttribute('aria-label')).toBe('Models: 2.8 GB, Held, unused: 477 MB, Other memory: 3.3 GB')
  expect(root.querySelector('.dinkster-resource-model')!.textContent).toContain('2.8 GB')
  const unload = root.querySelector<HTMLButtonElement>('[aria-label="Unload Flux model"]')!
  unload.focus()
  push!({ ...payload }); await flush()
  expect(document.activeElement).toBe(unload)
  unload.click(); await flush()
  expect(unloadMemory).toHaveBeenCalledWith('vram:cuda:0', 'models', 'm1')
  expect(root.textContent).not.toContain('Resources updated.')
  await editLimit(root, 'memory limit', '7 GB')
  action(root, 'Apply').click(); await flush()
  expect(root.textContent).toContain('Resource settings could not be updated.')
  expect(root.querySelector('[aria-label="memory limit: 7 GB"]')).not.toBeNull()
  push!({ ...payload }); await flush()
  expect(root.textContent).toContain('Resource settings could not be updated.')
  unmount()
})

it('lists system memory with the result cache on a host where no worker measures RAM', async () => {
  let push!: (value: MemoryStatus) => void
  const cache = { ramBytes: 2 * 1024 ** 3, capBytes: null, disk: { enabled: true, budgetBytes: 10 * 1024 ** 3, usedBytes: 15 * 1024 ** 2 } }
  const status: MemoryStatus = {
    ...payload,
    memoryGovernor: { ram: { budgetBytes: null, reservedBytes: 0, consumerFootprintBytes: 2 * 1024 ** 3, availableBytes: null, measured: null, consumers: { 'execution-cache': 2 * 1024 ** 3 } } },
    consumerDetails: { models: [{ itemId: 'm1', displayName: 'Flux model', bytesByResidency: { ram: 1024 ** 3 } }] },
    executionCache: cache,
    ramHeadroom: { activeBytes: 4 * 1024 ** 3, inactiveBytes: 32 * 1024 ** 3, availableBytes: 24 * 1024 ** 3, totalBytes: 32 * 1024 ** 3 },
  }
  const connection = {
    principalGeneration: coreSignal(0),
    status: coreSignal<ConnectionStatus>('connected'),
    api: { memory: { status: async () => status }, runtimeSettings: { settings: async () => ({ categories: { granted: [], available: [] }, settings: {} }) } },
    onMemoryStatus: (listener: (value: MemoryStatus) => void) => { push = listener; return () => {} },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  const ram = root.querySelector('[aria-label="System memory"]')!
  const fact = (label: string) => [...ram.querySelectorAll('.dinkster-fact')].find((row) => row.querySelector('dt')?.textContent === label)?.querySelector('dd')?.textContent
  expect(ram.querySelector('header')!.textContent).toContain('8 of 32 GB')
  expect([...ram.querySelectorAll('[data-part] dd')].map((part) => part.textContent)).toEqual(['1 GB', '2 GB', '5 GB'])
  expect(fact('Cached results limit')).toBe('None')
  expect(fact('Drop running jobs\' results below')).toBe('4 GB')
  expect(fact('Free now')).toBe('24 GB')
  expect(fact('Disk cache')).toBe('On')
  expect(fact('Disk cache used')).toBe('15 MB of 10 GB')
  expect(ram.textContent).toContain('Loaded in system memory')
  expect(ram.textContent).toContain('Flux model')
  push({ ...status, executionCache: { ...cache, capBytes: 3 * 1024 ** 3, disk: { ...cache.disk, enabled: false, usedBytes: 0 } } }); await flush()
  expect(fact('Cached results limit')).toBe('3 GB')
  expect(fact('Disk cache')).toBe('Off')
  expect(fact('Disk cache used')).toBe('0 B of 10 GB')
  unmount()
})
