// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { createSignal, Show } from 'solid-js'
import { DinksterConnection, RequestFailure, type LibraryStorage, type ModelSettingsState, type PackSettings } from '@dinkster/client'
import { asConnectionId, createSignal as coreSignal, registerCatalog, setLocale, t } from '@dinkster/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../src/locale.js'
import { SettingsDialog } from '../src/SettingsDialog.js'
import { LibraryStorageSettings } from '../src/LibraryStorageSettings.js'
import { AppState, type Backend } from '../src/app-state.js'
import { CommandRegistry, KeybindingRegistry, SettingsRegistry, SETTINGS_STORAGE_KEY } from '../src/settings.js'
import { registerAutomaticFixSettings } from '../src/automatic-fixes.js'

const isolatedSettings = (): SettingsRegistry => new SettingsRegistry({ getItem: () => null, setItem: () => {} })

it.each(['runtime', 'principals'])('publishes independent engine settings while %s waits', async (late) => {
  let release!: () => void
  let held = new Promise<void>((resolve) => { release = resolve })
  let maximum = 3
  const fetchFn = vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if ((late === 'runtime' && url.endsWith('/api/settings')) || (late === 'principals' && url.endsWith('/api/principals'))) await held
    return new Response(JSON.stringify(url.endsWith('/api/settings')
      ? { categories: { granted: ['jobs'], available: ['jobs'] }, settings: { jobs: { value: { maxRunningJobs: maximum }, source: 'default', writable: true, mutability: 'live', persistence: { available: true, persisted: true } } } }
      : [{ principalId: 'self', kind: 'human', self: true, local: true, categories: { edit: true } }]))
  })
  const connection = new DinksterConnection({ id: asConnectionId('local'), baseUrl: '', clientId: 'human', fetchFn })
  const backend = { protocol: 'dinkster', label: 'Local', connection } as Backend
  const settings = isolatedSettings()
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} backends={[backend]} /> , root)
  try {
    root.querySelector<HTMLAnchorElement>('a[href="#engine"]')!.click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    expect(root.textContent?.includes('Maximum running jobs')).toBe(late === 'principals')
    expect(root.textContent?.includes('Agent permissions')).toBe(late === 'runtime')
    release()
    await vi.waitFor(() => expect(root.querySelector('[aria-label="Maximum running jobs"]')).not.toBeNull())
    await vi.waitFor(() => expect(root.querySelector('[data-testid="agent-permissions"]')?.textContent).toContain('Agent permissions'))
    expect(root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')?.value).toBe('3')
    expect(fetchFn.mock.calls.map(([url]) => String(url)).sort()).toEqual(['/api/principals', '/api/settings'])
    root.querySelector<HTMLAnchorElement>('a[href="#general"]')!.click()
    held = new Promise<void>((resolve) => { release = resolve })
    maximum = 7
    root.querySelector<HTMLAnchorElement>('a[href="#engine"]')!.click()
    const input = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')
    const permissions = root.querySelector('[data-testid="agent-permissions"]')
    expect(input?.value).toBe('3')
    expect(permissions?.textContent).toContain('Agent permissions')
    expect(root.textContent).not.toContain('Loading engine settings')
    release()
    await vi.waitFor(() => expect(input?.value).toBe('7'))
    expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBe(input)
    expect(root.querySelector('[data-testid="agent-permissions"]')).toBe(permissions)
  } finally { unmount(); connection.disconnect() }
})

const readingPreferences = () => {
  const state: ModelSettingsState = { settings: { version: 1, locations: [], downloadLocation: null },
    locations: [], revision: 'initial', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
  return { principalGeneration: coreSignal(0), fetchModelSettings: async () => state, api: { models: { saveSettings: async () => state } } }
}

const mountDialog = () => {
  const settings = isolatedSettings()
  const commands = new CommandRegistry()
  const keybindings = new KeybindingRegistry(settings)
  settings.register({ id: 'canvas.grid.visible', name: 'Show grid', category: 'canvas', type: 'boolean', defaultValue: true })
  settings.register({ id: 'canvas.quality', name: 'Canvas quality', category: 'canvas', description: 'Balance rendering speed and quality', type: 'combo', defaultValue: 'balanced', options: [{ value: 'balanced', label: 'Balanced' }, { value: 'quality', label: 'Quality' }] })
  const unregisterShell = settings.register({ id: 'shell.gridGuide', name: 'Grid guide', category: 'shell', description: 'Show layout guides', type: 'boolean', defaultValue: false })
  commands.register({ id: 'workflow.open', label: 'Open workflow library', run: () => {} })
  commands.register({ id: 'workflow.save', label: 'Save workflow', run: () => {} })
  keybindings.register({ command: 'workflow.open', combo: 'Ctrl+O' })
  keybindings.register({ command: 'workflow.save', combo: 'Ctrl+S' })
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)
  root.querySelector<HTMLAnchorElement>('a[href="#canvas"]')!.click()
  return { root, settings, keybindings, unregisterShell, unmount }
}

const mountRequestedDialog = (onConsumed: () => void) => {
  const settings = isolatedSettings()
  const commands = new CommandRegistry()
  const keybindings = new KeybindingRegistry(settings)
  settings.register({ id: 'canvas.grid.visible', name: 'Show grid', category: 'canvas', type: 'boolean', defaultValue: true })
  settings.register({ id: 'shell.gridGuide', name: 'Grid guide', category: 'shell', type: 'boolean', defaultValue: false })
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <SettingsDialog
    settings={settings}
    commands={commands}
    keybindings={keybindings}
    request={{ category: 'shell', id: 'shell.gridGuide' }}
    onRequestConsumed={onConsumed}
  />, root)
  return { root, unmount }
}

const searchFor = (root: HTMLElement, query: string): void => {
  const search = root.querySelector<HTMLInputElement>('.dinkster-search-input')!
  search.value = query
  search.dispatchEvent(new InputEvent('input', { bubbles: true }))
}

afterEach(() => {
  document.body.replaceChildren()
  setLocale('en')
})

describe('SettingsDialog search', () => {
  it('finds the Machines shortcut when searching for backend', () => {
    const app = new AppState()
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={app.settings} commands={app.commands} keybindings={app.keybindings} />, root)
    try {
      searchFor(root, 'backend')
      const row = root.querySelector('[data-command-id="backend.open"]')
      expect(row?.textContent).toContain('Open machines')
      expect(row?.closest('.dinkster-search-row')).not.toBeNull()
    } finally { unmount(); app.dispose() }
  })

  it('omits unavailable pages and leaves a page when its engine disappears', async () => {
    const settings = isolatedSettings()
    settings.register({ id: 'dinkster.locale', name: 'Language', type: 'string', defaultValue: 'en' })
    const connection = new DinksterConnection({ id: asConnectionId('settings-engine'), baseUrl: '', clientId: 'settings-test' })
    const [running, setRunning] = createSignal(false)
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()}
      keybindings={new KeybindingRegistry(settings)}
      storageConnection={running() ? connection : undefined} />, root)
    expect(root.querySelector('a[href="#storage"]')).toBeNull()
    expect(root.querySelector('a[href="#engine"]')).toBeNull()
    setRunning(true)
    await Promise.resolve()
    root.querySelector<HTMLAnchorElement>('a[href="#storage"]')!.click()
    expect(root.querySelector('a[href="#storage"]')?.getAttribute('aria-current')).toBe('page')
    setRunning(false)
    await Promise.resolve()
    expect(root.querySelector('a[href="#storage"]')).toBeNull()
    expect(root.querySelector('a[href="#general"]')?.getAttribute('aria-current')).toBe('page')
    expect(root.querySelector('[data-setting-id="dinkster.locale"]')).not.toBeNull()
    unmount()
  })

  it('persists personal fix choices independently and keeps the existing upgrade preference', async () => {
    const data = new Map([[SETTINGS_STORAGE_KEY, JSON.stringify({ v: 1, values: { 'execution.reviewUpgrades': true } })]])
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
    const settings = new SettingsRegistry(storage)
    registerAutomaticFixSettings(settings)
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()}
      keybindings={new KeybindingRegistry(settings)} request={{ category: 'automaticFixes', id: 'automaticFixes.numberOutsideLimits' }} />, root)
    const row = (id: string) => root.querySelector<HTMLElement>(`[data-setting-id="${id}"]`)!
    const choose = async (id: string, text: string, wire = false) => {
      root.querySelector<HTMLButtonElement>(`[id="setting-${id}${wire ? '-wire' : ''}"]`)!.click()
      await Promise.resolve()
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === text)!
      expect(option).toBeDefined()
      option.click()
    }
    const reset = (id: string) => [...row(id).querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Reset')
    expect(row('execution.reviewUpgrades').textContent).toContain('Ask me')
    expect(reset('execution.reviewUpgrades')).toBeDefined()
    expect(reset('automaticFixes.numberOutsideLimits')).toBeUndefined()
    await choose('automaticFixes.numberOutsideLimits', 'Ask me')
    await choose('automaticFixes.subgraphRowRemoved', 'Remove the wire', true)
    await choose('automaticFixes.subgraphRowRemoved', 'Ask me')
    expect(reset('automaticFixes.numberOutsideLimits')).toBeDefined()
    expect(reset('automaticFixes.listGrows')).toBeUndefined()
    const restored = new SettingsRegistry(storage, 'another-project')
    registerAutomaticFixSettings(restored)
    expect(restored.get('automaticFixes.numberOutsideLimits')).toBe('ask')
    expect(restored.get('automaticFixes.subgraphRowRemoved')).toBe('ask-remove-wire')
    expect(restored.get('automaticFixes.listGrows')).toBe('apply')
    expect(restored.get('execution.reviewUpgrades')).toBe(true)
    searchFor(root, 'List shrinks')
    expect([...root.querySelectorAll('.dinkster-search-group-heading')].map((heading) => heading.textContent)).toEqual(['Automatic fixes - Lists'])
    expect(root.querySelectorAll('.dinkster-search-row')).toHaveLength(2)
    expect(root.querySelectorAll('.dinkster-search-row-detail')).toHaveLength(0)
    searchFor(root, 'Number outside limits')
    expect(root.querySelector('.dinkster-search-group-heading')?.textContent).toBe('Automatic fixes - Values')
    expect(root.querySelector('.dinkster-search-row')?.textContent).not.toContain('Automatic fixes - Values')
    reset('automaticFixes.numberOutsideLimits')!.click()
    expect(reset('automaticFixes.numberOutsideLimits')).toBeUndefined()
    expect(settings.get('automaticFixes.subgraphRowRemoved')).toBe('ask-remove-wire')
    searchFor(root, 'Subgraph row removed')
    expect(root.querySelector('label[for="setting-automaticFixes.subgraphRowRemoved"] mark')?.textContent).toBe('Subgraph')
    expect(root.querySelector('label[for="setting-automaticFixes.subgraphRowRemoved-wire"]')?.textContent).toBe('Wire into a removed row')
    await choose('automaticFixes.subgraphRowRemoved', 'Keep the wire', true)
    expect(settings.get('automaticFixes.subgraphRowRemoved')).toBe('ask')
    reset('automaticFixes.subgraphRowRemoved')!.click()
    expect(settings.get('automaticFixes.subgraphRowRemoved')).toBe('apply')
    unmount()
  })

  it('hides fixed zoom in Automatic and restores its saved value in Fixed, including search', () => {
    const settings = isolatedSettings()
    settings.register({ id: 'canvas.detailMode', name: 'Hide node details', description: 'Automatic keeps details longer when fewer nodes are on screen.', type: 'combo', defaultValue: 'automatic', options: [{ value: 'automatic', label: 'Automatic' }, { value: 'fixed', label: 'Fixed zoom' }] })
    settings.register({ id: 'canvas.detailMinPercent', name: 'Fixed zoom (%)', type: 'number', defaultValue: 30, min: 10, max: 75 })
    settings.set('canvas.detailMinPercent', 42)
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} />, root)
    root.querySelector<HTMLAnchorElement>('a[href="#canvas"]')!.click()
    const field = () => root.querySelector<HTMLInputElement>('[role="spinbutton"]')!
    expect(field()).toBeNull()
    expect(root.textContent).toContain('Automatic keeps details longer')
    expect(root.querySelector('[data-setting-id="canvas.detailMinPercent"]')).toBeNull()
    root.querySelector<HTMLButtonElement>('[role="combobox"][id="setting-canvas.detailMode"]')!.click()
    ;[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((option) => option.textContent?.includes('Fixed zoom'))!.click()
    expect(field().disabled).toBe(false)
    expect(field().value).toBe('42')
    expect(root.textContent).not.toContain('Automatic keeps details longer')
    field().value = '37'
    field().dispatchEvent(new InputEvent('input', { bubbles: true }))
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(settings.get('canvas.detailMinPercent')).toBe(37)
    settings.set('canvas.detailMode', 'automatic')
    expect(field()).toBeNull()
    expect(root.textContent).toContain('Automatic keeps details longer')
    searchFor(root, 'Fixed zoom')
    expect(field()).toBeNull()
    expect(settings.get('canvas.detailMinPercent')).toBe(37)
    settings.set('canvas.detailMode', 'fixed')
    expect(field().disabled).toBe(false)
    expect(field().value).toBe('37')
    unmount()
  })

  it('groups shortcuts by area and searches their translated group names', () => {
    const settings = isolatedSettings()
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    for (const [id, label] of [['view.fit', 'Fit selection'], ['edit.undo', 'Undo'], ['workflow.save', 'Save workflow']]) {
      commands.register({ id: id!, label: label!, run: () => {} })
      keybindings.register({ command: id!, combo: 'Ctrl+S' })
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)
    root.querySelector<HTMLAnchorElement>('a[href="#shortcuts"]')!.click()
    expect([...root.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual(['Workflow', 'Edit', 'View'])
    expect(root.querySelector('[data-command-id="edit.undo"] [role="status"]')?.textContent).toBe('Also used by Fit selection, Save workflow.')
    setLocale('zh')
    searchFor(root, '\u89c6\u56fe')
    expect([...root.querySelectorAll('[data-command-id]')].map((row) => row.getAttribute('data-command-id'))).toEqual(['view.fit'])
    expect(root.querySelector('.dinkster-search-group-heading')?.textContent).toBe('\u5feb\u6377\u952e - \u89c6\u56fe')
    unmount()
  })

  it.each([
    ['en', 'Wheel'],
    ['zh', '\u6eda\u8f6e'],
  ])('renders complete %s shortcut names without consuming adjacent prose', (locale, wheel) => {
    setLocale(locale)
    const settings = isolatedSettings()
    settings.register({ id: 'canvas.scrollBehavior', name: t('settings.canvas.scrollBehavior.name'), category: 'canvas', description: t('settings.canvas.scrollBehavior.description'), type: 'boolean', defaultValue: false })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} />, root)
    root.querySelector<HTMLAnchorElement>('a[href="#canvas"]')!.click()
    const description = root.querySelector('#setting-canvas\\.scrollBehavior-description')!
    expect([...description.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual([`Ctrl+${wheel}`])
    expect(description.textContent).toBe(t('settings.canvas.scrollBehavior.description').replace(/`/g, '').replace('Ctrl+wheel', 'Ctrl+Wheel'))
    expect(root.querySelector('#setting-canvas\\.scrollBehavior')?.getAttribute('aria-describedby')).toContain(description.id)
    unmount()
  })

  it('discards pending accounting from a replaced backend', async () => {
    const settings = isolatedSettings()
    const status: LibraryStorage = { temporaryBytes: 37, vaultBytes: 313, adoptedBytes: 211,
      reclaimableBytes: null, blocked: ['owner_completeness_unknown'], collectionEnabled: false,
      policyAvailable: true, limitBytes: 8193 }
    let resolve!: (value: LibraryStorage) => void
    const pending = new Promise<LibraryStorage>((done) => { resolve = done })
    const preferences = readingPreferences()
    const [connection, setConnection] = createSignal({ ...preferences, api: { ...preferences.api, storageCleanup: { status: () => pending,
      policy: async () => {}, clear: async () => { throw new Error('Clear must remain blocked') } } } })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()}
      keybindings={new KeybindingRegistry(settings)} storageConnection={connection()}
      request={{ category: 'storage', id: 'library-storage-limit' }} />, root)
    expect(root.querySelector('[role="switch"]')).toBeNull()
    expect(root.querySelector('#library-storage-temporaryBytes')).toBeNull()
    setConnection({ ...preferences, api: { ...preferences.api, storageCleanup: { status: async () => status, policy: async () => {},
      clear: async () => { throw new Error('Clear must remain blocked') } } } })
    await vi.waitFor(() => expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('37 bytes'))
    resolve({ ...status, temporaryBytes: 999 })
    await Promise.resolve()
    expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('37 bytes')
    expect(root.querySelector('#library-storage-vaultBytes')).toBeNull()
    unmount()
  })

  it('distinguishes unknown storage from zero and saves a limit without enabling Clear', async () => {
    let limit: number | null = 8193
    let write = Promise.resolve()
    const preferences = readingPreferences()
    const connection = {
      ...preferences,
      api: { ...preferences.api, storageCleanup: {
      status: async () => ({ temporaryBytes: 8193, vaultBytes: 8193, adoptedBytes: 0,
        reclaimableBytes: null, blocked: ['owner_completeness_unknown'], collectionEnabled: false,
        policyAvailable: true, limitBytes: limit }),
      policy: async (next: number | null) => { await write; limit = next },
      clear: async () => { throw new Error('Clear must remain blocked') },
      } },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <LibraryStorageSettings connection={connection} />, root)
    await vi.waitFor(() => expect(root.querySelector('#library-storage-adoptedBytes')?.textContent).toBe('0 bytes'))
    expect(root.querySelector('#library-storage-reclaimableBytes')).toBeNull()
    const clear = () => [...root.querySelectorAll('button')].find((button) => button.textContent === 'Clear')
    expect(clear()).toBeUndefined()
    const overLimit = 'Files in use are kept, so the total can stay above the limit.'
    expect(root.textContent).not.toContain(overLimit)
    const input = root.querySelector<HTMLInputElement>('#library-storage-limit')!
    for (const [raw, above] of [['4097', true], ['8193', false]] as const) {
      await vi.waitFor(() => expect(input.disabled).toBe(false))
      input.value = `${raw} B`
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await vi.waitFor(() => expect(limit).toBe(Number(raw)))
      expect(root.textContent?.includes(overLimit)).toBe(above)
    }
    await vi.waitFor(() => expect(input.disabled).toBe(false))
    let release!: () => void
    write = new Promise((resolve) => { release = resolve })
    for (const raw of ['12289', '16385']) {
      input.value = `${raw} B`
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect(input.disabled).toBe(false)
    }
    release()
    await vi.waitFor(() => expect(limit).toBe(16385))
    root.querySelector<HTMLButtonElement>('#library-storage-limited')!.click()
    await vi.waitFor(() => expect(limit).toBeNull())
    await vi.waitFor(() => expect(root.querySelector('#library-storage-limit')).toBeNull())
    expect(clear()).toBeUndefined()
    expect(root.textContent).toContain('The engine cannot confirm which files are in use.')
    expect(root.querySelector('dialog')).toBeNull()
    expect(root.textContent).not.toContain('Apply limit')
    unmount()
  })

  it('publishes storage accounting before preferences and keeps both answers through refresh failure and retry', async () => {
    const preferences = readingPreferences()
    const enabled = { ...await preferences.fetchModelSettings(), settings: {
      version: 1 as const, locations: [], downloadLocation: null, readFoldersWhileRunning: true,
    } }
    const status: LibraryStorage = { temporaryBytes: 37, vaultBytes: 313, adoptedBytes: 211,
      reclaimableBytes: null, blocked: ['reference_state_unavailable'], collectionEnabled: false,
      policyAvailable: false, limitBytes: null }
    let finishSettings!: (value: ModelSettingsState) => void
    let settingsRead = new Promise<ModelSettingsState>((resolve) => { finishSettings = resolve })
    let storageRead = Promise.resolve(status)
    let finishWrite!: (value: ModelSettingsState) => void
    const write = new Promise<ModelSettingsState>((resolve) => { finishWrite = resolve })
    const connection = { ...preferences, fetchModelSettings: () => settingsRead, api: { models: { ...preferences.api.models, saveSettings: () => write }, storageCleanup: { status: () => storageRead, policy: async () => {}, clear: async () => { throw new Error('Clear must remain blocked') } } } }
    const root = document.createElement('div'); document.body.append(root)
    const [visible, setVisible] = createSignal(true)
    const unmount = render(() => <Show when={visible()}><LibraryStorageSettings connection={connection} /></Show>, root)
    const button = (name: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === name)!
    const reading = () => root.querySelector<HTMLButtonElement>('#library-storage-reading')
    try {
      await vi.waitFor(() => expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('37 bytes'))
      expect(reading()).toBeNull()
      finishSettings(enabled)
      await vi.waitFor(() => expect(reading()?.getAttribute('aria-checked')).toBe('true'))
      expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('37 bytes')
      let finishReopen!: (value: LibraryStorage) => void
      let failReopen!: (cause: Error) => void
      settingsRead = new Promise((resolve, reject) => { finishSettings = resolve; failReopen = reject })
      storageRead = new Promise((resolve) => { finishReopen = resolve })
      setVisible(false)
      setVisible(true)
      expect(reading()?.getAttribute('aria-checked')).toBe('true')
      expect(reading()?.disabled).toBe(true)
      expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('37 bytes')
      expect(root.textContent).not.toContain('Loading storage sizes')
      const restored = reading()
      finishReopen(status)
      failReopen(new RequestFailure('GET', '/api/models/settings', 503))
      await vi.waitFor(() => expect(root.textContent).toContain('Could not load'))
      expect(reading()).toBe(restored)
      expect(reading()?.disabled).toBe(true)
      settingsRead = new Promise((resolve) => { finishSettings = resolve })
      button('Retry').click()
      finishSettings(enabled)
      await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
      await vi.waitFor(() => expect(reading()?.disabled).toBe(false))
      expect(reading()).toBe(restored)
      const mounted = reading()
      storageRead = Promise.reject(new RequestFailure('GET', '/api/library/storage', 503, 'Accounting unavailable'))
      button('Refresh').click()
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('Could not load storage sizes. Retry'))
      expect(reading()).toBe(mounted)
      expect(reading()?.getAttribute('aria-checked')).toBe('true')
      expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('37 bytes')
      storageRead = Promise.resolve({ ...status, temporaryBytes: 83 })
      settingsRead = Promise.resolve(enabled)
      button('Retry').click()
      await vi.waitFor(() => expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('83 bytes'))
      expect(reading()).toBe(mounted)
      expect(root.querySelector('[role="alert"]')).toBeNull()
      let finishStorage!: (value: LibraryStorage) => void
      storageRead = new Promise((resolve) => { finishStorage = resolve })
      settingsRead = Promise.resolve({ ...enabled, settings: { ...enabled.settings, readFoldersWhileRunning: false } })
      preferences.principalGeneration.set(1)
      await vi.waitFor(() => expect(root.textContent).toContain('Loading storage sizes'))
      expect(reading()?.getAttribute('aria-checked')).toBe('false')
      expect(root.querySelector('#library-storage-temporaryBytes')).toBeNull()
      finishStorage({ ...status, temporaryBytes: 149 })
      await vi.waitFor(() => expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('149 bytes'))
      expect(reading()?.getAttribute('aria-checked')).toBe('false')
      storageRead = new Promise((resolve) => { finishStorage = resolve })
      reading()!.click()
      button('Refresh').click()
      finishWrite(enabled)
      await vi.waitFor(() => expect(reading()?.getAttribute('aria-checked')).toBe('true'))
      finishStorage({ ...status, temporaryBytes: 197 })
      await vi.waitFor(() => expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('197 bytes'))
      expect(reading()?.getAttribute('aria-checked')).toBe('true')
      storageRead = Promise.reject(new RequestFailure('GET', '/api/library/storage', 403))
      button('Refresh').click()
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('You do not have access to storage sizes'))
      expect(button('Retry')).toBeUndefined()
      expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('197 bytes')
    } finally { unmount() }
  })

  it('shows cleanup progress, inline failure, explicit retry and backend refusal', async () => {
    let enabled = true
    let finish!: () => void
    let fail = true
    let clearRequests = 0
    let pending = new Promise<void>((resolve) => { finish = resolve })
    const preferences = readingPreferences()
    const connection = {
      ...preferences,
      api: { ...preferences.api, storageCleanup: {
      status: async () => ({ temporaryBytes: 37, vaultBytes: 513, adoptedBytes: 299,
        reclaimableBytes: enabled ? 113 : null, blocked: enabled ? [] : ['owner_completeness_unknown'],
        collectionEnabled: enabled, policyAvailable: true, limitBytes: 21474836480 }),
      policy: async () => {},
      clear: async () => {
        clearRequests += 1
        await pending
        if (fail) throw new RequestFailure('POST', '/api/library/storage/clear', 503, 'Cleanup unavailable')
        return { collectionEnabled: enabled, blocked: enabled ? [] : ['owner_completeness_unknown'],
          reclaimedBytes: enabled ? 113 : 0, reclaimedFiles: enabled ? 2 : 0 }
      },
      } },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <LibraryStorageSettings connection={connection} />, root)
    await vi.waitFor(() => expect(root.querySelector('#library-storage-reclaimableBytes')?.textContent).toBe('113 bytes'))
    const clear = () => [...root.querySelectorAll('button')].find((button) => button.textContent === 'Clear')!
    await vi.waitFor(() => expect(clear()).toBeDefined())
    clear().click()
    expect(root.querySelector('dialog')?.textContent).toContain('Removes 113 bytes of files that no run or project is using. This cannot be undone.')
    ;[...root.querySelectorAll<HTMLButtonElement>('dialog button')].find((button) => button.textContent === 'Cancel')!.click()
    expect(clearRequests).toBe(0)
    expect(root.querySelector('dialog')).toBeNull()
    const confirm = () => [...root.querySelectorAll<HTMLButtonElement>('dialog button')].find((button) => button.textContent === 'Clear')!
    clear().click()
    confirm().click()
    expect(confirm()).toBeUndefined()
    expect(root.querySelector('dialog')?.textContent).toContain('Removes 113 bytes of files that no run or project is using. This cannot be undone.')
    expect(root.querySelector('dialog')?.textContent).toContain('Clearing run files...')
    expect(clearRequests).toBe(1)
    finish()
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('The engine reported an error.'))
    expect(root.querySelector('[role="alert"]')?.closest('.dinkster-settings-section')).not.toBeNull()
    expect(clear()).toBeDefined()
    fail = false
    pending = Promise.resolve()
    clear().click()
    confirm().click()
    await vi.waitFor(() => expect(root.querySelector('dialog')).toBeNull())
    expect(root.querySelector('[role="alert"]')).toBeNull()
    expect(root.querySelector('[role="status"]')).toBeNull()
    await vi.waitFor(() => expect(clear()).toBeDefined())
    enabled = false
    clear().click()
    confirm().click()
    await vi.waitFor(() => expect(root.textContent).toContain('The engine cannot confirm which files are in use.'))
    expect(clear()).toBeUndefined()
    expect(root.querySelector('dialog')).toBeNull()
    expect(root.textContent).not.toContain('owner_completeness_unknown')
    unmount()
  })

  it('does not present an unavailable policy as unlimited or accept a failed write', async () => {
    let available = false
    const preferences = readingPreferences()
    const connection = {
      ...preferences,
      api: { ...preferences.api, storageCleanup: {
      status: async () => ({ temporaryBytes: null, vaultBytes: null, adoptedBytes: null,
        reclaimableBytes: null, blocked: ['reference_state_unavailable'], collectionEnabled: false,
        policyAvailable: available, limitBytes: available ? 8193 : null }),
      policy: async () => { throw new RequestFailure('PUT', '/api/library/storage/policy', 403, 'Operator permission denied') },
      clear: async () => { throw new Error('Clear must remain blocked') },
      } },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <LibraryStorageSettings connection={connection} />, root)
    await vi.waitFor(() => expect(root.textContent).toContain('The limit could not be read.'))
    expect(root.querySelector('button#library-storage-limited')).toBeNull()
    expect(root.querySelector('output#library-storage-limited')).toBeNull()
    available = true
    ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Refresh')!.click()
    await vi.waitFor(() => expect(root.querySelector('button#library-storage-limited')).not.toBeNull())
    const limited = root.querySelector<HTMLButtonElement>('#library-storage-limited')!
    limited.click()
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('You do not have access.'))
    expect(limited.getAttribute('aria-checked')).toBe('true')
    expect(root.querySelector('#library-storage-temporaryBytes')?.textContent).toBe('Not known')
    const input = root.querySelector<HTMLInputElement>('#library-storage-limit')!
    input.value = '4097 B'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector(`[id="${input.getAttribute('aria-describedby')}"]`)?.textContent).toBe('You do not have access.'))
    expect(input.value).toBe('4097 B')
    unmount()
  })

  it('saves the folder reading switch through the public client without losing folders or accepting stale account responses', async () => {
    const folder = { id: 'studio', path: '/studio/models', mode: 'readwrite' as const, visibility: 'default-on' as const }
    let state: ModelSettingsState = { settings: { version: 1, locations: [folder], downloadLocation: 'studio' },
      locations: [{ ...folder, mounts: [], enabled: true, active: true }], revision: 'first', project: 'default',
      changesAllowed: true, restartRequired: false, pendingRemovals: [] }
    let refuse = false
    let delayed: Promise<Response> | undefined
    let principal = 'local'
    const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    const connection = new DinksterConnection({ id: asConnectionId('storage'), baseUrl: '', clientId: 'settings', fetchFn: async (url, init) => {
      if (url === '/api/account') return response({ available: true, canStartSignIn: true, signInUnavailableReason: null,
        signedIn: false, profile: null, signIn: { state: 'idle' }, principalRevision: principal })
      if (url.includes('/api/library/storage')) return response({ temporaryBytes: 37, vaultBytes: 313, adoptedBytes: 211,
        reclaimableBytes: null, blocked: ['owner_completeness_unknown'], collectionEnabled: false, policyAvailable: true, limitBytes: 8193 })
      if (url.includes('/api/models/settings')) {
        if (init?.method !== 'PUT') return response(state)
        if (refuse) {
          state = { ...state, settings: { ...state.settings, readFoldersWhileRunning: false }, revision: 'refreshed' }
          return response({ error: 'conflict' }, 409)
        }
        const body = JSON.parse(String(init.body)) as { settings: ModelSettingsState['settings']; revision: string }
        if (body.revision !== state.revision) return response({ error: 'conflict' }, 409)
        state = { ...state, settings: body.settings, revision: `${state.revision}-saved` }
        return delayed ?? response(state)
      }
      throw new Error(`Unexpected route: ${url}`)
    } })
    await connection.api.identity.account()
    const settings = isolatedSettings()
    const root = document.createElement('div'); document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()}
      keybindings={new KeybindingRegistry(settings)} storageConnection={connection} request={{ category: 'storage', id: 'library-storage-reading' }} />, root)
    const readingSwitch = () => root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Read folders while a workflow runs"]')
    await vi.waitFor(() => expect(readingSwitch()?.disabled).toBe(false))
    let toggle = readingSwitch()!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    toggle.click()
    expect(toggle.disabled).toBe(false)
    await vi.waitFor(() => expect(state.settings.readFoldersWhileRunning).toBe(true))
    expect(state.settings).toEqual({ version: 1, locations: [folder], downloadLocation: 'studio', readFoldersWhileRunning: true })
    expect(root.querySelector('#library-storage-vaultBytes')).toBeNull()
    expect(root.textContent).not.toContain('Folder reading setting saved.')
    refuse = true
    toggle.click()
    await vi.waitFor(() => expect(root.querySelector('#library-storage-reading-error')?.textContent).toBe('Could not save. Try again.'))
    await vi.waitFor(() => expect(toggle.disabled).toBe(false))
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    refuse = false
    toggle.click()
    await vi.waitFor(() => expect(toggle.disabled).toBe(false))
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    let finish!: (value: Response) => void
    delayed = new Promise((resolve) => { finish = resolve })
    toggle.click()
    await vi.waitFor(() => expect(state.settings.readFoldersWhileRunning).toBe(false))
    const old = state
    state = { ...state, settings: { ...state.settings, readFoldersWhileRunning: true }, revision: 'other', changesAllowed: false }
    principal = 'other'
    await connection.api.identity.account()
    await vi.waitFor(() => expect(root.querySelector('output#library-storage-reading')?.textContent).toBe('On'))
    expect(readingSwitch()).toBeNull()
    finish(response(old))
    await Promise.resolve(); await Promise.resolve()
    expect(root.querySelector('output#library-storage-reading')?.textContent).toBe('On')
    expect(readingSwitch()).toBeNull()
    expect(root.textContent).not.toContain('Folder reading setting saved.')
    unmount()
    connection.disconnect()
  })

  it('updates mounted settings fields, search, and command labels when the locale changes', () => {
    registerCatalog('de-DE', {
      'command.workflow.open': '[Arbeitsablaufbibliothek offnen]',
      'settings.canvas.scrollBehavior.description': '[Mausradverhalten auswahlen]',
      'settings.canvas.scrollBehavior.name': '[Leinwandlauf Wellenflug]',
      'settings.canvas.scrollBehavior.option.pan': '[Verschieben]',
      'settings.canvas.scrollBehavior.option.zoom': '[Vergrossern]',
    })
    const settings = isolatedSettings()
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    settings.register({
      id: 'canvas.scrollBehavior',
      get name() { return t('settings.canvas.scrollBehavior.name') },
      category: 'canvas',
      get description() { return t('settings.canvas.scrollBehavior.description') },
      type: 'combo',
      defaultValue: 'pan',
      get options() {
        return [
          { value: 'pan', label: t('settings.canvas.scrollBehavior.option.pan') },
          { value: 'zoom', label: t('settings.canvas.scrollBehavior.option.zoom') },
        ]
      },
    })
    commands.register({ id: 'workflow.open', get label() { return t('command.workflow.open') }, run: () => {} })
    settings.set('canvas.scrollBehavior', 'zoom')
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)

    root.querySelector<HTMLAnchorElement>('a[href="#canvas"]')!.click()
    expect(root.textContent).toContain('Canvas scroll behavior')
    expect(root.textContent).toContain('Zoom')
    setLocale('de-DE')

    const row = root.querySelector<HTMLElement>('[data-setting-id="canvas.scrollBehavior"]')!
    expect(row.textContent).toContain('[Leinwandlauf Wellenflug]')
    expect(row.textContent).toContain('[Mausradverhalten auswahlen]')
    expect(row.textContent).toContain('[Vergrossern]')
    expect(row.querySelector('button')?.textContent).toBe('Reset')
    row.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
    expect([...document.querySelectorAll('[role="listbox"] [role="option"]')].map((option) => option.textContent)).toEqual(['[Verschieben]', '[Vergrossern]'])
    row.querySelector<HTMLButtonElement>('[role="combobox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    searchFor(root, 'Wellenflug')
    expect(root.querySelector('[data-setting-id="canvas.scrollBehavior"]')).not.toBeNull()
    searchFor(root, 'Arbeitsablaufbibliothek')
    const command = root.querySelector<HTMLElement>('[data-command-id="workflow.open"]')!
    expect(command.closest('.dinkster-search-row')?.textContent).toContain('[Arbeitsablaufbibliothek offnen]')
    expect(command.querySelector('button')?.getAttribute('aria-label')).toContain('Shortcut for [Arbeitsablaufbibliothek offnen]')
    unmount()
  })

  it('opens General and exposes derived canvas settings under Canvas', () => {
    const settings = isolatedSettings()
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    settings.register({ id: 'canvas.grid.visible', name: 'Show grid', type: 'boolean', defaultValue: true })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)

    expect(root.querySelector('a[aria-current="page"]')?.textContent).toBe('General')
    root.querySelector<HTMLAnchorElement>('a[href="#canvas"]')!.click()
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Show grid')
    unmount()
  })

  it('clears search when choosing a group and keeps browsing there', () => {
    const { root, unmount } = mountDialog()
    expect(root.querySelectorAll('[data-setting-id]')).toHaveLength(2)
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Show grid')
    const shellNav = root.querySelector<HTMLAnchorElement>('a[href="#general"]')!
    shellNav.click()
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Grid guide')
    searchFor(root, 'open')
    searchFor(root, '')
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Grid guide')
    unmount()
  })

  it('finds settings and shortcuts across groups without marking a group', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'open')
    expect(root.querySelector('.dinkster-search-row')?.textContent).toContain('Open workflow library')

    searchFor(root, 'grid')
    expect(root.querySelectorAll('[data-setting-id]')).toHaveLength(2)
    expect(root.querySelector('.dinkster-search-list')?.textContent).toContain('General - Workspace')
    expect(root.querySelector('.dinkster-search-list')?.textContent).toContain('Canvas - View')
    expect(root.querySelector('a[aria-current]')).toBeNull()

    searchFor(root, 'show')
    const descriptionMatch = root.querySelector('[data-setting-id="shell.gridGuide"]')!.closest('.dinkster-search-row')!
    expect(descriptionMatch.querySelector('.dinkster-setting-copy p')?.textContent).toContain('Show layout guides')
    expect(descriptionMatch.querySelector('.dinkster-setting-copy p mark')?.textContent).toBe('Show')
    expect([...root.querySelectorAll('.dinkster-search-row')].every((row) => row.querySelector('mark') !== null)).toBe(true)

    searchFor(root, 'canvas.quality')
    expect(root.querySelectorAll('.dinkster-search-row')).toHaveLength(1)
    expect(root.querySelector('[data-setting-id="canvas.quality"]')).not.toBeNull()
    searchFor(root, 'workspace')
    expect(root.querySelectorAll('.dinkster-search-row')).toHaveLength(1)
    expect(root.querySelector('.dinkster-search-row')?.textContent).toContain('Grid guide')
    expect(root.querySelector('.dinkster-search-group-heading')?.textContent).toBe('General - Workspace')
    setLocale('zh')
    searchFor(root, '\u5de5\u4f5c\u533a')
    expect(root.querySelectorAll('.dinkster-search-row')).toHaveLength(1)
    expect(root.querySelector('.dinkster-search-row')?.textContent).toContain('Grid guide')
    expect(root.querySelector('.dinkster-search-group-heading')?.textContent).toContain('\u5de5\u4f5c\u533a')
    searchFor(root, 'keybinding')
    expect(root.querySelectorAll('.dinkster-search-row')).toHaveLength(0)
    unmount()
  })

  it('presents an authoritative empty result and lets Escape clear search without leaving the editor', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'no such setting')
    const search = root.querySelector<HTMLInputElement>('.dinkster-search-input')!
    expect(root.textContent).toContain('No matching settings')
    expect(root.querySelectorAll('.dinkster-search-row')).toHaveLength(0)
    expect(root.querySelectorAll('a[aria-current]')).toHaveLength(0)

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    search.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(search.value).toBe('')
    expect(document.activeElement).toBe(search)
    expect(root.textContent).not.toContain('No matching settings')
    unmount()
  })

  it('preserves focused controls when a searched setting changes', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'grid')
    const checkbox = root.querySelector<HTMLButtonElement>('[data-setting-id="canvas.grid.visible"] [role="switch"]')!
    checkbox.focus()
    checkbox.click()
    expect(document.activeElement).toBe(checkbox)
    unmount()
  })

  it('writes combo settings immediately and preserves trigger focus through the rerender', () => {
    const { root, settings, unmount } = mountDialog()
    const trigger = root.querySelector<HTMLButtonElement>('[data-setting-id="canvas.quality"] [role="combobox"]')!
    expect(trigger.getAttribute('aria-labelledby')).toBe('setting-canvas.quality-label')
    expect(trigger.getAttribute('aria-describedby')).toBe('setting-canvas.quality-description')
    trigger.focus()
    trigger.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((option) => option.textContent === 'Quality')!.click()
    expect(settings.get('canvas.quality')).toBe('quality')
    expect(document.activeElement).toBe(trigger)
    expect(root.querySelector('[data-setting-id="canvas.quality"] [role="combobox"]')).toBe(trigger)
    unmount()
  })

  it('writes a labelled product number setting immediately on commit', () => {
    const settings = isolatedSettings()
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    settings.register({ id: 'proof.count', name: 'Proof count', category: 'proof', description: 'Number of proofs to retain', type: 'number', defaultValue: 2, min: 1, max: 9, step: 2 })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)

    root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
    const control = root.querySelector<HTMLInputElement>('[role="spinbutton"]')!
    expect(control.getAttribute('aria-labelledby')).toBe('setting-proof.count-label')
    expect(control.getAttribute('aria-describedby')).toBe('setting-proof.count-description')
    expect(control.getAttribute('aria-valuemin')).toBe('1')
    control.value = '6'
    control.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(settings.get('proof.count')).toBe(2)
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(settings.get('proof.count')).toBe(6)
    unmount()
  })

  it('keeps an in-progress number draft over a remote base change', () => {
    const data = new Map<string, string>()
    const store = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) }
    const settings = new SettingsRegistry(store)
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    settings.register({ id: 'proof.count', name: 'Proof count', category: 'proof', type: 'number', defaultValue: 2 })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)
    root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
    const control = root.querySelector<HTMLInputElement>('[role="spinbutton"]')!

    control.value = '7'
    control.dispatchEvent(new InputEvent('input', { bubbles: true }))
    store.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ v: 1, values: { 'proof.count': 4 } }))
    settings.refreshFromStorage(SETTINGS_STORAGE_KEY)

    expect(settings.get('proof.count')).toBe(4)
    expect(control.value).toBe('7')
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(control.value).toBe('4')
    unmount()
  })

  it('keeps an in-progress string draft over a remote base change', () => {
    const data = new Map<string, string>()
    const store = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) }
    const settings = new SettingsRegistry(store)
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    settings.register({ id: 'proof.label', name: 'Proof label', category: 'proof', type: 'string', defaultValue: 'initial' })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)
    root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
    const control = root.querySelector<HTMLInputElement>('[data-setting-id="proof.label"] input')!

    control.value = 'local draft'
    control.dispatchEvent(new InputEvent('input', { bubbles: true }))
    store.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ v: 1, values: { 'proof.label': 'remote base' } }))
    settings.refreshFromStorage(SETTINGS_STORAGE_KEY)

    expect(settings.get('proof.label')).toBe('remote base')
    expect(control.value).toBe('local draft')
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(control.value).toBe('remote base')

    control.dispatchEvent(new InputEvent('input', { bubbles: true }))
    control.dispatchEvent(new FocusEvent('blur'))
    store.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ v: 1, values: { 'proof.label': 'new remote base' } }))
    settings.refreshFromStorage(SETTINGS_STORAGE_KEY)
    expect(control.value).toBe('new remote base')
    unmount()
  })

  it('does not write nonnumeric text from a number setting', () => {
    const settings = isolatedSettings()
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    settings.register({ id: 'proof.count', name: 'Proof count', category: 'proof', type: 'number', defaultValue: 2 })
    const write = vi.spyOn(settings, 'set')
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)
    root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
    const control = root.querySelector<HTMLInputElement>('[role="spinbutton"]')!

    control.value = 'invalid'
    control.dispatchEvent(new InputEvent('input', { bubbles: true }))
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    control.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
    expect(write).not.toHaveBeenCalled()
    expect(settings.get('proof.count')).toBe(2)
    expect(control.getAttribute('aria-invalid')).toBe('true')
    expect(control.getAttribute('aria-describedby')).toBe('setting-proof.count-error')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Enter a number.')
    setLocale('zh')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('\u8bf7\u8f93\u5165\u6709\u9650\u6570\u5b57\u3002')

    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(control.value).toBe('2')
    expect(control.getAttribute('aria-invalid')).toBeNull()
    expect(control.getAttribute('aria-describedby')).toBeNull()
    expect(root.querySelector('[role="alert"]')).toBeNull()
    expect(write).not.toHaveBeenCalled()

    control.value = '3'
    control.dispatchEvent(new InputEvent('input', { bubbles: true }))
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(settings.get('proof.count')).toBe(3)
    expect(control.getAttribute('aria-invalid')).toBeNull()
    expect(root.querySelector('[role="alert"]')).toBeNull()
    unmount()
  })

  it('shows reset only for an override and commits the default through the settings registry', () => {
    const { root, settings, unmount } = mountDialog()
    const row = root.querySelector<HTMLElement>('[data-setting-id="canvas.grid.visible"]')!
    expect(row.querySelector('[data-setting-reset] .dinkster-button')).toBeNull()

    const checkbox = row.querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(checkbox.getAttribute('aria-label')).toBe('Show grid')
    checkbox.click()
    const reset = row.querySelector<HTMLButtonElement>('[data-setting-reset] .dinkster-button')!
    expect(reset.textContent).toBe('Reset')
    reset.click()

    expect(settings.get('canvas.grid.visible')).toBe(true)
    expect(row.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')
    expect(row.querySelector('[data-setting-reset] .dinkster-button')).toBeNull()
    unmount()
  })

  it('captures a complete chord, reports its conflict, and resets to the command default', () => {
    const { root, keybindings, unmount } = mountDialog()
    const keybindingsNav = root.querySelector<HTMLAnchorElement>('a[href="#shortcuts"]')!
    keybindingsNav.click()
    const saveRow = root.querySelector<HTMLElement>('[data-command-id="workflow.save"]')!
    const capture = saveRow.querySelector<HTMLButtonElement>('[id="keybinding-workflow.save"]')!
    capture.click()

    capture.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }))
    expect([...capture.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['Ctrl'])
    expect(keybindings.combo('workflow.save')).toBe('ctrl+s')
    capture.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, bubbles: true }))

    expect(keybindings.combo('workflow.save')).toBe('ctrl+o')
    expect([...capture.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['Ctrl+O'])
    expect(capture.getAttribute('aria-invalid')).toBeNull()
    expect(capture.getAttribute('aria-describedby')).toBe('keybinding-workflow.save-warning')
    expect(saveRow.querySelector('[role="status"]')?.textContent).toContain('Open workflow library')
    const reset = [...saveRow.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Reset')!
    reset.click()
    expect(keybindings.combo('workflow.save')).toBe('ctrl+s')
    expect(saveRow.querySelector('[role="status"]')).toBeNull()
    unmount()
  })

  it('focuses a requested setting within its category and consumes the one-shot request', async () => {
    let consumed = 0
    const { root, unmount } = mountRequestedDialog(() => { consumed++ })
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Grid guide')
    expect(document.activeElement).toBe(root.querySelector('[data-setting-id="shell.gridGuide"] [role="switch"]'))
    expect(consumed).toBe(1)
    unmount()
  })

  it('resets project layout without resetting bar visibility or another project', () => {
    const data = new Map<string, string>()
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) }
    const settings = new SettingsRegistry(storage, 'project.one')
    const other = new SettingsRegistry(storage, 'project.two')
    for (const registry of [settings, other]) {
      registry.register({ id: 'shell.layout.left.width', name: 'Left panel size', type: 'number', defaultValue: 380, projectScoped: true })
      registry.register({ id: 'shell.layout.activityBar.visible', name: 'Activity bar visible', type: 'boolean', defaultValue: true, projectScoped: true })
      registry.register({ id: 'shell.dock.layout', name: 'Dock layout', type: 'string', defaultValue: '', projectScoped: true })
    }
    settings.set('shell.layout.left.width', 512)
    settings.set('shell.layout.activityBar.visible', false)
    settings.set('shell.dock.layout', 'stored layout')
    other.set('shell.layout.left.width', 417)
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} />, root)
    expect(root.querySelector('[data-setting-id="shell.dock.layout"]')).toBeNull()
    const search = root.querySelector<HTMLInputElement>('[role="combobox"]')!
    search.value = 'shell.dock.layout'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(root.querySelector('[data-setting-id="shell.dock.layout"]')).toBeNull()
    expect(root.querySelector('.dinkster-search-empty-title')?.textContent).toBe('No matching settings')
    search.value = ''
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Reset layout')!.click()
    expect(settings.get('shell.layout.left.width')).toBe(380)
    expect(settings.get('shell.dock.layout')).toBe('')
    expect(settings.get('shell.layout.activityBar.visible')).toBe(false)
    expect(other.get('shell.layout.left.width')).toBe(417)
    expect(JSON.parse(data.get('project.one')!).values).toEqual({ 'shell.layout.activityBar.visible': false })
    unmount()
  })

  it('explains when the current engine has no declared pack settings', async () => {
    const settings = isolatedSettings()
    const root = document.createElement('div')
    document.body.append(root)
    const client = { principalGeneration: coreSignal(0), api: { packs: {
      settings: async (): Promise<PackSettings> => { throw new Error('No pack settings were advertised') },
      updateSettings: async (): Promise<PackSettings> => { throw new Error('No pack settings were advertised') },
    } } }
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()}
      keybindings={new KeybindingRegistry(settings)} packSettings={{ client, packs: () => [] }} />, root)
    try {
      root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
      await vi.waitFor(() => expect(root.textContent).toContain('No loaded packs provide settings.'))
      expect(root.textContent).toContain('Pack settings do not install or update packs.')
    } finally { unmount() }
  })

  it('discovers pack categories and saves complete declared settings objects', async () => {
    const packSettings: PackSettings = {
      packId: 'render.pack', displayName: 'Render Pack',
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          enabled: { type: 'boolean', title: 'Enable enhancement', description: 'Use the pack enhancement.', default: true },
          quality: { type: 'integer', title: 'Quality level', default: 2, minimum: 1, maximum: 5 },
        },
        required: ['enabled', 'quality'],
      },
      values: { enabled: true, quality: 2 },
    }
    const fetchPackSettings = vi.fn(async () => packSettings)
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let stored = packSettings
    const updatePackSettings = vi.fn(async (_packId: string, values: Readonly<Record<string, string | number | boolean>>) => {
      await held
      stored = { ...packSettings, values }
      return stored
    })
    const settings = isolatedSettings()
    const root = document.createElement('div')
    document.body.append(root)
    const client = { principalGeneration: coreSignal(0), api: { packs: { settings: fetchPackSettings, updateSettings: updatePackSettings } } }
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} packSettings={{ client, packs: () => [{ id: 'render.pack', displayName: 'Render Pack' }] }} />, root)

    root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-pack-id="render.pack"]')).not.toBeNull())
    let finishReread!: (answer: PackSettings) => void
    fetchPackSettings.mockImplementationOnce(() => new Promise((resolve) => { finishReread = resolve }))
    root.querySelector<HTMLAnchorElement>('a[href="#general"]')!.click()
    root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
    expect(root.querySelector('[data-pack-setting-id="quality"]')).not.toBeNull()
    expect(root.textContent).not.toContain('Loading pack settings')
    const keptInput = root.querySelector('[data-pack-setting-id="quality"] input')
    finishReread(packSettings)
    await vi.waitFor(() => expect(root.querySelector('[data-pack-setting-id="quality"] input')).toBe(keptInput))
    const enabled = root.querySelector<HTMLButtonElement>('[data-pack-setting-id="enabled"] [role="switch"]')!
    expect(enabled.getAttribute('aria-describedby')).toBe('pack-setting-render.pack-enabled-description')
    enabled.click()
    await vi.waitFor(() => expect(updatePackSettings).toHaveBeenCalledWith('render.pack', { enabled: false, quality: 2 }))
    expect(enabled.disabled).toBe(false)
    const quality = root.querySelector<HTMLInputElement>('[data-pack-setting-id="quality"] [role="spinbutton"]')!
    expect(quality.disabled).toBe(false)
    quality.value = '4'
    quality.dispatchEvent(new InputEvent('input', { bubbles: true }))
    quality.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    enabled.click()
    expect(quality.value).toBe('4')
    expect(enabled.getAttribute('aria-checked')).toBe('true')
    release()
    await vi.waitFor(() => expect(stored.values).toEqual({ enabled: true, quality: 4 }))
    expect(quality.value).toBe('4')
    expect(enabled.getAttribute('aria-checked')).toBe('true')
    expect(fetchPackSettings).toHaveBeenCalledWith('render.pack')
    unmount()
  })

  it('retries pack reads without guessing controls and ignores old-client reads and queued saves', async () => {
    const settings = isolatedSettings()
    const root = document.createElement('div')
    document.body.append(root)
    const [packs, setPacks] = createSignal([{ id: 'broken', displayName: 'Broken Pack' }])
    const answer: PackSettings = {
      packId: 'broken', displayName: 'Broken Pack',
      schema: { type: 'object', additionalProperties: false, properties: {
        enabled: { type: 'boolean', title: 'Enable pack', default: true },
      }, required: ['enabled'] },
      values: { enabled: true },
    }
    let resolveRead!: (value: PackSettings) => void
    let rejectRead!: (cause: unknown) => void
    let resolveSave!: (value: PackSettings) => void
    const client = {
      principalGeneration: coreSignal(0),
      api: { packs: {
        settings: vi.fn(() => new Promise<PackSettings>((resolve, reject) => { resolveRead = resolve; rejectRead = reject })),
        updateSettings: vi.fn(() => new Promise<PackSettings>((resolve) => { resolveSave = resolve })),
      } },
    }
    const [currentClient, replaceClient] = createSignal(client)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} packSettings={{
      get client() { return currentClient() }, packs,
    }} />, root)
    try {
      root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
      expect(root.textContent).not.toContain('Loading pack settings')
      expect(root.querySelector('[data-pack-setting-id]')).toBeNull()
      rejectRead(new RequestFailure('GET', '/api/packs/test/settings', 503, 'pack is unavailable'))
      const retry = () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')!
      await vi.waitFor(() => expect(root.textContent).toContain('Could not load pack settings'))
      expect(root.querySelector('[data-pack-setting-id]')).toBeNull()
      retry().click()
      await vi.waitFor(() => expect(client.api.packs.settings).toHaveBeenCalledTimes(2))
      resolveRead(answer)
      const toggle = () => root.querySelector<HTMLButtonElement>('[data-pack-setting-id="enabled"] [role="switch"]')!
      await vi.waitFor(() => expect(toggle()?.getAttribute('aria-checked')).toBe('true'))
      toggle().click()
      await vi.waitFor(() => expect(client.api.packs.updateSettings).toHaveBeenCalledTimes(1))
      toggle().click()
      const next = { principalGeneration: coreSignal(0), api: { packs: { settings: vi.fn(async () => answer), updateSettings: vi.fn(async () => answer) } } }
      replaceClient(next as typeof client)
      await vi.waitFor(() => expect(toggle()?.getAttribute('aria-checked')).toBe('true'))
      resolveSave({ ...answer, values: { enabled: false } })
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
      expect(toggle().getAttribute('aria-checked')).toBe('true')
      expect(client.api.packs.updateSettings).toHaveBeenCalledTimes(1)
      replaceClient(client)
      await vi.waitFor(() => expect(client.api.packs.settings).toHaveBeenCalledTimes(3))
      const oldRead = resolveRead
      replaceClient(next as typeof client)
      await vi.waitFor(() => expect(toggle()?.getAttribute('aria-checked')).toBe('true'))
      oldRead({ ...answer, values: { enabled: false } })
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
      expect(toggle().getAttribute('aria-checked')).toBe('true')
      replaceClient(client)
      await vi.waitFor(() => expect(client.api.packs.settings).toHaveBeenCalledTimes(4))
      const previousPrincipalRead = resolveRead
      client.principalGeneration.set(1)
      await vi.waitFor(() => expect(client.api.packs.settings).toHaveBeenCalledTimes(5))
      expect(root.querySelector('[data-pack-setting-id]')).toBeNull()
      resolveRead(answer)
      await vi.waitFor(() => expect(toggle()?.getAttribute('aria-checked')).toBe('true'))
      previousPrincipalRead({ ...answer, values: { enabled: false } })
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
      expect(toggle().getAttribute('aria-checked')).toBe('true')
      let releaseMiddle!: (value: PackSettings) => void
      const together = {
        principalGeneration: coreSignal(0),
        api: { packs: { settings: vi.fn((id: string) => id === 'middle'
          ? new Promise<PackSettings>((resolve) => { releaseMiddle = resolve })
          : Promise.resolve({ ...answer, packId: id })),
        updateSettings: vi.fn(async () => answer), } },
      }
      setPacks(['first', 'middle', 'last'].map((id) => ({ id, displayName: `${id} pack` })))
      replaceClient(together as typeof client)
      await vi.waitFor(() => expect(together.api.packs.settings).toHaveBeenCalledTimes(3))
      await Promise.resolve(); await Promise.resolve()
      expect(root.querySelector('[data-pack-id]')).toBeNull()
      expect(root.textContent).not.toContain('first pack')
      releaseMiddle({ ...answer, packId: 'middle', schema: { ...answer.schema, properties: {}, required: [] }, values: {} })
      await vi.waitFor(() => expect(root.querySelectorAll('[data-pack-id]')).toHaveLength(3))
      expect(root.querySelector('[data-pack-id="middle"]')?.textContent).toContain('No settings')
      expect(root.querySelectorAll('[role="switch"]')).toHaveLength(2)
      let finishLast!: (value: PackSettings) => void
      together.api.packs.settings.mockImplementation((id: string) => id === 'last'
        ? new Promise<PackSettings>((resolve) => { finishLast = resolve })
        : Promise.resolve(id === 'middle'
          ? { ...answer, packId: id, schema: { ...answer.schema, properties: {}, required: [] }, values: {} }
          : { ...answer, packId: id }))
      root.querySelector<HTMLAnchorElement>('a[href="#general"]')!.click()
      root.querySelector<HTMLAnchorElement>('a[href="#packs"]')!.click()
      const firstControl = root.querySelector('[data-pack-id="first"] [role="switch"]')
      expect(firstControl).not.toBeNull()
      finishLast({ ...answer, packId: 'last', values: { enabled: false } })
      await vi.waitFor(() => expect(root.querySelector('[data-pack-id="last"] [role="switch"]')?.getAttribute('aria-checked')).toBe('false'))
      expect(root.querySelector('[data-pack-id="first"] [role="switch"]')).toBe(firstControl)
      together.api.packs.settings.mockImplementation(async () => { throw new RequestFailure('GET', '/api/packs/test/settings', 403) })
      together.principalGeneration.set(1)
      await vi.waitFor(() => expect(root.textContent).toContain('You do not have access to pack settings'))
      expect(root.textContent?.match(/You do not have access to pack settings/g)).toHaveLength(1)
      expect(root.querySelectorAll('[data-pack-id]')).toHaveLength(0)
      expect(retry()).toBeUndefined()
    } finally { unmount() }
  })
})
