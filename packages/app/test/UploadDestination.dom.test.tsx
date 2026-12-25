import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { createSignal as createCoreSignal } from '@dinkster/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UploadDestination } from '../src/UploadDestination.js'
import { readUploadDestination, saveUploadDestination, type UploadDestinationChoice } from '../src/upload-destination.js'

afterEach(() => { document.body.replaceChildren(); localStorage.clear() })

describe('import destination', () => {
  it('changes future imports only after explicit Remember, independently per backend and project', () => {
    const choice = { mount: 'plates', folder: 'scene-a', remember: false }
    expect(readUploadDestination('server-a', 'alpha', localStorage)).toEqual({ remember: false })
    saveUploadDestination('server-a', 'alpha', choice, localStorage)
    expect(readUploadDestination('server-a', 'alpha', localStorage)).toEqual({ remember: false })
    saveUploadDestination('server-a', 'alpha', { ...choice, remember: true }, localStorage)
    expect(readUploadDestination('server-a', 'alpha', localStorage)).toEqual({ ...choice, remember: true })
    expect(readUploadDestination('server-a', 'beta', localStorage)).toEqual({ remember: false })
    expect(readUploadDestination('server-b', 'alpha', localStorage)).toEqual({ remember: false })
    saveUploadDestination('server-a', 'alpha', { mount: 'one-off', remember: false }, localStorage)
    expect(readUploadDestination('server-a', 'alpha', localStorage)).toEqual({ ...choice, remember: true })
    saveUploadDestination('server-a', 'alpha', { remember: true }, localStorage)
    expect(readUploadDestination('server-a', 'alpha', localStorage)).toEqual({ mount: '', folder: '', remember: true })
  })

  it.each([false, true])('shows known destinations before locations and retains its focused draft during reread (picker %s)', async (picker) => {
    let settingsReady!: () => void
    let locationsReady!: () => void
    let settingsGate = new Promise<void>((resolve) => { settingsReady = resolve })
    let locationsGate = new Promise<void>((resolve) => { locationsReady = resolve })
    let changed!: () => void
    const mount = { id: 'plates', mode: 'readwrite' as const, state: 'ready', path: '/active/plates' }
    const connection = {
      principalGeneration: createCoreSignal(0),
      onMountsChanged: (callback: () => void) => { changed = callback; return () => {} },
      fetchMountSettings: async () => { await settingsGate; return { mountChangesAllowed: false, mounts: [mount] } },
      fetchMountLocations: async () => { await locationsGate; return { mounts: [], activeMounts: [mount], importMount: 'plates' } },
    }
    const [value, setValue] = createSignal<UploadDestinationChoice>({ mount: 'plates', folder: 'scene-a', remember: true })
    let available = false
    let dispose = render(() => <UploadDestination connection={connection} machine="Local" value={value()} onChange={setValue}
      onAvailabilityChange={(next) => { available = next }}
      {...(picker ? { picker: { expanded: true, onToggle: () => {}, footer: (summary: () => import('solid-js').JSX.Element) => summary() } } : {})} />, document.body)
    const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
    try {
      await flush()
      expect(document.querySelector('[data-testid="upload-destination-folder"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="upload-destination-remember"]')).not.toBeNull()
      expect(document.body.textContent).toContain('Checking folders...')
      expect(available).toBe(false)
      settingsReady(); await flush()
      expect(document.body.textContent).not.toContain('Checking folders...')
      expect(document.querySelector('[data-testid="upload-destination-mount"]')?.textContent).toContain('plates')
      expect(available).toBe(false)
      locationsReady(); await flush()
      expect(available).toBe(true)
      const field = document.querySelector<HTMLInputElement>('[data-testid="upload-destination-folder"]')!
      expect(field.value).toBe('scene-a')
      field.value = 'unsaved-draft'
      field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      field.focus()
      const known = document.body.textContent
      settingsGate = new Promise<void>((resolve) => { settingsReady = resolve })
      locationsGate = new Promise<void>((resolve) => { locationsReady = resolve })
      changed(); await flush()
      expect(available).toBe(false)
      expect(document.body.textContent).toBe(known)
      expect(document.querySelector('[data-testid="upload-destination-folder"]')).toBe(field)
      expect(document.activeElement).toBe(field)
      locationsReady(); await flush()
      expect(document.body.textContent).toBe(known)
      settingsReady(); await flush()
      expect(available).toBe(true)
      expect(document.querySelector('[data-testid="upload-destination-folder"]')).toBe(field)
      expect(document.activeElement).toBe(field)
      expect(field.value).toBe('unsaved-draft')
      expect(value()).toEqual({ mount: 'plates', folder: 'unsaved-draft', remember: true })
      dispose()
      settingsGate = new Promise<void>((resolve) => { settingsReady = resolve })
      locationsGate = new Promise<void>((resolve) => { locationsReady = resolve })
      dispose = render(() => <UploadDestination connection={connection} machine="Local" value={value()} onChange={setValue} />, document.body)
      expect(document.querySelector<HTMLInputElement>('[data-testid="upload-destination-folder"]')?.value).toBe('unsaved-draft')
      expect(document.body.textContent).not.toContain('Loading import destination')
      const kept = document.querySelector('[data-testid="upload-destination-folder"]')
      settingsReady(); locationsReady(); await flush()
      expect(document.querySelector('[data-testid="upload-destination-folder"]')).toBe(kept)
      settingsGate = new Promise<void>((resolve) => { settingsReady = resolve })
      locationsGate = new Promise<void>((resolve) => { locationsReady = resolve })
      connection.principalGeneration.set(1)
      expect(document.querySelector('[data-testid="upload-destination-mount"]')).toBeNull()
      expect(document.body.textContent).toContain('Checking folders...')
      settingsReady(); locationsReady(); await flush()
      expect(document.querySelector<HTMLInputElement>('[data-testid="upload-destination-folder"]')?.value).toBe('unsaved-draft')
    } finally { dispose() }
  })

  it.each(['capture', null, undefined, 'revoked', 'readonly', 'outside-project', 'pending'])('warns when the standard import folder is not an active writable project member (%s)', async (importMount) => {
    const mount = (id: string, mode: 'read' | 'readwrite' = 'readwrite') => ({ id, mode, state: id === 'pending' ? 'pending' : 'ready', path: `/live/${id}` })
    const connection = {
      principalGeneration: createCoreSignal(0),
      onMountsChanged: () => () => {},
      fetchMountSettings: async () => ({ mountChangesAllowed: false, outputMount: 'renders', mounts: [mount('capture'), mount('imports'), mount('renders'), mount('revoked'), mount('readonly', 'read'), mount('pending')] }),
      fetchMountLocations: async () => ({ ...(importMount !== undefined ? { importMount } : {}), mounts: [{ id: 'capture', path: '/configured/NOT-ACTIVE' }], activeMounts: [mount('capture'), mount('imports'), mount('renders'), mount('readonly', 'read'), mount('outside-project'), mount('pending')] }),
    }
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <UploadDestination connection={connection} machine="Studio machine" value={{ remember: false }} onChange={() => {}} />, root)
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-testid="upload-destination-mount"]')).not.toBeNull())
      root.querySelector<HTMLButtonElement>('[data-testid="upload-destination-mount"]')!.click()
      await vi.waitFor(() => expect(document.querySelector('[data-option-id="capture"]')).not.toBeNull())
      root.querySelector<HTMLButtonElement>('[data-testid="upload-destination-mount"]')!.click()
      expect(root.textContent?.includes('The imports folder cannot be used. Choose another folder.')).toBe(importMount !== 'capture')
      expect(root.textContent).not.toContain('/configured/NOT-ACTIVE')
    } finally { dispose() }
  })

  it('offers only active writable project members, not configured paths or the selected output', async () => {
    const mount = (id: string, mode: 'read' | 'readwrite' = 'readwrite') => ({ id, mode, state: 'ready', path: `/active/${id}` })
    let loaded!: () => void
    const pending = new Promise<void>((resolve) => { loaded = resolve })
    const connection = {
      principalGeneration: createCoreSignal(0),
      onMountsChanged: () => () => {},
      fetchMountSettings: async () => { await pending; return { mountChangesAllowed: false, restartRequired: true, outputMount: 'output', mounts: [mount('plates'), mount('pending'), mount('readonly', 'read'), mount('denied-live'), { ...mount('denied-pending'), saveError: 'Cannot save here: Permission denied' }] } },
      fetchMountLocations: async () => { await pending; return { mounts: [{ id: 'plates', path: '/configured/NOT-ACTIVE' }], activeMounts: [mount('plates'), { ...mount('pending'), state: 'pending' }, mount('other-project'), mount('readonly', 'read'), { ...mount('denied-live'), saveError: 'Cannot save here: Permission denied' }, mount('denied-pending')] } },
    }
    const [value, setValue] = createSignal<UploadDestinationChoice>({ mount: 'plates', folder: 'previous', remember: false })
    const [multipleMachines, setMultipleMachines] = createSignal(false)
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <UploadDestination connection={connection} machine="Studio machine" multipleMachines={multipleMachines()} value={value()} onChange={setValue} />, root)
    try {
      expect(root.textContent).not.toContain('cannot be saved to from this project')
      loaded()
      await vi.waitFor(() => expect(root.textContent).toContain('Some folder changes take effect after the engine restarts.'))
      expect(root.textContent).not.toContain('cannot be saved to from this project')
      setValue({ remember: false })
      root.querySelector<HTMLButtonElement>('[data-testid="upload-destination-mount"]')!.click()
      expect([...document.querySelectorAll('[data-option-id]')].map((item) => item.getAttribute('data-option-id'))).toEqual(['', 'plates'])
      document.querySelector<HTMLElement>('[data-option-id="plates"]')!.click()
      expect(root.textContent).toContain('/active/plates')
      expect(root.textContent).not.toContain('/configured/NOT-ACTIVE')
      expect(value()).toEqual({ mount: 'plates', folder: '', remember: false })
      root.querySelector<HTMLButtonElement>('[data-testid="upload-destination-remember"]')!.click()
      expect(value().remember).toBe(true)
      expect(localStorage.length).toBe(0)
      expect(root.textContent).not.toContain('Studio machine')
      setMultipleMachines(true)
      expect(root.textContent).toContain('Imported on Studio machine')
      setMultipleMachines(false)
      expect(root.textContent).not.toContain('Studio machine')
      setValue({ mount: 'other-project', remember: false })
      expect(root.textContent).toContain('other-project cannot be saved to from this project. Choose another folder.')
    } finally { dispose() }
  })
})
