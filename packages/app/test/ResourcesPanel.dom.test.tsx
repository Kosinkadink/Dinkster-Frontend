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

it('stages typed limits until Apply, resets without writing and keeps a rejected edit retryable', async () => {
  const section = (value: unknown) => ({ value, writable: true, source: 'persisted', mutability: 'on-worker-restart', persistence: { available: true, persisted: true } })
  const updateRuntimeSetting = vi.fn(async (_category: string, value: unknown) => section(value))
  const connection = {
    status: coreSignal<ConnectionStatus>('connected'), fetchMemoryStatus: async () => payload,
    onMemoryStatus: () => () => {},
    fetchRuntimeSettings: async () => ({ categories: { granted: ['memory-headroom'], available: ['memory-headroom'] }, settings: { 'memory-headroom': section(123456789) } }),
    updateRuntimeSetting,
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

it('rejects a base response superseded by push and details invalidated by closing', async () => {
  const status = coreSignal<ConnectionStatus>('connected')
  let push: ((next: MemoryStatus) => void) | undefined
  let resolveBase: ((value: MemoryStatus) => void) | undefined
  let resolveDetail: ((value: MemoryStatus) => void) | undefined
  const accepted: MemoryStatus[] = []
  const controller = new MemoryStatusController({ status,
    onMemoryStatus: (listener) => { push = listener; return () => {} },
    fetchMemoryStatus: (details = false) => new Promise((resolve) => { if (details) resolveDetail = resolve; else resolveBase = resolve }),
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
  const connection = {
    status: coreSignal<ConnectionStatus>('connected'),
    fetchMemoryStatus: () => new Promise<MemoryStatus>((_resolve, rejectRequest) => { reject = rejectRequest }),
    onMemoryStatus: (listener: (next: MemoryStatus) => void) => { push = listener; return () => {} },
    fetchRuntimeSettings: async () => ({ categories: { granted: [], available: [] }, settings: {} }),
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  expect(root.textContent).toContain('Loading resources...')
  reject!(new RequestFailure('GET', '/memory/status', 503, 'Telemetry unavailable.')); await flush()
  expect(root.textContent).toContain('Could not load resources')
  expect(root.textContent).not.toContain('Loading resources...')
  root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
  expect(root.textContent).toContain('Could not load resources')
  expect(root.textContent).not.toContain('Loading resources...')
  const card = payload.memoryGovernor!['vram:cuda:0']!
  const measured = { ...card.measured!, gpuName: 'Intel(R) Arc(TM) B570 Graphics' }
  push!({ ...payload, memoryGovernor: { 'vram:cuda:0': { ...card, measured } } }); await flush()
  expect(root.textContent).toContain('Intel Arc B570 Graphics')
  expect(root.textContent).not.toContain('Intel(R)')
  expect(measured.gpuName).toBe('Intel(R) Arc(TM) B570 Graphics')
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
  const connection = { status: coreSignal<ConnectionStatus>('connected'), fetchMemoryStatus: async () => status, onMemoryStatus: () => () => {}, fetchRuntimeSettings: async () => ({ categories: { granted: ['memory-headroom'], available: ['memory-headroom'] }, settings: { 'memory-headroom': { value: 1e9, writable: true } } }) } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  expect(root.querySelector('svg.dinkster-resource-bar')!.getAttribute('aria-label')).toBe(expected)
  expect(root.querySelector('[role="slider"][aria-label="Always keep free"]')!.getAttribute('aria-valuenow')).toBe('1000000000')
  unmount()
})

it('preserves non-card and unmeasured budgets with exact sizes and automatic removal', async () => {
  const configured = { 'vram:cuda:0': 8e9, ram: 10e9, disk: 25e9, 'vram:cuda:1': 6e9, custom: 123456789 }
  const status: MemoryStatus = { ...payload, memoryGovernor: { ...payload.memoryGovernor, ram: { ...payload.memoryGovernor!['vram:cuda:0']!, measured: null }, 'vram:cuda:1': { ...payload.memoryGovernor!['vram:cuda:0']!, measured: null } } }
  const updateRuntimeSetting = vi.fn(async (_category: string, value: unknown) => ({ value, writable: true }))
  const connection = { status: coreSignal<ConnectionStatus>('connected'), fetchMemoryStatus: async () => status, onMemoryStatus: () => () => {}, fetchRuntimeSettings: async () => ({ categories: { granted: ['memory-budgets'], available: ['memory-budgets'] }, settings: { 'memory-budgets': { value: configured, writable: true } } }), updateRuntimeSetting } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  const field = (name: string) => {
    const label = [...root.querySelectorAll('label')].find((label) => label.textContent === name)!
    return root.querySelector<HTMLInputElement>(`[id="${label.htmlFor}"]`)!
  }
  expect(field('System memory').value).toBe('9.3 GB')
  expect(field('Disk').value).toBe('23.3 GB')
  expect(field('vram:cuda:1').value).toBe('5.6 GB')
  expect(root.querySelectorAll('.dinkster-resource-card')).toHaveLength(1)
  expect(field('custom').value).toBe('0.1 GB')
  expect(root.querySelectorAll('[role="slider"]')).toHaveLength(1)
  const fieldOrder = () => [...root.querySelectorAll('label')].map((label) => label.textContent)
  const originalOrder = fieldOrder()
  const input = (name: string, value: string) => { const element = field(name); element.value = value; element.dispatchEvent(new Event('input', { bubbles: true })) }
  const commit = async (name: string, value: string) => {
    input(name, value)
    field(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
  }
  field('System memory').dispatchEvent(new FocusEvent('blur'))
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  input('System memory', '9.0 GB')
  field('System memory').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(field('System memory').value).toBe('9.3 GB')
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  await commit('custom', '7G')
  await commit('vram:cuda:1', '1.5GB')
  await commit('Disk', '')
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-budgets', { 'vram:cuda:0': 8e9, ram: 10000000000, 'vram:cuda:1': 1610612736, custom: '7G' })
  expect(field('System memory').value).toBe('9.3 GB')
  expect(field('vram:cuda:1').value).toBe('1.5 GB')
  expect(field('custom').value).toBe('7G')
  field('custom').dispatchEvent(new FocusEvent('blur'))
  expect(updateRuntimeSetting).toHaveBeenCalledTimes(3)
  await commit('System memory', '1.75 GB')
  await commit('vram:cuda:1', '987654321 B')
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-budgets', { 'vram:cuda:0': 8e9, ram: 1879048192, 'vram:cuda:1': 987654321, custom: '7G' })
  expect(field('System memory').value).toBe('1.8 GB')
  updateRuntimeSetting.mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'memory-budgets', message: 'Exact budget rejected.' }))
  await commit('System memory', 'bad size')
  expect(field('System memory').getAttribute('aria-invalid')).toBe('true')
  expect(root.querySelector(`[id="${field('System memory').getAttribute('aria-describedby')}"]`)!.textContent).toBe('Enter a size or an expression.')
  expect(root.querySelector('.dinkster-message[data-kind="error"]')).toBeNull()
  expect(field('System memory').value).toBe('bad size')
  field('System memory').dispatchEvent(new FocusEvent('blur'))
  expect(updateRuntimeSetting).toHaveBeenCalledTimes(6)
  field('System memory').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(field('System memory').value).toBe('1.8 GB')
  expect(field('System memory').getAttribute('aria-invalid')).toBeNull()
  await commit('System memory', '')
  expect(field('System memory').value).toBe('')
  expect(field('System memory').placeholder).toBe('Automatic')
  expect(field('System memory').getAttribute('aria-invalid')).toBeNull()
  expect(fieldOrder()).toEqual(originalOrder)
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-budgets', { 'vram:cuda:0': 8e9, 'vram:cuda:1': 987654321, custom: '7G' })
  await commit('custom', '')
  expect(field('custom').value).toBe('')
  expect(field('custom').placeholder).toBe('Automatic')
  expect(fieldOrder()).toEqual(originalOrder)
  updateRuntimeSetting.mockRejectedValueOnce(new RuntimeSettingsError(503, undefined))
  await commit('System memory', '2 GB')
  expect(field('System memory').value).toBe('2 GB')
  expect(field('System memory').getAttribute('aria-invalid')).toBe('true')
  expect(root.querySelector('.dinkster-message[data-kind="error"]')).toBeNull()
  expect(root.textContent).not.toContain('Resources updated.')
  unmount()
})

it('offers measured-card limits without inventing a reported budget and unloads unmeasured residency', async () => {
  const status: MemoryStatus = { ...payload, memoryGovernor: {
    'vram:cuda:0': { ...payload.memoryGovernor!['vram:cuda:0']!, budgetBytes: null },
    ram: { ...payload.memoryGovernor!['vram:cuda:0']!, measured: null },
  } }
  const updateRuntimeSetting = vi.fn(async (_category: string, value: unknown) => ({ value, writable: true }))
  const unloadMemory = vi.fn(async () => ({ requestedBytes: 3e9, freedBytes: 3e9 }))
  const connection = { status: coreSignal<ConnectionStatus>('connected'), fetchMemoryStatus: async () => status, onMemoryStatus: () => () => {}, fetchRuntimeSettings: async () => ({ categories: { granted: ['memory-budgets'], available: ['memory-budgets'] }, settings: { 'memory-budgets': { value: {}, writable: true } } }), updateRuntimeSetting, unloadMemory } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <ResourcesPanel backends={[{ id: 'local', label: 'Local', connection }]} activeBackendId="local" />, root)
  await flush()
  const slider = root.querySelector('[role="slider"]')!
  expect(slider.getAttribute('aria-valuemax')).toBe('12000000000')
  expect(slider.getAttribute('aria-valuenow')).toBe('12000000000')
  expect(slider.parentElement!.textContent).toContain('Automatic')
  expect(root.querySelector('.dinkster-resource-limit')).toBeNull()
  expect(updateRuntimeSetting).not.toHaveBeenCalled()
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await flush()
  expect(updateRuntimeSetting).toHaveBeenLastCalledWith('memory-budgets', { 'vram:cuda:0': 11945377792 })
  const all = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Unload unused')!
  all.click(); await flush()
  expect(unloadMemory.mock.calls).toEqual([['vram:cuda:0'], ['ram']])
  unmount()
})

it('reports known card totals for closed engines without counting system memory', async () => {
  const connection = (memoryGovernor: MemoryStatus['memoryGovernor']) => ({
    status: coreSignal<ConnectionStatus>('connected'),
    fetchMemoryStatus: async () => ({ ...payload, memoryGovernor }),
    onMemoryStatus: () => () => {},
    fetchRuntimeSettings: async () => ({ categories: { granted: [], available: [] }, settings: {} }),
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
    status: coreSignal<ConnectionStatus>('connected'),
    fetchMemoryStatus: async () => ({ ...payload, memoryGovernor: null }),
    onMemoryStatus: () => () => {},
    fetchRuntimeSettings: async () => ({ categories: { granted: [], available: [] }, settings: {} }),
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
    status: coreSignal<ConnectionStatus>('connected'),
    fetchMemoryStatus: async () => snapshot(),
    onMemoryStatus: (listener: (next: MemoryStatus) => void) => { push = listener; return () => {} },
    fetchRuntimeSettings: async () => ({ categories: { granted: [], available: [] }, settings: {} }),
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
    status: coreSignal<ConnectionStatus>('connected'),
    fetchMemoryStatus: async () => payload,
    onMemoryStatus: (listener: (next: MemoryStatus) => void) => { push = listener; return () => {} },
    fetchRuntimeSettings: async () => ({ categories: { granted: ['memory-budgets'], available: ['memory-budgets'] }, settings: { 'memory-budgets': { value: {}, writable: true } } }),
    updateRuntimeSetting: async () => { throw new RequestFailure('PUT', '/api/settings', 400, 'Server refused the memory limit.') },
    unloadMemory,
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
  const slider = root.querySelector('[role="slider"]')!
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await flush()
  expect(root.textContent).toContain('Server refused the memory limit.')
  expect(slider.getAttribute('aria-valuenow')).toBe('8000000000')
  push!({ ...payload }); await flush()
  expect(root.textContent).toContain('Server refused the memory limit.')
  unmount()
})
