import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { asConnectionId, createSignal as createCoreSignal } from '@dinkster/core'
import { DinksterConnection } from '@dinkster/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExecutedImageViewer, ViewerBody, executionOutputProvenance, openViewerTab, restoreViewerTabs } from '../src/ExecutedImageViewer.js'
import { type ExecutedImage } from '../src/executed-image-inventory.js'
import { createPageTabHost, isPageTab, type PageTab, type PageTabDescriptor } from '../src/page-tabs.js'
import type { WorkflowTabItem } from '../src/WorkflowTabs.js'
import { fileVideoInspection, type VideoInspection, type VideoNodePreview } from '../src/video-preview.js'

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(20, 20, 100, 24)] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 100, 24))
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600)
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
  { key: 'a', runtimeId: 'node-1', outputId: 'images', descriptorIndex: 0, url: '/a.png', name: 'a.png', kind: 'asset', mediaType: 'image/png', virtualPath: 'mounts/output/renders/a.png' },
  { key: 'b', runtimeId: 'node-2', outputId: 'image', descriptorIndex: 0, url: '/b.png', name: 'b.png', digest: `blake3:${'b'.repeat(64)}`, virtualPath: 'mounts/output/ComfyUI_00001.png', kind: 'asset', mediaType: 'image/png' },
  { key: 'c', runtimeId: 'node-2', outputId: 'image', descriptorIndex: 1, url: '/c.png', name: 'c.png', kind: 'asset', mediaType: 'image/png' },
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

function mount(items: readonly ExecutedImage[] = images, initialIndex = 0, backendUrl?: string) {
  const root = document.createElement('div')
  document.body.append(root)
  const close = vi.fn()
  const dispose = render(() => <ExecutedImageViewer images={items} initialIndex={initialIndex} provenance={{ ...provenance, backendAvailable: backendUrl !== undefined }} backendUrl={backendUrl} onRequestClose={close} />, root)
  const button = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  const named = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent === text)
  const facts = () => root.querySelector('[data-testid="output-viewer-position"]')!.textContent
  const tiles = () => [...root.querySelectorAll<HTMLButtonElement>('.viewer-strip-tile')]
  const key = (name: string) => root.querySelector('.viewer')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
  return { root, close, dispose, button, named, facts, tiles, key }
}

describe('ExecutedImageViewer', () => {
  it('steps through results by the round arrows, the arrow keys and the strip, dimming the arrow at each end', () => {
    const viewer = mount()
    expect(viewer.root.querySelector('.viewer-name')?.textContent).toBe('a.png')
    expect(viewer.facts()).toBe('PNG1 of 3')
    expect(viewer.button('Previous')!.disabled).toBe(true)
    viewer.button('Previous')!.click()
    expect(viewer.facts()).toBe('PNG1 of 3')
    viewer.button('Next')!.click()
    expect(viewer.facts()).toBe('PNG2 of 3')
    expect(viewer.button('Previous')!.disabled).toBe(false)
    viewer.key('ArrowRight')
    expect(viewer.root.querySelector('.viewer-name')?.textContent).toBe('c.png')
    expect(viewer.button('Next')!.disabled).toBe(true)
    expect(viewer.tiles().map((tile) => tile.getAttribute('aria-current'))).toEqual([null, null, 'true'])
    viewer.tiles()[0]!.click()
    expect(viewer.facts()).toBe('PNG1 of 3')
    viewer.key('ArrowLeft')
    expect(viewer.facts()).toBe('PNG1 of 3')
    viewer.dispose()
  })

  it('shows one picture without a strip, arrows, position or Compare, and closes from its own Close button', () => {
    const viewer = mount([images[1]!])
    expect(viewer.root.querySelector('.viewer-strip')).toBeNull()
    expect(viewer.button('Previous')).toBeNull()
    expect(viewer.button('Next')).toBeNull()
    expect(viewer.facts()).toBe('PNG')
    expect(viewer.named('Compare')).toBeUndefined()
    expect(viewer.button('Open as tab')).toBeNull()
    expect(viewer.root.querySelector('.dock-header')).toBeNull()
    viewer.button('Close')!.click()
    expect(viewer.close).toHaveBeenCalledOnce()
    viewer.dispose()
  })

  it('keeps Info open while stepping and names the file, its place, node and workflow without technical identities', () => {
    const viewer = mount()
    expect(viewer.root.querySelector('.asset-rail-details')).toBeNull()
    viewer.button('Info')!.click()
    expect(viewer.button('Info')!.getAttribute('aria-expanded')).toBe('true')
    expect(viewer.root.querySelector('.asset-rail-details')?.textContent).toContain('Namea.pngFile typePNG imageSaved inOutputs / renders')
    expect(viewer.root.querySelector('details')?.textContent).toContain('Made bySave imageWorkflowPicture')
    viewer.key('ArrowRight')
    expect(viewer.root.querySelector('.asset-rail-details')?.textContent).toContain('Nameb.png')
    expect(viewer.root.querySelector('.asset-rail-details')?.textContent).toContain('Saved inOutputs')
    expect(viewer.root.querySelector('.asset-rail-details > dl')?.textContent).not.toContain('blake3:')
    expect(viewer.root.textContent).not.toContain(provenance.backendId)
    expect(viewer.root.textContent).not.toContain('Removed render backend')
    viewer.dispose()
  })

  it('leaves the node and workflow out of Info when the run cannot name them', () => {
    const root = document.createElement('div'); document.body.append(root)
    const dispose = render(() => <ExecutedImageViewer images={images} initialIndex={0} onRequestClose={() => {}}
      provenance={{ ...provenance, workflowName: undefined, nodeTitle: () => undefined }} />, root)
    root.querySelector<HTMLButtonElement>('button[aria-label="Info"]')!.click()
    expect(root.querySelector('.asset-rail-details')?.textContent).not.toMatch(/Made by|Workflow/)
    dispose()
  })

  it('compares the shown picture with the one chosen in the strip, split or side by side', () => {
    const viewer = mount()
    viewer.named('Compare')!.click()
    expect(viewer.named('Compare')!.getAttribute('aria-pressed')).toBe('true')
    expect(viewer.tiles().map((tile) => tile.dataset['mark'])).toEqual(['A', 'B', undefined])
    expect(viewer.button('Next')).toBeNull()
    viewer.tiles()[2]!.click()
    expect(viewer.tiles().map((tile) => tile.dataset['mark'])).toEqual(['A', undefined, 'B'])
    expect([...viewer.root.querySelectorAll('.viewer-layer img')].map((image) => image.getAttribute('src'))).toEqual(['/a.png', '/c.png'])
    expect(viewer.root.querySelector('.viewer-layer[data-clipped] img')?.getAttribute('src')).toBe('/c.png')
    // The arrow keys move B and pass over A.
    viewer.key('ArrowLeft')
    expect(viewer.tiles().map((tile) => tile.dataset['mark'])).toEqual(['A', 'B', undefined])
    viewer.key('ArrowLeft')
    expect(viewer.tiles().map((tile) => tile.dataset['mark'])).toEqual(['A', 'B', undefined])
    const line = viewer.root.querySelector<HTMLElement>('[role="slider"]')!
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    expect(viewer.root.querySelector('[role="slider"]')?.getAttribute('aria-valuenow')).toBe('0')
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
    expect(line.getAttribute('aria-valuenow')).toBe('40')
    expect(viewer.root.querySelector<HTMLElement>('.viewer-pane')!.style.getPropertyValue('--viewer-split')).toBe('40%')
    expect(viewer.tiles().map((tile) => tile.dataset['mark'])).toEqual(['A', 'B', undefined])
    viewer.button('Side by side')!.click()
    expect(viewer.root.querySelectorAll('.viewer-side > .viewer-pane')).toHaveLength(2)
    expect(viewer.root.querySelector('[role="slider"]')).toBeNull()
    viewer.named('Compare')!.click()
    expect(viewer.facts()).toBe('PNG1 of 3')
    viewer.dispose()
  })

  it('zooms with the wheel around the pointer and moves both side-by-side pictures together', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('viewer-pane') ? 832 : 0 })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('viewer-pane') ? 632 : 0 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('viewer-pane') ? new DOMRect(0, 0, 832, 632) : new DOMRect()
    })
    const viewer = mount()
    for (const image of viewer.root.querySelectorAll<HTMLImageElement>('.viewer-layer img')) {
      Object.defineProperties(image, { naturalWidth: { value: 1600 }, naturalHeight: { value: 1200 } })
      image.dispatchEvent(new Event('load'))
    }
    const thumbnail = viewer.tiles()[0]!.querySelector('img')!
    Object.defineProperties(thumbnail, { naturalWidth: { value: 128 }, naturalHeight: { value: 96 } })
    thumbnail.dispatchEvent(new Event('load'))
    const picture = () => viewer.root.querySelector<HTMLImageElement>('.viewer-layer img')!
    // Fit leaves 16px on each side: 800 / 1600 and 600 / 1200 both give half size.
    expect(picture().style.width).toBe('800px')
    expect(picture().style.height).toBe('600px')
    const wheel = new WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true })
    Object.defineProperties(wheel, { clientX: { value: 616 }, clientY: { value: 116 } })
    viewer.root.querySelector('.viewer-layer')!.dispatchEvent(wheel)
    const scale = 0.5 * Math.exp(0.3)
    expect(Number.parseFloat(picture().style.width)).toBeCloseTo(1600 * scale, 3)
    // The point under the pointer, 200px right of and 200px above the middle, stays under it.
    const shift = 200 * (1 - Math.exp(0.3))
    const [x, y] = [picture().style.left, picture().style.top].map(value => Number(value.match(/(-?[\d.]+)px/)?.[1]))
    expect(x).toBeCloseTo(shift, 3)
    expect(y).toBeCloseTo(-shift, 3)
    expect(viewer.root.querySelector('[data-testid="output-viewer-image"]')?.getAttribute('data-scale')).toBe(String(Math.round(scale * 100)))
    viewer.named('Compare')!.click()
    viewer.button('Side by side')!.click()
    const b = viewer.root.querySelectorAll<HTMLImageElement>('.viewer-side img')[1]!
    Object.defineProperties(b, { naturalWidth: { value: 1600 }, naturalHeight: { value: 1200 } })
    b.dispatchEvent(new Event('load'))
    const positions = [...viewer.root.querySelectorAll<HTMLImageElement>('.viewer-side img')].map((image) => [image.style.left, image.style.top])
    expect(positions).toHaveLength(2)
    expect(positions[1]).toEqual(positions[0])
    viewer.dispose()
  })

  it('shows an explicit unavailable state when a picture fails to decode', () => {
    const viewer = mount()
    viewer.tiles()[0]!.querySelector('img')!.dispatchEvent(new Event('error'))
    expect(viewer.tiles()[0]!.querySelector('[aria-label="Image unavailable"]')).not.toBeNull()
    expect(viewer.root.querySelector('.viewer-stage [role="alert"]')).toBeNull()
    viewer.root.querySelector('.viewer-layer img')!.dispatchEvent(new Event('error'))
    expect(viewer.root.querySelector('.viewer-stage [role="alert"]')?.textContent).toBe('Image unavailablea.png')
    viewer.dispose()
  })

  it('offers Show in folder in Info only where the desktop app can open the folder, and reports failure without leaking paths', async () => {
    const revealFile = vi.fn().mockRejectedValue(new Error('/private/operator/path'))
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }), revealFile } as any
    const viewer = mount(images, 1, 'http://owner.test:3639')
    try {
      viewer.button('Info')!.click()
      await vi.waitFor(() => expect(viewer.named('Show in folder')).toBeDefined())
      viewer.named('Show in folder')!.click()
      await vi.waitFor(() => expect(viewer.root.textContent).toContain("Could not open the saved file's folder"))
      expect(revealFile).toHaveBeenCalledWith('http://owner.test:3639/', {
        digest: images[1]!.digest, scope: 'local', project: 'default',
      })
      expect(viewer.root.textContent).not.toContain('/private/operator/path')
      viewer.key('ArrowLeft')
      expect(viewer.named('Show in folder')).toBeUndefined()
    } finally { viewer.dispose() }
  })

  it.each(['browser', 'denied', 'failed', 'disconnected'])(
    'does not offer Show in folder when the owner capability is %s', async (capability) => {
      const revealFile = vi.fn()
      if (capability !== 'browser') window.dinksterDesktop = {
        fileCapabilities: async () => {
          if (capability === 'failed') throw new Error('unavailable')
          return { nativeFolderChoice: false, reveal: capability === 'disconnected' }
        }, revealFile,
      } as any
      const viewer = mount(images, 1, capability === 'disconnected' ? undefined : 'http://remote.test')
      try {
        viewer.button('Info')!.click()
        await Promise.resolve()
        await Promise.resolve()
        expect(viewer.named('Show in folder')).toBeUndefined()
        expect(revealFile).not.toHaveBeenCalled()
      } finally { viewer.dispose() }
    },
  )

  it('mounts only the strip tiles in view for a huge batch, cancels the rest, and revokes every URL', async () => {
    const root = document.createElement('div'); document.body.append(root)
    const requests: { index: number; signal: AbortSignal }[] = []
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:batch')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const dispose = render(() => <ExecutedImageViewer images={[]} initialIndex={500000} provenance={provenance} onRequestClose={() => {}}
      batch={{ count: 1000000, imageAt: (index) => ({ ...images[0]!, key: `batch-${index}`, kind: 'rendition', batchIndex: index, name: undefined as never,
        load: async (signal) => {
          requests.push({ index, signal })
          return { available: true, bytes: new ArrayBuffer(1), mime: 'image/png', kind: 'png', fingerprint: 'batch', colorTransform: 'PQ to sRGB' }
        },
      }) }} />, root)
    await Promise.resolve(); await Promise.resolve()
    expect(root.textContent).toContain('PQ to sRGB (display only)')
    const live = () => requests.filter((request) => !request.signal.aborted).map((request) => request.index)
    expect(live().length).toBeLessThan(40)
    expect(live()).toContain(500000)
    expect(live().every((index) => Math.abs(index - 500000) < 20)).toBe(true)
    expect(root.querySelector('[data-testid="output-viewer-position"]')?.textContent).toBe('PNG500,001 of 1,000,000')
    dispose()
    expect(requests.every((request) => request.signal.aborted)).toBe(true)
    expect(revoke).toHaveBeenCalledTimes(create.mock.calls.length)
  })

  it('uses decoded original video dimensions when inspection only knows timing', () => {
    const media: VideoNodePreview = { kind: 'video', mime: 'video/mp4', src: 'blob:original', videoInspection: fileVideoInspection({ fps: 24 })! }
    const viewer = mount([{ key: 'video', runtimeId: 'node-3', outputId: 'video', descriptorIndex: 0,
      url: 'blob:original', kind: 'asset', mediaType: 'video/mp4', media }])
    const video = viewer.root.querySelector('video')!
    Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 1080 } })
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(viewer.facts()).toContain('1920\u00d71080')
    viewer.dispose()
  })

  it('labels video containers from original file facts rather than playback MIME or filename', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:saved-video')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const formats = [
      ['video/x-matroska', 'mkv', 'MKV'], ['video/mp4', 'mp4', 'MP4'],
      ['video/webm', 'webm', 'WebM'], ['video/quicktime', 'mov', 'MOV'],
      ['video/unknown', 'unknown', ''],
    ] as const
    for (const [mediaType, container, expected] of formats) {
      const inspection = { ...fileVideoInspection({ fps: 6 })!, container }
      const preview: VideoNodePreview = { kind: 'video', mime: 'video/mp4', src: 'blob:playback', videoInspection: inspection,
        download: { src: 'blob:playback', name: 'preview.mp4', mediaType: 'video/mp4', previewOnly: true } }
      for (const media of [undefined, preview, { ...preview, videoInspection: { ...inspection, container: 'mkv' },
        download: { src: '/original', name: 'misleading.mp4', mediaType } }]) {
        const viewer = mount([{ key: 'video', runtimeId: 'node-3', outputId: 'video', descriptorIndex: 0,
          url: '/original', name: 'misleading.mp4', kind: 'artifact', mediaType, ...(media === undefined ? {} : { media }) }])
        expect(viewer.facts()).toBe(`${expected}${media === undefined ? '' : '6 fps'}`)
        viewer.button('Info')!.click()
        expect(viewer.root.querySelector('.asset-rail-details > dl > div:first-of-type dd')?.textContent).toBe(expected ? `${expected} video` : 'Video')
        const name = 'misleading.mp4'
        expect(viewer.root.querySelector('.viewer-name')?.textContent).toBe(name)
        expect(viewer.root.querySelector('.asset-rail-details > dl > dd:first-of-type')?.textContent).toBe(name)
        viewer.dispose()
      }
    }
    const viewer = mount([{ key: 'unknown', runtimeId: 'node-3', outputId: 'video', descriptorIndex: 0,
      url: 'blob:playback', name: 'claimed.mkv', kind: 'asset', mediaType: 'video/mp4',
      media: { kind: 'video', mime: 'video/mp4', src: 'blob:playback' } }])
    expect(viewer.facts()).toBe('')
    viewer.dispose()

    const saved = { src: '/original', name: 'misleading.mp4', mediaType: 'video/x-matroska' }
    const inspection = (index: number): VideoInspection => ({
      container: index === 0 ? 'mp4' : index === 1 ? 'mov' : 'unknown', index, count: 3, canSelectFrame: false,
      request: async () => ({ available: false, status: 406, reason: 'unavailable', error: 'unavailable' }),
      download: (selected) => selected === 0 ? saved : undefined,
      select: async (selected) => ({ bytes: new Uint8Array([1]).buffer, mime: 'image/png', node: 'node-3', output: 'video', inspection: inspection(selected) }),
    })
    const listed = mount([{ key: 'list', runtimeId: 'node-3', outputId: 'video', descriptorIndex: 0,
      url: 'blob:playback', name: 'result.png', kind: 'asset', mediaType: 'video/mp4',
      media: { kind: 'video', mime: 'image/png', src: 'blob:playback', download: saved, videoInspection: inspection(0) } as VideoNodePreview }])
    listed.button('Info')!.click()
    expect(listed.facts()).toBe('MKV')
    expect(listed.root.querySelector('.viewer-name')?.textContent).toBe('Video preview 1 of 3')
    expect(listed.root.querySelector('.asset-rail-details > dl > dd:first-of-type')?.textContent).toBe('Video preview 1 of 3')
    for (const [position, expected] of [['2 / 3', 'MOV'], ['3 / 3', '']] as const) {
      listed.button('Next video')!.click()
      await vi.waitFor(() => expect(listed.root.querySelector('.video-preview-position')?.textContent).toBe(position))
      expect(listed.facts()).toBe(expected)
      expect(listed.root.querySelector('.asset-rail-details > dl > div:first-of-type dd')?.textContent).toBe(expected ? `${expected} video` : 'Video')
      expect(listed.root.querySelector('.viewer-name')?.textContent).toBe(`Video preview ${position[0]} of 3`)
      expect(listed.root.querySelector('.asset-rail-details > dl > dd:first-of-type')?.textContent).toBe(`Video preview ${position[0]} of 3`)
    }
    listed.dispose()
  })

  it('plays a video and a sound among pictures, steps across them, and offers no compare, zoom or copy for them', async () => {
    vi.stubGlobal('ClipboardItem', class {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { write: vi.fn() } })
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
    const viewer = mount(items, 1)
    const settle = async () => { for (let turn = 0; turn < 6; turn++) await Promise.resolve() }
    const stage = () => viewer.root.querySelector('[data-testid="output-viewer-image"]')!
    await settle()
    expect(stage().querySelector('video')).not.toBeNull()
    expect(created.map((blob) => blob.type)).toContain('video/mp4')
    expect(viewer.facts()).toBe('MP42 of 3')
    expect(viewer.named('Compare')).toBeUndefined()
    expect(viewer.button('Zoom')).toBeNull()
    expect(viewer.button('Copy')).toBeNull()
    viewer.button('More')!.click()
    const download = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(item => item.textContent === 'Download video')!
    vi.mocked(fetch).mockClear()
    download.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/clip.mp4'))
    // An arrow pressed on the player, as after Play or Pause, still steps through the results.
    const play = stage().querySelector<HTMLButtonElement>('[aria-label="Play video"]')!
    play.focus()
    play.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await settle()
    expect(stage().querySelector('.audio-transport')).not.toBeNull()
    expect(stage().querySelector('video')).toBeNull()
    expect(viewer.button('Next')!.disabled).toBe(true)
    expect(created.map((blob) => blob.type)).toContain('audio/wav')
    expect(revoke).toHaveBeenCalledWith('blob:media-1')
    // The player that had focus is gone; the viewer keeps the keys.
    expect(document.activeElement).toBe(viewer.root.querySelector('.viewer'))
    viewer.key('ArrowLeft')
    viewer.key('ArrowLeft')
    await settle()
    expect(stage().querySelector('img')).not.toBeNull()
    viewer.button('More')!.click()
    expect([...document.querySelectorAll('[role=menuitem]')].map(row => row.textContent)).toContain('Copy picture')
    expect(viewer.tiles().map((tile) => tile.getAttribute('aria-label'))).toEqual(['a.png, 1 of 3', 'clip.mp4, 2 of 3', 'birds.wav, 3 of 3'])
    viewer.dispose()
  })

  it('compares pictures among a run that also saved a video, passing over the video for B', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:clip')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1]))))
    const clip: ExecutedImage = { key: 'video', runtimeId: 'node-3', outputId: 'saved file', descriptorIndex: 0, url: '/clip.mp4', name: 'clip.mp4', kind: 'artifact', mediaType: 'video/mp4' }
    const viewer = mount([images[0]!, clip, images[1]!, images[2]!], 0)
    const marks = () => viewer.tiles().map((tile) => tile.dataset['mark'])
    viewer.named('Compare')!.click()
    expect(marks()).toEqual(['A', undefined, 'B', undefined])
    viewer.key('ArrowLeft')
    expect(marks()).toEqual(['A', undefined, 'B', undefined])
    viewer.key('ArrowRight')
    expect(marks()).toEqual(['A', undefined, undefined, 'B'])
    // Choosing the video ends comparing and shows it; Compare is not offered on a video.
    viewer.tiles()[1]!.click()
    for (let turn = 0; turn < 6; turn++) await Promise.resolve()
    expect(marks()).toEqual([undefined, undefined, undefined, undefined])
    expect(viewer.root.querySelector('[data-testid="output-viewer-image"] video')).not.toBeNull()
    expect(viewer.named('Compare')).toBeUndefined()
    viewer.dispose()
  })
})

describe('openViewerTab', () => {
  function tabHost() {
    const tabs = createCoreSignal<readonly (WorkflowTabItem | PageTab)[]>([])
    const active = createCoreSignal('')
    const host = createPageTabHost<WorkflowTabItem>({ tabs: tabs.get, setTabs: tabs.set, activeId: active.get, setActiveId: active.set, reportUnrecorded: () => {} })
    return { host: { ...host, changed: tabs }, tabs, active }
  }

  it('opens the shown result in a tab named after its file, goes to that tab again, and forgets it once closed', () => {
    const { host, tabs, active } = tabHost()
    const results = { images, provenance }
    openViewerTab(host, results, 1)
    expect(tabs.get().map((tab) => tab.title)).toEqual(['b.png'])
    openViewerTab(host, results, 0)
    openViewerTab(host, results, 1)
    expect(tabs.get().map((tab) => tab.title)).toEqual(['b.png', 'a.png'])
    expect(tabs.get().find((tab) => tab.id === active.get())?.title).toBe('b.png')
    host.close(tabs.get()[0]!.id)
    expect(host.descriptor('viewer:b')).toBeUndefined()
    openViewerTab(host, results, 1)
    expect(tabs.get().filter(isPageTab).map((tab) => tab.title)).toEqual(['a.png', 'b.png'])
  })

  it('draws the viewer in the tab without Close or Open as tab, and keeps the result it was stepped to', () => {
    const { host, tabs } = tabHost()
    openViewerTab(host, { images, provenance }, 0)
    const page = host.descriptor((tabs.get()[0] as PageTab).pageId) as PageTabDescriptor<WorkflowTabItem>
    const draw = () => {
      const root = document.createElement('div'); document.body.append(root)
      return { root, dispose: render(() => page.component({ tab: tabs.get()[0] as PageTab, close: () => {}, replaceWithWorkflow: () => false }), root) }
    }
    const first = draw()
    expect(first.root.querySelector('button[aria-label="Close"]')).toBeNull()
    first.root.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click()
    expect(document.querySelector('.context-menu-cascade')?.textContent).not.toContain('Open in Dinkster tab')
    first.root.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!.click()
    expect(tabs.get()[0]).toMatchObject({ title: 'b.png', id: 'page:viewer:a' })
    first.dispose()
    const again = draw()
    expect(again.root.querySelector('.viewer-name')?.textContent).toBe('b.png')
    again.dispose()
  })

  it('brings a saved tab back in a reopened window without taking focus, and forgets closed tabs and missing files', async () => {
    localStorage.clear()
    const saved = () => JSON.parse(localStorage.getItem('dinkster.viewerTabs') ?? '[]') as { pageId: string; index: number; results: { key: string }[] }[]
    const inMemory: ExecutedImage = { key: 'r', runtimeId: 'node-1', outputId: 'images', descriptorIndex: 0, url: '', kind: 'rendition', mediaType: 'image/png',
      load: async () => ({ available: false, error: 'gone' }) as never }
    const closing = tabHost()
    const a = `blake3:${'a'.repeat(64)}`
    const c = `blake3:${'c'.repeat(64)}`
    openViewerTab(closing.host, { images: [inMemory, { ...images[0]!, digest: a }, images[1]!], provenance }, 2)
    openViewerTab(closing.host, { images: [{ ...images[2]!, digest: c }], provenance }, 0)
    // Stepping back to a.png keeps its place among the saved results, which leave out the in-memory picture.
    const root = document.createElement('div'); document.body.append(root)
    const tab = closing.tabs.get().find((candidate) => candidate.id === 'page:viewer:b') as PageTab
    const drawn = render(() => (closing.host.descriptor('viewer:b') as PageTabDescriptor<WorkflowTabItem>).component({ tab, close: () => {}, replaceWithWorkflow: () => false }), root)
    root.querySelector<HTMLButtonElement>('button[aria-label="Previous"]')!.click()
    drawn()
    // A window that closes takes its tabs down with it but must not forget them.
    closing.host.dispose()
    expect(saved().map((tab) => [tab.pageId, tab.index, tab.results.map((result) => result.key)]))
      .toEqual([['viewer:b', 0, ['a', 'b']], ['viewer:c', 0, ['c']]])
    expect(saved()[0]!.results[0]).not.toHaveProperty('url')

    const connection = new DinksterConnection({ id: asConnectionId('viewer'), baseUrl: 'http://viewer.test', clientId: 'viewer' })
    const check = vi.spyOn(connection.api.assets, 'access').mockResolvedValue(new Set([a, images[1]!.digest!]))
    const reopened = tabHost()
    reopened.tabs.set([{ id: 'workflow', title: 'Workflow' } as WorkflowTabItem])
    reopened.active.set('workflow')
    await restoreViewerTabs(reopened.host, () => ({ connection, videoFacts: async () => undefined }))
    expect(check).toHaveBeenCalledOnce()
    expect(check.mock.calls[0]![0]).toEqual([a, images[1]!.digest, c])
    expect(reopened.tabs.get().map((tab) => tab.title)).toEqual(['Workflow', 'a.png'])
    expect(reopened.active.get()).toBe('workflow')
    expect(saved().map((tab) => tab.pageId)).toEqual(['viewer:b'])

    reopened.host.close('page:viewer:b')
    expect(saved()).toEqual([])
  })
})

describe('ViewerBody', () => {
  it('keeps a loaded picture when its owner hands it a fresh copy of the same item', () => {
    const root = document.createElement('div'); document.body.append(root)
    const [item, setItem] = createSignal(images[0]!)
    const dispose = render(() => <ViewerBody images={[item()]} provenance={provenance} initialIndex={0} />, root)
    const picture = root.querySelector('img')!
    picture.dispatchEvent(new Event('load'))
    expect(root.querySelector('.output-image-pending')).toBeNull()
    setItem({ ...images[0]! })
    expect(root.querySelector('img')).toBe(picture)
    expect(root.querySelector('.output-image-pending')).toBeNull()
    dispose()
  })
})
