// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { DinksterConnection, RequestFailure, type LibraryStorage, type ModelSettingsState, type PackSettings } from '@dinkster/client'
import { asConnectionId, createSignal as coreSignal, registerCatalog, setLocale, t } from '@dinkster/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../src/locale.js'
import { SettingsDialog } from '../src/SettingsDialog.js'
import { LibraryStorageSettings } from '../src/LibraryStorageSettings.js'
import { CommandRegistry, KeybindingRegistry, SettingsRegistry, SETTINGS_STORAGE_KEY } from '../src/settings.js'
import { registerAutomaticFixSettings } from '../src/automatic-fixes.js'

const isolatedSettings = (): SettingsRegistry => new SettingsRegistry({ getItem: () => null, setItem: () => {} })

const readingPreferences = () => {
  const state: ModelSettingsState = { settings: { version: 1, locations: [], downloadLocation: null },
    locations: [], revision: 'initial', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
  return { principalGeneration: coreSignal(0), fetchModelSettings: async () => state, updateModelSettings: async () => state }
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
  const search = root.querySelector<HTMLInputElement>('.settings-search')!
  search.value = query
  search.dispatchEvent(new InputEvent('input', { bubbles: true }))
}

afterEach(() => {
  document.body.replaceChildren()
  setLocale('en')
})

describe('SettingsDialog search', () => {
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
      row(id).querySelectorAll<HTMLButtonElement>('[role="combobox"]')[wire ? 1 : 0]!.click()
      await Promise.resolve()
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === text)!
      expect(option).toBeDefined()
      option.click()
    }
    expect(row('execution.reviewUpgrades').textContent).toContain('Ask me')
    expect(row('execution.reviewUpgrades').querySelector('[aria-label="Reset Node replacement to default"]')).not.toBeNull()
    expect(row('automaticFixes.numberOutsideLimits').querySelector('[aria-label="Reset Number outside limits to default"]')).toBeNull()
    expect(row('automaticFixes.numberOutsideLimits').querySelectorAll('[role="combobox"]')).toHaveLength(1)
    await choose('automaticFixes.numberOutsideLimits', 'Ask me')
    await choose('automaticFixes.subgraphRowRemoved', 'Remove the wire', true)
    await choose('automaticFixes.subgraphRowRemoved', 'Ask me')
    expect(row('automaticFixes.numberOutsideLimits').querySelector('[aria-label="Reset Number outside limits to default"]')).not.toBeNull()
    expect(row('automaticFixes.listGrows').querySelector('[aria-label="Reset List grows to default"]')).toBeNull()
    const restored = new SettingsRegistry(storage, 'another-project')
    registerAutomaticFixSettings(restored)
    expect(restored.get('automaticFixes.numberOutsideLimits')).toBe('ask')
    expect(restored.get('automaticFixes.subgraphRowRemoved')).toBe('ask-remove-wire')
    expect(restored.get('automaticFixes.listGrows')).toBe('apply')
    expect(restored.get('execution.reviewUpgrades')).toBe(true)
    row('automaticFixes.numberOutsideLimits').querySelector<HTMLButtonElement>('[aria-label="Reset Number outside limits to default"]')!.click()
    expect(row('automaticFixes.numberOutsideLimits').querySelector('[aria-label="Reset Number outside limits to default"]')).toBeNull()
    expect(settings.get('automaticFixes.subgraphRowRemoved')).toBe('ask-remove-wire')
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
    const [connection, setConnection] = createSignal({ ...readingPreferences(), fetchLibraryStorage: () => pending,
      updateLibraryStorageLimit: async () => {}, clearLibraryStorage: async () => { throw new Error('Clear must remain blocked') } })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()}
      keybindings={new KeybindingRegistry(settings)} storageConnection={connection()}
      request={{ category: 'storage', id: 'library-storage-limit' }} />, root)
    expect(root.textContent).toContain('Loading storage accounting')
    setConnection({ ...readingPreferences(), fetchLibraryStorage: async () => status, updateLibraryStorageLimit: async () => {},
      clearLibraryStorage: async () => { throw new Error('Clear must remain blocked') } })
    await vi.waitFor(() => expect(root.querySelector('#library-storage-vaultBytes')?.textContent).toBe('313 bytes'))
    resolve({ ...status, vaultBytes: 999 })
    await Promise.resolve()
    expect(root.querySelector('#library-storage-vaultBytes')?.textContent).toBe('313 bytes')
    unmount()
  })

  it('distinguishes unknown storage from zero and saves a limit without enabling Clear', async () => {
    let limit: number | null = 8193
    const connection = {
      ...readingPreferences(),
      fetchLibraryStorage: async () => ({ temporaryBytes: 37, vaultBytes: 0, adoptedBytes: 211,
        reclaimableBytes: null, blocked: ['owner_completeness_unknown'], collectionEnabled: false,
        policyAvailable: true, limitBytes: limit }),
      updateLibraryStorageLimit: async (next: number | null) => { limit = next },
      clearLibraryStorage: async () => { throw new Error('Clear must remain blocked') },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <LibraryStorageSettings connection={connection} />, root)
    await vi.waitFor(() => expect(root.querySelector('#library-storage-vaultBytes')?.textContent).toBe('0 bytes'))
    expect(root.querySelector('#library-storage-reclaimableBytes')?.textContent).toBe('Unknown')
    const clear = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Clear eligible assets')!
    expect(clear.disabled).toBe(true)
    root.querySelector<HTMLButtonElement>('#library-storage-unlimited')!.click()
    const apply = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Apply limit')!
    apply.click()
    await vi.waitFor(() => expect(limit).toBeNull())
    await vi.waitFor(() => expect(apply.disabled).toBe(true))
    expect(clear.disabled).toBe(true)
    expect(root.textContent).toContain('Saving a limit does not enable cleanup')
    unmount()
  })

  it('shows cleanup progress, server byte totals, explicit retry and backend refusal', async () => {
    let enabled = true
    let finish!: () => void
    let fail = true
    let pending = new Promise<void>((resolve) => { finish = resolve })
    const connection = {
      ...readingPreferences(),
      fetchLibraryStorage: async () => ({ temporaryBytes: 37, vaultBytes: 513, adoptedBytes: 299,
        reclaimableBytes: enabled ? 113 : null, blocked: enabled ? [] : ['owner_completeness_unknown'],
        collectionEnabled: enabled, policyAvailable: true, limitBytes: 21474836480 }),
      updateLibraryStorageLimit: async () => {},
      clearLibraryStorage: async () => {
        await pending
        if (fail) throw new RequestFailure('POST', '/api/library/storage/clear', 503, 'Cleanup unavailable')
        return { collectionEnabled: enabled, blocked: enabled ? [] : ['owner_completeness_unknown'],
          reclaimedBytes: enabled ? 113 : 0, reclaimedFiles: enabled ? 2 : 0 }
      },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <LibraryStorageSettings connection={connection} />, root)
    const clear = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Clear eligible assets')!
    await vi.waitFor(() => expect(clear.disabled).toBe(false))
    clear.click()
    expect(clear.disabled).toBe(true)
    expect(root.textContent).toContain('Clearing eligible assets...')
    finish()
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('The action could not be completed. Cleanup unavailable'))
    expect(clear.disabled).toBe(false)
    fail = false
    pending = Promise.resolve()
    clear.click()
    await vi.waitFor(() => expect(root.textContent).toContain('113 bytes freed across 2 files'))
    await vi.waitFor(() => expect(clear.disabled).toBe(false))
    enabled = false
    clear.click()
    await vi.waitFor(() => expect(root.textContent).toContain('The backend cannot confirm which files are in use.'))
    expect(clear.disabled).toBe(true)
    expect(root.textContent).not.toContain('Clearing eligible assets...')
    expect(root.textContent).not.toContain('owner_completeness_unknown')
    unmount()
  })

  it('does not present an unavailable policy as unlimited or accept a failed write', async () => {
    let available = false
    const connection = {
      ...readingPreferences(),
      fetchLibraryStorage: async () => ({ temporaryBytes: null, vaultBytes: null, adoptedBytes: null,
        reclaimableBytes: null, blocked: ['reference_state_unavailable'], collectionEnabled: false,
        policyAvailable: available, limitBytes: available ? 8193 : null }),
      updateLibraryStorageLimit: async () => { throw new RequestFailure('PATCH', '/api/library/storage', 403, 'Operator permission denied') },
      clearLibraryStorage: async () => { throw new Error('Clear must remain blocked') },
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <LibraryStorageSettings connection={connection} />, root)
    await vi.waitFor(() => expect(root.textContent).toContain('The saved policy is unavailable'))
    const unlimited = root.querySelector<HTMLButtonElement>('#library-storage-unlimited')!
    expect(unlimited.getAttribute('aria-checked')).toBe('false')
    expect(unlimited.disabled).toBe(true)
    available = true
    ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Refresh')!.click()
    await vi.waitFor(() => expect(unlimited.disabled).toBe(false))
    unlimited.click()
    ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Apply limit')!.click()
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('The action could not be completed. Operator permission denied'))
    expect(root.querySelector('#library-storage-vaultBytes')?.textContent).toBe('Unknown')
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
    await connection.accountStatus()
    const settings = isolatedSettings()
    const root = document.createElement('div'); document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()}
      keybindings={new KeybindingRegistry(settings)} storageConnection={connection} request={{ category: 'storage', id: 'library-storage-reading' }} />, root)
    const toggle = root.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Read folders while a workflow runs"]')!
    await vi.waitFor(() => expect(toggle.disabled).toBe(false))
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    toggle.click()
    expect(toggle.disabled).toBe(true)
    await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    expect(state.settings).toEqual({ version: 1, locations: [folder], downloadLocation: 'studio', readFoldersWhileRunning: true })
    expect(root.querySelector('#library-storage-vaultBytes')?.textContent).toBe('313 bytes')
    expect(root.textContent).not.toContain('Folder reading setting saved.')
    refuse = true
    toggle.click()
    await vi.waitFor(() => expect(root.querySelector('#library-storage-reading-message')?.textContent).toBe('Could not save. Try again.'))
    await vi.waitFor(() => expect(toggle.disabled).toBe(false))
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    refuse = false
    toggle.click()
    await vi.waitFor(() => expect(toggle.disabled).toBe(false))
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    let finish!: (value: Response) => void
    delayed = new Promise((resolve) => { finish = resolve })
    toggle.click()
    const old = state
    state = { ...state, settings: { ...state.settings, readFoldersWhileRunning: true }, revision: 'other', changesAllowed: false }
    principal = 'other'
    await connection.accountStatus()
    await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    finish(response(old))
    await Promise.resolve(); await Promise.resolve()
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(toggle.disabled).toBe(true)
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

    expect(root.textContent).toContain('Canvas scroll behavior')
    expect(root.textContent).toContain('Zoom')
    setLocale('de-DE')

    const row = root.querySelector<HTMLElement>('[data-setting-id="canvas.scrollBehavior"]')!
    expect(row.textContent).toContain('[Leinwandlauf Wellenflug]')
    expect(row.textContent).toContain('[Mausradverhalten auswahlen]')
    expect(row.textContent).toContain('[Vergrossern]')
    expect(row.querySelector('button[aria-label="Reset [Leinwandlauf Wellenflug] to default"]')).not.toBeNull()
    row.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
    expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(['[Verschieben]', '[Vergrossern]'])

    searchFor(root, 'Wellenflug')
    expect(root.querySelector('[data-setting-id="canvas.scrollBehavior"]')).not.toBeNull()
    searchFor(root, 'Arbeitsablaufbibliothek')
    const command = root.querySelector<HTMLElement>('[data-command-id="workflow.open"]')!
    expect(command.textContent).toContain('[Arbeitsablaufbibliothek offnen]')
    expect(command.querySelector('button[aria-label="Clear [Arbeitsablaufbibliothek offnen] shortcut"]')).not.toBeNull()
    expect(command.querySelector('.binding-capture')?.getAttribute('aria-label')).toContain('Shortcut for [Arbeitsablaufbibliothek offnen]')
    unmount()
  })

  it('opens on the first populated derived category instead of an empty canvas parent', () => {
    const settings = isolatedSettings()
    const commands = new CommandRegistry()
    const keybindings = new KeybindingRegistry(settings)
    settings.register({ id: 'canvas.grid.visible', name: 'Show grid', type: 'boolean', defaultValue: true })
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={commands} keybindings={keybindings} />, root)

    expect(root.querySelector('.settings-categories button.active')?.textContent).toBe('Canvas grid')
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Show grid')
    unmount()
  })

  it('keeps empty-query browsing scoped to the active category', () => {
    const { root, unmount } = mountDialog()
    expect(root.querySelectorAll('[data-setting-id]')).toHaveLength(2)
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Show grid')
    expect(root.querySelector('.settings-result-group')).toBeNull()

    const shellNav = root.querySelector<HTMLButtonElement>('.settings-categories button[aria-label="Shell"]')!
    shellNav.click()
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Grid guide')
    searchFor(root, 'open')
    searchFor(root, '')
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Grid guide')
    unmount()
  })

  it('renders ranked groups across settings categories and keybindings', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'open')
    expect(root.querySelector('[data-category="keybindings"] [data-command-id]')?.textContent).toContain('Open workflow library')

    searchFor(root, 'grid')
    expect([...root.querySelectorAll('.settings-result-group')].map((group) => group.getAttribute('data-category'))).toEqual(['shell', 'canvas'])
    expect(root.querySelectorAll('[data-setting-id]')).toHaveLength(2)
    expect(root.querySelector('.settings-categories button.active')?.textContent).toContain('All results')
    unmount()
  })

  it('narrows search results from category headers and counted navigation', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'grid')
    const shellHeading = root.querySelector<HTMLButtonElement>('[data-category="shell"] .settings-result-heading')!
    shellHeading.focus()
    shellHeading.click()
    expect([...root.querySelectorAll('.settings-result-group')].map((group) => group.getAttribute('data-category'))).toEqual(['shell'])
    expect(document.activeElement).toBe(shellHeading)

    const canvasNav = root.querySelector<HTMLButtonElement>('.settings-categories button[aria-label="Canvas, 1 results"]')!
    expect(canvasNav.textContent).toContain('1')
    canvasNav.click()
    expect([...root.querySelectorAll('.settings-result-group')].map((group) => group.getAttribute('data-category'))).toEqual(['canvas'])
    unmount()
  })

  it('presents an authoritative empty result and lets Escape clear search without leaving the editor', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'no such setting')
    const search = root.querySelector<HTMLInputElement>('.settings-search')!

    expect(root.querySelector('[role="status"]')?.textContent).toBe('0 results for "no such setting"')
    expect(root.textContent).toContain('No matching settings')
    expect(root.querySelectorAll('.settings-result-group')).toHaveLength(0)
    expect([...root.querySelectorAll<HTMLButtonElement>('.settings-categories button')].slice(1).every((button) => button.disabled)).toBe(true)

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    search.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(search.value).toBe('')
    expect(document.activeElement).toBe(search)
    expect(root.textContent).not.toContain('No matching settings')
    unmount()
  })

  it('lets an expanded control consume Escape before the search fallback', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'quality')
    const search = root.querySelector<HTMLInputElement>('.settings-search')!
    const select = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
    select.click()

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    select.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(select.getAttribute('aria-expanded')).toBe('false')
    expect(search.value).toBe('quality')
    expect(document.activeElement).toBe(select)
    unmount()
  })

  it('preserves focused controls when a searched setting changes', () => {
    const { root, unmount } = mountDialog()
    searchFor(root, 'grid')
    const checkbox = root.querySelector<HTMLButtonElement>('[data-category="canvas"] [role="checkbox"]')!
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
    document.querySelector<HTMLElement>('[role="option"][data-option-id="quality"]')!.click()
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
    const control = root.querySelector<HTMLInputElement>('[role="spinbutton"]')!

    control.value = 'invalid'
    control.dispatchEvent(new InputEvent('input', { bubbles: true }))
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    control.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
    expect(write).not.toHaveBeenCalled()
    expect(settings.get('proof.count')).toBe(2)
    expect(control.getAttribute('aria-invalid')).toBe('true')
    expect(control.getAttribute('aria-describedby')).toBe('setting-proof.count-message')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Enter a finite number.')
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
    expect(row.querySelector('[aria-label="Reset Show grid to default"]')).toBeNull()

    const checkbox = row.querySelector<HTMLButtonElement>('[role="checkbox"]')!
    expect(checkbox.getAttribute('aria-labelledby')).toBe('setting-canvas.grid.visible-label')
    checkbox.click()
    const reset = row.querySelector<HTMLButtonElement>('[aria-label="Reset Show grid to default"]')!
    expect(reset.getAttribute('aria-label')).toBe('Reset Show grid to default')
    reset.click()

    expect(settings.get('canvas.grid.visible')).toBe(true)
    expect(row.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('true')
    expect(row.querySelector('[aria-label="Reset Show grid to default"]')).toBeNull()
    unmount()
  })

  it('captures a complete chord, reports its conflict, and resets to the command default', () => {
    const { root, keybindings, unmount } = mountDialog()
    const keybindingsNav = root.querySelector<HTMLButtonElement>('.settings-categories button[aria-label="Keybindings"]')!
    keybindingsNav.click()
    const saveRow = root.querySelector<HTMLElement>('[data-command-id="workflow.save"]')!
    const capture = saveRow.querySelector<HTMLButtonElement>('.binding-capture')!
    capture.click()

    capture.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }))
    expect([...capture.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['Ctrl'])
    expect(keybindings.combo('workflow.save')).toBe('ctrl+s')
    capture.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, bubbles: true }))

    expect(keybindings.combo('workflow.save')).toBe('ctrl+o')
    expect([...capture.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['Ctrl+O'])
    expect(saveRow.classList.contains('product-field-invalid')).toBe(true)
    expect(capture.getAttribute('aria-invalid')).toBe('true')
    expect(capture.getAttribute('aria-describedby')).toBe('keybinding-workflow.save-message')
    expect(saveRow.querySelector('.product-field-message')?.textContent).toContain('workflow.open')
    const reset = [...saveRow.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Reset')!
    reset.click()
    expect(keybindings.combo('workflow.save')).toBe('ctrl+s')
    expect(saveRow.classList.contains('product-field-invalid')).toBe(false)
    unmount()
  })

  it('focuses a requested setting within its category and consumes the one-shot request', async () => {
    let consumed = 0
    const { root, unmount } = mountRequestedDialog(() => { consumed++ })
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(root.querySelector('[data-setting-id]')?.textContent).toContain('Grid guide')
    expect(document.activeElement).toBe(root.querySelector('[data-setting-id="shell.gridGuide"] [role="checkbox"]'))
    expect(consumed).toBe(1)
    unmount()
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
    const updatePackSettings = vi.fn(async (_packId: string, values: Readonly<Record<string, string | number | boolean>>) => ({ ...packSettings, values }))
    const settings = isolatedSettings()
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} packSettings={{ client: { fetchPackSettings, updatePackSettings }, packs: () => [{ id: 'render.pack', displayName: 'Render Pack' }] }} />, root)

    root.querySelector<HTMLButtonElement>('.settings-categories button[aria-label="Render Pack"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-pack-id="render.pack"]')).not.toBeNull())
    const enabled = root.querySelector<HTMLButtonElement>('[data-pack-setting-id="enabled"] [role="checkbox"]')!
    expect(enabled.getAttribute('aria-describedby')).toBe('pack-setting-render.pack-enabled-description')
    enabled.click()
    await vi.waitFor(() => expect(updatePackSettings).toHaveBeenCalledWith('render.pack', { enabled: false, quality: 2 }))
    const quality = root.querySelector<HTMLInputElement>('[data-pack-setting-id="quality"] [role="spinbutton"]')!
    quality.value = '4'
    quality.dispatchEvent(new InputEvent('input', { bubbles: true }))
    quality.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(updatePackSettings).toHaveBeenLastCalledWith('render.pack', { enabled: false, quality: 4 }))
    expect(fetchPackSettings).toHaveBeenCalledWith('render.pack')
    unmount()
  })

  it('shows a pack settings load failure without rendering controls', async () => {
    const settings = isolatedSettings()
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <SettingsDialog settings={settings} commands={new CommandRegistry()} keybindings={new KeybindingRegistry(settings)} packSettings={{
      client: {
        fetchPackSettings: async () => { throw new RequestFailure('GET', '/api/packs/test/settings', 503, 'pack is unavailable') },
        updatePackSettings: async () => { throw new Error('unexpected update') },
      },
      packs: () => [{ id: 'broken', displayName: 'Broken Pack' }],
    }} />, root)
    root.querySelector<HTMLButtonElement>('.settings-categories button[aria-label="Broken Pack"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toBe('The action could not be completed. pack is unavailable'))
    expect(root.querySelector('[data-pack-setting-id]')).toBeNull()
    unmount()
  })
})
