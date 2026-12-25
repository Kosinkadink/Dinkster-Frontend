import { render } from 'solid-js/web'
import { createSignal as createSolidSignal } from 'solid-js'
import { expect, it, vi } from 'vitest'
import { createSignal, setLocale } from '@dinkster/core'
import type { Backend } from '../src/app-state.js'
import { AssetFilePicker } from '../src/editors/AssetWidgetEditor.js'
import { ImagePlacePicker } from '../src/editors/ImagePlacePicker.js'
import type { DinksterConnection } from '@dinkster/client'
import { assetAccess } from './fixtures/asset-access.js'

it('keeps the requested file in the empty preview and stages an exact-name choice before confirming', async () => {
  setLocale('en')
  const exact = { digest: `blake3:${'d'.repeat(64)}`, name: 'requested.png', mediaType: 'image/png', size: 123,
    virtualPath: 'mounts/inputs/requested.png', kind: 'media/image' }
  const other = { ...exact, digest: `blake3:${'e'.repeat(64)}`, name: 'newer.png', virtualPath: 'mounts/inputs/newer.png' }
  const backend = {
    id: 'test', protocol: 'dinkster', baseUrl: 'http://localhost',
    connection: {
      assetAuthority: assetAccess().assetAuthority,
      status: createSignal('connected'), principalGeneration: createSignal(0), uploadLimits: createSignal(undefined),
      listMounts: async () => [{ id: 'inputs', name: 'Film input', kind: 'media/image', state: 'ready' }],
      listMountEntries: async () => ({ entries: [other, exact] }),
      guessAssets: async () => [{ query: 'old/requested.png', candidates: [{ ...exact, held: true, confidence: 'name', mountId: 'inputs' }] }],
      fetchAssetBlob: async () => new Blob(['image']), assetUrl: () => 'blob:image',
      onMountsChanged: () => () => {},
      fetchMountSettings: async () => ({ mounts: [] }), fetchMountLocations: async () => ({ activeMounts: [] }),
    },
  } as unknown as Backend
  const root = document.createElement('div')
  document.body.append(root)
  const committed: unknown[] = []
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const dispose = render(() => <AssetFilePicker state={{
    spec: { widgetType: 'ASSET', kind: 'media/image', options: { accept: ['image/*'] } }, initial: 'old/requested.png',
  }} backend={() => backend} current={() => true} unchanged={() => true} close={() => {}}
    commitValue={async (value) => { committed.push(value); return true }} setDismissBlocked={() => {}} setRequestClose={() => {}} />, root)
  try {
    const rows = () => [...root.querySelectorAll<HTMLElement>('[data-entry]')]
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[0]!.textContent).toContain('requested.png')
    expect(root.querySelector('[data-testid="asset-selection-summary"]')!.textContent)
      .toContain('This node asked for requested.png, which could not be found.')
    expect(root.textContent).not.toContain('Choose a local replacement')
    expect(root.querySelector('[data-testid="asset-apply"]')).toBeNull()
    rows()[0]!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-picked-file"]')).not.toBeNull())
    expect(root.querySelector('[data-testid="asset-picked-file"]')!.textContent).toContain('Film input')
    expect(root.textContent).not.toContain('which could not be found')
    expect(committed).toEqual([])
    root.querySelector<HTMLButtonElement>('[data-testid="asset-apply"]')!.click()
    await vi.waitFor(() => expect(committed).toEqual([{ digest: exact.digest, name: exact.name, size: exact.size,
      mediaType: exact.mediaType, virtualPath: exact.virtualPath }]))
  } finally {
    dispose()
    root.remove()
    vi.restoreAllMocks()
  }
})

it('previews selected sounds without autoplay and stops on selection changes and close', async () => {
  setLocale('en')
  const first = { digest: `blake3:${'a'.repeat(64)}`, name: 'take_03.wav', mediaType: 'audio/wav', size: 100, virtualPath: '/mount/sounds/take_03.wav' }
  const second = { ...first, digest: `blake3:${'b'.repeat(64)}`, name: 'take_04.wav', virtualPath: '/mount/sounds/take_04.wav' }
  const backend = {
    id: 'test', protocol: 'dinkster', baseUrl: 'http://localhost',
    connection: {
      assetAuthority: assetAccess().assetAuthority,
      status: createSignal('connected'),
      principalGeneration: createSignal(0),
      uploadLimits: createSignal(undefined),
      listMounts: async () => [{ id: 'sounds', state: 'ready', entryCount: 0, kinds: ['media/audio'] }],
      listMountEntries: async () => ({ entries: [first, second] }),
      fetchAssetBlob: async () => new Blob(['sound']),
      assetUrl: () => 'blob:sound',
      onMountsChanged: () => () => {},
      fetchMountSettings: async () => ({ mounts: [] }),
      fetchMountLocations: async () => ({ activeMounts: [] }),
    },
  } as unknown as Backend
  const root = document.createElement('div')
  document.body.append(root)
  const originalFetch = globalThis.fetch
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    String(input).startsWith('blob:') ? Promise.resolve(new Response(new ArrayBuffer(8))) : originalFetch(input, init))
  const decode = vi.fn(async () => ({ numberOfChannels: 1, length: 144, getChannelData: () => new Float32Array(144).fill(0.5) }))
  vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = decode })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sound')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false })
    this.dispatchEvent(new Event('play'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true })
    this.dispatchEvent(new Event('pause'))
  })
  const [visible, setVisible] = createSolidSignal(true)
  let dispose = () => {}
  try {
    dispose = render(() => <AssetFilePicker state={{
      spec: { widgetType: 'ASSET', options: { accept: ['audio/*'] } }, initial: first,
    }} visible={visible()} backend={() => backend} current={() => true} unchanged={() => true}
      close={() => dispose()} commitValue={async () => true} setDismissBlocked={() => {}} setRequestClose={() => {}} />, root)
    await vi.waitFor(() => expect(root.querySelector('audio')?.getAttribute('src')).toBe('blob:sound'))
    await vi.waitFor(() => expect(root.querySelector('.audio-waveform svg')?.hasAttribute('data-empty')).toBe(false))
    expect(root.querySelector('audio')!.paused).toBe(true)
    const button = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    button('Play audio').click()
    expect(button('Pause audio')).not.toBeNull()
    const playing = root.querySelector('audio')!
    expect(playing.paused).toBe(false)
    const secondRow = () => [...root.querySelectorAll<HTMLElement>('[data-entry]')].find((entry) => entry.textContent?.includes(second.name))
    await vi.waitFor(() => expect(secondRow()).toBeDefined())
    secondRow()!.click()
    expect(playing.paused).toBe(true)
    expect(playing.isConnected).toBe(false)
    await vi.waitFor(() => expect(root.querySelector('audio')?.getAttribute('src')).toBe('blob:sound'))
    expect(root.textContent).toContain(second.name)
    expect(button('Play audio')).not.toBeNull()
    button('Play audio').click()
    const replacement = root.querySelector('audio')!
    setVisible(false)
    expect(replacement.paused).toBe(true)
    expect(root.querySelector('audio')).toBeNull()
    setVisible(true)
    await vi.waitFor(() => expect(root.querySelector('audio')?.getAttribute('src')).toBe('blob:sound'))
    button('Play audio').click()
    const reopened = root.querySelector('audio')!
    const cancel = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === 'Cancel')!
    cancel.click()
    expect(reopened.paused).toBe(true)
    expect(root.querySelector('audio')).toBeNull()
  } finally {
    dispose()
    root.remove()
    fetch.mockRestore()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it('draws a stored 3D file as a 3D file when the chooser reopens', async () => {
  setLocale('en')
  const file = { digest: `blake3:${'c'.repeat(64)}`, name: 'triangle.glb', mediaType: 'model/gltf-binary', size: 444, virtualPath: 'mounts/inputs/triangle.glb' }
  const backend = {
    id: 'test', protocol: 'dinkster', baseUrl: 'http://localhost',
    connection: {
      assetAuthority: assetAccess().assetAuthority,
      status: createSignal('connected'),
      principalGeneration: createSignal(0),
      uploadLimits: createSignal(undefined),
      listMounts: async () => [{ id: 'inputs', kind: 'media/model3d', state: 'ready' }],
      listMountEntries: async () => ({ entries: [] }),
      fetchAssetBlob: async () => new Blob(['model']),
      assetUrl: () => 'blob:model',
      onMountsChanged: () => () => {},
      fetchMountSettings: async () => ({ mounts: [] }),
      fetchMountLocations: async () => ({ activeMounts: [] }),
    },
  } as unknown as Backend
  const root = document.createElement('div')
  document.body.append(root)
  let dispose = () => {}
  try {
    dispose = render(() => <AssetFilePicker state={{
      spec: { widgetType: 'ASSET', kind: 'media/model3d', options: { accept: ['model/gltf-binary'] } }, initial: file,
    }} backend={() => backend} current={() => true} unchanged={() => true}
      close={() => dispose()} commitValue={async () => true} setDismissBlocked={() => {}} setRequestClose={() => {}} />, root)
    await vi.waitFor(() => expect(root.querySelector('[data-testid="asset-picked-file"]')?.getAttribute('data-family')).toBe('model3d'))
  } finally {
    dispose()
    root.remove()
  }
})

it('shows known typed places before slow generic probes finish and reports probe failures with retry', async () => {
  setLocale('en')
  const rejectProbes: ((e: Error) => void)[] = []
  let probeCalls = 0
  const backend = {
    id: 'test', protocol: 'dinkster', baseUrl: 'http://localhost',
    connection: {
      assetAuthority: assetAccess().assetAuthority,
      status: createSignal('connected'),
      principalGeneration: createSignal(0),
      uploadLimits: createSignal(undefined),
      listMounts: async () => [
        { id: 'audio-typed', kind: 'media/audio', state: 'ready' },
        ...['input', 'output', 'imports'].map((id) => ({ id, state: 'scanning' })),
      ],
      listMountEntries: (mountId: string | undefined, opts?: { limit?: number }) => {
        if (mountId !== 'audio-typed' && opts?.limit === 1) {
          probeCalls++
          return new Promise((_res, rej) => { rejectProbes.push(rej) })
        }
        return Promise.resolve({ entries: [
          { name: 'clip.wav', digest: `blake3:${'d'.repeat(64)}`, size: 120, mediaType: 'audio/wav', kind: 'media/audio', virtualPath: 'mounts/audio-typed/clip.wav' },
        ] })
      },
      fetchAssetBlob: async () => undefined,
      assetUrl: () => 'blob:audio',
      onMountsChanged: () => () => {},
      fetchMountSettings: async () => ({ mounts: [] }),
      fetchMountLocations: async () => ({ activeMounts: [] }),
    },
  } as unknown as Backend
  const root = document.createElement('div')
  document.body.append(root)
  let dispose = () => {}
  try {
    dispose = render(() => <AssetFilePicker state={{
      spec: { widgetType: 'ASSET', kind: 'media/audio', options: { accept: ['audio/*'] } }, initial: undefined,
    }} backend={() => backend} current={() => true} unchanged={() => true}
      close={() => dispose()} commitValue={async () => true} setDismissBlocked={() => {}} setRequestClose={() => {}} />, root)
    expect(root.querySelector('[data-testid="asset-chooser-places"]')).not.toBeNull()
    await vi.waitFor(() => expect(root.textContent).toContain('clip.wav'))
    expect(probeCalls).toBe(3)
    rejectProbes[0]!(new Error('probe failed'))
    await vi.waitFor(() => expect(root.textContent).toContain('Could not check Inputs.'))
    rejectProbes[1]!(new Error('probe failed'))
    await vi.waitFor(() => expect(root.textContent).toContain('Could not check Inputs and Outputs.'))
    rejectProbes[2]!(new Error('probe failed'))
    await vi.waitFor(() => expect(root.textContent).toContain('Could not check Inputs, Outputs, and Imports.'))
    setLocale('zh')
    await vi.waitFor(() => expect(root.textContent).toContain('\u65e0\u6cd5\u68c0\u67e5 \u8f93\u5165\u3001\u8f93\u51fa\u548c\u5bfc\u5165'))
    setLocale('en')
    expect(root.textContent).toContain('clip.wav')
    root.querySelector<HTMLButtonElement>('[data-testid="asset-chooser-places"] .dinkster-inline-problem button')!.click()
    expect(probeCalls).toBe(6)
  } finally {
    setLocale('en')
    dispose()
    root.remove()
  }
})

it('ImagePlacePicker shows pending count instead of zero and retries count errors in the footer', async () => {
  setLocale('en')
  let resolveCount!: (v: { entries: unknown[]; total: number }) => void
  let rejectCount!: (e: Error) => void
  let countCalls = 0
  const connection = {
    assetAuthority: assetAccess().assetAuthority,
    status: createSignal('connected'),
    principalGeneration: createSignal(0),
    uploadLimits: createSignal(undefined),
    listMounts: async () => [{ id: 'inputs', kind: 'media/image', state: 'ready' }],
    listMountEntries: (_mountId: string | undefined, opts?: { limit?: number }) => {
      if (opts?.limit === 1) {
        countCalls++
        return new Promise((res, rej) => { resolveCount = res; rejectCount = rej })
      }
      return Promise.resolve({ entries: [
        { name: 'alpha.png', digest: `blake3:${'e'.repeat(64)}`, size: 120, mediaType: 'image/png', kind: 'media/image', virtualPath: 'mounts/inputs/alpha.png' },
      ] })
    },
    assetUrl: () => 'blob:image',
    onMountsChanged: () => () => {},
  } as unknown as DinksterConnection
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <ImagePlacePicker connection={connection} initial={undefined} current={() => true} commit={() => {}} close={() => {}} />, root)
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('alpha.png'))
    const primary = () => [...root.querySelectorAll<HTMLButtonElement>('.product-action-footer button')]
      .filter((b) => !b.closest('.dinkster-inline-problem')).at(-1)!
    expect(primary().textContent).toBe('Counting images')
    expect(primary().disabled).toBe(true)
    expect(root.textContent).not.toContain('Use all 0 images')

    rejectCount(new Error('count failed'))
    await vi.waitFor(() => expect(root.querySelector('.product-action-footer .dinkster-inline-problem')).not.toBeNull())
    expect(primary().textContent).toBe('Use all images')
    expect(primary().disabled).toBe(true)
    expect(root.textContent).toContain('alpha.png')

    root.querySelector<HTMLButtonElement>('.product-action-footer .dinkster-inline-problem button')!.click()
    expect(countCalls).toBe(2)
    resolveCount({ entries: [], total: 7 })
    await vi.waitFor(() => expect(primary().textContent).toBe('Use all 7 images'))
    expect(primary().disabled).toBe(false)
  } finally {
    dispose()
    root.remove()
  }
})
