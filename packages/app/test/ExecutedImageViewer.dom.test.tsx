import { render } from 'solid-js/web'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExecutedImageViewer, executionOutputProvenance } from '../src/ExecutedImageViewer.js'
import { type ExecutedImage } from '../src/executed-image-inventory.js'

beforeEach(() => {
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) {
    this.removeAttribute('open')
  })
})

afterEach(() => {
  document.body.replaceChildren()
  delete window.dinksterDesktop
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const images: ExecutedImage[] = [
  { key: 'a', runtimeId: 'node-1', outputId: 'images', descriptorIndex: 0, url: '/a.png', name: 'a.png', kind: 'asset', mediaType: 'image/png', virtualPath: 'mounts/output/long/output/path/a.png' },
  { key: 'b', runtimeId: 'node-2', outputId: 'image', descriptorIndex: 0, url: '/b.png', digest: `blake3:${'b'.repeat(64)}`, virtualPath: 'mounts/output/ComfyUI_00001.png', kind: 'asset', mediaType: 'image/png' },
]

const provenance = {
  backendId: 'backend-with-a-complete-identity', backendLabel: 'Removed render backend', backendAvailable: false,
  workflowName: 'Picture', showBackend: false, nodeTitle: () => 'Save image',
}

describe('executionOutputProvenance', () => {
  const execution = {
    ref: { connection: 'backend-id', prompt: 'execution-id' },
    status: 'completed',
  } as any

  it('treats a configured but disconnected backend as unavailable', () => {
    const disconnected = executionOutputProvenance(execution, {
      label: 'Configured disconnected owner',
      connection: { status: { get: () => 'disconnected' } },
    })
    expect(disconnected.backendLabel).toBe('Configured disconnected owner')
    expect(disconnected.backendAvailable).toBe(false)

    const connected = executionOutputProvenance(execution, {
      label: 'Connected owner',
      connection: { status: { get: () => 'connected' } },
    })
    expect(connected.backendAvailable).toBe(true)
  })
})

function mount(initialIndex = 0, backendUrl?: string) {
  const root = document.createElement('div')
  document.body.append(root)
  const close = vi.fn()
  const dispose = render(() => <ExecutedImageViewer images={images} initialIndex={initialIndex} provenance={{ ...provenance, backendAvailable: backendUrl !== undefined }} backendUrl={backendUrl} onRequestClose={close} />, root)
  return { root, close, dispose }
}

describe('ExecutedImageViewer', () => {

  it('pages in single mode by buttons and Arrow keys with truthful position labels', () => {
    const mounted = mount()
    expect(mounted.root.querySelector('[data-testid="output-viewer-position"]')?.textContent).toBe('1 / 2')
    const next = mounted.root.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!
    next.click()
    expect(mounted.root.querySelector('[data-testid="output-viewer-position"]')?.textContent).toBe('2 / 2')
    expect(mounted.root.querySelector('img')?.getAttribute('alt')).toContain('Image 2 of 2, node node-2, output image, descriptor 1')
    mounted.root.querySelector('dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    expect(mounted.root.querySelector('[data-testid="output-viewer-position"]')?.textContent).toBe('1 / 2')
    mounted.dispose()
  })

  it('switches grid/single modes, selects a thumbnail, and exposes fit/100/zoom controls', () => {
    const mounted = mount(1)
    mounted.root.querySelector<HTMLButtonElement>('[aria-label="Show all images"]')!.click()
    expect(mounted.root.querySelectorAll('[data-testid="output-viewer-grid"] button')).toHaveLength(2)
    expect(mounted.root.querySelectorAll('[data-testid="output-viewer-grid"] button')[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(mounted.root.querySelector('[role="toolbar"]')?.textContent).not.toContain('Previous')
    expect(mounted.root.querySelector('[role="toolbar"]')?.textContent).not.toContain('Next')
    expect(mounted.root.querySelector('[role="toolbar"]')?.textContent).not.toContain('of 2')
    mounted.root.querySelector<HTMLButtonElement>('[aria-label*="Image 1 of 2"]')!.click()
    expect(mounted.root.querySelector('[data-testid="output-viewer-position"]')?.textContent).toBe('1 / 2')
    mounted.root.querySelector<HTMLButtonElement>('[aria-label="100%"]')!.click()
    expect(mounted.root.querySelector('[data-testid="output-viewer-image"]')?.getAttribute('data-scale')).toBe('100')
    const image = mounted.root.querySelector<HTMLImageElement>('[data-testid="output-viewer-image"] img')!
    Object.defineProperties(image, { naturalWidth: { value: 640 }, naturalHeight: { value: 480 } })
    image.dispatchEvent(new Event('load'))
    expect(image.style.width).toBe('640px')
    expect(image.style.height).toBe('480px')
    expect(mounted.root.querySelector('.output-facts')?.textContent).toContain('Size640 x 480')
    mounted.root.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click()
    expect(mounted.root.querySelector('[data-testid="output-viewer-image"]')?.getAttribute('data-scale')).toBe('125')
    expect(image.style.width).toBe('800px')
    expect(image.style.height).toBe('600px')
    mounted.root.querySelector<HTMLButtonElement>('[aria-label="Fit image"]')!.click()
    expect(mounted.root.querySelector('[data-testid="output-viewer-image"]')?.getAttribute('data-scale')).toBe('fit')
    mounted.dispose()
  })

  it('shows an explicit unavailable state when image decode fails', () => {
    const mounted = mount()
    mounted.root.querySelector('img')!.dispatchEvent(new Event('error'))
    expect(mounted.root.querySelector('[role="alert"]')?.textContent).toContain('Image unavailable')
    expect(mounted.root.querySelector('[role="alert"]')?.textContent).toContain('a.png')
    mounted.dispose()
  })

  it('names the workflow and producing node without exposing technical identities or single-image paging', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ExecutedImageViewer images={[images[1]!]} initialIndex={0} initialMode="grid" provenance={provenance} onRequestClose={() => {}} />, root)
    expect(root.querySelector('.dock-title')?.textContent).toBe('Picture')
    expect(root.querySelector('.output-viewer-details h3')?.textContent).toBe('Save image')
    expect(root.querySelector('.output-facts')?.textContent).toBe('TypePNGWritten pathmounts/output/ComfyUI_00001.png')
    expect(root.textContent).not.toContain('blake3:')
    expect(root.textContent).not.toContain(provenance.backendId)
    expect(root.querySelector('[aria-label="Previous image"]')).toBeNull()
    expect(root.querySelector('[aria-label="Next image"]')).toBeNull()
    expect(root.querySelector('[data-testid="output-viewer-position"]')).toBeNull()
    expect([...root.querySelectorAll('[role="toolbar"] button')].map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Fit image', '100%', 'Zoom out', 'Zoom in'])
    dispose()
  })

  it('shows only usable grid directions and keeps picture order across pages', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const five = Array.from({ length: 5 }, (_, index) => ({ ...images[0]!, key: `picture-${index}`, name: `picture-${index}.png` }))
    const dispose = render(() => <ExecutedImageViewer images={five} initialIndex={0} initialMode="grid" provenance={provenance} onRequestClose={() => {}} />, root)
    const toolbar = root.querySelector('[role="toolbar"]')!
    const button = (label: string) => [...toolbar.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent === label)
    expect(button('Previous')).toBeUndefined()
    expect(toolbar.textContent).toContain('1-4 of 5')
    button('Next')!.click()
    expect(button('Next')).toBeUndefined()
    expect(toolbar.textContent).toContain('5 of 5')
    expect(toolbar.textContent).not.toContain('5-5')
    expect(root.querySelector('[data-testid="output-viewer-grid"]')?.textContent).toContain('picture-4.png')
    expect(root.querySelectorAll('[role="listitem"]')).toHaveLength(1)
    button('Previous')!.click()
    expect(button('Previous')).toBeUndefined()
    expect(root.querySelectorAll('[role="listitem"]')).toHaveLength(4)
    expect(root.querySelector('[data-testid="output-viewer-grid"]')?.textContent).not.toContain('picture-4.png')
    dispose()
  })

  it('reveals the saved output through its backend identity and reports native failure without leaking paths', async () => {
    const revealFile = vi.fn().mockRejectedValue(new Error('/private/operator/path'))
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }), revealFile } as any
    const mounted = mount(1, 'http://owner.test:3639')
    try {
      expect(mounted.root.querySelector('.output-facts')?.textContent).toContain('mounts/output/ComfyUI_00001.png')
      expect(mounted.root.querySelectorAll('.output-facts wbr')).toHaveLength(2)
      await vi.waitFor(() => expect(mounted.root.textContent).toContain('Show in folder'))
      const revealButton = [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Show in folder')!
      revealButton.click()
      await vi.waitFor(() => expect(mounted.root.textContent).toContain("Could not open the saved file's folder"))
      expect(revealFile).toHaveBeenCalledWith('http://owner.test:3639/', {
        digest: images[1]!.digest, scope: 'local', project: 'default',
      })
      expect(mounted.root.textContent).not.toContain('/private/operator/path')
      mounted.root.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')!.click()
      expect(mounted.root.textContent).not.toContain('Show in folder')
    } finally { mounted.dispose() }
  })

  it.each(['browser', 'denied', 'failed', 'disconnected'])(
    'does not offer native reveal when the owner capability is %s', async (capability) => {
      const revealFile = vi.fn()
      if (capability !== 'browser') window.dinksterDesktop = {
        fileCapabilities: async () => {
          if (capability === 'failed') throw new Error('unavailable')
          return { nativeFolderChoice: false, reveal: capability === 'disconnected' }
        }, revealFile,
      } as any
      const mounted = mount(1, capability === 'disconnected' ? undefined : 'http://remote.test')
      try {
        await Promise.resolve()
        await Promise.resolve()
        expect(mounted.root.textContent).not.toContain('Show in folder')
        expect(revealFile).not.toHaveBeenCalled()
      } finally { mounted.dispose() }
    },
  )

  it('keeps compare sides independent and leaves slider arrow keys with the slider', () => {
    const mounted = mount()
    const button = (text: string) => [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === text)!
    button('Compare slider').click()
    mounted.root.querySelector<HTMLButtonElement>('[aria-label="Next left image"]')!.click()
    expect(mounted.root.querySelector<HTMLInputElement>('[aria-label="Left image number"]')!.value).toBe('2')
    expect(mounted.root.querySelector<HTMLInputElement>('[aria-label="Right image number"]')!.value).toBe('2')
    const range = mounted.root.querySelector<HTMLElement>('[aria-label="Compare split"]')!
    range.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    for (let i = 0; i < 35; i++) range.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(range.getAttribute('aria-valuenow')).toBe('35')
    expect(mounted.root.querySelector<HTMLElement>('figure')!.style.clipPath).toBe('inset(0 65% 0 0)')
    range.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    expect(mounted.root.querySelector<HTMLInputElement>('[aria-label="Left image number"]')!.value).toBe('2')
    button('Side by side').click()
    mounted.root.querySelector<HTMLButtonElement>('[aria-label="Previous right image"]')!.click()
    expect(mounted.root.querySelector<HTMLInputElement>('[aria-label="Left image number"]')!.value).toBe('2')
    expect(mounted.root.querySelector<HTMLInputElement>('[aria-label="Right image number"]')!.value).toBe('1')
    mounted.dispose()
  })

  it('restores blank and clamped compare selections even when the selected index does not change', () => {
    const mounted = mount()
    ;[...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Compare slider')!.click()
    for (const [side, expected, invalid] of [['Left', '1', '0'], ['Right', '2', '99']] as const) {
      const input = mounted.root.querySelector<HTMLInputElement>(`[aria-label="${side} image number"]`)!
      for (const value of ['', invalid, `${expected}.5`]) {
        input.value = value
        input.dispatchEvent(new Event('change', { bubbles: true }))
        expect(input.value).toBe(expected)
        expect(input.checkValidity()).toBe(true)
      }
    }
    mounted.dispose()
  })

  it('bounds huge batches to four mounted grid requests, cancels hidden tiles, and revokes URLs', async () => {
    const root = document.createElement('div'); document.body.append(root)
    const requests: { index: number; signal: AbortSignal }[] = []
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:batch')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const dispose = render(() => <ExecutedImageViewer images={[]} initialIndex={0} provenance={provenance} onRequestClose={() => {}}
      batch={{ count: 1000000, imageAt: (index) => ({ ...images[0]!, key: `batch-${index}`, kind: 'rendition', batchIndex: index,
        load: async (signal) => {
          requests.push({ index, signal })
          return { available: true, bytes: new ArrayBuffer(1), mime: 'image/png', kind: 'png', fingerprint: 'batch', colorTransform: 'PQ to sRGB' }
        },
      }) }} />, root)
    await Promise.resolve(); await Promise.resolve()
    expect(root.textContent).toContain('PQ to sRGB (display only)')
    root.querySelector<HTMLButtonElement>('[aria-label="Show all images"]')!.click()
    await Promise.resolve(); await Promise.resolve()
    expect(root.querySelectorAll('[role="listitem"]')).toHaveLength(4)
    expect(requests.filter((request) => !request.signal.aborted)).toHaveLength(4)
    const next = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Next')!
    next.click()
    await Promise.resolve(); await Promise.resolve()
    expect(requests.filter((request) => !request.signal.aborted).map((request) => request.index)).toEqual([4, 5, 6, 7])
    dispose()
    expect(requests.every((request) => request.signal.aborted)).toBe(true)
    expect(revoke).toHaveBeenCalledTimes(create.mock.calls.length)
  })

  it('plays a video and a sound among pictures, steps across them, and offers no compare or zoom for them', async () => {
    const root = document.createElement('div'); document.body.append(root)
    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return `blob:media-${created.length}` })
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    // The engine serves saved files untyped; the player gets the recorded media type.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/octet-stream' } })))
    const items: ExecutedImage[] = [
      images[0]!,
      { key: 'video', runtimeId: 'node-3', outputId: 'saved file', descriptorIndex: 0, url: '/clip.mp4', name: 'clip.mp4', kind: 'artifact', mediaType: 'video/mp4' },
      { key: 'sound', runtimeId: 'node-4', outputId: 'saved file', descriptorIndex: 1, url: '/birds.wav', name: 'birds.wav', kind: 'artifact', mediaType: 'audio/wav' },
    ]
    const dispose = render(() => <ExecutedImageViewer images={items} initialIndex={1} provenance={provenance} onRequestClose={() => {}} />, root)
    const settle = async () => { for (let turn = 0; turn < 6; turn++) await Promise.resolve() }
    const stage = () => root.querySelector('[data-testid="output-viewer-image"]')!
    const labels = () => [...root.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? button.textContent)
    await settle()
    expect(stage().querySelector('video')).not.toBeNull()
    expect(stage().querySelector('img')).toBeNull()
    expect(created.map((blob) => blob.type)).toContain('video/mp4')
    expect(root.querySelector('[data-testid="output-viewer-position"]')!.textContent).toBe('2 / 3')
    expect(labels()).not.toContain('Compare slider')
    expect(labels()).not.toContain('Fit image')
    root.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click()
    await settle()
    expect(stage().querySelector('.audio-transport')).not.toBeNull()
    // At the last item Next is not drawn, and focus moves to Previous.
    expect(root.querySelector('[aria-label="Next image"]')).toBeNull()
    expect(stage().querySelector('video')).toBeNull()
    expect(created.map((blob) => blob.type)).toContain('audio/wav')
    expect(revoke).toHaveBeenCalledWith('blob:media-1')
    root.querySelector('dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await settle()
    expect(stage().querySelector('video')).not.toBeNull()
    root.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')!.click()
    await settle()
    expect(stage().querySelector('img')).not.toBeNull()
    expect(root.querySelector('[aria-label="Previous image"]')).toBeNull()
    expect(labels()).toContain('Fit image')
    root.querySelector<HTMLButtonElement>('[aria-label="Show all images"]')!.click()
    await settle()
    expect([...root.querySelectorAll('[data-testid="output-viewer-grid"] [role="listitem"] button')].map((button) => button.getAttribute('aria-label')?.split(',')[0]))
      .toEqual(['Image 1 of 3', 'Video 2 of 3', 'Sound 3 of 3'])
    dispose()
  })
})
