import { createMemo, createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NodeMediaOverlay, NodeModel3dOverlay, NodeOutputPager, visibleOutputPagerRect } from '../src/CanvasHost.js'

const orbit = vi.hoisted(() => ({ mount: vi.fn() }))
vi.mock('../src/model3d-viewer.js', () => ({ mountModel3dViewer: orbit.mount }))

afterEach(() => document.body.replaceChildren())

const canvasBounds = { left: 10, top: 20, width: 800, height: 600 }

describe('NodeOutputPager', () => {
  it('opens the picture menu before original dimensions arrive', () => {
    const canvas = document.createElement('canvas')
    const dispose = render(() => <NodeOutputPager title="Image" index={0} count={1}
      rect={{ x: 100, y: 120, width: 300, height: 220 }} scale={1} canvas={canvas} canvasBounds={canvasBounds}
      picture={{ image: canvas, src: 'blob:poster', download: { src: '/original', name: 'original.png' } }}
      onPrevious={vi.fn()} onNext={vi.fn()} onOpen={vi.fn()} />, document.body)
    document.querySelector('[data-testid="node-output-pager"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }))
    expect(document.querySelector('[role=menu]')?.textContent).toContain('Open in viewer')
    dispose()
  })

  it('requires enough visible intersection to keep projected controls focusable', () => {
    const canvas = { left: 10, top: 20, width: 800, height: 600 }
    expect(visibleOutputPagerRect({ x: -300, y: 100, width: 500, height: 200 }, canvas)).toEqual({ x: 10, y: 100, width: 190, height: 200 })
    expect(visibleOutputPagerRect({ x: -300, y: 100, width: 400, height: 200 }, canvas)).toBeUndefined()
    expect(visibleOutputPagerRect({ x: 100, y: 590, width: 300, height: 100 }, canvas)).toBeUndefined()
    expect(visibleOutputPagerRect({ x: 900, y: 100, width: 300, height: 200 }, canvas)).toBeUndefined()
  })

  it('exposes pointer and keyboard-operable paging/open controls and forwards wheel input', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const canvas = document.createElement('canvas')
    const previous = vi.fn()
    const next = vi.fn()
    const open = vi.fn()
    const wheel = vi.fn()
    const active = vi.fn()
    canvas.addEventListener('wheel', wheel)
    const dispose = render(() => (
      <NodeOutputPager
        title="Save Image"
        index={1}
        count={3}
        rect={{ x: 100, y: 120, width: 300, height: 220 }}
        scale={1}
        canvas={canvas}
        canvasBounds={canvasBounds}
        play={{ frameRate: 1 }}
        onPrevious={previous}
        onNext={next}
        onOpen={open}
        onActiveChange={active}
      />
    ), root)

    const playButton = root.querySelector<HTMLButtonElement>('[aria-label="Play"]')!
    expect(playButton.hasAttribute('aria-pressed')).toBe(false)
    playButton.click()
    const pauseButton = root.querySelector<HTMLButtonElement>('[aria-label="Pause"]')!
    expect(pauseButton.hasAttribute('aria-pressed')).toBe(false)
    pauseButton.click()
    expect(root.querySelector('[aria-label="Play"]')).not.toBeNull()
    const previousButton = root.querySelector<HTMLButtonElement>('[aria-label="Previous image for Save Image"]')!
    previousButton.focus()
    expect(active).toHaveBeenLastCalledWith(true)
    previousButton.click()
    root.querySelector<HTMLButtonElement>('[aria-label="Next image for Save Image"]')!.click()
    root.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click()
    const action = [...document.querySelectorAll('[role=menuitem]')].find(row => row.textContent === 'Open in viewer')!
    action.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(previous).toHaveBeenCalledOnce()
    expect(next).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledOnce()
    expect(root.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Save Image execution images')
    root.querySelector('[data-testid="node-output-pager"]')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 80 }))
    expect(wheel).toHaveBeenCalledOnce()
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    expect(active).toHaveBeenLastCalledWith(false)
    previousButton.focus()
    active.mockClear()
    dispose()
    expect(active).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(active).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('keeps the playback deadline when output facts refresh without a rate change', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    document.body.append(root)
    const [index, setIndex] = createSignal(0)
    const [play, setPlay] = createSignal({ frameRate: 8 })
    const dispose = render(() => <NodeOutputPager title="Batch" index={index()} count={9}
      scale={1} rect={{ x: 0, y: 0, width: 440, height: 300 }}
      canvas={document.createElement('canvas')} canvasBounds={canvasBounds} play={play()}
      onPrevious={() => setIndex((index) => index - 1)}
      onNext={() => setIndex((index) => index + 1)} onOpen={() => {}} />, root)
    try {
      root.querySelector<HTMLButtonElement>('[aria-label="Play"]')!.click()
      vi.advanceTimersByTime(100)
      setPlay({ frameRate: 8 })
      vi.advanceTimersByTime(25)
      expect(root.querySelector('[aria-label="Image 2 of 9 for Batch"]')).not.toBeNull()
      setPlay({ frameRate: 4 })
      vi.advanceTimersByTime(249)
      expect(root.querySelector('[aria-label="Image 2 of 9 for Batch"]')).not.toBeNull()
      vi.advanceTimersByTime(1)
      expect(root.querySelector('[aria-label="Image 3 of 9 for Batch"]')).not.toBeNull()
    } finally {
      dispose()
      root.remove()
      vi.useRealTimers()
    }
  })

  it('retains focused controls when the owner replaces paging callbacks', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const [index, setIndex] = createSignal(0)
    const dispose = render(() => {
      const callbacks = createMemo(() => {
        const page = index()
        return { next: () => setIndex(page + 1), previous: () => setIndex(page - 1) }
      })
      return <NodeOutputPager title="Batch" index={index()} count={9}
        scale={1}
        rect={{ x: 0, y: 0, width: 300, height: 200 }} canvas={document.createElement('canvas')}
        canvasBounds={canvasBounds}
        onPrevious={callbacks().previous} onNext={callbacks().next} />
    }, root)
    const next = root.querySelector<HTMLButtonElement>('[aria-label="Next image for Batch"]')!
    next.focus()
    next.click()
    expect(index()).toBe(1)
    expect(root.querySelector('[aria-label="Next image for Batch"]')).toBe(next)
    expect(document.activeElement).toBe(next)
    next.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(index()).toBe(2)
    expect(document.activeElement).toBe(next)
    dispose()
  })

  it('pages video artifacts without exposing the image viewer action', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const canvas = document.createElement('canvas')
    const previous = vi.fn()
    const next = vi.fn()
    const dispose = render(() => (
      <NodeOutputPager
        title="Save Video"
        index={1}
        count={3}
        mediaKind="video"
        rect={{ x: 100, y: 120, width: 300, height: 220 }}
        scale={1}
        canvas={canvas}
        canvasBounds={canvasBounds}
        onPrevious={previous}
        onNext={next}
      />
    ), root)

    root.querySelector<HTMLButtonElement>('[aria-label="Previous video for Save Video"]')!.click()
    root.querySelector<HTMLButtonElement>('[aria-label="Next video for Save Video"]')!.click()
    expect(previous).toHaveBeenCalledOnce()
    expect(next).toHaveBeenCalledOnce()
    expect(root.querySelector('[aria-label="video 2 of 3 for Save Video"]')).not.toBeNull()
    expect(root.querySelector('[aria-label^="Open video"]')).toBeNull()
    expect(root.querySelector('[data-media-kind="video"]')).not.toBeNull()
    dispose()
  })

  it('downloads a single recorded image without showing paging controls', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const canvas = document.createElement('canvas')
    const dispose = render(() => (
      <NodeOutputPager
        title="Save Image"
        index={0}
        count={1}
        download={{ src: 'blob:recorded-image', name: 'result.png' }}
        rect={{ x: 100, y: 120, width: 300, height: 220 }}
        scale={1}
        canvas={canvas}
        canvasBounds={canvasBounds}
        onPrevious={() => {}}
        onNext={() => {}}
      />
    ), root)

    root.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click()
    expect(document.querySelector('.context-menu-cascade')?.textContent).toContain('Download image')
    expect(root.querySelector('.node-output-page-previous, .node-output-page-next')).toBeNull()
    dispose()
  })
})

describe('NodeMediaOverlay', () => {
  it('keeps a production video element failure in the preview without its transport', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const canvas = document.createElement('canvas')
    const active = vi.fn()
    const dispose = render(() => (
      <NodeMediaOverlay
        media={{
          kind: 'video',
          mime: 'video/webm',
          src: 'blob:bounded-preview',
          download: { src: 'blob:bounded-preview', name: 'preview.webm', previewOnly: true },
          count: 3,
        }}
        rect={{ x: 10, y: 20, width: 300, height: 180 }}
        scale={1}
        canvas={canvas}
        canvasBounds={canvasBounds}
        heading={{}}
        onActiveChange={active}
      />
    ), root)

    const video = root.querySelector('video')!
    root.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click()
    expect(document.querySelector('.context-menu-cascade')?.textContent).toContain('Download edited video preview')
    expect(document.querySelector('.context-menu-cascade')?.textContent).not.toContain('Copy frame')
    expect(root.querySelector('.node-media-count')).toBeNull()
    video.focus()
    expect(active).toHaveBeenLastCalledWith(true)
    video.dispatchEvent(new Event('error'))
    expect(root.textContent).toContain('This video could not be played.')
    expect(root.querySelector('.video-preview-controls, video')).toBeNull()
    active.mockClear()
    dispose()
    expect(active).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(active).toHaveBeenCalledExactlyOnceWith(false)
  })
})

describe('NodeModel3dOverlay', () => {

  it('keeps an open viewer across unchanged source refreshes and closes it for a new source', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const [state, setState] = createSignal({ src: 'blob:first' })
    orbit.mount.mockImplementation(async (host: HTMLElement) => {
      const viewport = document.createElement('canvas')
      host.append(viewport)
      return { dispose: () => viewport.remove() }
    })
    const dispose = render(() => (
      <NodeModel3dOverlay
        media={{ kind: 'model3d', src: state().src }}
        rect={{ x: 10, y: 20, width: 300, height: 180 }}
        scale={1}
        canvasBounds={canvasBounds}
      />
    ), root)
    try {
      root.querySelector<HTMLButtonElement>('[aria-label="Open 3D orbit view"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('.node-model3d-viewport canvas')).not.toBeNull())
      const viewport = root.querySelector('.node-model3d-viewport canvas')
      setState({ ...state() })
      expect(root.querySelector('.node-model3d-viewport canvas')).toBe(viewport)
      setState({ src: 'blob:second' })
      expect(root.querySelector('.node-model3d-viewport')).toBeNull()
    } finally {
      dispose()
      orbit.mount.mockReset()
    }
  })

  it('keeps a failed poster output downloadable', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <NodeModel3dOverlay
        media={{
          kind: 'model3d',
          mime: 'model/gltf-binary',
          src: 'blob:mesh',
          status: 'failed',
          download: { src: 'blob:mesh', name: 'mesh.glb' },
        }}
        rect={{ x: 10, y: 20, width: 300, height: 180 }}
        scale={1}
        canvasBounds={canvasBounds}
      />
    ), root)

    expect(root.querySelector<HTMLAnchorElement>('a[download="mesh.glb"]')?.href).toBe('blob:mesh')
    dispose()
  })
})
