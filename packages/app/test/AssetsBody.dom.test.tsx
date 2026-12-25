// @vitest-environment happy-dom

import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DinksterConnection, RequestFailure, fetchMediaBlob, type FetchLike } from '@dinkster/client'
import type { AssetView } from '../src/asset-view.js'
import { assetAccess } from './fixtures/asset-access.js'
import { assetView } from '../src/asset-content.js'
import { asConnectionId, createSignal as createCoreSignal, setLocale } from '@dinkster/core'
import { AssetsBody } from '../src/AssetsBody.js'
import { AssetEntrySelection } from '../src/asset-browser/rail.js'
import { AssetCard, AssetRow } from '../src/asset-browser/asset-tiles.js'
import { AssetImage } from '../src/asset-browser/asset-picture.js'
import { AssetPlaceMenu, AssetViewSwitch, assetSort, setAssetSort } from '../src/asset-browser/control-bar.js'
import { assetEntryOf } from '../src/asset-browser/collection-adapter.js'
import { ASSET_DRAG_TYPE, readAssetDrag } from '../src/asset-browser/drag.js'
import { invalidateOnConnectionLifecycle, invalidateOnLibraryChanged, invalidateOnMountsChanged } from '../src/data-invalidation.js'
import type { DinksterDesktopBridge } from '../src/desktop-bridge.js'
import '../src/locale.js'

function openInfo(root: HTMLElement) {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(20, 20, 100, 24)] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 100, 24))
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600)
  root.querySelector<HTMLButtonElement>('[aria-label="Info"]')!.click()
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
    }
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  delete window.dinksterDesktop
  vi.useRealTimers()
  document.body.replaceChildren()
  setAssetSort('newest')
  localStorage.clear()
  setLocale('en')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const stubConnection = <T extends object>(members: T): DinksterConnection => ({
  id: 'native',
  assetAuthority: assetAccess().assetAuthority,
  fetchAssetBlob(this: DinksterConnection, digest: string, signal: AbortSignal) {
    return fetchMediaBlob(assetView(this, digest)!.url, { signal }).then(result => result.blob)
  },
  uploadLimits: createCoreSignal(undefined),
  status: createCoreSignal('connected'),
  principalGeneration: { get: () => 0, subscribe: () => () => undefined },
  api: { identity: { authority: async () => ({ principalId: 'local', local: true, grants: { local: ['assets:write'] }, sessionId: null }) } },
  onEvent: () => () => undefined,
  onMountsChanged: () => () => undefined,
  onLibraryChanged: () => () => undefined,
  assetUrl: (digest: string) => `/assets/${digest}`,
  fetchAssetBytes: async () => new Uint8Array([1, 7, 3]).buffer,
  fetchAssetLocationDetails: async () => [],
  fetchMountSettings: async () => ({
    mounts: await (members as { listMounts: DinksterConnection['listMounts'] }).listMounts(),
    outputMount: 'output', mountChangesAllowed: false,
  }),
  ...members,
} as unknown as DinksterConnection)

/** The open place, as the place menu's button reads it: "Outputs", or "Outputs" then the open folder. */
const place = (root: Element) => root.querySelector('.asset-place') ? [...root.querySelectorAll('.asset-place .asset-place-name')].map((word) => word.textContent).join(' > ') : undefined
/** Opens a menu by its button and presses the item with this label. */
const choose = (trigger: Element | null, label: string) => {
  (trigger as HTMLButtonElement).click()
  const item = [...document.querySelectorAll<HTMLButtonElement>('.dinkster-menu-item')]
    .find((element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === label)
  if (!item) throw new Error(`no menu item ${label}`)
  item.click()
}
const choosePlace = (root: Element, label: string) => choose(root.querySelector('.asset-place .dinkster-menu-trigger'), label)
const chooseOption = (root: Element, label: string) => choose(root.querySelector('button[aria-label="Sort and options"]'), label)
const folderRows = (root: Element) => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-folder"]')]
const folderRow = (root: Element, name: string) => folderRows(root).find((row) => row.querySelector('.asset-folder-name')?.textContent === name)

describe('Assets dock body', () => {
  it.each([false, true])('keeps scan requests bounded after reconnect with selection %s', async (selected) => {
    vi.useFakeTimers()
    const requests: string[] = []
    let scanning = false
    let finished = false
    const digest = `blake3:${'a'.repeat(64)}`
    const entry = (name: string) => ({ virtualPath: `mounts/input/${name}`, name, digest, size: 7, mediaType: 'image/png', kind: 'media/image' })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:scan-preview')
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } }))
    const connection = new DinksterConnection({
      id: asConnectionId('native'), baseUrl: 'http://scan.test', clientId: 'test',
      fetchFn: async (url) => {
        const path = new URL(url).pathname
        requests.push(path)
        const payload = path === '/api/mounts' ? {
          mounts: [{ id: 'input', mode: 'read', state: scanning ? 'scanning' : 'ready', entryCount: finished ? 2 : 1,
            ...(scanning ? { scanProgress: { filesDone: 1, filesTotal: 2, bytesDone: 7, bytesTotal: 14, elapsedSeconds: 1 } } : {}) }],
          outputMount: 'input', mountChangesAllowed: false,
        } : path.endsWith('/entries') ? { entries: [entry('kept.png'), ...(finished ? [entry('discovered.png')] : [])] }
          : path === '/api/mounts/locations' ? { locations: [] }
          : path === '/api/models/settings' ? { locations: [], settings: { version: 1, locations: [], downloadLocation: null }, revision: '1', project: 'default', changesAllowed: false, restartRequired: false, pendingRemovals: [] }
          : path === '/api/assets/availability' ? { assets: [] }
          : path === '/api/assets/access' ? { assets: [{ digest, status: 'available' }] }
          : { principalId: 'local', local: true, grants: { local: ['assets:write'] }, sessionId: null }
        return new Response(JSON.stringify(payload))
      },
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.advanceTimersByTimeAsync(0)
      await vi.waitFor(() => expect(root.querySelector('[data-entry]')).not.toBeNull())
      if (selected) {
        root.querySelector<HTMLElement>('[data-entry]')!.click()
        await vi.advanceTimersByTimeAsync(0)
        expect(root.querySelector('.asset-preview')).not.toBeNull()
      }
      const preview = root.querySelector('.asset-preview')
      requests.length = 0
      scanning = true
      connection.invalidateMountSettings()
      invalidateOnConnectionLifecycle(connection, 'reconnect')
      await vi.advanceTimersByTimeAsync(0)
      for (let tick = 0; tick < 100; tick++) {
        invalidateOnMountsChanged(connection, true)
        await vi.advanceTimersByTimeAsync(100)
        if (selected) expect(root.querySelector('.asset-preview')).toBe(preview)
      }
      const count = (path: string) => requests.filter((request) => request === path).length
      expect(count('/api/mounts')).toBe(11)
      expect(count('/api/mounts/input/entries')).toBe(1)
      expect(count('/api/mounts/locations')).toBe(selected ? 1 : 0)
      expect(count('/api/models/settings')).toBe(0)
      expect(count('/api/assets/availability')).toBe(0)
      scanning = false; finished = true
      connection.invalidateMountSettings('refresh')
      invalidateOnMountsChanged(connection)
      await vi.advanceTimersByTimeAsync(1000)
      expect(root.textContent).toContain('discovered.png')
      if (selected) expect(root.querySelector('.asset-preview')).toBe(preview)
      expect(count('/api/mounts/locations')).toBe(selected ? 2 : 0)
      const settled = requests.length
      await vi.advanceTimersByTimeAsync(5000)
      expect(requests).toHaveLength(settled)
    } finally { dispose() }
  })

  it('imports media into the browsed folder, reveals it and refuses model weights and denied uploads', async () => {
    const limits = createCoreSignal<false | undefined>(undefined)
    const principal = createCoreSignal(0)
    let permitted = true
    let imported = false
    const uploadMediaAsset = vi.fn(async () => {
      imported = true
      return { digest: 'blake3:uploaded', name: 'clip.gif', mediaType: 'image/gif', size: 7 }
    })
    const connection = stubConnection({
      uploadLimits: limits,
      principalGeneration: principal,
      api: { identity: { authority: async () => ({ principalId: 'user', local: false, grants: { local: permitted ? ['assets:write'] : [] }, sessionId: null }) } },
      listMounts: async () => [{ id: 'pictures', mode: 'readwrite', state: 'ready' }],
      listMountEntries: async () => ({ entries: imported ? [{
        name: 'clip.gif', virtualPath: 'mounts/pictures/clip.gif', digest: 'blake3:uploaded', size: 7, mediaType: 'image/gif',
      }] : [] }),
      uploadMediaAsset, assetUrl: () => '',
    })
    const root = document.createElement('div'); document.body.append(root)
    const onImported = vi.fn()
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" onImported={onImported} />, root)
    const pick = (name: string, type: string, content = 'content') => {
      const input = root.querySelector<HTMLInputElement>('input[type="file"]')!
      Object.defineProperty(input, 'files', { configurable: true, value: [new File([content], name, { type })] })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-testid="assets-upload"]')).not.toBeNull())
      await vi.waitFor(() => expect(place(root)).toBe('pictures'))
      await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-testid="assets-upload"]')?.disabled).toBe(false))
      pick('weights.safetensors', '')
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('Model weights'))
      expect(uploadMediaAsset).not.toHaveBeenCalled()
      pick('clip.gif', '', 'GIF89a content')
      await vi.waitFor(() => expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('clip.gif'))
      expect(uploadMediaAsset).toHaveBeenCalledWith(expect.objectContaining({ name: 'clip.gif', type: '' }),
        expect.objectContaining({ kind: 'media/image', mediaType: 'image/gif', mount: 'pictures' }))
      expect(onImported).toHaveBeenCalledWith('clip.gif')
      expect(root.querySelector('[role="alert"]')).toBeNull()
      limits.set(false)
      expect(root.querySelector<HTMLButtonElement>('[data-testid="assets-upload"]')?.disabled).toBe(true)
      pick('other.png', 'image/png')
      expect(uploadMediaAsset).toHaveBeenCalledTimes(1)
      limits.set(undefined)
      permitted = false
      principal.set(1)
      await vi.waitFor(() => expect(root.querySelector('[data-testid="assets-upload"]')?.getAttribute('data-tooltip-label')).toBe('You do not have access.'))
      expect(root.querySelector<HTMLButtonElement>('[data-testid="assets-upload"]')?.disabled).toBe(true)
      pick('forbidden.png', 'image/png')
      expect(uploadMediaAsset).toHaveBeenCalledTimes(1)
    } finally { dispose() }
  })

  it('keeps a numbered filename ending when space is short and leaves short names whole', async () => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{ target, contentRect: new DOMRect(0, 0, 180.5, 20) } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      disconnect() {}
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: (text: string) => ({ width: text.length * 10 }),
    } as unknown as CanvasRenderingContext2D)
    const long = 'looks-renders-study-000074.png'
    const connection = stubConnection({
      listMounts: async () => [{ id: 'pictures', mode: 'read', state: 'ready' }],
      listMountEntries: async () => ({ entries: [long, 'tiny.png'].map((name) => ({
        name, virtualPath: `mounts/pictures/${name}`, digest: `blake3:${name}`, size: 7, mediaType: 'image/png',
      })) }),
      assetUrl: () => '',
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(2))
      root.querySelector<HTMLInputElement>('input[type="radio"][value="list"]')!.click()
      await vi.waitFor(() => expect([...root.querySelectorAll('.asset-row-name')].map((node) => node.textContent))
        .toEqual(['looks...000074.png', 'tiny.png']))
      expect(root.querySelector('.asset-row-name')?.getAttribute('data-tooltip-label')).toBe(long)
      expect(root.querySelectorAll('.asset-row-name')[1]?.hasAttribute('data-tooltip-label')).toBe(false)
    } finally { dispose() }
  })

  it('waits for discovery and files before replacing delayed loading, and retains files during refresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let discover!: () => void
    const discovery = new Promise<void>((resolve) => { discover = resolve })
    let release!: () => void
    let files = new Promise<void>((resolve) => { release = resolve })
    let refresh!: () => void
    let name = 'first.txt'
    const connection = stubConnection({
      listMounts: async () => { await discovery; return [{ id: 'input', mode: 'read', state: 'ready' }] },
      listMountEntries: async () => {
        await files
        return { entries: [{ virtualPath: `mounts/input/${name}`, name, digest: 'blake3:a', size: 7, mediaType: 'text/plain' }] }
      },
      onEvent: (callback: (event: { kind: string }) => void) => { refresh = () => callback({ kind: 'completed' }); return () => undefined },
      assetUrl: () => '',
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.advanceTimersByTimeAsync(199)
      expect(root.textContent).not.toContain('Loading assets')
      expect(root.textContent).not.toContain('No assets yet')
      await vi.advanceTimersByTimeAsync(1)
      expect(root.textContent).toContain('Loading assets')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(root.textContent).toContain('Loading assets')
      expect(root.textContent).not.toContain('Could not load assets')
      expect(root.querySelector('[data-testid="collection-retry"]')).toBeNull()
      discover()
      await vi.advanceTimersByTimeAsync(50)
      expect(root.querySelector('[data-testid="collection-entry"]')).toBeNull()
      release()
      await vi.advanceTimersByTimeAsync(300)
      expect(root.textContent).not.toContain('Loading assets')
      expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('first.txt')
      files = new Promise<void>((resolve) => { release = resolve })
      name = 'second.txt'
      refresh()
      await vi.advanceTimersByTimeAsync(500)
      expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('first.txt')
      expect(root.textContent).not.toContain('Loading assets')
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('second.txt')
      name = 'third.txt'
      invalidateOnLibraryChanged(connection, ['observation'])
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('third.txt')
    } finally { dispose() }
  })

  it('finishes unsettled entries reads before a current refresh, while new queries and principals supersede them', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const principal = createCoreSignal(0)
    const reads: { signal: AbortSignal | undefined; query: string | undefined; finish: (name: string) => void }[] = []
    const libraryListeners = new Set<(kinds: readonly string[]) => void>()
    const connection = stubConnection({
      principalGeneration: principal,
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready' }],
      listMountEntries: (_id: string, request: { signal?: AbortSignal; q?: string }) => new Promise((resolve) => {
        reads.push({ signal: request.signal, query: request.q, finish: (name) => resolve({ entries: [
          { virtualPath: `mounts/input/${name}`, name, size: 7, mediaType: 'text/plain' },
        ] }) })
      }),
      onLibraryChanged: (callback: (kinds: readonly string[]) => void) => { libraryListeners.add(callback); return () => libraryListeners.delete(callback) },
      assetUrl: () => '',
    })
    const publish = (kinds: readonly string[]) => {
      invalidateOnLibraryChanged(connection, kinds)
      for (const listener of libraryListeners) listener(kinds)
    }
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toHaveLength(1)
      for (let i = 0; i < 20; i++) {
        invalidateOnMountsChanged(connection)
        publish(['observation'])
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toHaveLength(1)
      expect(reads[0]!.signal?.aborted).toBe(false)
      reads[0]!.finish('outdated.txt')
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toHaveLength(2)
      expect(root.textContent).not.toContain('outdated.txt')
      reads[1]!.finish('current.txt')
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('current.txt')
      publish(['project', 'record', 'workflow'])
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toHaveLength(2)
      invalidateOnMountsChanged(connection)
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toHaveLength(3)
      const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
      search.value = 'fresh'
      search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      expect(reads[2]!.signal?.aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(120)
      expect(reads).toHaveLength(4)
      expect(reads[3]!.query).toBe('fresh')
      principal.update((value) => value + 1)
      await vi.advanceTimersByTimeAsync(0)
      expect(reads[3]!.signal?.aborted).toBe(true)
      expect(reads).toHaveLength(5)
      reads[2]!.finish('old-scope.txt')
      reads[3]!.finish('old-principal.txt')
      reads[4]!.finish('fresh.txt')
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('fresh.txt')
      expect(root.textContent).not.toContain('old-scope.txt')
      expect(root.textContent).not.toContain('old-principal.txt')
    } finally { dispose() }
  })

  it('opens the requested mount after discovery without overriding later source choices', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const connection = stubConnection({
      listMounts: async () => {
        await pending
        return [{ id: 'renders', mode: 'readwrite', state: 'ready' }, { id: 'plates', mode: 'read', state: 'ready' }]
      },
      listMountEntries: async (id: string) => ({ entries: id === 'renders' ? [{ virtualPath: 'mounts/renders/render.txt', name: 'render.txt', digest: 'blake3:a', size: 7, mediaType: 'text/plain' }] : [] }),
      assetUrl: () => '',
    })
    const [focus, setFocus] = createSignal({ mountId: 'plates' })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" mountFocus={focus()} />, root)
    try {
      finish()
      await vi.waitFor(() => expect(place(root)).toBe('plates'))
      expect(root.querySelector('[data-testid="collection-entry"]')).toBeNull()
      setFocus({ mountId: 'renders' })
      await vi.waitFor(() => expect(root.querySelector('[data-testid="collection-entry"]')?.textContent).toContain('render.txt'))
      choosePlace(root, 'All')
      await vi.waitFor(() => expect(place(root)).toBe('All'))
      setFocus({ mountId: 'renders' })
      await vi.waitFor(() => expect(place(root)).toBe('renders'))
    } finally { dispose() }
  })

  it('offers mounted media as project/backend-tagged drags, but not non-media files', async () => {
    const assets = [
      { digest: `blake3:${'a'.repeat(64)}`, name: 'song.wav', mediaType: 'audio/wav', size: 42, virtualPath: 'mounts/input/song.wav' },
      { digest: `blake3:${'c'.repeat(64)}`, name: 'notes.txt', mediaType: 'text/plain', size: 126, virtualPath: 'mounts/input/notes.txt' },
    ]
    const connection = stubConnection({
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready' }], assetUrl: () => '',
      listMountEntries: async () => ({ entries: assets }),
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" baseUrl="http://engine.test" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(2))
      const row = (name: string) => [...root.querySelectorAll<HTMLElement>('[data-testid="collection-entry"]')].find((entry) => entry.textContent?.includes(name))!
      expect(row('notes.txt').getAttribute('draggable')).toBe('false')
      expect(row('song.wav').getAttribute('draggable')).toBe('true')
      const transfer = new Map<string, string>()
      const event = new Event('dragstart', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: { clearData: () => transfer.clear(), setData: (type: string, value: string) => transfer.set(type, value) } })
      row('song.wav').dispatchEvent(event)
      expect(readAssetDrag(transfer.get(ASSET_DRAG_TYPE)!)).toEqual({ project: 'default', baseUrl: 'http://engine.test', asset: assets[0] })
    } finally { dispose() }
  })

  it('shows source pixels, video duration only on the grid picture, and duration and age on rows', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const sizes: Record<string, string> = { '/api/assets/blake3%3Aa/thumbnail': '1024x256', '/api/assets/blake3%3Ab/thumbnail': '320x800', '/api/assets/blake3%3Ac/thumbnail': '1920x1080' }
    vi.stubGlobal('fetch', async (url: string) => new Response(new Uint8Array([1]), { headers: {
      'content-type': 'image/webp', 'X-Dinkster-Source-Size': sizes[url]!,
      ...(url.includes('3Ac') ? { Duration: '72' } : {}),
    } }))
    const connection = stubConnection({
      assetUrl: (digest: string) => `/api/assets/${encodeURIComponent(digest)}`,
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready' }],
      listMountEntries: async () => ({ entries: [
        { virtualPath: 'mounts/input/landscape/picture.png', name: 'picture.png', digest: 'blake3:a', size: 7, mediaType: 'image/png', modifiedAt: 1700000000 },
        { virtualPath: 'mounts/input/portrait/picture.png', name: 'picture.png', digest: 'blake3:b', size: 9, mediaType: 'image/png', modifiedAt: 0 },
        { virtualPath: 'mounts/input/motion.mp4', name: 'motion.mp4', digest: 'blake3:c', size: 42, mediaType: 'video/mp4' },
      ] }),
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    const facts = (selector: string) => [...root.querySelectorAll(selector)].map((node) => node.textContent)
    try {
      await vi.waitFor(() => expect(facts('.asset-card-fact')).toEqual(['1024\u00d7256', '320\u00d7800', '1920\u00d71080']))
      expect(facts('.asset-picture-length')).toEqual(['1:12'])
      const duration = root.querySelector('.asset-card .dinkster-visually-hidden')!
      expect(duration.textContent).toBe('1:12')
      expect(duration.closest('[aria-hidden="true"]')).toBeNull()
      expect(root.querySelectorAll('.asset-card img')).toHaveLength(3)
      expect(root.querySelector('[data-testid="asset-selection-summary"]')).toBeNull()
      root.querySelector<HTMLInputElement>('input[type="radio"][value="list"]')!.click()
      await vi.waitFor(() => expect(facts('.asset-row-facts')).toEqual(['1024\u00d7256', '320\u00d7800', '1920\u00d71080, 1:12']))
      const times = [...root.querySelectorAll<HTMLTimeElement>('.asset-row time')].map((node) => node.dateTime)
      expect(times).toEqual(['2023-11-14T22:13:20.000Z', '1970-01-01T00:00:00.000Z'])
      root.querySelector('.asset-row img')!.dispatchEvent(new Event('error'))
      await vi.waitFor(() => expect(root.querySelectorAll('.asset-row img')).toHaveLength(2))
      expect(facts('.asset-row-facts')).toEqual(['1024\u00d7256', '320\u00d7800', '1920\u00d71080, 1:12'])
    } finally { dispose() }
  })

  it('widens an empty search from this folder to subfolders and then all mounts without dropping the name', async () => {
    const connection = stubConnection({
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready' }, { id: 'output', mode: 'readwrite', state: 'ready' }],
      listMountEntries: async (mount: string | undefined, request: { q?: string }) => ({ entries: mount === undefined && request.q === 'distant'
        ? [{ virtualPath: 'mounts/input/distant.bin', name: 'distant.bin', digest: 'blake3:a', size: 7, mediaType: 'application/octet-stream' }]
        : [] }),
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    const click = (text: string) => [...root.querySelectorAll<HTMLElement>('button, label')].find((element) => element.textContent === text)!.click()
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('No assets yet'))
      choosePlace(root, 'Outputs')
      chooseOption(root, 'Include subfolders')
      const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
      search.value = 'distant'; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(root.textContent).toContain('Search with subfolders'))
      click('Search with subfolders')
      await vi.waitFor(() => expect(root.textContent).toContain('Search all mounts'))
      expect(place(root)).toBe('Outputs')
      root.querySelector<HTMLButtonElement>('button[aria-label="Sort and options"]')!.click()
      expect([...document.querySelectorAll('.dinkster-menu-item[aria-checked="true"]')].map((item) => item.textContent?.trim())).toContain('Include subfolders')
      root.querySelector<HTMLButtonElement>('button[aria-label="Sort and options"]')!.click()
      click('Search all mounts')
      await vi.waitFor(() => expect(root.textContent).toContain('distant.bin'))
      expect(search.value).toBe('distant')
      expect(place(root)).toBe('All')
      search.value = 'absent'; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(root.textContent).toContain('No matching assets'))
      expect(root.querySelector('[data-collection-state="no-match"] button')).toBeNull()
      search.value = ''; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(root.textContent).toContain('No assets yet'))
      expect(root.textContent).not.toContain('No indexed assets')
    } finally { dispose() }
  })

  it('opens on files in available non-model mounts and keeps scope and depth explicit while scrolling', async () => {
    const requests: URL[] = []
    const mounts = [
      { id: 'input', mode: 'read', state: 'ready', entryCount: 2 },
      { id: 'output', mode: 'readwrite', state: 'ready', entryCount: 121 },
      { id: 'models', mode: 'read', state: 'ready', kind: 'model/checkpoint', entryCount: 5 },
      { id: 'missing', mode: 'read', state: 'failed', entryCount: 20 },
    ]
    const entry = (name: string) => ({ virtualPath: `mounts/output/${name}`, name, digest: 'blake3:a', size: 7, mediaType: 'application/octet-stream', modifiedAt: 1700000000 })
    const connection = new DinksterConnection({
      id: asConnectionId('native'), baseUrl: 'http://native', clientId: 'test',
      fetchFn: async (url) => {
        const request = new URL(url); requests.push(request)
        if (request.pathname === '/api/mounts') return new Response(JSON.stringify({ mounts, outputMount: 'output', activeOutputMount: 'output', mountChangesAllowed: false }))
        const page = request.searchParams.get('cursor') === 'last' ? { entries: [entry('last.bin')], total: 121 }
          : request.searchParams.has('cursor') ? { entries: Array.from({ length: 60 }, (_, index) => entry(`middle-${index}.bin`)), cursor: 'last', total: 121 }
          : request.pathname.includes('/output/') ? { entries: [entry('direct.bin')], total: 1,
            folders: request.searchParams.get('path') === '' && !request.searchParams.has('q') ? ['photos', 'empty', 'unknown'] : [],
            folderCounts: { photos: 3, empty: 0, unknown: '4' } }
            : { entries: Array.from({ length: 60 }, (_, index) => entry(`newest-${index}.bin`)), cursor: 'more', total: 121 }
        return new Response(JSON.stringify(page))
      },
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelectorAll('[data-entry]')).toHaveLength(60))
      const first = requests.find((request) => request.pathname === '/api/mounts/entries')!
      expect(first.searchParams.getAll('mount')).toEqual(['input', 'output'])
      expect(first.searchParams.get('sort')).toBe('newest')
      expect(first.searchParams.get('limit')).toBe('60')
      expect(first.searchParams.get('folders')).toBe('true')
      expect(place(root)).toBe('All')
      const boundary = root.querySelectorAll<HTMLElement>('[data-entry]')[59]!
      boundary.focus()
      const viewport = root.querySelector<HTMLElement>('[data-testid="collection-items"]')!
      Object.defineProperties(viewport, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } })
      viewport.scrollTop = 800; viewport.dispatchEvent(new Event('scroll'))
      await vi.waitFor(() => expect(root.querySelectorAll('[data-entry]')).toHaveLength(120))
      viewport.dispatchEvent(new Event('scroll'))
      await vi.waitFor(() => expect(requests.filter((request) => request.searchParams.get('cursor') === 'last')).toHaveLength(1))
      expect(root.textContent).not.toContain('last.bin')
      expect(document.activeElement).toBe(boundary)
      boundary.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('middle-0.bin'))
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('last.bin'))
      root.querySelector<HTMLButtonElement>('.asset-place .dinkster-menu-trigger')!.click()
      const places = [...document.querySelectorAll('.dinkster-menu-item')].map((item) => item.getAttribute('aria-label') ?? item.textContent?.trim())
      expect(places).toEqual(['All', 'Inputs', 'Outputs'])
      root.querySelector<HTMLButtonElement>('.asset-place .dinkster-menu-trigger')!.click()
      choosePlace(root, 'Outputs')
      await vi.waitFor(() => expect(root.textContent).toContain('direct.bin'))
      expect(requests.at(-1)?.pathname).toBe('/api/mounts/output/entries')
      expect(requests.at(-1)?.searchParams.get('recursive')).toBe('true')
      await vi.waitFor(() => expect(folderRows(root).map((row) => row.textContent)).toEqual(['photos3', 'empty0', 'unknown']))
      chooseOption(root, 'Include subfolders')
      await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('recursive')).toBe('false'))
      const search = root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
      search.value = 'direct'; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('q')).toBe('direct'))
      expect(requests.at(-1)?.searchParams.get('recursive')).toBe('false')
      await vi.waitFor(() => expect(folderRows(root)).toHaveLength(0))
      chooseOption(root, 'Include subfolders')
      await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('recursive')).toBe('true'))
      expect(requests.at(-1)?.searchParams.get('q')).toBe('direct')
      chooseOption(root, 'Name')
      await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('sort')).toBe('name'))
      // The panel's order is stored once and read by every assets surface.
      expect(assetSort()).toBe('name')
      expect(localStorage.getItem('dinkster.assetsPanel.sort.v1')).toBe('name')
      expect(requests.at(-1)?.searchParams.get('q')).toBe('direct')
      search.value = ''; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(folderRow(root, 'photos')).toBeDefined())
      folderRow(root, 'photos')!.click()
      await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('path')).toBe('photos'))
      expect(place(root)).toBe('Outputs > photos')
      choosePlace(root, 'Outputs')
      await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('path')).toBe(''))
      expect(place(root)).toBe('Outputs')
    } finally { dispose() }
  })

  it.each(['accepted', 'closed', 'late-body', 'stale-connection'])(
    'loads card and detail image bodies without publishing stale local URLs: %s', async (scenario) => {
      const digest = `blake3:${'a'.repeat(64)}`
      let finish!: () => void
      const body = new Promise<ArrayBuffer>((resolve) => { finish = () => resolve(new Uint8Array([17, 31, 7]).buffer) })
      const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:image-${createUrl.mock.calls.length}`)
      const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
      const fetchAsset = vi.fn(async () => new Response(await body, { headers: { 'content-type': 'image/png' } }))
      vi.stubGlobal('fetch', fetchAsset)
      const connection = stubConnection({
        // Each scenario is its own engine, so none reuses another's cached card picture.
        assetUrl: (digest: string) => `http://${scenario}.test/api/assets/${encodeURIComponent(digest)}`,
        listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready' }],
        listMountEntries: async () => ({ entries: [{ virtualPath: 'mounts/input/a.png', name: 'a.png', digest, size: 3, mediaType: 'image/png', kind: 'media/image' }] }),
      })
      const [selected, setSelected] = createSignal(connection)
      const root = document.createElement('div'); document.body.append(root)
      const dispose = render(() => <AssetsBody connection={selected()} backendId="native" />, root)
      let closed = false
      try {
        await vi.waitFor(() => expect(fetchAsset).toHaveBeenCalledTimes(1))
        expect(root.querySelector('[data-testid="asset-selection-summary"]')).toBeNull()
        root.querySelector<HTMLElement>('[data-testid="collection-entry"]')!.click()
        await vi.waitFor(() => expect(fetchAsset).toHaveBeenCalledTimes(2))
        expect(root.querySelector('.collection-content [data-testid="asset-selection-summary"]')).not.toBeNull()
        expect(root.querySelectorAll('img')).toHaveLength(0)
        if (scenario === 'closed' || scenario === 'late-body') { dispose(); closed = true }
        if (scenario === 'stale-connection') setSelected(stubConnection({ assetUrl: () => '/other', listMounts: async () => [] }))
        expect(createUrl).not.toHaveBeenCalled()
        finish()
        if (scenario === 'accepted') {
          await vi.waitFor(() => expect(root.querySelectorAll('img')).toHaveLength(2))
          const card = root.querySelector<HTMLImageElement>('.asset-card img')!.src
          const image = root.querySelector<HTMLImageElement>('.asset-preview')!
          Object.defineProperties(image, { naturalWidth: { value: 640 }, naturalHeight: { value: 480 } })
          image.dispatchEvent(new Event('load'))
          expect(root.querySelector('[data-testid="asset-preview-caption"]')?.textContent).toBe('640\u00d7480')
          openInfo(root)
          const details = root.querySelector('[data-testid="asset-rail-details"]')!
          expect(details.textContent).toContain('PNG image')
          expect(details.textContent).toContain('mounts/input/a.png')
          root.querySelector<HTMLInputElement>('input[type="radio"][value="list"]')!.click()
          expect(localStorage.getItem('dinkster.assetsPanel.view.v1:all')).toBe('list')
          expect(root.querySelector('.asset-selection-area .asset-preview')).toBe(image)
          const blob = createUrl.mock.calls[0]![0] as Blob
          expect(blob.type).toBe('image/png')
          expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([17, 31, 7])
          dispose(); closed = true
          // The card's picture stays in the shared preview cache for the next card that shows this file.
          const created = createUrl.mock.results.map((result) => result.value as string)
          expect(created).toContain(card)
          expect(new Set(revokeUrl.mock.calls.map(([url]) => url))).toEqual(new Set(created.filter((url) => url !== card)))
        } else {
          await Promise.resolve(); await Promise.resolve()
          expect(createUrl).not.toHaveBeenCalled()
        }
        expect(root.querySelectorAll('img')).toHaveLength(0)
      } finally { finish(); if (!closed) dispose() }
    },
  )

  it('keeps available mounts for a null output and offers one configuration link', async () => {
    const connection = new DinksterConnection({
      id: asConnectionId('native'), baseUrl: 'http://native', clientId: 'test',
      fetchFn: async (url) => new Response(JSON.stringify(String(url).endsWith('/api/mounts')
        ? { mounts: [{ id: 'inputs', mode: 'read', state: 'ready', entryCount: 1 }], outputMount: null, activeOutputMount: null, mountChangesAllowed: false }
        : { entries: [] })),
    })
    const root = document.createElement('div'); document.body.append(root)
    const opened = vi.fn()
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" onOpenStorage={opened} />, root)
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-testid="assets-output-unconfigured"]')?.textContent).toBe('No output mount is set.Storage'))
      expect(place(root)).toBe('inputs')
      const links = [...root.querySelectorAll<HTMLButtonElement>('[data-testid="assets-output-unconfigured"] button')]
      expect(links).toHaveLength(1); links[0]!.click()
      expect(opened).toHaveBeenCalledOnce()
    } finally { dispose() }
  })

  it('browses a single mount through its folder rows and goes back up by its place words or the place menu', async () => {
    const requests: { mount: string | undefined; path?: string; recursive?: boolean; folders?: boolean }[] = []
    const connection = stubConnection({
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready' }],
      listMountEntries: async (mount: string | undefined, request: { path?: string; recursive?: boolean; folders?: boolean }) => {
        requests.push({ mount, ...request })
        const folders = ({ '': ['nested', 'b', 'c', 'd', 'e'], nested: ['middle'], 'nested/middle': ['leaf'] } as Record<string, string[]>)[request.path ?? ''] ?? []
        return { entries: [], folders, folderCounts: Object.fromEntries(folders.map((name) => [name, 1])) }
      },
      assetUrl: () => '',
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.waitFor(() => expect(folderRow(root, 'nested')).toBeDefined())
      expect(place(root)).toBe('Inputs')
      expect(folderRows(root).map((row) => row.textContent)).toEqual(['nested1', 'b1', 'c1', 'd1', 'e1'])
      expect(root.querySelector('.dinkster-resize-handle')).toBeNull()
      expect(requests.at(-1)).toMatchObject({ mount: 'input', path: '', recursive: true, folders: true })
      folderRow(root, 'nested')!.click()
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ mount: 'input', path: 'nested', recursive: true }))
      await vi.waitFor(() => expect(folderRow(root, 'middle')?.textContent).toBe('middle1'))
      folderRow(root, 'middle')!.click()
      await vi.waitFor(() => expect(folderRow(root, 'leaf')).toBeDefined())
      expect(place(root)).toBe('Inputs > nested > middle')
      const word = (label: string) => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-place-word"]')].find((button) => button.textContent === label)
      expect(word('middle')).toBeUndefined()
      word('nested')!.click()
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ mount: 'input', path: 'nested' }))
      expect(place(root)).toBe('Inputs > nested')
      word('Inputs')!.click()
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ mount: 'input', path: '' }))
      expect(place(root)).toBe('Inputs')
      folderRow(root, 'nested')!.click()
      await vi.waitFor(() => expect(place(root)).toBe('Inputs > nested'))
      choosePlace(root, 'Inputs')
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ mount: 'input', path: '' }))
      expect(place(root)).toBe('Inputs')
    } finally { dispose() }
  })

  it('waits for complete folder discovery and resumes after a transient failure', async () => {
    vi.useFakeTimers()
    const listMounts = vi.fn()
      .mockResolvedValueOnce([{ id: 'input', mode: 'read', state: 'scanning', entryCount: 4,
        scanProgress: { filesDone: 4, filesTotal: 10, bytesDone: 28, bytesTotal: 70, elapsedSeconds: 1 } }])
      .mockRejectedValueOnce(new Error('temporary mount listing failure'))
      .mockResolvedValueOnce([{ id: 'input', mode: 'read', state: 'pending' }])
      .mockResolvedValue([{ id: 'input', mode: 'read', state: 'ready', entryCount: 10 }])
    const connection = stubConnection({ listMounts, assetUrl: () => '', listMountEntries: async () => ({ entries: [
      { virtualPath: 'mounts/input/indexed.bin', name: 'indexed.bin', size: 7, mediaType: 'application/octet-stream' },
    ] }) })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('Loading assets'))
      expect(root.textContent).not.toContain('indexed.bin')
      expect(root.textContent).not.toContain('Inputs: Scanning 4 of 10 files')
      await vi.advanceTimersByTimeAsync(1000)
      expect(root.querySelector('[data-testid="assets-error"]')?.textContent).toContain('Could not load assets')
      expect(root.textContent).not.toContain('temporary mount listing failure')
      expect(root.textContent).not.toContain('indexed.bin')
      await vi.advanceTimersByTimeAsync(1000)
      expect(root.textContent).toContain('Could not load assets')
      expect(root.textContent).not.toContain('indexed.bin')
      await vi.advanceTimersByTimeAsync(1000)
      await vi.waitFor(() => expect(root.textContent).toContain('indexed.bin'))
      expect(root.textContent).not.toContain('Scanning 4 of 10 files')
      expect(root.querySelector('[data-testid="assets-error"]')).toBeNull()
    } finally { dispose() }
  })

  it('re-discovers sources on a backend switch and ignores a stale discovery response', async () => {
    let release!: (mounts: readonly { id: string; mode: 'read'; state: string }[]) => void
    const first = stubConnection({ listMounts: () => new Promise((resolve) => { release = resolve }) })
    const second = stubConnection({ listMounts: async () => [{ id: 'second', mode: 'read', state: 'ready' }], listMountEntries: async () => ({ entries: [] }), assetUrl: () => '' })
    const [current, setCurrent] = createSignal(first)
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={current()} backendId="native" />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('Loading assets'))
      expect(root.querySelector('[data-testid="collection-search"]')).not.toBeNull()
      expect(root.querySelector('button[aria-label="Sort files"]')).not.toBeNull()
      expect(root.querySelector('.asset-place .dinkster-menu-trigger')).not.toBeNull()
      setCurrent(second)
      await vi.waitFor(() => expect(place(root)).toBe('second'))
      expect(root.textContent).not.toContain('Loading assets')
      release([{ id: 'first', mode: 'read', state: 'ready' }])
      await Promise.resolve(); await Promise.resolve()
      expect(place(root)).toBe('second')
    } finally { dispose() }
  })

  it('reports mount discovery failures and retries without offering local catalog assets', async () => {
    const listMounts = vi.fn().mockRejectedValueOnce(new Error('mount catalog offline')).mockResolvedValue([{ id: 'input', mode: 'read', state: 'ready' }])
    const connection = stubConnection({ listMounts, listMountEntries: async () => ({ entries: [] }), assetUrl: () => '' })
    const [current, setCurrent] = createSignal(connection)
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={current()} backendId="native" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-testid="assets-error"]')?.textContent).toContain('Could not load assets'))
      expect(root.querySelector('[data-testid="collection-panel"]')).not.toBeNull()
      expect(root.querySelector('[data-testid="collection-search"]')).not.toBeNull()
      expect(root.querySelector('[data-testid="asset-kind"]')).not.toBeNull()
      expect(root.querySelector('.asset-view-switch')).not.toBeNull()
      expect(root.textContent).not.toContain('mount catalog offline')
      expect(root.textContent).not.toContain('No assets yet')
      root.querySelector<HTMLButtonElement>('[data-testid="assets-retry"]')!.click()
      await vi.waitFor(() => expect(place(root)).toBe('Inputs'))
      expect(root.querySelector('[data-testid="assets-error"]')).toBeNull()
      setCurrent(stubConnection({ listMounts: async () => { throw new RequestFailure('GET', '/api/mounts/settings', 403, 'private mount diagnostic') } }))
      await vi.waitFor(() => expect(root.querySelector('[data-testid="assets-error"]')?.textContent).toBe('You do not have access to assets'))
      expect(root.querySelector('[data-testid="assets-error"] button')).toBeNull()
      expect(root.textContent).not.toContain('private mount diagnostic')
      expect(root.textContent).not.toContain('No assets yet')
    } finally { dispose() }
  })

  it('reports a mount listing failure rather than displaying an empty collection', async () => {
    const connection = stubConnection({ listMounts: async () => [{ id: 'broken', mode: 'read', state: 'ready' }, { id: 'other', mode: 'read', state: 'ready' }], listMountEntries: async () => { throw new Error('index unavailable') }, assetUrl: () => '' })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-collection-state="error"]')?.textContent).toContain('Could not load assets'))
      expect(root.textContent).not.toContain('index unavailable')
      expect(root.querySelector('[data-testid="collection-retry"]')).not.toBeNull()
      expect(root.querySelector('[role="tablist"]')).toBeNull()
      choosePlace(root, 'broken')
      await vi.waitFor(() => expect(place(root)).toBe('broken'))
      await vi.waitFor(() => expect(root.querySelector('[data-collection-state="error"]')?.textContent).toContain('Could not load assets'))
    }
    finally { dispose() }
  })
})

describe('Models in the Assets panel', () => {
  it('lists the models of every model folder with their types above them, and a type narrows the list', async () => {
    const files: Record<string, readonly [string, number][]> = {
      'library-lora': [['detail.safetensors', 150_000], ['grain.safetensors', 90_000]],
      'library-checkpoint': [['base.safetensors', 6_500_000_000]],
      'library-vae': [],
    }
    const listMountEntries = vi.fn(async (mount: string | undefined, request?: { readonly mountIds?: readonly string[] }) => {
      const selected = mount !== undefined ? [mount] : (request?.mountIds ?? Object.keys(files))
      return {
        entries: selected.flatMap((id) => (files[id] ?? []).map(([name, size]) => ({
          virtualPath: `mounts/${id}/${name}`, name, size, digest: `blake3:${String(size).padStart(64, '0')}`, mediaType: 'application/octet-stream',
          kind: id === 'library-lora' ? 'model/lora' : id === 'library-vae' ? 'model/vae' : 'model/checkpoint',
          modifiedAt: ({ 'grain.safetensors': 1700000900, 'base.safetensors': 1700000500 } as Record<string, number>)[name] ?? 1700000000,
        }))),
      }
    })
    const connection = stubConnection({
      listMounts: async () => [
        { id: 'input', mode: 'read', state: 'ready' },
        ...Object.keys(files).map((id) => ({ id, mode: 'read', state: 'ready', kind: id === 'library-lora' ? 'model/lora' : id === 'library-vae' ? 'model/vae' : 'model/checkpoint' })),
      ],
      fetchModelSettings: async () => ({ locations: [{ id: 'library', path: '/models', mode: 'read', visibility: 'always-on', enabled: true, active: true, mounts: Object.keys(files) }],
        settings: { version: 1, downloadLocation: null, locations: [] }, revision: '1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }),
      listMountEntries,
      principalGeneration: { get: () => 0, subscribe: () => () => undefined },
      assetUrl: () => '',
    })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetsBody connection={connection} backendId="native" />, root)
    const names = () => [...root.querySelectorAll('.asset-models .dinkster-model-name')].map((node) => node.textContent)
    try {
      await vi.waitFor(() => expect(root.querySelector('[data-kind="models"]')).not.toBeNull())
      const strip = root.querySelector('.asset-kinds')!
      expect(strip.compareDocumentPosition(root.querySelector('.asset-control-row')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(root.querySelector('[data-kind="all"]')?.textContent).toBe('')
      root.querySelector<HTMLButtonElement>('[data-kind="models"]')!.click()
      await vi.waitFor(() => expect(names()).toEqual(['base.safetensors', 'detail.safetensors', 'grain.safetensors']))
      expect(root.querySelector<HTMLInputElement>('[data-testid="asset-models-search"]')?.placeholder).toBe('Search models')
      expect(place(root)).toBe('All models')
      expect(root.querySelector('.asset-kinds')!.compareDocumentPosition(root.querySelector('.asset-control-row')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(root.querySelector('[data-kind="models"]')?.textContent).toBe('')
      expect(root.querySelector('.asset-view-switch')).toBeNull()
      expect(folderRows(root).map((row) => row.textContent)).toEqual(['Checkpoints1', 'LoRAs2'])
      expect([...root.querySelectorAll('.asset-models .dinkster-row-copy .dinkster-metadata')].map((node) => node.textContent))
        .toEqual(['Checkpoint, 6.1 GB', 'LoRA, 146 KB', 'LoRA, 87.9 KB'])
      const loads = listMountEntries.mock.calls.length
      folderRow(root, 'LoRAs')!.click()
      await vi.waitFor(() => expect(names()).toEqual(['detail.safetensors', 'grain.safetensors']))
      expect(place(root)).toBe('All models > LoRAs')
      expect(folderRows(root)).toHaveLength(0)
      expect(listMountEntries.mock.calls.length).toBe(loads)
      root.querySelector<HTMLButtonElement>('[data-testid="asset-place-word"]')!.click()
      await vi.waitFor(() => expect(names()).toHaveLength(3))
      expect(place(root)).toBe('All models')
      folderRow(root, 'LoRAs')!.click()
      await vi.waitFor(() => expect(names()).toHaveLength(2))
      choosePlace(root, 'All models')
      await vi.waitFor(() => expect(names()).toHaveLength(3))
      chooseOption(root, 'Newest first')
      await vi.waitFor(() => expect(names()).toEqual(['grain.safetensors', 'base.safetensors', 'detail.safetensors']))
      chooseOption(root, 'Name')
      await vi.waitFor(() => expect(names()).toEqual(['base.safetensors', 'detail.safetensors', 'grain.safetensors']))
      const search = root.querySelector<HTMLInputElement>('[data-testid="asset-models-search"]')!
      search.value = 'grain'; search.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await vi.waitFor(() => expect(names()).toEqual(['grain.safetensors']))
      expect(folderRows(root).map((row) => row.textContent)).toEqual(['LoRAs1'])
    } finally { dispose() }
  })
})

describe('Shared asset selection', () => {
  it.each(['selection', 'engine', 'unchanged'])('keeps hide and Show scoped with %s selection context', async (change) => {
    const item = (name: string) => assetEntryOf({ id: name, name, kind: 'model/checkpoint', digest: `blake3:${'a'.repeat(64)}`,
      virtualPath: `mounts/models/${name}`, rawRef: { digest: `blake3:${'a'.repeat(64)}`, virtualPath: `mounts/models/${name}` }, source: { id: 'mount:models', label: 'Models' } })
    let finish!: () => void
    const first = { api: { models: { hideModel: async () => { await new Promise<void>((resolve) => { finish = resolve }); return {
      hiddenModels: [{ name: 'first.safetensors', kind: 'model/checkpoint', identities: ['local-file-identity'] }],
    } as never }, unhideModel: vi.fn().mockResolvedValue({}) } }, assetUrl: () => '', assetTransport: undefined, fetchAssetLocationDetails: async () => [], principalGeneration: { get: () => 0, subscribe: () => () => {} }, onMountsChanged: () => () => {} }
    const second = { ...first, api: { models: { ...first.api.models, hideModel: vi.fn() } } }
    const [connection, setConnection] = createSignal(first)
    const [entry, setEntry] = createSignal(item('first.safetensors'))
    const changed = vi.fn()
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetEntrySelection entry={entry()} adapters={[]} backendId="native" connection={connection() as unknown as DinksterConnection} visibilityConnection={connection()} backendUrl="" onVisibilityChanged={changed} />, root)
    try {
      const button = () => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="model-visibility-action"] button')].find((row) => row.textContent === 'Hide in this project')!
      button().click()
      expect(button().disabled).toBe(true)
      expect(button().getAttribute('aria-busy')).toBe('true')
      if (change === 'engine') setConnection(second)
      else if (change === 'selection') setEntry(item('second.safetensors'))
      finish(); await Promise.resolve(); await Promise.resolve()
      if (change === 'unchanged') {
        expect(root.textContent).toContain('Hidden in this project: first.safetensors')
        expect(root.querySelector('.dinkster-confirmation')).toBeNull()
        expect(button()).toBeUndefined()
        ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((row) => row.textContent === 'Show')!.click()
        await Promise.resolve(); await Promise.resolve()
        expect(button()).toBeDefined()
        expect(first.api.models.unhideModel).toHaveBeenCalledWith('local-file-identity')
        return
      }
      expect(changed).not.toHaveBeenCalled()
      expect(root.textContent).not.toContain('Hidden in this project:')
      expect(second.api.models.hideModel).not.toHaveBeenCalled()
    } finally { dispose() }
  })

  it.each([false, true])('keeps produced-output provenance and server paths with native reveal %s', async (reveal) => {
    const digest = `blake3:${'d'.repeat(64)}`
    const item = { id: 'kept', digest, name: 'kept.bin', size: 7, mediaType: 'application/octet-stream', virtualPath: 'mounts/output/kept.bin', source: { id: 'mount:output', label: 'output' },
      details: [{ label: 'Job', text: 'output-job' }, { label: 'Node', text: 'save-node' }] }
    const revealFile = vi.fn().mockResolvedValue(undefined)
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: false, reveal }), revealFile } as unknown as DinksterDesktopBridge
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    const connection = stubConnection({ fetchAssetLocationDetails: async () => [{ storage: 'mount', mount: 'output', virtualPath: 'mounts/output/kept.bin', path: '/server/output/kept.bin' }] })
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <AssetEntrySelection entry={assetEntryOf(item)} adapters={[]} backendId="remote" connection={connection} backendUrl="http://remote.test:3639" backendLabel="Render workstation" />, root)
    try {
      openInfo(root)
      await vi.waitFor(() => expect(root.textContent).toContain('/server/output/kept.bin'))
      expect(root.textContent).not.toContain('not necessarily this computer')
      expect(root.querySelector('[data-testid="asset-rail-details"]')?.textContent).toContain('output-job')
      expect(root.textContent).not.toContain('Copy path')
      const terms = [...root.querySelectorAll('.asset-rail-details dt')].map((term) => term.textContent)
      expect(terms.indexOf('Checksum')).toBe(terms.indexOf('Virtual path') + 1)
      expect(terms.indexOf('File location')).toBe(terms.indexOf('Checksum') + 1)
      root.querySelector<HTMLButtonElement>('.asset-file-location-path .dinkster-path-field > button')!.click()
      root.querySelector<HTMLButtonElement>('[data-path] button')!.click()
      await vi.waitFor(() => expect(copy).toHaveBeenCalledWith('/server/output/kept.bin'))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      const button = [...root.querySelectorAll('button')].find((button) => button.textContent === 'Show in folder')
      if (reveal) {
        expect(button).toBeDefined()
        await vi.waitFor(() => expect(button!.disabled).toBe(false))
        button!.click()
        await vi.waitFor(() => expect(revealFile).toHaveBeenCalledWith('http://remote.test:3639/', { digest, scope: 'local', project: 'default' }, { storage: 'mount', virtualPath: 'mounts/output/kept.bin' }))
      }
      else expect(button).toBeUndefined()
    } finally { dispose() }
  })
})

describe('Options of the shared card, row and control bar', () => {
  let nextPreview = 0
  const access = (url: string, authority = new AbortController(), transport?: FetchLike): AssetView => ({
    key: `preview:${nextPreview++}:${url}`, url, transport, signal: authority.signal,
    current: () => !authority.signal.aborted,
    blob: async (signal) => (await fetchMediaBlob(url, { signal, fetchFn: transport })).blob,
    bytes: async () => new ArrayBuffer(0),
  })
  const picture = (name: string, kind: string, size: number, modifiedAt = 1700000000) => assetEntryOf({ id: name, name, kind, size, modifiedAt, digest: `blake3:${'b'.repeat(64)}`,
    virtualPath: `mounts/output/${name}`, rawRef: { digest: `blake3:${'b'.repeat(64)}`, virtualPath: `mounts/output/${name}` }, source: { id: 'mount:output', label: 'output' } })

  it('keeps shared pixels through aliases and catalog changes, drops revoked access, and rejects late results', async () => {
    vi.useFakeTimers()
    let finish!: (response: Response) => void
    const fetch = vi.fn(async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } }))
    vi.stubGlobal('fetch', () => { throw new Error('Asset transport was bypassed') })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:authorized')
    const authority = new AbortController()
    const initial = access('/protected', authority, fetch)
    const [view, setView] = createSignal<AssetView | undefined>(initial)
    const [entry, setEntry] = createSignal(picture('protected.png', 'media/image', 10))
    const alias = picture('copy.png', 'media/image', 10, 1700000001)
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <>
      <AssetCard entry={entry()} assetAccess={view} />
      <AssetRow entry={alias} assetAccess={view} />
      <AssetImage entry={entry()} assetAccess={view} place="preview" alt="Selected" loading="eager" fallback={<span>Denied</span>} />
    </>, root)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(root.querySelectorAll('img')).toHaveLength(3)
      const image = root.querySelector('.asset-picture img')
      setEntry(assetEntryOf({ ...(alias.ref as object), id: 'renamed', name: 'renamed.png', size: 999, availability: 'missing' } as Parameters<typeof assetEntryOf>[0]))
      setView({ ...initial })
      await vi.advanceTimersByTimeAsync(0)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(root.querySelector('.asset-picture img')).toBe(image)
      authority.abort()
      expect(root.querySelectorAll('img')).toHaveLength(0)
      setView(undefined)
      expect(root.querySelectorAll('.asset-picture img')).toHaveLength(0)
      const delayed = new Promise<Response>((resolve) => { finish = resolve })
      fetch.mockImplementationOnce(() => delayed).mockImplementationOnce(() => delayed)
      const replacement = new AbortController()
      setView(access('/new-principal', replacement, fetch))
      replacement.abort()
      setView(undefined)
      finish(new Response(new Uint8Array([2])))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetch).toHaveBeenCalledTimes(4)
      expect(root.querySelectorAll('img')).toHaveLength(0)
    } finally { dispose() }
  })

  it('recovers a visible 503 without interaction while sharing retries and keeping valid pictures warm', async () => {
    vi.useFakeTimers()
    const requests: string[] = []
    let repaired = false
    vi.stubGlobal('fetch', async (url: string) => {
      requests.push(url)
      if (url.includes('missing')) return new Response('', { status: 404 })
      if (url.includes('transient') && !repaired) return new Response('', { status: 503 })
      return new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })
    })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:recovered')
    const entry = picture('retry.png', 'media/image', 10)
    const transient = access('/transient'), valid = access('/valid'), missing = access('/missing')
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <>
      <AssetCard entry={entry} assetAccess={() => transient} />
      <AssetRow entry={entry} assetAccess={() => transient} />
      <AssetCard entry={entry} assetAccess={() => valid} />
      <AssetCard entry={entry} assetAccess={() => missing} />
    </>, root)
    const count = (name: string) => requests.filter((url) => url.includes(name)).length
    let disposed = false
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect([count('transient'), count('valid'), count('missing')]).toEqual([1, 1, 1])
      expect(root.querySelectorAll('.asset-picture img')).toHaveLength(1)
      repaired = true
      await vi.advanceTimersByTimeAsync(29_999)
      expect(count('transient')).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect([count('transient'), count('valid'), count('missing')]).toEqual([2, 1, 2])
      expect(root.querySelectorAll('.asset-picture img')).toHaveLength(3)
      dispose(); disposed = true
      await vi.advanceTimersByTimeAsync(60_000)
      expect([count('transient'), count('valid'), count('missing')]).toEqual([2, 1, 2])
    } finally { if (!disposed) dispose() }
  })

  it('waits before showing a thumbnail placeholder and shows a seen picture immediately on return', async () => {
    vi.useFakeTimers()
    let finish!: (response: Response) => void
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { finish = resolve }))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:thumbnail-return')
    const entry = picture('return.png', 'media/image', 10)
    const view = access('/thumbnail-return')
    const root = document.createElement('div'); document.body.append(root)
    const mount = () => render(() => <AssetCard entry={entry} assetAccess={() => view} />, root)
    let dispose = mount()
    try {
      expect(root.querySelector('.asset-picture svg')).toBeNull()
      await vi.advanceTimersByTimeAsync(199)
      expect(root.querySelector('.asset-picture svg')).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(root.querySelector('.asset-picture svg')).not.toBeNull()
      finish(new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } }))
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector<HTMLImageElement>('.asset-picture img')?.getAttribute('src')).toBe('blob:thumbnail-return')
      dispose()
      dispose = mount()
      expect(root.querySelector<HTMLImageElement>('.asset-picture img')?.getAttribute('src')).toBe('blob:thumbnail-return')
      expect(root.querySelector('.asset-picture svg')).toBeNull()
    } finally { dispose() }
  })

  it('draws a caller-given picture and facts on a row, and the file\'s own without them', () => {
    const root = document.createElement('div'); document.body.append(root)
    const entry = picture('board.bin', 'application/octet-stream', 2048)
    const dispose = render(() => <>
      <AssetRow entry={entry} picture={<span data-testid="item-icon">W</span>} facts="Modified today, 9:59 AM" />
      <AssetRow entry={entry} />
    </>, root)
    try {
      const [given, plain] = [...root.querySelectorAll('.asset-row')]
      expect(given!.querySelector('.asset-picture[data-family="item"] [data-testid="item-icon"]')).not.toBeNull()
      expect(given!.querySelector('.asset-row-facts')?.textContent).toBe('Modified today, 9:59 AM')
      expect(plain!.querySelector('.asset-picture')?.getAttribute('data-family')).toBe('file')
      expect(plain!.querySelector('.asset-row-facts')?.textContent).toBe('2 KB')
    } finally { dispose() }
  })

  it('leaves out a picture-only card\'s name and fact but keeps its picked disc', () => {
    const root = document.createElement('div'); document.body.append(root)
    const entry = picture('portrait.png', 'media/image', 10)
    const dispose = render(() => <>
      <AssetCard entry={entry} picked pictureOnly />
      <AssetCard entry={entry} picked />
    </>, root)
    try {
      const [bare, full] = [...root.querySelectorAll('.asset-card')]
      expect(bare!.querySelector('.asset-card-name')).toBeNull()
      expect(bare!.querySelector('.asset-card-fact')).toBeNull()
      expect(bare!.querySelector('.asset-card-picture .asset-picked-mark')).not.toBeNull()
      expect(full!.querySelector('.asset-card-name')?.textContent).toBe('portrait.png')
    } finally { dispose() }
  })

  it('draws the List / Grid switch as icons named by their words, and the place menu without its icon', () => {
    const root = document.createElement('div'); document.body.append(root)
    const places = [{ id: 'all', label: 'All' }, { id: 'output', label: 'Outputs' }]
    const dispose = render(() => <>
      <AssetViewSwitch mode="list" onMode={() => undefined} iconOnly />
      <AssetViewSwitch mode="list" onMode={() => undefined} />
      <AssetPlaceMenu places={places} allId="all" selectedId="all" folder="" onSelect={() => undefined} onFolder={() => undefined} placeIcon={false} />
      <AssetPlaceMenu places={places} allId="all" selectedId="all" folder="" onSelect={() => undefined} onFolder={() => undefined} />
    </>, root)
    try {
      const [icons, words] = [...root.querySelectorAll('.asset-view-switch')]
      const segments = (element: Element) => [...element.querySelectorAll('.dinkster-segment')]
      expect(segments(icons!).map((segment) => segment.getAttribute('data-tooltip-label'))).toEqual(['List', 'Grid'])
      expect(segments(icons!).map((segment) => segment.textContent)).toEqual(['List', 'Grid'])
      const word = (segment: Element) => segment.querySelector(':scope > span')!
      expect(segments(icons!).every((segment) => word(segment).classList.contains('dinkster-visually-hidden'))).toBe(true)
      expect(segments(words!).some((segment) => word(segment).classList.contains('dinkster-visually-hidden'))).toBe(false)
      expect(icons!.querySelector('.dinkster-segmented')?.hasAttribute('data-icon-only')).toBe(true)
      expect(words!.querySelector('.dinkster-segmented')?.hasAttribute('data-icon-only')).toBe(false)
      const [bare, full] = [...root.querySelectorAll('.asset-place')]
      expect(bare!.querySelector('.lucide-layout-grid')).toBeNull()
      expect(bare!.querySelector('.asset-place-name')?.textContent).toBe('All')
      expect(full!.querySelector('.lucide-layout-grid')).not.toBeNull()
    } finally { dispose() }
  })
})
