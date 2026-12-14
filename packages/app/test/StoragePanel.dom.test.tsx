import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { DinksterConnection, RequestFailure, type ModelSettingsState, type MountDescriptor, type MountSettings } from '@dinkster/client'
import { canvasTypePaintForTheme } from '@dinkster/canvas'
import { asConnectionId, createSignal as createCoreSignal, registerCatalog, semanticTokensForTheme, setLocale } from '@dinkster/core'
import { StorageFolders, StoragePanel } from '../src/StoragePanel.js'
import { AppState } from '../src/app-state.js'
import { folderFailureMessage } from '../src/request-failure.js'
import chinese from '../src/locales/zh.json'

const disposers: (() => void)[] = []
afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); document.body.replaceChildren(); delete window.dinksterDesktop; vi.restoreAllMocks() })

it('inspects only visible Storage and coalesces events behind the current inspection', async () => {
  const [visible, setVisible] = createSignal(false)
  let changed = () => {}
  let inspections = 0
  let active = 0
  let maximumActive = 0
  const releases: (() => void)[] = []
  const connection = new DinksterConnection({ id: asConnectionId('visible-storage'), baseUrl: 'http://storage.test', clientId: 'browser',
    fetchFn: async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/mounts' || path === '/api/mounts/locations') return Response.json({ mounts: [], mountChangesAllowed: true })
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, locations: [], downloadLocation: null },
        locations: [], changesAllowed: true, project: 'default', revision: 'models', restartRequired: false, pendingRemovals: [] })
      if (path === '/api/mounts/removal') {
        inspections++
        maximumActive = Math.max(maximumActive, ++active)
        await new Promise<void>((resolve) => releases.push(resolve))
        active--
        return Response.json({ folders: [], revision: inspections })
      }
      throw new Error(`Unexpected request: ${path}`)
    } })
  connection.onMountsChanged = (listener) => { changed = listener; return () => { changed = () => {} } }
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" visible={visible()} onOpenAssets={() => {}} />, root))
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
  changed(); changed()
  await settle()
  expect(inspections).toBe(0)
  setVisible(true)
  await vi.waitFor(() => expect(inspections).toBe(1))
  changed(); changed(); changed()
  await settle()
  expect(inspections).toBe(1)
  releases.shift()!()
  await vi.waitFor(() => expect(inspections).toBe(2))
  releases.shift()!()
  await vi.waitFor(() => expect(active).toBe(0))
  await settle()
  expect(inspections).toBe(2)
  changed()
  await vi.waitFor(() => expect(inspections).toBe(3))
  changed(); changed()
  setVisible(false)
  releases.shift()!()
  await vi.waitFor(() => expect(active).toBe(0))
  changed()
  await settle()
  expect(inspections).toBe(3)
  setVisible(true)
  await vi.waitFor(() => expect(inspections).toBe(4))
  releases.shift()!()
  await vi.waitFor(() => expect(active).toBe(0))
  expect(maximumActive).toBe(1)
})

it('uses current disk counts and sizes for used and unused folders instead of scan counts', async () => {
  let files = 11
  let bytes = 78683
  let available = true
  let changed = () => {}
  const connection = new DinksterConnection({ id: asConnectionId('current-storage'), baseUrl: 'http://storage.test', clientId: 'browser',
    fetchFn: async (url) => {
      const path = new URL(url).pathname
      const mounts = ['input', 'archive'].map((id) => ({ id, path: `/storage/${id}`, mode: 'readwrite', state: 'ready', entryCount: 16,
        folderSize: available ? { status: 'available', files, bytes, folder: id } : { status: 'unavailable' } }))
      if (path === '/api/mounts') return Response.json({ mounts: mounts.slice(0, 1), mountChangesAllowed: true })
      if (path === '/api/mounts/locations') return Response.json({ mounts })
      if (path === '/api/mounts/removal') return Response.json({ folders: [], revision: 1 })
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, locations: [], downloadLocation: null },
        locations: [], changesAllowed: true, project: 'default', revision: 'models', restartRequired: false, pendingRemovals: [] })
      throw new Error(`Unexpected request: ${path}`)
    } })
  connection.onMountsChanged = (listener) => { changed = () => { connection.invalidateMountSettings(); listener() }; return () => {} }
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  const count = (id: string) => root.querySelector(`[data-mount-id="${id}"] .storage-place-files`)
  const size = (id: string) => root.querySelector(`[data-mount-id="${id}"] .dinkster-row-trailing`)
  await vi.waitFor(() => expect(count('input')?.textContent).toBe('11 files'))
  expect(count('archive')?.textContent).toBe('11 files')
  expect(size('input')?.textContent).toBe('76.8 KB')
  expect(size('archive')?.textContent).toBe('76.8 KB')
  const pathButton = root.querySelector<HTMLButtonElement>('[data-mount-id="input"] .dinkster-path-field > button')!
  const bounds = new DOMRect(20, 40, 200, 24)
  vi.spyOn(pathButton, 'getBoundingClientRect').mockReturnValue(bounds)
  vi.spyOn(pathButton, 'getClientRects').mockReturnValue([bounds] as unknown as DOMRectList)
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768)
  pathButton.click()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="/storage/input"]')).not.toBeNull())
  files = 3; bytes = 2048; changed()
  await vi.waitFor(() => expect(count('input')?.textContent).toBe('3 files'))
  expect(count('archive')?.textContent).toBe('3 files')
  expect(size('input')?.textContent).toBe('2 KB')
  expect(size('archive')?.textContent).toBe('2 KB')
  expect(document.querySelector('[role="dialog"][aria-label="/storage/input"]')).not.toBeNull()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(document.activeElement).toBe(pathButton)
  available = false; changed()
  await vi.waitFor(() => expect(count('input')).toBeNull())
  expect(count('archive')).toBeNull()
  expect(size('input')?.textContent ?? '').toBe('')
  expect(size('archive')?.textContent ?? '').toBe('')
})

it.each([true, false])('offers safe disk cleanup and keeps partial failures listed with display paths %s', async (includePaths) => {
  let folders = ['user-folder', 'archive', 'missing', 'private', 'shared', 'read-only', 'output'].map((id) => ({
    id, ...(includePaths ? { path: `/storage/${id}/input` } : {}), name: id === 'output' ? id : 'input', writable: id !== 'read-only', createdByProject: ['user-folder', 'archive'].includes(id) ? null : 'project-uuid',
    usedBy: id === 'shared' ? [{ id: 'harbour', name: 'Harbour at dawn' }] : [], files: 14, bytes: 96, available: id !== 'missing',
  }))
  let partial = true
  let archiveTracked = true
  let revision = 7
  const connection = new DinksterConnection({ id: asConnectionId('storage-cleanup'), baseUrl: 'http://storage.test', clientId: 'browser',
    fetchFn: async (url, init) => {
      const path = new URL(url).pathname
      const mounts = folders.map((folder) => ({ id: folder.id, path: folder.path, mode: folder.writable ? 'readwrite' : 'read', state: 'ready' }))
      if (path === '/api/mounts') return Response.json({ mounts: [], mountChangesAllowed: true })
      if (path === '/api/mounts/locations') return Response.json({ mounts })
      if (path === '/api/models/settings') {
        const location = { id: 'archive', ...(includePaths ? { path: '/storage/user-folder/input' } : {}), mode: 'readwrite', visibility: 'opt-in' }
        return Response.json({ settings: { version: 1, locations: archiveTracked ? [location] : [], downloadLocation: null },
          locations: archiveTracked ? [{ ...location, enabled: false, active: true, mounts: [], folderMounts: ['user-folder'] }] : [],
          changesAllowed: true, project: 'default', revision: 'models', restartRequired: false, pendingRemovals: [] })
      }
      if (path.endsWith('/removal')) {
        const id = path.split('/').at(-2)
        const folder = folders.find((row) => row.id === id)
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body))
          if (!folder || folder.usedBy.length || body.revision !== revision) return Response.json({ error: 'In use' }, { status: 409 })
          if (body.location === 'archive') archiveTracked = false
          folders = folders.filter((row) => row !== folder)
          revision++
          return Response.json({ removed: true, remainingFiles: 0 })
        }
        if (init?.method !== 'DELETE') return Response.json({ folders, revision })
        const body = JSON.parse(String(init.body))
        if (!folder || folder.usedBy.length || !folder.writable || body.revision !== revision ||
          !folder.createdByProject) return Response.json({ error: 'Not approved' }, { status: 409 })
        if (partial) return Response.json({ removed: false, remainingFiles: 3 })
        folders = folders.filter((row) => row !== folder)
        revision++
        return Response.json({ removed: true, remainingFiles: 0 })
      }
      throw new Error(`Unexpected request: ${path}`)
    } })
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.querySelector('details')).not.toBeNull())
  root.querySelector('details')!.open = true
  const menu = (id: string) => root.querySelector<HTMLButtonElement>(`[data-mount-id="${id}"] [aria-haspopup="menu"]`)!.click()
  const item = () => [...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) => row.textContent?.startsWith('Delete folder and files'))!
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((row) => row.textContent === label)!
  for (const [id, reason] of [['shared', 'Used by "Harbour at dawn"'], ['read-only', 'Dinkster can only read this folder']]) {
    menu(id!)
    expect(item().disabled).toBe(true)
    expect(item().textContent).toContain(reason)
    item().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  }
  expect(root.querySelector('[data-mount-id="user-folder"]')?.textContent).toContain('Not used by any project')
  for (const id of ['user-folder', 'archive', 'missing']) {
    menu(id)
    expect(item()).toBeUndefined()
    const forget = [...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) => row.textContent === 'Remove from list')!
    expect(forget).toBeDefined()
    forget.click()
    await vi.waitFor(() => expect(button('Remove from list').disabled).toBe(false))
    expect(document.querySelector('dialog')?.textContent).toContain('Dinkster stops tracking this folder. Nothing on disk changes.')
    expect(document.querySelector('dialog input')).toBeNull()
    button('Remove from list').click()
    await vi.waitFor(() => expect(root.querySelector(`[data-mount-id="${id}"]`)).toBeNull())
  }
  expect(root.querySelector('[data-model-location="archive"]')).toBeNull()
  menu('private'); item().click()
  await vi.waitFor(() => expect(button('Delete folder and files').disabled).toBe(false))
  expect(document.querySelector('dialog')?.textContent).toContain('Delete folder "private"?')
  if (includePaths) expect(document.querySelector('dialog')?.textContent).toContain('/storage/private/input')
  else {
    expect(document.querySelector('dialog')?.textContent).not.toContain('/storage/')
    expect(document.querySelector('dialog .dinkster-mono')).toBeNull()
  }
  expect(document.querySelector('dialog input')).toBeNull()
  button('Delete folder and files').click()
  await vi.waitFor(() => expect(document.body.textContent).toContain('3 files could not be removed. "private" stays listed'))
  expect(root.querySelector('[data-mount-id="private"]')).not.toBeNull()
  partial = false
  menu('private'); item().click()
  await vi.waitFor(() => expect(button('Delete folder and files').disabled).toBe(false))
  button('Delete folder and files').click()
  await vi.waitFor(() => expect(document.body.textContent).toContain('Deleted "private".'))
  expect(root.querySelector('[data-mount-id="private"]')).toBeNull()
  menu('output'); item().click()
  await vi.waitFor(() => expect(button('Delete folder and files').disabled).toBe(false))
  expect(document.querySelector('dialog')?.textContent).toContain('Delete folder "Outputs"?')
  expect(document.querySelector('dialog input')).toBeNull()
  button('Delete folder and files').click()
  await vi.waitFor(() => expect(document.body.textContent).toContain('Deleted "Outputs".'))
  expect(root.querySelector('[data-mount-id="output"]')).toBeNull()
})

it('shows free room only beside the folder downloads land in and never invents unavailable room', async () => {
  const locations = ['models', 'archive'].map((id) => ({ id, path: `/${id}`, mode: 'readwrite' as const, visibility: 'default-on' as const }))
  let destination = 'models'
  let available = true
  let changed = () => {}
  let release!: () => void
  let started!: () => void
  let gate: Promise<void> | undefined = new Promise<void>((resolve) => { release = resolve })
  let reading = new Promise<void>((resolve) => { started = resolve })
  const connection = new DinksterConnection({ id: asConnectionId('storage-free-room'), baseUrl: 'http://storage.test', clientId: 'browser',
    fetchFn: async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/models/settings' && gate) { started(); await gate }
      const body = path === '/api/models/settings' ? {
        settings: { version: 1, locations, downloadLocation: destination },
        locations: locations.map((row, index) => ({ ...row, enabled: true, active: true, mounts: [],
          space: available ? { status: 'available', filesystem: row.id, freeBytes: (index + 1) * 1024 ** 3 } : { status: 'unavailable' },
        })), revision: 'current', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
      } : { mounts: [], mountChangesAllowed: true }
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
    } })
  connection.onMountsChanged = (listener) => { changed = () => { connection.invalidateMountSettings(); listener() }; return () => {} }
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  const row = (id: string) => root.querySelector(`[data-model-location="${id}"]`)!
  await reading
  expect(root.querySelector('.storage-places-heading')).toBeNull()
  expect(root.textContent).not.toContain('No folders used by this project.')
  release(); gate = undefined
  await vi.waitFor(() => expect(row('models').textContent).toContain('Model downloads land here - 1 GB free'))
  expect(row('archive').textContent).not.toContain('free')
  const original = row('models')
  gate = new Promise<void>((resolve) => { release = resolve })
  reading = new Promise<void>((resolve) => { started = resolve })
  destination = 'archive'; changed()
  await reading
  expect(row('models')).toBe(original)
  expect(row('models').textContent).toContain('Model downloads land here - 1 GB free')
  release(); gate = undefined
  await vi.waitFor(() => expect(row('archive').textContent).toContain('Model downloads land here - 2 GB free'))
  expect(row('models').textContent).not.toContain('free')
  available = false; changed()
  await vi.waitFor(() => expect(row('archive').textContent).not.toContain('free'))
  expect(row('archive').textContent).toContain('Model downloads land here')
})

it('lists a model folder and a mount on the same folder as one place, biggest first, with stored names read as words', async () => {
  const size = (bytes: number, folder: string, files = 0) => ({ status: 'available' as const, bytes, folder, files })
  const mounts: (MountDescriptor & { path: string })[] = [
    { id: 'imports', path: '/library/imports', mode: 'readwrite', state: 'ready', entryCount: 0, folderSize: size(0, 'imports') },
    { id: 'models', path: '/home/name/Models/', mode: 'readwrite', state: 'ready', entryCount: 1949, folderSize: size(6 * 1024 ** 4, 'models', 1949) },
    { id: 'output', path: '/library/output', mode: 'readwrite', state: 'ready', entryCount: 2, folderSize: size(14 * 1024 ** 2, 'output') },
    { id: 'models-lora', path: '/home/name/Models/loras', mode: 'readwrite', state: 'ready', source: 'shared-models', kind: 'model/lora', entryCount: 161, folderSize: size(1024 ** 3, 'loras') },
    { id: 'downloads-vae', path: '/mnt/Models/vae', mode: 'readwrite', state: 'ready', source: 'shared-models', kind: 'model/vae', entryCount: 1, folderSize: size(5 * 1024 ** 2, 'vae') },
  ]
  const locations = [
    { id: 'downloads', path: '/mnt/Models', mode: 'readwrite' as const, visibility: 'default-on' as const },
    { id: 'models', path: '/home/name/Models', mode: 'readwrite' as const, visibility: 'default-on' as const },
  ]
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, outputMount: 'output', mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts, importMount: 'imports' }),
    fetchModelLocationChildren: async () => ({ children: { status: 'available', entries: [] } }),
    fetchModelSettings: async () => ({ settings: { version: 1, locations, downloadLocation: 'downloads' },
      locations: locations.map((row) => ({ ...row, enabled: true, active: true, mounts: [row.id === 'models' ? 'models-lora' : 'downloads-vae'] })),
      revision: 'revision', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }),
    onMountsChanged: () => () => {},
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  const rows = () => [...root.querySelectorAll<HTMLElement>('ul[aria-label="Places"] > li')]
  await vi.waitFor(() => expect(rows()).toHaveLength(4))
  expect(rows().map((row) => row.querySelector('strong')?.textContent)).toEqual(['Models', 'Outputs', 'Downloads', 'Imports'])
  expect(root.querySelector('.storage-places-heading')?.textContent).toContain('6 TB in 4 places')
  const models = rows()[0]!
  expect(models.getAttribute('data-model-location')).toBe('models')
  expect(models.getAttribute('data-mount-id')).toBe('models')
  expect(models.querySelector('.storage-place-files')?.textContent).toBe('1,949 files')
  expect(rows()[1]!.textContent).toContain('New saves go here')
  expect(rows()[2]!.textContent).toContain('Model downloads land here')
  expect(rows()[3]!.textContent).toContain('Added files are copied here')
  expect(rows()[3]!.querySelector('.dinkster-row-trailing')?.textContent).toBe('0 B')
  models.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click()
  const items = [...root.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent)
  expect(items).toContain('Open in Assets')
  expect(items).toContain('Edit model folder')
  expect(items.filter((item) => item === 'Stop using')).toHaveLength(1)
})

it.each([[true, false], [false, true], [true, true], [false, false]])('lists a paired folder once when model use is %s and ordinary use is %s', async (modelUsed, folderUsed) => {
  const mount = { id: 'ordinary', path: '/library/paired', mode: 'readwrite', state: 'ready', entryCount: 0 }
  const location = { id: 'paired', path: '/library/paired', mode: 'readwrite', visibility: 'opt-in', kind: 'model/lora' }
  const connection = new DinksterConnection({ id: asConnectionId('paired-use'), baseUrl: 'http://paired.test', clientId: 'browser',
    fetchFn: async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/mounts') return Response.json({ mounts: folderUsed ? [mount] : [], mountChangesAllowed: true })
      if (path === '/api/mounts/locations') return Response.json({ mounts: [mount] })
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, locations: [location], downloadLocation: null },
        locations: [{ ...location, enabled: modelUsed, active: true, mounts: [] }], changesAllowed: true,
        revision: 'models', project: 'default', restartRequired: false, pendingRemovals: [] })
      if (path.endsWith('/removal')) return Response.json({ folders: [], revision: 0 })
      throw new Error(`Unexpected request: ${path}`)
    } })
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.querySelector('[data-model-location="paired"]')).not.toBeNull())
  for (const details of root.querySelectorAll('details')) details.open = true
  expect(root.querySelectorAll('[data-mount-id="ordinary"]')).toHaveLength(1)
  expect(root.querySelectorAll('[data-model-location="paired"]')).toHaveLength(1)
  expect(root.querySelector('[data-model-location="paired"]')?.getAttribute('data-mount-id')).toBe('ordinary')
  const used = modelUsed || folderUsed
  expect(root.querySelector('ul[aria-label="Places"] [data-model-location="paired"]') !== null).toBe(used)
  root.querySelector<HTMLButtonElement>('[data-model-location="paired"] [aria-haspopup="menu"]')!.click()
  const labels = [...root.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)
  expect(labels.includes('Use in this project')).toBe(!used)
  expect(labels.includes('Stop using')).toBe(used)
})

it('restarts the Storage engine and keeps its notice until refreshed folder changes are active', async () => {
  const app = new AppState()
  const active = app.backends.get()[0]!
  const selected = app.addBackend('http://storage-restart.test', 'Storage engine', false, 'dinkster', false)!
  if (selected.protocol !== 'dinkster') throw new Error('Native backend missing')
  const location = { id: 'empty', path: '/models', mode: 'read' as const, visibility: 'default-on' as const }
  let required = true
  let mountRequired = false
  let operator = true
  let refused = false
  let queued = 0
  let running: string[] = []
  let queueUnavailable = false
  let release!: () => void
  const restarted = new Promise<void>((resolve) => { release = resolve })
  const requests: string[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetchFn = async (url: string, init?: RequestInit) => {
    const request = new URL(url)
    if (request.pathname === '/api/mounts') return json({ mounts: [], mountChangesAllowed: true, restartRequired: mountRequired })
    if (request.pathname === '/api/mounts/locations') return json({ mounts: [] })
    if (request.pathname === '/api/models/locations/empty/children') return json({
      location: 'empty', revision: 'saved', knownKinds: [], children: { status: 'available', entries: [] },
    })
    if (request.pathname === '/memory/status') return queueUnavailable ? json({}, 503) : json({
      devices: {}, queue: { queued, running, maxRunningJobs: 1, paused: false }, memoryGovernor: null, leases: null,
    })
    if (request.pathname === '/api/models/settings') return operator ? json({
      settings: { version: 1, locations: [location], downloadLocation: null },
      locations: [{ ...location, mounts: [], enabled: true, active: !required }], revision: 'saved', project: 'default',
      changesAllowed: true, restartRequired: required, pendingRemovals: [],
    }) : json({ error: 'operator-required' }, 403)
    if (request.pathname === '/supervisor/engine/restart') {
      requests.push(`${init?.method} ${request.origin}`)
      if (refused) return json({ error: 'restart-unavailable', message: 'Engine restart refused' }, 409)
      await restarted
      return json({ protocol: 1, state: 'starting' })
    }
    if (request.pathname === '/supervisor/status') return json({ protocol: 1, state: 'ready' })
    throw new Error(`Unexpected request: ${url}`)
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => fetchFn(String(url), init))
  const status = selected.connection.status as ReturnType<typeof createCoreSignal<'connected' | 'reconnecting'>>
  status.set('connected')
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <StoragePanel app={app} focusBackend={{ id: selected.id }} activeBackend={() => active} onOpenAssets={() => {}} onOpenModels={() => {}} />, root)
  disposers.push(() => { unmount(); app.dispose(); localStorage.clear() })
  const notice = () => root.querySelector('[data-testid="storage-restart-required"]')
  const action = () => notice()?.querySelector<HTMLButtonElement>('button')
  await vi.waitFor(() => expect(notice()?.textContent).toContain('Restart the engine to use these folder changes'))
  expect(action()).toBeNull()
  selected.supervisor.set({ protocol: 1, state: 'ready' })
  expect(action()?.textContent).toBe('Restart engine')
  status.set('reconnecting')
  expect(root.querySelector('[data-model-location="empty"]')?.textContent).toContain('0 files')
  expect(root.textContent).not.toContain('Engine is not connected')
  status.set('connected')
  const dialog = () => document.querySelector('dialog')
  const dialogButton = (label: string) => [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === label)!
  for (const work of ['queued', 'running']) {
    queued = work === 'queued' ? 1 : 0
    running = work === 'running' ? ['another-client-workflow'] : []
    action()!.click()
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('The running workflow stops and is not resumed.'))
    expect(requests).toEqual([])
    expect(dialog()?.textContent).toContain('Restart the engine?')
    dialogButton('Cancel').click()
    expect(dialog()).toBeNull()
  }
  refused = true
  action()!.click()
  await vi.waitFor(() => expect(dialog()).not.toBeNull())
  dialogButton('Restart engine').click()
  await vi.waitFor(() => expect(app.logs.get().some((row) => row.message.includes('Engine restart refused'))).toBe(true))
  expect(notice()?.textContent).toContain('Could not restart the engine')
  expect(action()?.textContent).toBe('Restart engine')
  expect(requests).toEqual(['POST http://storage-restart.test'])
  queued = 0; running = []; queueUnavailable = true
  action()!.click()
  await vi.waitFor(() => expect(action()?.getAttribute('aria-busy')).not.toBe('true'))
  expect(requests).toHaveLength(1)
  refused = false; queueUnavailable = false
  action()!.click()
  expect(action()?.getAttribute('aria-busy')).toBe('true')
  await vi.waitFor(() => expect(requests).toHaveLength(2))
  status.set('reconnecting')
  expect(notice()?.textContent).toContain('Could not restart the engine')
  expect(action()?.getAttribute('aria-busy')).toBe('true')
  status.set('connected')
  release()
  await vi.waitFor(() => expect(app.logs.get().filter((row) => row.message === 'requesting engine restart')).toHaveLength(2))
  expect(notice()).not.toBeNull()
  expect(action()?.getAttribute('aria-busy')).toBe('true')
  required = false
  status.set('reconnecting')
  status.set('connected')
  await vi.waitFor(() => expect(notice()).toBeNull())
  const row = root.querySelector('[data-model-location="empty"]')!
  expect(row.textContent).toContain('0 files')
  row.querySelector<HTMLButtonElement>('.dinkster-row-main[aria-expanded="false"]')!.click()
  await vi.waitFor(() => expect(row.querySelector('.dinkster-row-main[aria-expanded]')).toBeNull())
  expect(row.textContent).not.toContain('Show these models')
  expect(row.textContent).not.toContain('No model kinds reported yet.')
  mountRequired = true; operator = false
  status.set('reconnecting')
  status.set('connected')
  await vi.waitFor(() => expect(root.textContent).toContain('Operator access is needed'))
  expect(notice()).toBeNull()
  expect(root.textContent).not.toContain('No folders used by this project.')
  expect([...root.querySelectorAll('h3')].map((heading) => heading.textContent)).not.toContain('Model folders')
})

it.each([true, false])('assigns uppercase children with unique valid ids and refuses stale undo without losing another folder; paths: %s', async (details) => {
  const parent = { id: 'models', ...(details ? { path: '/models' } : { folderName: 'Model files' }), mode: 'read' as const, visibility: 'default-on' as const }
  const other = { ...parent, id: 'models-seedvr2', ...(details ? { path: '/models-backup' } : { folderName: 'Backup models' }) }
  let state: ModelSettingsState = {
    settings: { version: 1, locations: [parent, other], downloadLocation: null },
    locations: [parent, other].map((row) => ({ ...row, enabled: true, active: true, mounts: row.id === 'models' ? ['models-seedvr2-portraits'] : [] })),
    revision: 'before', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
  }
  let unavailable = false
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const connection = new DinksterConnection({ id: asConnectionId('storage-discovery'), baseUrl: 'http://storage.test', clientId: 'browser',
    fetchFn: async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/api/mounts' || path === '/api/mounts/locations') return json({ mounts: [
        { id: 'models-seedvr2-portraits', ...(details ? { path: '/models/SEEDVR2' } : {}), mode: 'read', state: 'ready', source: 'shared-models', kind: 'model/portraits', entryCount: 7, folderSize: { status: 'available', files: 7, bytes: 7, folder: 'seedvr2' } },
        ...state.settings.locations.filter((row) => row.kind).map((row) => ({ id: `${row.id}-lora`, path: row.path, mode: 'read', state: 'ready', source: 'shared-models', kind: row.kind, entryCount: 7, folderSize: { status: 'available', files: 7, bytes: 7, folder: row.path === '/models/SEEDVR2' ? 'seedvr2' : row.id } })),
      ], mountChangesAllowed: true })
      if (path === '/api/models/settings' && init?.method === 'PUT') {
        const body = JSON.parse(init.body as string) as { settings: ModelSettingsState['settings']; revision: string }
        if (body.revision !== state.revision) return json({ error: 'Model folders changed' }, 409)
        if (body.settings.locations.some((row) => !/^[a-z0-9][a-z0-9-]*$/.test(row.id))) return json({ error: 'Invalid mount id' }, 400)
        const locations = body.settings.locations.map((row) => details ? row : { ...row, folderName: row.relativeTo?.name ?? (row.id === 'models' ? 'Model files' : 'Backup models') })
        state = { ...state, settings: { ...body.settings, locations }, revision: `${state.revision}-saved`, locations: locations.map((row) => ({ ...row, enabled: true, active: true,
          ...(!details && row.kind ? { folderMounts: [`${row.id}-lora`, 'models-seedvr2-portraits'] } : {}),
          mounts: row.kind ? [`${row.id}-lora`] : row.id === 'models' ? ['models-seedvr2-portraits'] : [] })) }
        return json(state)
      }
      if (path === '/api/models/settings') return json(state)
      if (path === '/api/models/locations/models/children') return json({ location: 'models', revision: state.revision,
        knownKinds: ['model/lora', 'model/vae'], children: unavailable ? { status: 'unavailable', reason: 'permission-denied' } : { status: 'truncated', entries: [
          { name: 'clip', kinds: ['model/text-encoder'], state: 'available' },
          { name: 'SEEDVR2', kinds: [], state: 'available' },
          { name: 'SEEDVR2_Pro', kinds: [], state: 'available' },
          { name: 'style-experiments', kinds: [], state: 'available' },
          { name: 'outside', kinds: [], state: 'symlink' },
          { name: 'denied', kinds: [], state: 'unavailable' },
        ] } })
      throw new Error(`Unexpected request: ${path}`)
    } })
  const root = document.createElement('div'); document.body.append(root)
  let selectedModelLocation: string | undefined
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} onOpenModels={(id) => { selectedModelLocation = id }} focus={{ modelLocationId: 'models' }} />, root))
  await vi.waitFor(() => expect(root.textContent).toContain('4 sub-folders Dinkster did not recognize'))
  const otherFolders = () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent?.includes('sub-folders Dinkster did not recognize'))!
  expect(otherFolders().getAttribute('aria-expanded')).toBe('false')
  expect(otherFolders().textContent).toBe('4 sub-folders Dinkster did not recognize')
  expect(root.querySelector('[data-model-child]')).toBeNull()
  expect(root.textContent).not.toContain('Show these models')
  otherFolders().click()
  expect(root.textContent).not.toContain('This list is incomplete.')
  expect(root.textContent).not.toContain('outside')
  expect(root.querySelector('[data-model-child="denied"]')?.textContent).toContain('Could not read')
  expect(root.querySelector('[data-model-child="clip"]')).toBeNull()
  const button = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === label)!
  const parentRow = () => root.querySelector('[data-model-location="models"]')!
  const childNames = () => [...parentRow().querySelectorAll('[data-model-child]')].map((row) => row.getAttribute('data-model-child'))
  const before = childNames()
  button('Show these models').click()
  expect(selectedModelLocation).toBe('models')
  expect(parentRow().textContent).toContain('7 files')
  root.querySelector<HTMLButtonElement>('[data-model-child="SEEDVR2"] button')!.click()
  button('LoRAs').click()
  await vi.waitFor(() => expect(state.settings.locations).toHaveLength(3))
  expect(state.settings.locations[2]).toEqual({ id: 'models-seedvr2-2', ...(details ? { path: '/models/SEEDVR2' }
    : { folderName: 'SEEDVR2', relativeTo: { location: 'models', name: 'SEEDVR2' } }), kind: 'model/lora', mode: 'read', visibility: 'default-on' })
  await vi.waitFor(() => expect(root.querySelector('[data-model-child="SEEDVR2"]')?.textContent).toContain('Not this kind'))
  expect(root.querySelector('[data-model-location="models-seedvr2-2"]')).toBeNull()
  expect(parentRow().querySelector('[data-model-location="models-seedvr2"]')).toBeNull()
  expect(childNames()).toEqual(before)
  expect(parentRow().textContent).toContain('7 files')
  expect(root.querySelector('.dinkster-toast-message')).toBeNull()
  state = { ...state, revision: 'concurrent', settings: { ...state.settings, readFoldersWhileRunning: true } }
  button('Not this kind').click()
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('Model folders changed elsewhere. Try again.'))
  expect(root.querySelector('.dinkster-confirmation')).toBeNull()
  expect(state.settings.locations).toHaveLength(3)
  button('Not this kind').click()
  await vi.waitFor(() => expect(state.settings.locations).toEqual([parent, other]))
  expect(state.settings.readFoldersWhileRunning).toBe(true)
  await vi.waitFor(() => expect(root.querySelector('[data-model-child="SEEDVR2"]')?.textContent).toContain('Set kind'))
  expect(childNames()).toEqual(before)
  expect(root.querySelector('[role="alert"]')).toBeNull()
  expect(root.querySelector('.dinkster-toast-message')).toBeNull()
  otherFolders().click()
  parentRow().querySelector<HTMLButtonElement>('[aria-expanded="true"]')!.click()
  parentRow().querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click()
  expect(otherFolders().getAttribute('aria-expanded')).toBe('false')
  expect(childNames()).toEqual([])
  otherFolders().click()
  root.querySelector<HTMLButtonElement>('[data-model-child="SEEDVR2_Pro"] button')!.click()
  button('LoRAs').click()
  await vi.waitFor(() => expect(state.settings.locations).toHaveLength(3))
  expect(state.settings.locations[2]).toEqual({ id: 'models-seedvr2-pro', ...(details ? { path: '/models/SEEDVR2_Pro' }
    : { folderName: 'SEEDVR2_Pro', relativeTo: { location: 'models', name: 'SEEDVR2_Pro' } }), kind: 'model/lora', mode: 'read', visibility: 'default-on' })
  await vi.waitFor(() => expect(root.querySelector('[data-model-child="SEEDVR2_Pro"]')?.textContent).toContain('Not this kind'))
  button('Not this kind').click()
  await vi.waitFor(() => expect(state.settings.locations).toEqual([parent, other]))
  unavailable = true
  parentRow().querySelector<HTMLButtonElement>('[aria-expanded="true"]')!.click()
  parentRow().querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click()
  expect(otherFolders().getAttribute('aria-expanded')).toBe('true')
  await vi.waitFor(() => expect(parentRow().textContent).toContain('Could not read sub-folders'))
  expect(parentRow().textContent).toContain('7 files')
  expect(parentRow().textContent).not.toContain('This folder cannot be reached')
  expect(root.querySelector('[data-model-child="SEEDVR2"]')).toBeNull()
  button('Retry').click()
  await vi.waitFor(() => expect(parentRow().textContent).toContain('Could not read sub-folders'))
})

it('loads the current account folders when an account switch supersedes the startup read', async () => {
  let release!: (response: Response) => void
  let started!: () => void
  const pending = new Promise<Response>((resolve) => { release = resolve })
  const reading = new Promise<void>((resolve) => { started = resolve })
  let startup = true
  let principalRevision = 'local'
  const mounts = [{ id: 'current', mode: 'read', state: 'ready', path: '/current' }]
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
  const connection = new DinksterConnection({
    id: asConnectionId('storage-account'), baseUrl: 'http://storage.test', clientId: 'browser',
    fetchFn: async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/account') return json({ available: true, canStartSignIn: true, signInUnavailableReason: null,
        signedIn: false, profile: null, signIn: { state: 'idle' }, principalRevision })
      if (path === '/api/mounts') {
        if (startup) { startup = false; started(); return pending }
        return json({ mounts, mountChangesAllowed: true })
      }
      if (path === '/api/mounts/locations') return json({ mounts })
      if (path === '/api/models/settings') return json({
        settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'current',
        project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
      })
      throw new Error(`Unexpected request: ${path}`)
    },
  })
  await connection.accountStatus()
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await reading
  principalRevision = 'another-account'
  await connection.accountStatus()
  release(json({ mounts: [{ id: 'obsolete', mode: 'read', state: 'ready' }], mountChangesAllowed: true }))
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="current"]')).not.toBeNull())
  expect(root.querySelector('[data-mount-id="obsolete"]')).toBeNull()
  expect(root.querySelector('[role="alert"]')).toBeNull()
  expect(root.textContent).not.toContain('Refresh folders')
})

it('groups matching child failures, preserves root and Mount warnings and retries each affected grant', async () => {
  let mounts = [
    { id: 'archive', path: '/offline/archive', mode: 'read' as const, state: 'failed', error: 'asset library root is not a directory: /offline/archive' },
    { id: 'restricted', path: '/restricted', mode: 'read' as const, state: 'failed', error: 'Permission denied: /restricted' },
    { id: 'models-lora', path: '/models/loras', mode: 'read' as const, state: 'failed', source: 'shared-models', error: 'model root unavailable' },
    { id: 'models-vae', path: '/models/vae', mode: 'read' as const, state: 'failed', source: 'shared-models', error: 'model root unavailable' },
    { id: 'studio-lora', path: '/studio/loras', mode: 'read' as const, state: 'failed', source: 'shared-models', error: 'EACCES: /studio/loras' },
    { id: 'studio-vae', path: '/studio/vae', mode: 'read' as const, state: 'failed', source: 'shared-models', error: 'Permission denied: /studio/vae' },
    { id: 'studio-clip', path: '/studio/clip', mode: 'read' as const, state: 'failed', source: 'shared-models', error: 'network unavailable: /studio/clip' },
    { id: 'portraits-checkpoint', path: '/portraits/checkpoints', mode: 'read' as const, state: 'ready', source: 'shared-models', error: '' },
  ]
  const location = { id: 'models', path: '/models', mode: 'read' as const, visibility: 'default-on' as const }
  const studio = { ...location, id: 'studio', path: '/studio' }
  const portraits = { ...location, id: 'portraits', path: '/portraits' }
  const retried: string[] = []
  let mountsChanged = () => {}
  let finishInspection!: () => void
  const inspection = new Promise<void>((resolve) => { finishInspection = resolve })
  disposers.push(() => finishInspection())
  const connection = {
    status: createCoreSignal('connected'),
    principalGeneration: createCoreSignal(0),
    folderRemovals: async () => { await inspection; return { folders: [], revision: 1 } },
    fetchMountSettings: async () => ({ mounts, mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts }),
    fetchModelLocationChildren: async () => ({ children: { status: 'available', entries: [] }, knownKinds: [] }),
    fetchModelSettings: async () => ({ settings: { version: 1, locations: [location, studio, portraits], downloadLocation: null }, locations: [
      { ...location, enabled: true, active: true, mounts: ['models-lora', 'models-vae'],
        ...(mounts.some((row) => row.id.startsWith('models-') && row.state === 'failed') ? { readError: 'model root unavailable' } : {}) },
      { ...studio, enabled: true, active: true, mounts: ['studio-lora', 'studio-vae', 'studio-clip'] },
      { ...portraits, enabled: true, active: true, mounts: ['portraits-checkpoint'] },
    ], changesAllowed: true }),
    onMountsChanged: (listener: () => void) => { mountsChanged = listener; return () => {} },
    retryMount: async (id: string) => { retried.push(id); mounts = mounts.map((row) => row.id === id ? { ...row, state: 'ready', error: '' } : row) },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const app = new AppState()
  const backend = app.backends.get()[0]!
  if (backend.protocol !== 'dinkster') throw new Error('Native backend missing')
  Object.assign(backend.connection, connection)
  const unmount = render(() => <StoragePanel app={app} focusBackend={undefined} activeBackend={() => backend} onOpenAssets={() => {}} />, root)
  disposers.push(() => { unmount(); app.dispose(); localStorage.clear() })
  await vi.waitFor(() => expect(root.textContent).toContain('This is not a folder.'))
  expect(root.querySelector('[data-mount-id="restricted"]')?.textContent).toContain('Dinkster is not allowed to read this folder.')
  expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('This folder cannot be reached')
  const warnings = (selector: string) => [...root.querySelector(selector)!.querySelectorAll('[data-kind="warning"]')].filter((warning) => !warning.closest('[aria-hidden="true"]'))
  expect(warnings('[data-model-location="models"]')).toHaveLength(1)
  expect(root.querySelector('[data-model-location="models"] .storage-folder-description code .dinkster-visually-hidden')?.textContent).toBe('/models')
  expect(warnings('[data-model-location="models"]')[0]?.querySelector('code')).toBeNull()
  expect(warnings('[data-model-location="portraits"]')).toHaveLength(0)
  const studioWarnings = warnings('[data-model-location="studio"]')
  expect(studioWarnings).toHaveLength(2)
  expect([...studioWarnings[0]!.querySelectorAll('code')].map((row) => row.textContent)).toEqual(['loras, vae'])
  expect(studioWarnings[0]!.textContent).toContain('Dinkster is not allowed to read these folders.')
  expect([...studioWarnings[0]!.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Retry'])
  expect(studioWarnings[1]!.querySelector('code')?.textContent).toBe('clip')
  expect(studioWarnings[1]!.textContent).toContain('This folder cannot be reached')
  registerCatalog('zh', chinese)
  setLocale('zh')
  try {
    for (const count of [1, 2, 10]) {
      expect(folderFailureMessage('EACCES', undefined, count)).toBe(count === 1
        ? 'Dinkster \u65e0\u6743\u8bfb\u53d6\u6b64\u6587\u4ef6\u5939\u3002'
        : 'Dinkster \u65e0\u6743\u8bfb\u53d6\u8fd9\u4e9b\u6587\u4ef6\u5939\u3002')
      expect(folderFailureMessage('ENOTDIR', undefined, count)).toBe(count === 1
        ? '\u8fd9\u4e0d\u662f\u6587\u4ef6\u5939\u3002'
        : '\u8fd9\u4e9b\u4e0d\u662f\u6587\u4ef6\u5939\u3002')
      expect(folderFailureMessage('offline', undefined, count)).toBe(count === 1
        ? '\u65e0\u6cd5\u8bbf\u95ee\u6b64\u6587\u4ef6\u5939'
        : '\u65e0\u6cd5\u8bbf\u95ee\u8fd9\u4e9b\u6587\u4ef6\u5939')
    }
  } finally {
    setLocale('en')
  }
  for (const id of ['models', 'studio']) {
    const row = root.querySelector(`[data-model-location="${id}"]`)!
    row.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click()
    expect(row.textContent).not.toContain('No model kinds reported yet.')
  }
  expect(root.querySelector('[data-mount-id="archive"] .storage-folder-description code .dinkster-visually-hidden')?.textContent).toBe('/offline/archive')
  expect(warnings('[data-mount-id="archive"]')[0]?.querySelector('code')).toBeNull()
  const initialFailures = mounts.filter((mount) => mount.state === 'failed').map((mount) => mount.error)
  expect(app.logs.get().filter((entry) => entry.source === 'Storage').map((entry) => entry.message)).toEqual(initialFailures)
  mounts = [...mounts, { id: 'new-folder', path: '/new-folder', mode: 'read', state: 'ready', error: '' }]
  mountsChanged()
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="new-folder"]')).not.toBeNull())
  expect(app.logs.get().filter((entry) => entry.source === 'Storage').map((entry) => entry.message)).toEqual(initialFailures)
  expect(root.textContent).not.toContain('Permission denied:')
  expect(root.textContent).not.toContain('model root unavailable')
  const retry = (row: Element) => [...row.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')!.click()
  retry(root.querySelector('[data-mount-id="archive"]')!)
  await vi.waitFor(() => expect(warnings('[data-mount-id="archive"]')).toHaveLength(0))
  expect(root.textContent).not.toContain('Folder settings saved.')
  expect(root.querySelector('[data-mount-id="archive"]')).not.toBeNull()
  expect(root.textContent).toContain('Dinkster is not allowed to read this folder.')
  expect(root.textContent).toContain('This folder cannot be reached')
  retry(root.querySelector('[data-model-location="models"]')!)
  await vi.waitFor(() => expect(warnings('[data-model-location="models"]')).toHaveLength(0))
  expect(root.querySelector('[data-model-location="models"] [aria-expanded="true"]')).not.toBeNull()
  expect(root.querySelector('[data-model-location="models"]')?.textContent).not.toContain('No model kinds reported yet.')
  expect(retried).toEqual(['archive', 'models-lora', 'models-vae'])
  expect(warnings('[data-model-location="studio"]')).toHaveLength(2)
  retry(root.querySelector('[data-model-location="studio"]')!)
  await vi.waitFor(() => expect(warnings('[data-model-location="studio"]')).toHaveLength(1))
  expect(retried).toEqual(['archive', 'models-lora', 'models-vae', 'studio-lora', 'studio-vae'])
  expect(warnings('[data-model-location="studio"]')[0]?.querySelector('code')?.textContent).toBe('clip')
  expect(root.textContent).toContain('Dinkster is not allowed to read this folder.')
  mounts = mounts.map((mount) => mount.id === 'archive' ? { ...mount, state: 'failed', error: initialFailures[0]! } : mount)
  mountsChanged()
  await vi.waitFor(() => expect(warnings('[data-mount-id="archive"]')).toHaveLength(1))
  expect(app.logs.get().filter((entry) => entry.source === 'Storage').map((entry) => entry.message)).toEqual([...initialFailures, initialFailures[0]])
  mounts = mounts.map((mount) => mount.id === 'archive' ? { ...mount, error: 'Permission denied: /offline/archive' } : mount)
  mountsChanged()
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="archive"]')?.textContent).toContain('Dinkster is not allowed to read this folder.'))
  expect(app.logs.get().filter((entry) => entry.source === 'Storage').map((entry) => entry.message)).toEqual([...initialFailures, initialFailures[0], 'Permission denied: /offline/archive'])
})

it.each([true, false])('adds a model folder from Model management with download destination enabled: %s, and returns there', async (download) => {
  window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: false }), chooseDirectory: async () => '/archive/models' }
  const existing = { id: 'models', path: '/existing/models', mode: 'readwrite' as const, visibility: 'default-on' as const }
  let state: ModelSettingsState = {
    settings: { version: 1, locations: [existing], downloadLocation: 'models' },
    locations: [{ ...existing, enabled: true, active: true, mounts: [] }], revision: 'before', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
  }
  let refused = true
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts: [], mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts: [] }),
    fetchModelSettings: async () => state,
    fetchModelProvider: async () => ({ provider: 'huggingface', configured: false }),
    onMountsChanged: () => () => {},
    updateModelSettings: async (settings: ModelSettingsState['settings'], revision: string) => {
      expect(revision).toBe('before')
      if (refused) throw new RequestFailure('PUT', '/api/models/settings', 400, 'Folder is unavailable')
      state = { ...state, settings, revision: 'after', locations: settings.locations.map((row) => ({ ...row, active: false, enabled: true, mounts: [] })) }
      return state
    },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} focus={{ modelManagement: true }} />, root))
  const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === text)
  await vi.waitFor(() => expect(button('Add a model folder')).toBeDefined())
  expect(root.querySelector('h2')?.textContent).toBe('Model management')
  button('Add a model folder')!.click()
  expect(root.querySelector('h2')?.textContent).toBe('Add a model folder')
  expect(root.querySelector('[aria-label="Back to Model management"]')).not.toBeNull()
  await vi.waitFor(() => expect(root.querySelector('[role="combobox"]')).not.toBeNull())
  const folderLabel = [...root.querySelectorAll('label')].find((label) => label.textContent === 'Folder')!
  const folder = root.querySelector<HTMLElement>(`#${folderLabel.htmlFor}`)!
  await vi.waitFor(() => expect(button('Choose')?.disabled).toBe(false))
  button('Choose')!.click()
  await vi.waitFor(() => expect(folder.textContent).toContain('/archive/models'))
  const usedBy = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
  expect(usedBy.textContent).toContain('Every project')
  usedBy.click()
  const option = [...document.querySelectorAll<HTMLDivElement>('[role="option"]')].find((row) => row.textContent?.includes('Opt in - projects must enable'))!
  option.click()
  const toggle = root.querySelector<HTMLButtonElement>('[role="switch"]')!
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  if (download) toggle.click()
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('This folder cannot be reached'))
  expect(folder.textContent).toContain('/archive/models')
  expect(usedBy.textContent).toContain('Opt in - projects must enable')
  expect(toggle.getAttribute('aria-checked')).toBe(String(download))
  refused = false
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(root.querySelector('[data-model-location="models-2"]')).not.toBeNull())
  expect(root.querySelector('h2')?.textContent).toBe('Model management')
  expect(state.settings.locations).toEqual([existing, { id: 'models-2', path: '/archive/models', mode: download ? 'readwrite' : 'read', visibility: 'opt-in' }])
  expect(state.settings.downloadLocation).toBe(download ? 'models-2' : 'models')
})

it.each([true, false])('keeps a refused mount form and adds with saving allowed: %s', async (writable) => {
  window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: false }), chooseDirectory: async () => '/archive/plates' }
  const mounts: MountDescriptor[] = []
  let refused = true
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts }),
    fetchModelSettings: async () => ({ locations: [], settings: { locations: [] }, changesAllowed: true }),
    onMountsChanged: () => () => {},
    addMount: async (id: string, path: string, mode: 'read' | 'readwrite') => {
      if (refused) throw new RequestFailure('POST', '/api/mounts', 400, 'Folder cannot be written to')
      const mount: MountDescriptor = { id, path, mode, state: 'ready' }
      mounts.push(mount)
      return mount
    },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.querySelector('.storage-places-heading')).not.toBeNull())
  root.querySelector<HTMLButtonElement>('.storage-places-heading button[aria-label="Add"]')!.click()
  expect([...root.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['Add a model folder', 'Add a mount'])
  ;[...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === 'Add a mount')!.click()
  expect(root.querySelector('h2')?.textContent).toBe('Add a mount')
  await vi.waitFor(() => expect([...root.querySelectorAll('label')].some((row) => row.textContent === 'Folder')).toBe(true))
  const field = (label: string) => root.querySelector<HTMLInputElement>(`#${[...root.querySelectorAll('label')].find((row) => row.textContent === label)!.htmlFor}`)!
  const folder = field('Folder')
  const choose = () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === 'Choose folder')!
  await vi.waitFor(() => expect(choose()?.disabled).toBe(false))
  choose().click()
  await vi.waitFor(() => expect(folder.textContent).toContain('/archive/plates'))
  const name = field('Name'); name.value = 'footage'; name.dispatchEvent(new Event('input', { bubbles: true }))
  const saving = root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow saving to this folder"]')!
  expect(saving.getAttribute('aria-checked')).toBe('true')
  if (!writable) saving.click()
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('This folder cannot be reached'))
  expect(folder.textContent).toContain('/archive/plates')
  expect(name.value).toBe('footage')
  expect(saving.getAttribute('aria-checked')).toBe(String(writable))
  refused = false
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="footage"]')).not.toBeNull())
  expect(root.querySelector('[data-mount-id="footage"]')?.textContent?.includes('Read only')).toBe(!writable)
  expect(root.querySelector('[data-mount-id="footage"]')?.textContent).toContain('/archive/plates')
})

it('shows live file and byte reading progress for mounts and grouped model folders', async () => {
  let mounts: MountDescriptor[] = [
    { id: 'models-lora', mode: 'read', state: 'scanning', source: 'shared-models', kind: 'model/lora', scanProgress: { filesDone: 3, filesTotal: 12, bytesDone: 1024, bytesTotal: 8192, elapsedSeconds: 1 } },
    { id: 'models-vae', mode: 'read', state: 'scanning', source: 'shared-models', kind: 'model/vae', scanProgress: { filesDone: 2, filesTotal: 8, bytesDone: 1024, bytesTotal: 2048, elapsedSeconds: 1 } },
    { id: 'input', mode: 'readwrite', state: 'scanning', scanProgress: { filesDone: 7, filesTotal: 10, bytesDone: 512, bytesTotal: 16384, elapsedSeconds: 1 } },
  ]
  const location = { id: 'models', path: '/models', mode: 'read' as const, visibility: 'default-on' as const }
  let changed = () => {}
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts: mounts.map((mount) => ({ ...mount, path: `/${mount.id}` })) }),
    fetchModelLocationChildren: async () => ({ children: { status: 'unavailable' } }),
    fetchModelSettings: async () => ({ settings: { version: 1, locations: [location], downloadLocation: null },
      locations: [{ ...location, enabled: true, active: true, mounts: ['models-lora', 'models-vae'] }], changesAllowed: true }),
    onMountsChanged: (listener: () => void) => { changed = listener; return () => {} },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.textContent).toContain('Reading, 5 of 20'))
  const model = root.querySelector('[data-model-location="models"]')!
  expect(model.textContent).toContain('2 of 10 KB read')
  expect(model.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0.2')
  const input = root.querySelector('[data-mount-id="input"]')!
  expect(input.textContent).toContain('Reading, 7 of 10')
  expect(input.textContent).toContain('0.5 of 16 KB read')
  expect(input.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0.03125')
  mounts = mounts.map((mount, index) => ({ ...mount, scanProgress: { ...mount.scanProgress!, waitingForRun: index !== 1 } }))
  changed()
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="input"]')?.textContent).toContain('Waiting for the run'))
  expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('Reading, 5 of 20')
  mounts = mounts.map((mount) => ({ ...mount, scanProgress: { ...mount.scanProgress!, waitingForRun: true } }))
  changed()
  await vi.waitFor(() => expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('Waiting for the run'))
  expect(root.textContent).not.toContain('Reading,')
  expect(root.querySelector('[data-model-location="models"] [role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0.2')
  expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('2 of 10 KB read')
  const known = mounts
  mounts = mounts.map((mount) => ({ ...mount, scanProgress: {
    filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0, elapsedSeconds: 0, waitingForRun: true,
  } }))
  changed()
  await vi.waitFor(() => expect(root.querySelectorAll('[role="progressbar"]')).toHaveLength(0))
  expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('Waiting for the run')
  expect(root.querySelector('[data-mount-id="input"]')?.textContent).toContain('Waiting for the run')
  expect(root.textContent).not.toContain('B read')
  mounts = known
  mounts = mounts.map((mount) => ({ ...mount, scanProgress: { ...mount.scanProgress!, waitingForRun: false } }))
  changed()
  await vi.waitFor(() => expect(root.textContent).not.toContain('Waiting for the run'))
  expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('Reading, 5 of 20')
  mounts = mounts.map(({ scanProgress: _, ...mount }) => ({ ...mount, state: 'ready', entryCount: 12, folderSize: { status: 'available', files: 12, bytes: 12, folder: mount.id } }))
  changed()
  await vi.waitFor(() => expect(root.querySelectorAll('[role="progressbar"]')).toHaveLength(0))
  expect(root.textContent).not.toContain('Reading,')
  expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('24 files')
  expect(root.querySelector('[data-mount-id="input"]')?.textContent).toContain('12 files')
})

it('repeats a backend jump after a manual folder-server choice without retargeting execution', async () => {
  const app = new AppState()
  const local = app.backends.get()[0]!
  const remote = app.addBackend('http://studio.test:8188', 'Studio', false, 'dinkster')!
  for (const backend of [local, remote]) {
    if (backend.protocol === 'dinkster') vi.spyOn(backend.connection, 'fetchMountSettings').mockRejectedValue(new Error('Folders unavailable'))
  }
  const [focus, setFocus] = createSignal({ id: local.id })
  const targets = [...app.tabTargets.get()]
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <StoragePanel app={app} focusBackend={focus()} activeBackend={() => local} onOpenAssets={() => {}} />, root)
  disposers.push(() => { unmount(); app.dispose(); localStorage.clear() })
  const picker = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
  for (let repeat = 0; repeat < 2; repeat++) {
    picker.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'Studio')!.click()
    expect(picker.textContent).toContain('Studio')
    setFocus({ id: local.id })
    await vi.waitFor(() => expect(picker.textContent).toContain('Local'))
  }
  expect([...app.tabTargets.get()]).toEqual(targets)
})

it('groups model grants under one folder and switches project membership without removing known folders', async () => {
  const all: (MountDescriptor & { path: string })[] = [
    { id: 'models-checkpoint', path: '/models/checkpoints', mode: 'read', state: 'ready', source: 'shared-models', kind: 'model/checkpoint', entryCount: 3 },
    { id: 'models-lora', path: '/models/loras', mode: 'read', state: 'ready', source: 'shared-models', kind: 'model/lora', entryCount: 7 },
    { id: 'models-vae', path: '/models/vae', mode: 'read', state: 'pending', source: 'shared-models', kind: 'model/vae' },
    { id: 'renders', path: '/renders', mode: 'readwrite', state: 'ready', entryCount: 11 },
    { id: 'plates', path: '/plates', mode: 'read', state: 'ready', entryCount: 5 },
  ]
  let settings: MountSettings = { mounts: all.slice(0, 4), outputMount: 'renders', mountChangesAllowed: true }
  const location = { id: 'models', path: '/models', mode: 'read' as const, visibility: 'default-on' as const }
  const models: ModelSettingsState = {
    settings: { version: 1, locations: [location], downloadLocation: null },
    locations: [{ ...location, enabled: true, active: true, mounts: all.slice(0, 3).map((row) => row.id) }],
    revision: 'revision', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
  }
  let refuseRemoval = true
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => settings,
    fetchMountLocations: async () => ({ mounts: all }),
    fetchModelLocationChildren: async () => ({ children: { status: 'unavailable' } }),
    fetchModelSettings: async () => models,
    onMountsChanged: () => () => {},
    updateProjectFolders: async (ids: readonly string[], output: string) => {
      if (!ids.includes('plates') && refuseRemoval) throw new RequestFailure('PUT', '/api/projects/default/folders', 503, 'Folder changes are temporarily unavailable.')
      settings = { mounts: ids.map((id) => all.find((row) => row.id === id)!), outputMount: output, mountChangesAllowed: true }
    },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  const opened: string[] = []
  const assetsOpened: string[] = []
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={(id) => assetsOpened.push(id!)} focus={{ modelLocationId: 'models' }} onOpenModels={(id) => opened.push(id)} />, root))
  await vi.waitFor(() => expect(root.querySelectorAll('[data-model-location]')).toHaveLength(1))
  expect([...root.querySelectorAll('ul[aria-label="Places"] > li')].map((row) => row.getAttribute('data-model-location') ?? row.getAttribute('data-mount-id'))).toEqual(['models', 'renders'])
  expect([...root.querySelectorAll('button')].some((button) => button.textContent === 'Default save folder')).toBe(false)
  expect(root.querySelectorAll('[data-mount-id]')).toHaveLength(2)
  const model = root.querySelector('[data-model-location="models"]')!
  const disclosure = model.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(disclosure.getAttribute('aria-expanded')).toBe('true')
  disclosure.click()
  expect(disclosure.getAttribute('aria-expanded')).toBe('false')
  expect(model.textContent).not.toContain('Show these models')
  disclosure.click()
  ;[...model.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Show these models')!.click()
  expect(opened).toEqual(['models'])
  expect(model.textContent).toContain('Checkpoints3')
  expect(model.textContent).toContain('LoRAs7')
  expect(model.textContent).not.toContain('VAEs0')
  expect(root.textContent).not.toContain('GB')
  const renders = root.querySelector('[data-mount-id="renders"]')!
  const navigate = renders.querySelector<HTMLButtonElement>('button:not([aria-haspopup])')!
  expect(navigate.querySelector('.storage-place-files')).toBeNull()
  expect(navigate.hasAttribute('aria-expanded')).toBe(false)
  navigate.click()
  expect(assetsOpened).toEqual(['renders'])
  expect([...renders.querySelectorAll('button')].some((button) => button.textContent === 'Open in Assets')).toBe(false)
  const unused = [...root.querySelectorAll('details')].find((element) => element.querySelector('summary')?.textContent?.includes('not used by this project'))!
  expect(unused.open).toBe(false)
  unused.open = true
  root.querySelector<HTMLButtonElement>('[data-mount-id="plates"] [aria-haspopup="menu"]')!.click()
  const use = [...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent === 'Use in this project')!
  use.click()
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="plates"] button:not([aria-haspopup])')).not.toBeNull())
  expect(root.textContent).not.toContain('folders used by this project')
  root.querySelector<HTMLButtonElement>('[data-mount-id="plates"] button:not([aria-haspopup])')!.click()
  expect(assetsOpened).toEqual(['renders', 'plates'])
  root.querySelector<HTMLButtonElement>('[data-mount-id="plates"] [aria-haspopup="menu"]')!.click()
  ;[...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent === 'Stop using')!.click()
  expect(root.textContent).toContain('No files are deleted')
  expect(root.querySelector('[data-mount-id="renders"]')?.textContent).toContain('New saves go here')
  expect(root.querySelector('[data-model-location="models"]')?.textContent).toContain('Checkpoints3')
  ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Stop using')!.click()
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="plates"]')?.textContent).toContain('Could not stop using "plates". The engine reported an error.'))
  expect(root.querySelector('[data-mount-id="renders"]')?.textContent).toContain('New saves go here')
  refuseRemoval = false
  ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Stop using')!.click()
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="plates"] button:not([aria-haspopup])')).toBeNull())
  expect(root.querySelector('[data-mount-id="plates"] button:not([aria-haspopup])')).toBeNull()
  expect(root.querySelector('[data-mount-id="renders"]')?.textContent).toContain('New saves go here')
})

it('shows current model sizes without comparing unknown counts as bytes and keeps Other last', async () => {
  const app = new AppState()
  const backend = app.addBackend('http://studio.test:8188', 'Studio', false, 'dinkster', false)!
  if (backend.protocol !== 'dinkster') throw new Error('Native backend missing')
  vi.spyOn(backend.connection, 'folderRemovals').mockResolvedValue({ folders: [], revision: 0 })
  const mounts: MountDescriptor[] = [
    { id: 'lora-a', mode: 'read', state: 'ready', kind: 'model/lora', entryCount: 2 },
    { id: 'lora-b', mode: 'read', state: 'ready', kind: 'model/lora', entryCount: 5 },
    { id: 'checkpoint', mode: 'read', state: 'ready', kind: 'model/checkpoint', entryCount: 4 },
    { id: 'vae', mode: 'read', state: 'ready', kind: 'model/vae', entryCount: 4 },
    { id: 'future', mode: 'read', state: 'ready', kind: 'model/future', entryCount: 12 },
    { id: 'unnamed', mode: 'read', state: 'ready', entryCount: 3 },
    { id: 'empty', mode: 'read', state: 'ready', kind: 'model/controlnet', entryCount: 0 },
    { id: 'unknown-count', mode: 'read', state: 'pending', kind: 'model/text-encoder' },
  ]
  const location = { id: 'models', path: '/models', mode: 'read' as const, visibility: 'default-on' as const }
  let changed = () => {}
  Object.assign(backend.connection, { status: createCoreSignal('connected') })
  backend.connection.fetchMountSettings = async () => ({ mounts, mountChangesAllowed: true })
  backend.connection.fetchMountLocations = async () => ({ mounts: mounts.map((row) => ({ ...row, path: `/models/${row.id}` })) })
  backend.connection.fetchModelSettings = async () => ({
    settings: { version: 1, locations: [location], downloadLocation: null },
    locations: [{ ...location, enabled: true, active: true, mounts: mounts.map((row) => row.id) }],
    revision: 'revision', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
  })
  backend.connection.onMountsChanged = (listener) => { changed = listener; return () => {} }
  const root = document.createElement('div'); document.body.append(root)
  const unmount = render(() => <StoragePanel app={app} focusBackend={{ id: backend.id, modelLocationId: 'models' }} activeBackend={() => backend} onOpenAssets={() => {}} />, root)
  disposers.push(() => { unmount(); app.dispose(); localStorage.clear() })
  const legend = () => root.querySelector('dl[aria-label="Model kinds"]')!
  const rows = () => [...legend().querySelectorAll('dt')].map((row) => row.textContent)
  const values = () => [...legend().querySelectorAll('dd')].map((row) => row.textContent)
  await vi.waitFor(() => expect(rows()).toEqual(['LoRAs', 'Checkpoints', 'VAEs', 'Other']))
  expect(values()).toEqual(['7', '4', '4', '15'])
  const colors = () => [...legend().querySelectorAll('rect')].map((row) => row.getAttribute('fill'))
  const dark = colors()
  const darkPins = canvasTypePaintForTheme('dark').typeColors
  expect(dark).toEqual([darkPins.LATENT, darkPins.MODEL, darkPins.VAE, semanticTokensForTheme('dark').text.muted])
  expect(rows()).toEqual(['LoRAs', 'Checkpoints', 'VAEs', 'Other'])
  mounts[0] = { ...mounts[0]!, entryCount: 1 }
  mounts[1] = { ...mounts[1]!, entryCount: 1 }
  changed()
  await vi.waitFor(() => expect(rows()).toEqual(['Checkpoints', 'VAEs', 'LoRAs', 'Other']))
  expect(values()).toEqual(['4', '4', '2', '15'])
  mounts[0] = { id: 'lora-a', mode: 'read', state: 'pending', kind: 'model/lora' }
  changed()
  await vi.waitFor(() => expect(rows()).toEqual(['Checkpoints', 'VAEs', 'Other']))
  expect(values()).toEqual(['4', '4', '15'])

  mounts.splice(7)
  mounts[0] = { id: 'lora-a', mode: 'read', state: 'ready', kind: 'model/lora', entryCount: 1 }
  const bytes = [1024, 2048, 8192, 4096, 512, 256, 0]
  for (let index = 0; index < mounts.length; index++) {
    mounts[index] = { ...mounts[index]!, folderSize: { status: 'available', bytes: bytes[index]!, folder: mounts[index]!.id } }
  }
  mounts.push({ ...mounts[0]!, id: 'lora-alias' })
  const total = () => root.querySelector('[data-model-location="models"] .dinkster-row-trailing')?.textContent ?? ''
  const widths = () => [...root.querySelectorAll('[data-model-location="models"] .dinkster-count-bar > svg')].map((segment) => Number.parseFloat(segment.getAttribute('width')!))
  changed()
  await vi.waitFor(() => expect(values()).toEqual(['8 KB', '4 KB', '3 KB', '768 B']))
  expect(rows()).toEqual(['Checkpoints', 'VAEs', 'LoRAs', 'Other'])
  expect(total()).toBe('15.8 KB')
  expect(widths()[0]).toBeCloseTo(8192 / 16128 * 100)
  expect(widths()[2]).toBeCloseTo(3072 / 16128 * 100)

  for (const index of [0, 1, 2, 7]) {
    const size = mounts[index]!.folderSize!
    if (size.status !== 'available') throw new Error('Missing fixture size')
    mounts[index] = { ...mounts[index]!, folderSize: { ...size, hardlinks: { shared: 1024 } } }
  }
  changed()
  await vi.waitFor(() => expect(values()).toEqual(['8 KB', '4 KB', '2 KB', '768 B']))
  expect(total()).toBe('13.8 KB')
  expect(widths()[2]).toBeCloseTo(2048 / 15104 * 100)
  for (const index of [0, 1, 2, 7]) {
    const size = mounts[index]!.folderSize!
    if (size.status !== 'available') throw new Error('Missing fixture size')
    const { hardlinks: _, ...unshared } = size
    mounts[index] = { ...mounts[index]!, folderSize: unshared }
  }

  mounts[1] = { ...mounts[1]!, folderSize: { status: 'unavailable' } }
  changed()
  await vi.waitFor(() => expect(values()).toEqual(['8 KB', '4 KB', '2 models', '768 B']))
  expect(total()).toBe('')
  expect(widths()).toHaveLength(3)
  expect(widths()[0]).toBeCloseTo(8192 / 13056 * 100)

  mounts[1] = { ...mounts[1]!, folderSize: { status: 'available', bytes: 16384, folder: 'lora-b' } }
  changed()
  await vi.waitFor(() => expect(values()).toEqual(['17 KB', '8 KB', '4 KB', '768 B']))
  expect(rows()).toEqual(['LoRAs', 'Checkpoints', 'VAEs', 'Other'])
  expect(total()).toBe('29.8 KB')

  for (let index = 0; index < mounts.length; index++) mounts[index] = { ...mounts[index]!, folderSize: { status: 'unavailable' } }
  changed()
  await vi.waitFor(() => expect(values()).toEqual(['4', '4', '3', '15']))
  expect(total()).toBe('')
  expect(root.querySelector('[data-model-location="models"] .storage-place-files')).toBeNull()
  expect(widths()).toHaveLength(4)

  mounts.splice(0, mounts.length,
    { id: 'vae', mode: 'read', state: 'ready', kind: 'model/vae', entryCount: 7, folderSize: { status: 'available', bytes: 4096, folder: 'vae' } },
    { id: 'upscale', mode: 'read', state: 'ready', kind: 'model/upscale', entryCount: 2, folderSize: { status: 'available', bytes: 1024, folder: 'upscale_models' } },
    { id: 'upscaler', mode: 'read', state: 'ready', kind: 'model/upscaler', entryCount: 2, folderSize: { status: 'available', bytes: 1024, folder: 'upscale_models' } },
    { id: 'upscaler-extra', mode: 'read', state: 'ready', kind: 'model/upscaler', entryCount: 1, folderSize: { status: 'available', bytes: 1024, folder: 'extra_upscalers' } },
    { id: 'checkpoint', mode: 'read', state: 'ready', kind: 'model/checkpoint', entryCount: 1, folderSize: { status: 'available', bytes: 4096, folder: 'checkpoint' } },
    { id: 'future', mode: 'read', state: 'ready', kind: 'model/future', entryCount: 1, folderSize: { status: 'available', bytes: 16384, folder: 'future' } },
  )
  changed()
  await vi.waitFor(() => expect(rows()).toEqual(['Checkpoints', 'VAEs', 'Upscalers', 'Other']))
  expect(values()).toEqual(['4 KB', '4 KB', '2 KB', '16 KB'])
  expect(total()).toBe('26 KB')
  expect(widths()).toEqual([4096, 4096, 2048, 16384].map((bytes) => bytes / 26624 * 100))
  expect([...root.querySelectorAll('[data-model-location="models"] .dinkster-count-bar rect')].map((rect) => rect.getAttribute('fill'))).toEqual(colors())
  mounts.reverse()
  changed()
  await vi.waitFor(() => expect(rows()).toEqual(['Checkpoints', 'VAEs', 'Upscalers', 'Other']))
  expect(values()).toEqual(['4 KB', '4 KB', '2 KB', '16 KB'])
})

it('changes mount saving access, requires a usable replacement and preserves a refused change', async () => {
  let mounts: MountDescriptor[] = [
    { id: 'renders', mode: 'readwrite', state: 'ready' },
    { id: 'exports', mode: 'read', state: 'ready' },
    { id: 'offline', mode: 'readwrite', state: 'ready', saveError: 'Cannot save here: Permission denied' },
  ]
  let outputMount = 'renders'
  let revision = 'first'
  let refused = false
  let mountsChanged = () => {}
  let holdRefresh: (() => Promise<void>) | undefined
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, outputMount, revision, mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts }),
    fetchModelSettings: async () => { await holdRefresh?.(); return { locations: [], settings: { locations: [] }, changesAllowed: true } },
    onMountsChanged: (callback: () => void) => { mountsChanged = callback; return () => {} },
    selectOutputMount: async (id: string) => { outputMount = id; revision = 'replacement' },
    retryMount: async () => {},
    updateMountAccess: async (id: string, mode: 'read' | 'readwrite', expected: string) => {
      if (expected !== revision || refused) throw new RequestFailure('PUT', '/api/mounts/access', 409, 'Configuration changed')
      if (id === outputMount && mode === 'read') throw new Error('Choose a replacement first')
      mounts = mounts.map((row) => row.id === id ? { ...row, mode } : row)
      revision = 'changed'
    },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  const row = (id: string) => root.querySelector(`[data-mount-id="${id}"]`)!
  const menu = (id: string) => row(id).querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click()
  const action = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((item) => item.textContent === label)!
  await vi.waitFor(() => expect(row('renders')?.textContent).toContain('New saves go here'))
  expect(row('offline').textContent).toContain('Cannot save here. Dinkster is not allowed to write to this folder.')
  expect(row('offline').textContent).not.toContain('Permission denied')
  menu('offline')
  expect(action('Save new files here')).toBeUndefined()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  menu('renders')
  expect(action('Read only').getAttribute('aria-checked')).toBe('false')
  expect(action('Read only').dataset.role).toBe('neutral')
  expect(action('Stop using').dataset.role).toBe('remove')
  expect(action('Stop using').previousElementSibling?.getAttribute('role')).toBe('separator')
  expect(action('Stop using').nextElementSibling).toBeNull()
  action('Read only').click()
  const confirm = () => [...row('renders').querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Stop saving')!
  expect(row('renders').textContent).toContain('Stop saving to "renders"?')
  expect(confirm().disabled).toBe(true)
  expect(row('renders').textContent).toContain('No other folder allows saving. Allow saving on another folder first.')
  expect(row('renders').textContent).not.toContain('Choose where new files will be saved.')
  expect(row('renders').querySelector('[role="combobox"]')).toBeNull()
  ;[...row('renders').querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Cancel')!.click()
  menu('renders'); action('Stop using').click()
  expect(row('renders').textContent).toContain('No other folder allows saving.')
  expect(row('renders').textContent).not.toContain('No files are deleted, and other projects keep their access.')
  expect([...row('renders').querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Stop using')!.disabled).toBe(true)
  ;[...row('renders').querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Cancel')!.click()
  menu('exports')
  expect(action('Read only').getAttribute('aria-checked')).toBe('true')
  action('Read only').click()
  await vi.waitFor(() => expect(row('exports').textContent).not.toContain('Read only'))
  menu('renders'); action('Read only').click()
  expect(row('renders').textContent).toContain('Choose where new files will be saved. Existing files stay in this folder.')
  row('renders').querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
  expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).not.toContain('offline')
  ;[...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'exports')!.click()
  confirm().click()
  await vi.waitFor(() => expect(row('renders').textContent).toContain('Read only'))
  expect(row('exports').textContent).toContain('New saves go here')
  expect(root.querySelectorAll('[data-mount-id]')).toHaveLength(3)
  refused = true
  menu('renders')
  expect(action('Read only').getAttribute('aria-checked')).toBe('true')
  action('Read only').click()
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull())
  expect(root.textContent).not.toContain('Folder settings saved.')
  expect(row('renders').textContent).toContain('Read only')
  expect(row('exports').textContent).toContain('New saves go here')
  let finishRefresh: (() => void) | undefined
  holdRefresh = () => new Promise<void>((resolve) => { finishRefresh = resolve })
  ;[...row('offline').querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')!.click()
  await vi.waitFor(() => expect(finishRefresh).toBeDefined())
  mounts = mounts.map((row) => {
    if (row.id !== 'offline') return row
    const { saveError: _saveError, ...recovered } = row
    return recovered
  })
  mountsChanged()
  holdRefresh = undefined
  finishRefresh!()
  await vi.waitFor(() => expect(row('offline').textContent).not.toContain('Cannot save here.'))
  menu('offline')
  expect(action('Save new files here')).toBeDefined()
})

it('selects the default save folder from a writable mount menu', async () => {
  const mounts: MountDescriptor[] = [
    { id: 'renders', mode: 'readwrite', state: 'ready' },
    { id: 'exports', mode: 'readwrite', state: 'ready' },
    { id: 'reference', mode: 'read', state: 'ready' },
  ]
  let outputMount = 'renders'
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, outputMount, mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts }),
    fetchModelSettings: async () => ({ locations: [], settings: { locations: [] }, changesAllowed: true }),
    onMountsChanged: () => () => {},
    selectOutputMount: async (id: string) => { outputMount = id },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="renders"]')?.textContent).toContain('New saves go here'))
  root.querySelector<HTMLButtonElement>('[data-mount-id="reference"] [aria-haspopup="menu"]')!.click()
  expect([...root.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent === 'Save new files here')).toBe(false)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  root.querySelector<HTMLButtonElement>('[data-mount-id="exports"] [aria-haspopup="menu"]')!.click()
  ;[...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === 'Save new files here')!.click()
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="exports"]')?.textContent).toContain('New saves go here'))
  expect(root.querySelector('[data-mount-id="renders"]')?.textContent).not.toContain('New saves go here')
})

it('orders places in the Order view: the downloads folder stays first, and only the shown rows change places', async () => {
  let mounts: MountDescriptor[] = [
    { id: 'model-a', mode: 'read', state: 'ready', source: 'shared-models' },
    { id: 'alpha', mode: 'readwrite', state: 'ready' },
    { id: 'model-b', mode: 'read', state: 'ready', source: 'shared-models' },
    { id: 'beta', mode: 'readwrite', state: 'ready' },
  ]
  const location = (id: string) => ({ id, path: `/${id}`, mode: 'readwrite', visibility: 'default-on' })
  let locations = ['hidden', 'old', 'downloads', 'studio'].map(location)
  const state = () => ({
    settings: { version: 1, downloadLocation: 'downloads', locations },
    locations: locations.map((row) => ({ ...row, mounts: [], enabled: row.id !== 'hidden' })),
    revision: locations.map((row) => row.id).join(), changesAllowed: true,
  })
  const saved: string[] = []
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, outputMount: 'alpha', mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts }),
    fetchModelSettings: async () => state(),
    onMountsChanged: () => () => {},
    updateProjectFolders: async (ids: readonly string[]) => { mounts = ids.map((id) => mounts.find((mount) => mount.id === id)!) },
    updateModelSettings: async (settings: { locations: typeof locations }, revision: string) => {
      saved.push(revision)
      locations = settings.locations
      return state()
    },
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.querySelectorAll('ul[aria-label="Places"] > li')).toHaveLength(5))
  expect(root.textContent).not.toContain('Move up')
  ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Order')!.click()
  const group = (label: string) => [...root.querySelectorAll(`ul[aria-label="${label}"] > li`)].map((row) => row.getAttribute('data-order-id'))
  const press = async (id: string, key: string) => {
    const handle = await vi.waitFor(() => {
      const button = root.querySelector<HTMLButtonElement>(`[data-order-id="${id}"] .storage-order-handle button`)
      expect(button).not.toBeNull()
      return button!
    })
    handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  }
  await vi.waitFor(() => expect(group('Model folders')).toEqual(['downloads', 'old', 'studio']))
  expect(root.querySelector('h2')?.textContent).toBe('Order')
  expect(root.querySelector('[data-order-id="downloads"]')?.textContent).toContain('Model downloads land here')
  expect(root.querySelector('[data-order-id="downloads"] .storage-order-handle button')).toBeNull()
  await press('studio', 'ArrowUp')
  await vi.waitFor(() => expect(root.querySelector('[data-order-id="studio"] .storage-order-handle button')).not.toBeNull())
  expect(group('Model folders')).toEqual(['downloads', 'studio', 'old'])
  expect(saved).toEqual(['hidden,old,downloads,studio'])
  expect(locations.map((row) => row.id)).toEqual(['hidden', 'studio', 'downloads', 'old'])
  await press('studio', 'ArrowUp')
  expect(group('Model folders')).toEqual(['downloads', 'studio', 'old'])
  expect(group('Other places')).toEqual(['alpha', 'beta'])
  await press('alpha', 'ArrowDown')
  await vi.waitFor(() => expect(group('Other places')).toEqual(['beta', 'alpha']))
  expect(mounts.map((mount) => mount.id)).toEqual(['model-a', 'beta', 'model-b', 'alpha'])
  // Escape from inside the page goes back to the place list.
  root.querySelector('h2')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(root.querySelector('ul[aria-label="Places"]')).not.toBeNull())
})

it('keeps a pending folder removal visible when edit controls are activated', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const mounts: MountDescriptor[] = [
    { id: 'renders', mode: 'readwrite', state: 'ready' },
    { id: 'plates', mode: 'read', state: 'ready' },
  ]
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, outputMount: 'renders', mountChangesAllowed: true }),
    fetchMountLocations: async () => ({ mounts }),
    fetchModelSettings: async () => ({ settings: { locations: [] }, locations: [], changesAllowed: true }),
    onMountsChanged: () => () => {},
    updateProjectFolders: async () => gate,
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="plates"]')).not.toBeNull())
  root.querySelector<HTMLButtonElement>('[data-mount-id="plates"] [aria-haspopup="menu"]')!.click()
  ;[...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent === 'Stop using')!.click()
  ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Stop using')!.click()
  try {
    for (const control of [...root.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent === 'Default save folder' || button.textContent === 'Add').reverse()) {
      control.click()
      expect(root.querySelector('.dinkster-confirmation [aria-busy="true"]')).not.toBeNull()
    }
  } finally {
    finish()
    await vi.waitFor(() => expect(root.querySelector('.dinkster-confirmation')).toBeNull())
  }
})

it('draws known places before slower reads finish and retries failed location reads in place', async () => {
  let resolveLocations!: (value: { mounts: MountDescriptor[] }) => void
  let rejectLocations!: (error: Error) => void
  let resolveModels!: (value: {
    settings: { version: number; locations: { id: string; path: string; mode: 'readwrite'; visibility: 'default-on' }[]; downloadLocation: string | null }
    locations: { id: string; path: string; mode: 'readwrite'; visibility: 'default-on'; enabled: boolean; active: boolean; mounts: string[] }[]
    revision: string
    changesAllowed: boolean
  }) => void
  let locationCalls = 0
  const mounts: MountDescriptor[] = [
    { id: 'outputs', mode: 'readwrite', state: 'ready' },
  ]
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchMountSettings: async () => ({ mounts, outputMount: 'outputs', mountChangesAllowed: true }),
    fetchMountLocations: () => {
      locationCalls += 1
      if (locationCalls === 1) {
        return new Promise<{ mounts: MountDescriptor[] }>((_, reject) => { rejectLocations = reject })
      }
      return new Promise<{ mounts: MountDescriptor[] }>((resolve) => { resolveLocations = resolve })
    },
    fetchModelSettings: () =>
      new Promise<Parameters<typeof resolveModels>[0]>((resolve) => {
        resolveModels = resolve
      }),
    onMountsChanged: () => () => {},
  } as unknown as DinksterConnection
  const root = document.createElement('div'); document.body.append(root)
  disposers.push(render(() => <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} />, root))
  await vi.waitFor(() => expect(root.querySelector('[data-mount-id="outputs"]')).not.toBeNull())
  const originalOutputsRow = root.querySelector('[data-mount-id="outputs"]')!
  expect(originalOutputsRow.textContent).toContain('Reading path...')
  rejectLocations(new Error('Could not read paths'))
  await vi.waitFor(() =>
    expect(root.querySelector('.storage-places-heading')?.textContent).toContain('Could not read paths'),
  )
  expect(root.querySelector('[data-mount-id="outputs"]')).toBe(originalOutputsRow)
  expect(originalOutputsRow.textContent).not.toContain('Could not read paths')
  root.querySelector<HTMLButtonElement>('.storage-places-heading button[aria-label="Retry"]')!.click()
  await vi.waitFor(() => expect(locationCalls).toBe(2))
  resolveLocations({ mounts: [{ ...mounts[0]!, path: '/data/outputs' }] })
  await vi.waitFor(() =>
    expect(root.querySelector('[data-mount-id="outputs"]')?.textContent).toContain('/data/outputs'),
  )
  expect(root.querySelector('[data-mount-id="outputs"]')).toBe(originalOutputsRow)
  const studio = { id: 'studio-models', path: '/data/models', mode: 'readwrite' as const, visibility: 'default-on' as const }
  resolveModels({
    settings: { version: 1, locations: [studio], downloadLocation: null },
    locations: [{ ...studio, enabled: true, active: true, mounts: [] }],
    revision: 'm-1',
    changesAllowed: true,
  })
  await vi.waitFor(() =>
    expect(root.querySelector('[data-model-location="studio-models"]')).not.toBeNull(),
  )
  const orderedIds = [...root.querySelectorAll('ul[aria-label="Places"] > li')].map(
    (row) => row.getAttribute('data-mount-id') ?? row.getAttribute('data-model-location'),
  )
  expect(orderedIds).toEqual(['outputs', 'studio-models'])
  expect(root.querySelector('[data-mount-id="outputs"]')).toBe(originalOutputsRow)
})
