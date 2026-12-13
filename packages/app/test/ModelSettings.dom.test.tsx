import { render } from 'solid-js/web'
import { createSignal, Show, type ComponentProps } from 'solid-js'
import { createSignal as createCoreSignal } from '@dinkster/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ModelFolderInspection, ModelSettingsState } from '@dinkster/client'
import { ModelSettings } from '../src/ModelSettings.js'
import { LibraryStorageSettings } from '../src/LibraryStorageSettings.js'

let selectedFolder: string | undefined
beforeEach(() => {
  selectedFolder = undefined
  window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: false }), chooseDirectory: async () => selectedFolder }
})
afterEach(() => { document.body.replaceChildren(); delete window.dinksterDesktop; vi.restoreAllMocks() })

const chooseFolder = async (root: ParentNode, path: string) => {
  selectedFolder = path
  const button = () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === 'Choose')!
  await vi.waitFor(() => expect(button()?.disabled).toBe(false))
  button().click()
  await vi.waitFor(() => expect(root.querySelector('.dinkster-folder-value .dinkster-visually-hidden')?.textContent).toBe(path))
}

const initial: ModelSettingsState = {
  settings: { version: 1, downloadLocation: null, locations: [
    { id: 'studio', path: '/existing/checkpoints', mode: 'read', kind: 'model/checkpoint', visibility: 'opt-in' },
    { id: 'required', path: '/shared/models', mode: 'read', visibility: 'always-on' },
  ] },
  locations: [
    { id: 'studio', path: '/existing/checkpoints', mode: 'read', kind: 'model/checkpoint', visibility: 'opt-in', mounts: ['studio-checkpoint'], enabled: false, active: true },
    { id: 'required', path: '/shared/models', mode: 'read', visibility: 'always-on', mounts: ['required-checkpoint'], enabled: true, active: true },
  ], revision: 'first', project: 'commercial', changesAllowed: true, restartRequired: false, pendingRemovals: [],
}

it('switches whole locations, preserves read-only category roots, removes registration without deleting files, and adds and edits folders on Storage pages', async () => {
  let state: ModelSettingsState = { ...structuredClone(initial),
    settings: { ...structuredClone(initial.settings), readFoldersWhileRunning: true } }
  const connection: ComponentProps<typeof ModelSettings>['connection'] = {
    principalGeneration: createCoreSignal(0),
    fetchModelSettings: async () => state,
    onMountsChanged: () => () => {},
    setModelLocationEnabled: async (id, enabled) => {
      state = { ...state, locations: state.locations.map((row) => row.id === id ? { ...row, enabled } : row) }
      return state
    },
    updateModelSettings: async (settings, revision) => {
      expect(revision).toBe(state.revision)
      state = { ...state, settings, revision: 'next', locations: settings.locations.map((row) => ({ ...row, mounts: [`${row.id}-checkpoint`], active: false, enabled: true })), restartRequired: true }
      return state
    },
  }
  const addFolder = vi.fn()
  const editFolder = vi.fn()
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <ModelSettings connection={connection} onAddFolder={addFolder} onEditFolder={editFolder} />, root)
  const button = (text: string, scope: ParentNode = root) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === text)!
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('/existing/checkpoints'))
    expect(root.querySelector('form')).toBeNull()
    button('Add a model folder').click()
    expect(addFolder).toHaveBeenCalledTimes(1)
    button('Edit model folder', root.querySelector('[data-model-location="studio"]')!).click()
    expect(editFolder).toHaveBeenCalledWith('studio')
    const enabled = (id: string) => root.querySelector<HTMLButtonElement>(`[aria-label="Use ${id} in this project"]`)!
    expect(enabled('required').disabled).toBe(true)
    expect(enabled('studio').getAttribute('aria-checked')).toBe('false')
    enabled('studio').click()
    await vi.waitFor(() => expect(enabled('studio').getAttribute('aria-checked')).toBe('true'))
    button('Remove model folder', root.querySelector('[data-model-location="studio"]')!).click()
    expect(root.textContent).toContain('No model files are deleted')
    button('Remove model folder', root.querySelector('.project-folder-removal')!).click()
    await vi.waitFor(() => expect(state.settings.locations.map((row) => row.id)).toEqual(['required']))
    expect(state.settings.readFoldersWhileRunning).toBe(true)
    await vi.waitFor(() => expect(root.textContent).toContain('when the engine restarts'))
  } finally { dispose() }
})

it('edits a saved folder by identity without showing or requiring its native path', async () => {
  const location = { id: 'studio', folderName: 'checkpoints', mode: 'read' as const, kind: 'model/checkpoint', visibility: 'opt-in' as const }
  let state: ModelSettingsState = { ...structuredClone(initial),
    settings: { version: 1, downloadLocation: null, locations: [location] },
    locations: [{ ...location, mounts: ['studio-checkpoint'], enabled: true, active: true }],
  }
  const saved: ModelSettingsState['settings'][] = []
  const connection: ComponentProps<typeof ModelSettings>['connection'] = {
    principalGeneration: createCoreSignal(0), fetchModelSettings: async () => state,
    onMountsChanged: () => () => {}, setModelLocationEnabled: vi.fn(),
    updateModelSettings: async (settings) => {
      saved.push(settings)
      state = { ...state, settings: { ...settings, locations: settings.locations.map((row) => ({ ...row, folderName: 'checkpoints' })) }, revision: 'second' }
      return state
    },
  }
  const root = document.createElement('div'); document.body.append(root)
  const disposeList = render(() => <ModelSettings connection={connection} />, root)
  try {
    await vi.waitFor(() => expect(root.querySelector('strong')?.textContent).toBe('checkpoints'))
    expect(root.querySelector('code')).toBeNull()
    expect([...root.querySelectorAll('button')].some((button) => button.textContent === 'Copy folder path')).toBe(false)
  } finally { disposeList() }
  const disposeForm = render(() => <ModelSettings variant="storage" connection={connection} editLocation="studio" />, root)
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('checkpoints'))
    expect(root.querySelector('input')).toBeNull()
    expect(root.textContent).not.toContain('No folder chosen')
    root.querySelector<HTMLButtonElement>('[aria-label="Download new models into this folder"]')!.click()
    ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Save model folder')!.click()
    await vi.waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toEqual({ version: 1, downloadLocation: 'studio', locations: [
      { id: 'studio', mode: 'readwrite', kind: 'model/checkpoint', visibility: 'opt-in' },
    ] })
  } finally { disposeForm() }
})

it('edits access explicitly, preserves the shared visibility, and ignores canceled native folder choices', async () => {
  let state = structuredClone(initial)
  let selected: string | undefined
  let finishCapabilities!: (value: { nativeFolderChoice: boolean; reveal: boolean }) => void
  const capabilities = new Promise<{ nativeFolderChoice: boolean; reveal: boolean }>((resolve) => { finishCapabilities = resolve })
  window.dinksterDesktop = { fileCapabilities: () => capabilities, chooseDirectory: async () => selected }
  const connection: ComponentProps<typeof ModelSettings>['connection'] = {
    principalGeneration: createCoreSignal(0),
    onMountsChanged: () => () => {}, fetchModelSettings: async () => state,
    setModelLocationEnabled: vi.fn(), updateModelSettings: async (settings) => {
      state = { ...state, settings, revision: 'second', locations: settings.locations.map((row) => ({ ...row, mounts: [row.id], enabled: true, active: true })) }
      return state
    },
  }
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <ModelSettings variant="storage" connection={connection} backendUrl="" editLocation="studio" />, root)
  const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === text)!
  const path = () => root.querySelector('.dinkster-folder-value .dinkster-visually-hidden')?.textContent
  const downloads = () => root.querySelector<HTMLButtonElement>('[aria-label="Download new models into this folder"]')!
  try {
    await vi.waitFor(() => expect(path()).toBe('/existing/checkpoints'))
    expect(button('Choose').disabled).toBe(true)
    finishCapabilities({ nativeFolderChoice: true, reveal: false })
    await vi.waitFor(() => expect(button('Choose').disabled).toBe(false))
    expect(path()).toBe('/existing/checkpoints')
    button('Choose').click()
    await vi.waitFor(() => expect(button('Choose').disabled).toBe(false))
    expect(path()).toBe('/existing/checkpoints')
    selected = '/second/checkpoints'
    button('Choose').click()
    await vi.waitFor(() => expect(path()).toBe('/second/checkpoints'))
    downloads().click()
    button('Save model folder').click()
    await vi.waitFor(() => expect(state.settings.downloadLocation).toBe('studio'))
    expect(state.settings.locations[0]).toEqual({ id: 'studio', path: '/second/checkpoints', mode: 'readwrite', kind: 'model/checkpoint', visibility: 'opt-in' })
  } finally { dispose() }
  const again = document.createElement('div'); document.body.append(again)
  const disposeAgain = render(() => <ModelSettings variant="storage" connection={connection} backendUrl="" editLocation="studio" />, again)
  try {
    await vi.waitFor(() => expect(again.querySelector('[aria-label="Download new models into this folder"]')?.getAttribute('aria-checked')).toBe('true'))
    again.querySelector<HTMLButtonElement>('[aria-label="Download new models into this folder"]')!.click()
    ;[...again.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === 'Save model folder')!.click()
    await vi.waitFor(() => expect(state.settings.downloadLocation).toBeNull())
    expect(state.settings.locations[0]!.mode).toBe('read')
  } finally { disposeAgain() }
})

it('keeps an open visibility choice across a refresh and refuses a stale edit without losing its draft', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ places: [] }))
  let state = structuredClone(initial)
  const notify: (() => void)[] = []
  let saves = 0
  const connection: ComponentProps<typeof ModelSettings>['connection'] = {
    principalGeneration: createCoreSignal(0),
    onMountsChanged: (callback) => { notify.push(callback); return () => {} }, fetchModelSettings: async () => state,
    setModelLocationEnabled: vi.fn(), updateModelSettings: async () => { saves++; return state },
  }
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <ModelSettings connection={connection} />, root)
  try {
    await vi.waitFor(() => expect(root.querySelector('#model-visibility-studio')).not.toBeNull())
    root.querySelector<HTMLButtonElement>('#model-visibility-studio')!.click()
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    state = structuredClone(state)
    for (const callback of notify) callback()
    await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
  } finally { dispose() }
  notify.length = 0
  const page = document.createElement('div'); document.body.append(page)
  const disposePage = render(() => <ModelSettings variant="storage" connection={connection} editLocation="studio" />, page)
  const save = () => [...page.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === 'Save model folder')!
  try {
    await vi.waitFor(() => expect(page.textContent).toContain('/existing/checkpoints'))
    await chooseFolder(page, '/edited/checkpoints')
    state = { ...state, revision: 'changed-elsewhere' }
    for (const callback of notify) callback()
    await vi.waitFor(() => expect(page.querySelector('[aria-busy="true"]')).toBeNull())
    save().click()
    await vi.waitFor(() => expect(page.textContent).toContain('changed while you were editing'))
    expect(saves).toBe(0)
    expect(page.querySelector('.dinkster-folder-value .dinkster-visually-hidden')?.textContent).toBe('/edited/checkpoints')
  } finally { disposePage() }
})

it('edits a Storage model folder with the Add form and keeps the stored name, kind and download folder', async () => {
  const stored: ModelSettingsState = { ...structuredClone(initial), settings: { version: 1, downloadLocation: 'downloads', locations: [
    { id: 'studio', path: '/existing/checkpoints', mode: 'readwrite', kind: 'model/checkpoint', visibility: 'opt-in' },
    { id: 'downloads', path: '/fast/downloads', mode: 'readwrite', visibility: 'default-on' },
  ] } }
  const writes: ModelSettingsState['settings'][] = []
  const connection: ComponentProps<typeof ModelSettings>['connection'] = {
    principalGeneration: createCoreSignal(0),
    fetchModelSettings: async () => stored,
    onMountsChanged: () => () => {},
    setModelLocationEnabled: vi.fn(),
    updateModelSettings: async (next) => { writes.push(next); return { ...stored, settings: next, revision: 'second' } },
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ places: [] }))
  const cancel = vi.fn()
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <ModelSettings variant="storage" connection={connection} editLocation="studio" onCancel={cancel} />, root)
  const folder = () => root.querySelector('.dinkster-folder-value .dinkster-visually-hidden')?.textContent
  const save = () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === 'Save model folder')!
  try {
    await vi.waitFor(() => expect(folder()).toBe('/existing/checkpoints'))
    expect(root.querySelectorAll('input')).toHaveLength(0)
    expect(root.textContent).not.toContain('model/checkpoint')
    expect(root.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true')
    save().click()
    expect(cancel).toHaveBeenCalledTimes(1)
    await chooseFolder(root, '/moved/checkpoints')
    expect(save().disabled).toBe(false)
    save().click()
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]!.locations).toEqual([
      { id: 'studio', path: '/moved/checkpoints', mode: 'readwrite', kind: 'model/checkpoint', visibility: 'opt-in' },
      stored.settings.locations[1],
    ])
    expect(writes[0]!.downloadLocation).toBe('downloads')
  } finally { dispose() }
})

it('reads a folder before adding it: names what it holds, asks what the files are only when nothing is recognised, and refuses an unreadable folder', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ places: [] }))
  const known = ['model/checkpoint', 'model/lora', 'model/vae']
  const folders: Record<string, ModelFolderInspection['children']> = {
    '/library/models': { status: 'available', entries: ['checkpoints', 'loras', 'vae', 'unet', 'clip', 'notes'].map((name) => ({ name, kinds: name === 'notes' ? [] : [`model/${name}`], state: 'available' as const })) },
    '/library/My LoRAs': { status: 'available', entries: [{ name: 'old', kinds: [], state: 'available' }] },
    '/locked': { status: 'unavailable', reason: 'permission-denied' },
  }
  let state: ModelSettingsState = { ...structuredClone(initial), changesNeedRestart: false }
  const writes: ModelSettingsState['settings'][] = []
  const connection: ComponentProps<typeof ModelSettings>['connection'] = {
    principalGeneration: createCoreSignal(0),
    fetchModelSettings: async () => state,
    onMountsChanged: () => () => {},
    setModelLocationEnabled: vi.fn(),
    updateModelSettings: async (next) => { writes.push(next); return { ...state, settings: next, revision: 'second' } },
    inspectModelFolder: async (path) => ({ path, knownKinds: known, children: folders[path]! }),
  }
  const changed = vi.fn()
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <ModelSettings variant="storage" connection={connection} onChanged={changed} />, root)
  const field = (label: string) => root.querySelector<HTMLInputElement>(`#${[...root.querySelectorAll('label')].find((row) => row.textContent === label)!.htmlFor}`)!
  const add = () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === 'Add folder')!
  try {
    await vi.waitFor(() => expect(add()).toBeDefined())
    expect(add().disabled).toBe(true)
    expect(root.textContent).not.toContain('pack sandboxing')
    await chooseFolder(root, '/library/models')
    await vi.waitFor(() => expect(root.textContent).toContain('Found inside: checkpoints, loras, vae, and 2 more'))
    expect(field('Name').value).toBe('models')
    expect(root.textContent).not.toContain('The files in it are')
    expect(add().disabled).toBe(false)
    await chooseFolder(root, '/locked')
    await vi.waitFor(() => expect(root.textContent).toContain('This folder cannot be read.'))
    expect(add().disabled).toBe(true)
    await chooseFolder(root, '/library/My LoRAs')
    await vi.waitFor(() => expect(root.textContent).toContain('No model folders were recognised inside.'))
    expect(field('Name').value).toBe('my-loras')
    expect(add().disabled).toBe(true)
    field('The files in it are').click()
    ;[...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent === 'LoRAs')!.click()
    expect(add().disabled).toBe(false)
    add().click()
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]!.locations.at(-1)).toEqual({ id: 'my-loras', path: '/library/My LoRAs', mode: 'read', kind: 'model/lora', visibility: 'always-on' })
  } finally { dispose() }
  state = { ...state, changesNeedRestart: true }
  const again = document.createElement('div'); document.body.append(again)
  const disposeAgain = render(() => <ModelSettings variant="storage" connection={connection} />, again)
  try {
    await vi.waitFor(() => expect(again.textContent).toContain('The engine restarts to start using a new folder, because pack sandboxing is on.'))
  } finally { disposeAgain() }
})

it('shows known model preferences on another page while rechecking, but never for another principal', async () => {
  let finish!: (state: ModelSettingsState) => void
  let reject!: (cause: Error) => void
  const known = { ...initial, settings: { ...initial.settings, readFoldersWhileRunning: true } }
  const connection = {
    principalGeneration: createCoreSignal(0),
    fetchModelSettings: vi.fn().mockResolvedValueOnce(known).mockImplementation(() => new Promise<ModelSettingsState>((resolve, fail) => { finish = resolve; reject = fail })),
    onMountsChanged: () => () => {}, updateModelSettings: vi.fn(), setModelLocationEnabled: vi.fn(),
    fetchLibraryStorage: async () => ({ temporaryBytes: 37, adoptedBytes: 211, vaultBytes: 0, reclaimableBytes: 0, limitBytes: null, collectionEnabled: true, blocked: [], policyAvailable: true }),
    updateLibraryStorageLimit: vi.fn(), clearLibraryStorage: vi.fn(),
  }
  const [storage, setStorage] = createSignal(false)
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <Show when={storage()} fallback={<ModelSettings connection={connection} />}><LibraryStorageSettings connection={connection} /></Show>, root)
  const preference = () => root.querySelector<HTMLButtonElement>('#library-storage-reading')
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('/existing/checkpoints'))
    setStorage(true)
    expect(preference()?.getAttribute('aria-checked')).toBe('true')
    expect(preference()?.disabled).toBe(true)
    reject(new Error('Recheck unavailable'))
    await vi.waitFor(() => expect(root.textContent).toContain('Could not load'))
    expect(preference()?.getAttribute('aria-checked')).toBe('true')
    setStorage(false)
    expect(root.textContent).toContain('/existing/checkpoints')
    setStorage(true)
    expect(preference()?.getAttribute('aria-checked')).toBe('true')
    expect(preference()?.disabled).toBe(true)
    reject(new Error('Recheck still unavailable'))
    await vi.waitFor(() => expect(root.textContent).toContain('Could not load'))
    ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Try again')!.click()
    const oldAnswer = finish
    connection.principalGeneration.set(1)
    expect(preference()).toBeNull()
    oldAnswer(known)
    await Promise.resolve()
    expect(preference()).toBeNull()
    finish({ ...known, settings: { ...known.settings, readFoldersWhileRunning: false } })
    await vi.waitFor(() => expect(preference()?.getAttribute('aria-checked')).toBe('false'))
    expect(preference()?.disabled).toBe(false)
  } finally { dispose() }
})

it('discards an old server response after changing connections', async () => {
  let finish!: (state: ModelSettingsState) => void
  const first: ComponentProps<typeof ModelSettings>['connection'] = { principalGeneration: createCoreSignal(0), fetchModelSettings: () => new Promise((resolve) => { finish = resolve }), onMountsChanged: () => () => {}, updateModelSettings: vi.fn(), setModelLocationEnabled: vi.fn() }
  const second = { ...first, fetchModelSettings: async () => ({ ...initial, project: 'second', locations: [], settings: { ...initial.settings, locations: [] } }) }
  const [connection, setConnection] = createSignal(first)
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <ModelSettings connection={connection()} />, root)
  try {
    setConnection(second)
    await vi.waitFor(() => expect(root.textContent).toContain('Default download folder'))
    finish(initial)
    await Promise.resolve()
    expect(root.textContent).not.toContain('/existing/checkpoints')
    expect(root.textContent).toContain('Default download folder')
  } finally { dispose() }
})
