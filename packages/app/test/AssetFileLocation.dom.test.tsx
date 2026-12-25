import { render } from 'solid-js/web'
import { createSignal, Show } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetFileLocation } from '../src/AssetFileLocation.js'
import { invalidateOnLibraryChanged } from '../src/data-invalidation.js'
import { MountFolderForm } from '../src/MountFolderForm.js'
import type { AssetLocation } from '@dinkster/client'
import { createSignal as createCoreSignal } from '@dinkster/core'
import { desktopBridge, resolveDroppedAsset, type DinksterDesktopBridge } from '../src/desktop-bridge.js'

const digest = `blake3:${'a'.repeat(64)}`
const locationConnection = (fetchAssetLocationDetails: () => Promise<readonly AssetLocation[]>) => ({
  fetchAssetLocationDetails, principalGeneration: createCoreSignal(0), onMountsChanged: (_listener: () => void) => () => {},
})
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(20, 20, 100, 24)] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 100, 24))
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600)
})
afterEach(() => { delete window.dinksterDesktop; document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('exact asset location actions', () => {
  it('retires a displayed location when library authority removes access without a mount change', async () => {
    let locations: readonly AssetLocation[] = [{ storage: 'vault', path: '/vault/scene.mp4' }]
    const connection = locationConnection(async () => locations)
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetFileLocation compact connection={connection} backendUrl="" digest={digest} project="default" />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('/vault/scene.mp4'))
      locations = []
      invalidateOnLibraryChanged(connection, undefined)
      await vi.waitFor(() => expect(root.textContent).not.toContain('/vault/scene.mp4'))
    } finally { dispose() }
  })

  it('copies and reveals the chosen location through compact actions, then acts on a sole location directly', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    const revealFile = vi.fn().mockResolvedValue({ mode: 'selected' })
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: true }), revealFile } as unknown as DinksterDesktopBridge
    const [connection, setConnection] = createSignal(locationConnection(async () => [
      { storage: 'mount', mount: 'input', virtualPath: 'mounts/input/scene.mp4', path: '/input/scene.mp4' },
      { storage: 'mount', mount: 'archive', virtualPath: 'mounts/archive/long-folder-name/scene.mp4', path: '/archive/scene.mp4' },
      { storage: 'vault', path: '/vault/scene.mp4' },
    ]))
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetFileLocation compact connection={connection()} backendUrl="" digest={digest} project="default" />, root)
    const paths = () => [...root.querySelectorAll<HTMLButtonElement>('.dinkster-path-field > button')]
    try {
      await vi.waitFor(() => expect(paths()).toHaveLength(3))
      expect(root.textContent).toContain('/input/scene.mp4')
      expect(root.textContent).toContain('/archive/scene.mp4')
      expect(root.textContent).not.toContain('Copy path')
      paths()[1]!.click()
      const popup = root.querySelector('[role="dialog"]')!
      popup.querySelector<HTMLButtonElement>('button')!.click()
      await vi.waitFor(() => expect(copy).toHaveBeenCalledWith('/archive/scene.mp4'))
      expect(copy).toHaveBeenCalledTimes(1)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      const reveal = () => [...root.querySelectorAll('button')].find((button) => button.textContent === 'Show in folder')!
      reveal().click()
      await vi.waitFor(() => expect(root.querySelector('[role="menu"]')).not.toBeNull())
      ;[...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')][1]!.click()
      await vi.waitFor(() => expect(revealFile).toHaveBeenCalledWith(`${window.location.origin}/`, { digest, scope: 'local', project: 'default' }, { storage: 'mount', virtualPath: 'mounts/archive/long-folder-name/scene.mp4' }))
      expect(root.querySelector('[role="menu"]')).toBeNull()
      setConnection(locationConnection(async () => [{ storage: 'vault', path: '/sole/current.mp4' }]))
      await vi.waitFor(() => expect(paths()).toHaveLength(1))
      expect(root.textContent).toContain('/sole/current.mp4')
      paths()[0]!.click()
      root.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click()
      await vi.waitFor(() => expect(copy).toHaveBeenLastCalledWith('/sole/current.mp4'))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await vi.waitFor(() => expect(reveal()?.hasAttribute('aria-haspopup')).toBe(false))
      reveal().click()
      await vi.waitFor(() => expect(revealFile).toHaveBeenLastCalledWith(`${window.location.origin}/`, { digest, scope: 'local', project: 'default' }, { storage: 'vault' }))
    } finally { dispose() }
  })

  it.each([true, false])('adds a storage mount using browser choice or a typed path with places available: %s', async (available) => {
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url.includes('/folders/places')
      ? { places: available ? [{ kind: 'home', name: 'Home', path: '/home/user', freeBytes: null }] : [] }
      : { path: '/data/models', parent: '/data', folders: [] })))
    let finishMount!: () => void
    const addMount = vi.fn(() => new Promise<never>((resolve) => { finishMount = () => resolve({} as never) }))
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <MountFolderForm variant="storage" connection={{ api: { mounts: { add: addMount } } }} backendUrl="" />, root)
    const button = (name: string) => [...document.querySelectorAll('button')].find((node) => node.textContent === name)
    try {
      if (available) {
        await vi.waitFor(() => expect(button('Choose folder')).toBeDefined())
        button('Choose folder')!.click()
        await vi.waitFor(() => expect(button('Choose this folder')?.disabled).toBe(false))
        expect(button('Add mount')!.getAttribute('aria-busy')).not.toBe('true')
        ;[...document.querySelectorAll('dialog button')].find((node) => node.textContent === 'Cancel')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
        expect(root.querySelector<HTMLInputElement>('input')!.value).toBe('')
        expect(button('Add mount')!.getAttribute('aria-busy')).not.toBe('true')
        expect(addMount).not.toHaveBeenCalled()
        await vi.waitFor(() => expect(button('Choose folder')!.disabled).toBe(false))
        button('Choose folder')!.click()
        await vi.waitFor(() => expect(button('Choose this folder')?.disabled).toBe(false))
        button('Choose this folder')!.click()
        await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull())
        expect(button('Add mount')!.getAttribute('aria-busy')).not.toBe('true')
      } else {
        await vi.waitFor(() => expect(root.querySelector('input')).not.toBeNull())
        expect(button('Choose folder')).toBeUndefined()
        const input = root.querySelector<HTMLInputElement>('input')!
        input.value = '/data/models'
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await vi.waitFor(() => expect(root.querySelector<HTMLInputElement>('input')!.value).toBe('/data/models'))
      root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await vi.waitFor(() => expect(addMount).toHaveBeenCalledWith('models', '/data/models', 'readwrite', expect.objectContaining({ shared: false })))
      expect(button('Add mount')!.getAttribute('aria-busy')).toBe('true')
      expect(button('Add mount')!.getAttribute('aria-disabled')).toBe('true')
      root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      expect(addMount).toHaveBeenCalledTimes(1)
      finishMount()
      await vi.waitFor(() => expect(button('Add mount')!.getAttribute('aria-busy')).not.toBe('true'))
    } finally { dispose() }
  })

  it('offers native folder choice and a complete confirmation path with only the file bridge', async () => {
    const path = '/native/selected-models/retained/checkpoints'
    const chooseDirectory = vi.fn(async () => path)
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: false }), chooseDirectory }
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <MountFolderForm connection={{ api: { mounts: { add: vi.fn() } } }} backendUrl="" />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('Choose folder'))
      ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Choose folder')!.click()
      await vi.waitFor(() => expect(root.textContent).toContain(path))
      expect(root.querySelector('code')?.textContent).toBe(path)
      expect(root.querySelector('[aria-haspopup="dialog"]')).toBeNull()
      expect(chooseDirectory).toHaveBeenCalledWith(`${window.location.origin}/`)
      expect(desktopBridge()).toBeUndefined()
    } finally { dispose() }
  })

  it.each([undefined, false])('does not send a File when resolvePath is %s and fails closed on capability errors', async (resolvePath) => {
    const resolveDroppedFile = vi.fn()
    const file = new File(['original'], 'original.png', { type: 'image/png' })
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: false, resolvePath }), resolveDroppedFile } as unknown as DinksterDesktopBridge
    expect(await resolveDroppedAsset('http://remote.test', file, () => true)).toBeUndefined()
    expect(resolveDroppedFile).not.toHaveBeenCalled()
    window.dinksterDesktop.fileCapabilities = async () => { throw new Error('/private/path') }
    await expect(resolveDroppedAsset('', file, () => true)).rejects.toMatchObject({
      failure: { key: 'assets.import.resolveFailed', retryable: false }, cause: { message: '/private/path' },
    })
    expect(resolveDroppedFile).not.toHaveBeenCalled()
  })

  it('resolves the original File with resolvePath even when native folder choice is unavailable', async () => {
    const file = new File(['original'], 'original.png', { type: 'image/png' })
    const asset = { digest, name: 'original.png', size: 0, mediaType: 'image/png', virtualPath: 'mounts/input/nested/original.png' }
    const resolveDroppedFile = vi.fn().mockResolvedValue({ status: 'resolved', asset })
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: false, resolvePath: true }), resolveDroppedFile } as unknown as DinksterDesktopBridge
    expect(await resolveDroppedAsset('', file, () => true)).toEqual(asset)
    expect(resolveDroppedFile).toHaveBeenCalledWith(`${window.location.origin}/`, file)
  })

  it.each(['/imports/scene-2.png', '/vault/aa/asset'])('reveals identity, not operator path %s, and preserves copy after a rejection', async (path) => {
    const revealFile = vi.fn().mockRejectedValue(new Error('Project authorization changed'))
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: true }), revealFile } as unknown as DinksterDesktopBridge
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    let current = true
    const root = document.createElement('div')
    document.body.append(root)
    const connection = locationConnection(async () => [{ storage: 'vault', path }])
    const dispose = render(() => <AssetFileLocation connection={connection} backendUrl="" digest={digest} project="p-film" isCurrent={() => current} />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('Show file on this computer'))
      ;[...root.querySelectorAll('button')].find((b) => b.textContent === 'Show file on this computer')!.click()
      await vi.waitFor(() => expect(root.textContent).toContain("Could not open the saved file's folder on this computer."))
      expect(revealFile).toHaveBeenCalledWith(`${window.location.origin}/`, { digest, scope: 'local', project: 'p-film' })
      expect(root.textContent).not.toContain('Copy server path')
      const disclosureButton = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.getAttribute('aria-haspopup') === 'dialog' && button.textContent?.includes(path))!
      await vi.waitFor(() => expect(disclosureButton.disabled).toBe(false))
      disclosureButton.click()
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"][aria-label]')?.getAttribute('aria-label')).toBe(path))
      const copyFullPath = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === 'Copy')!
      copyFullPath.click()
      await vi.waitFor(() => expect(copy).toHaveBeenCalledTimes(1))
      expect(copy).toHaveBeenLastCalledWith(path)
      await vi.waitFor(() => expect(copyFullPath.disabled).toBe(false))
      current = false
      copyFullPath.click()
      await vi.waitFor(() => expect(copyFullPath.disabled).toBe(false))
      expect(copy).toHaveBeenCalledTimes(1)
      ;[...root.querySelectorAll('button')].find((b) => b.textContent === 'Show file on this computer')!.click()
      expect(revealFile).toHaveBeenCalledTimes(1)
    } finally { dispose() }
  })

  it.each(['absent', 'denied', 'error'])('keeps copy without invoking native reveal when capability is %s', async (capability) => {
    const revealFile = vi.fn()
    window.dinksterDesktop = {
      ...(capability === 'absent' ? {} : { fileCapabilities: async () => {
        if (capability === 'error') throw new Error('Unsupported runtime')
        return { nativeFolderChoice: true, reveal: false }
      } }), revealFile,
    } as unknown as DinksterDesktopBridge
    const root = document.createElement('div')
    const connection = locationConnection(async () => [{ storage: 'vault', path: '/server/only' }])
    const dispose = render(() => <AssetFileLocation connection={connection} backendUrl="http://remote.test:3639" digest={digest} project="default" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelector('[aria-haspopup="dialog"]')?.textContent).toContain('/server/only'))
      expect(root.textContent).not.toContain('Show file on this computer')
      expect(revealFile).not.toHaveBeenCalled()
    } finally { dispose() }
  })

  it('restores complete locations, updates unchanged rows in place and isolates authority changes and failed reads', async () => {
    let finish!: (value: { nativeFolderChoice: boolean; reveal: boolean }) => void
    let paths!: (value: readonly AssetLocation[]) => void
    window.dinksterDesktop = { fileCapabilities: () => new Promise((resolve) => { finish = resolve }), revealFile: vi.fn() } as unknown as DinksterDesktopBridge
    let rejectPaths!: (error: Error) => void
    const initial = locationConnection(() => new Promise<readonly AssetLocation[]>((resolve, reject) => { paths = resolve; rejectPaths = reject }))
    let mounts!: () => void
    initial.onMountsChanged = (listener) => { mounts = listener; return () => {} }
    const [connection, setConnection] = createSignal(initial)
    const [open, setOpen] = createSignal(true)
    const root = document.createElement('div')
    const dispose = render(() => <Show when={open()}><AssetFileLocation connection={connection()} backendUrl="" digest={digest} project="default" /></Show>, root)
    try {
      paths([{ storage: 'vault', path: '/vault/kept' }])
      await Promise.resolve()
      expect(root.textContent).not.toContain('/vault/kept')
      finish({ nativeFolderChoice: false, reveal: true })
      await vi.waitFor(() => expect(root.textContent).toContain('/vault/kept'))
      setOpen(false)
      setOpen(true)
      expect(root.textContent).toContain('/vault/kept')
      expect(root.textContent).toContain('Show file on this computer')
      const kept = root.querySelector('code')
      paths([{ storage: 'vault', path: '/vault/inserted' }, { storage: 'vault', path: '/vault/kept' }])
      finish({ nativeFolderChoice: false, reveal: true })
      await vi.waitFor(() => expect(root.querySelectorAll('code')).toHaveLength(2))
      expect(root.querySelectorAll('code')[1]).toBe(kept)
      mounts()
      paths([{ storage: 'vault', path: '/vault/kept' }])
      finish({ nativeFolderChoice: false, reveal: true })
      await vi.waitFor(() => expect(root.querySelectorAll('code')).toHaveLength(1))
      expect(root.querySelector('code')).toBe(kept)
      mounts()
      rejectPaths(new Error('/private/failure'))
      finish({ nativeFolderChoice: false, reveal: true })
      await vi.waitFor(() => expect(root.textContent).toContain('Could not find its location'))
      expect(root.textContent).toContain('/vault/kept')
      expect(root.textContent).not.toContain('/private/failure')
      setOpen(false)
      setOpen(true)
      expect(root.textContent).toContain('/vault/kept')
      paths([{ storage: 'vault', path: '/vault/principal-before' }])
      finish({ nativeFolderChoice: false, reveal: true })
      await vi.waitFor(() => expect(root.textContent).toContain('/vault/principal-before'))
      initial.principalGeneration.set(1)
      expect(root.textContent).not.toContain('/vault/principal-before')
      const oldCapability = finish
      const oldPaths = paths
      setConnection(locationConnection(async () => [{ storage: 'vault', path: '/new-server/current' }]))
      finish({ nativeFolderChoice: false, reveal: false })
      await vi.waitFor(() => expect(root.textContent).toContain('/new-server/current'))
      oldCapability({ nativeFolderChoice: true, reveal: true })
      oldPaths([{ storage: 'vault', path: '/old-server/stale' }])
      await Promise.resolve()
      expect(root.textContent).not.toContain('Show file on this computer')
      expect(root.textContent).not.toContain('/old-server/stale')
    } finally { dispose() }
  })

  it('compact mode shows pending text, publishes paths before reveal settles, and retries inline on failure', async () => {
    let resolveLoc!: (v: readonly AssetLocation[]) => void
    let rejectLoc!: (e: Error) => void
    let resolveCap!: (v: { nativeFolderChoice: boolean; reveal: boolean }) => void
    let attempt = 0
    ;(window as unknown as { dinksterDesktop?: unknown }).dinksterDesktop = {
      fileCapabilities: () => new Promise((res) => { resolveCap = res }),
      revealFile: async () => {},
    }
    const connection = locationConnection(() => new Promise((res, rej) => {
      attempt++
      resolveLoc = res
      rejectLoc = rej
    }))
    const root = document.createElement('div')
    const dispose = render(() => <AssetFileLocation compact connection={connection} backendUrl="http://example.test" digest={digest} project="studio" />, root)
    try {
      expect(root.textContent).toContain('Finding location')
      resolveLoc([{ storage: 'mount', mount: 'inputs', path: '/inputs/a.png', virtualPath: 'mounts/inputs/a.png' }])
      await vi.waitFor(() => expect(root.textContent).toContain('/inputs/a.png'))
      expect(root.textContent).not.toContain('Show in folder')
      resolveCap({ nativeFolderChoice: false, reveal: true })
      await vi.waitFor(() => expect(root.textContent).toContain('Show in folder'))

      const failing = locationConnection(() => new Promise((res, rej) => {
        attempt++
        resolveLoc = res
        rejectLoc = rej
      }))
      const root2 = document.createElement('div')
      document.body.append(root2)
      const dispose2 = render(() => <AssetFileLocation compact connection={failing} backendUrl="http://example.test" digest={digest} project="studio" />, root2)
      try {
        rejectLoc(new Error('offline'))
        await vi.waitFor(() => expect(root2.querySelector('.dinkster-inline-problem')).not.toBeNull())
        const retry = root2.querySelector<HTMLButtonElement>('.dinkster-inline-problem button')!
        const before = attempt
        retry.click()
        expect(attempt).toBe(before + 1)
      } finally { dispose2(); root2.remove() }
    } finally {
      dispose()
      delete (window as unknown as { dinksterDesktop?: unknown }).dinksterDesktop
    }
  })
})
