import { render } from 'solid-js/web'
import { expect, it, vi } from 'vitest'
import { createSignal, setLocale } from '@dinkster/core'
import type { Backend } from '../src/app-state.js'
import { AssetFilePicker } from '../src/editors/AssetWidgetEditor.js'

it('previews selected sounds without autoplay and stops on selection changes and close', async () => {
  setLocale('en')
  const first = { digest: `blake3:${'a'.repeat(64)}`, name: 'take_03.wav', mediaType: 'audio/wav', size: 100, virtualPath: '/mount/sounds/take_03.wav' }
  const second = { ...first, digest: `blake3:${'b'.repeat(64)}`, name: 'take_04.wav', virtualPath: '/mount/sounds/take_04.wav' }
  const backend = {
    id: 'test', protocol: 'dinkster', baseUrl: 'http://localhost',
    connection: {
      status: createSignal('connected'),
      listMounts: async () => [{ id: 'sounds', kind: 'media/audio', state: 'ready' }],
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
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('play'))
  })
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('pause'))
  })
  let dispose = () => {}
  try {
    dispose = render(() => <AssetFilePicker state={{
      spec: { widgetType: 'ASSET', options: { accept: ['audio/*'] } }, initial: first,
    }} backend={() => backend} current={() => true} unchanged={() => true}
      close={() => dispose()} commitValue={async () => true} setDismissBlocked={() => {}} setRequestClose={() => {}} />, root)
    await vi.waitFor(() => expect(root.querySelector('audio')?.getAttribute('src')).toBe('blob:sound'))
    await vi.waitFor(() => expect(root.querySelector('.audio-waveform svg')?.hasAttribute('data-empty')).toBe(false))
    expect(play).not.toHaveBeenCalled()
    const button = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    button('Play audio').click()
    expect(button('Pause audio')).not.toBeNull()
    const playing = root.querySelector('audio')!
    const secondRow = () => [...root.querySelectorAll<HTMLElement>('[data-entry]')].find((entry) => entry.textContent?.includes(second.name))
    await vi.waitFor(() => expect(secondRow()).toBeDefined())
    secondRow()!.click()
    expect(pause.mock.contexts).toContain(playing)
    expect(playing.isConnected).toBe(false)
    await vi.waitFor(() => expect(root.querySelector('audio')?.getAttribute('src')).toBe('blob:sound'))
    expect(root.textContent).toContain(second.name)
    expect(button('Play audio')).not.toBeNull()
    button('Play audio').click()
    const replacement = root.querySelector('audio')!
    const cancel = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === 'Cancel')!
    cancel.click()
    expect(pause.mock.contexts).toContain(replacement)
    expect(root.querySelector('audio')).toBeNull()
  } finally {
    dispose()
    root.remove()
    fetch.mockRestore()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
