import { createMemo, createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NodeMediaOverlay, NodeModel3dOverlay, NodeOutputPager, visibleOutputPagerRect } from '../src/CanvasHost.js'

const orbit = vi.hoisted(() => ({ mount: vi.fn() }))
vi.mock('../src/model3d-viewer.js', () => ({ mountModel3dViewer: orbit.mount }))

afterEach(() => document.body.replaceChildren())

describe('NodeOutputPager', () => {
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
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 10, y: 20, left: 10, top: 20, right: 810, bottom: 620,
      width: 800, height: 600, toJSON: () => ({}),
    })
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
        onPrevious={previous}
        onNext={next}
        onOpen={open}
        onActiveChange={active}
      />
    ), root)

    const previousButton = root.querySelector<HTMLButtonElement>('[aria-label="Previous image for Save Image"]')!
    previousButton.focus()
    expect(active).toHaveBeenLastCalledWith(true)
    previousButton.click()
    root.querySelector<HTMLButtonElement>('[aria-label="Next image for Save Image"]')!.click()
    root.querySelector<HTMLButtonElement>('[aria-label="Open image 2 of 3 for Save Image"]')!.click()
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
        onPrevious={() => {}}
        onNext={() => {}}
      />
    ), root)

    const download = root.querySelector<HTMLAnchorElement>('a[download="result.png"]')
    expect(download?.href).toBe('blob:recorded-image')
    expect(root.querySelector('button')).toBeNull()
    dispose()
  })

  it('leaves out heading buttons without room, Download before Open image, counting Play and the frame rate', () => {
    const hidden = (width: number, play: boolean) => {
      const root = document.createElement('div')
      document.body.append(root)
      const dispose = render(() => (
        <NodeOutputPager
          title="Edit Batch"
          index={8}
          count={9}
          download={{ src: 'blob:frame', name: 'frame.png' }}
          play={play ? { frameRate: 24, onFrameRate: () => {} } : undefined}
          heading={{ size: '192 x 128' }}
          rect={{ x: 0, y: 0, width, height: 200 }}
          scale={1}
          canvas={document.createElement('canvas')}
          onPrevious={() => {}}
          onNext={() => {}}
          onOpen={() => {}}
        />
      ), root)
      const heading = root.querySelector<HTMLElement>('.node-output-heading')!
      const result = { download: heading.hasAttribute('data-download-without-room'), open: heading.hasAttribute('data-open-without-room') }
      dispose()
      root.remove()
      return result
    }
    const widths = Array.from({ length: 57 }, (_, step) => 40 + step * 10)
    const plain = widths.map((width) => hidden(width, false))
    const playable = widths.map((width) => hidden(width, true))
    for (const rows of [plain, playable]) {
      expect(rows.at(0)).toEqual({ download: true, open: true })
      expect(rows.at(-1)).toEqual({ download: false, open: false })
      // Open image is only left out after Download, and widening never hides more.
      rows.forEach((row, index) => {
        if (row.open) expect(row.download).toBe(true)
        if (index > 0) expect(Number(row.download) + Number(row.open)).toBeLessThanOrEqual(Number(rows[index - 1]!.download) + Number(rows[index - 1]!.open))
      })
      expect(rows.some((row) => row.download && !row.open)).toBe(true)
    }
    // Play and the frame rate take room, so a playable batch never shows a button the same width without them hides.
    playable.forEach((row, index) => {
      if (plain[index]!.download) expect(row.download).toBe(true)
      if (plain[index]!.open) expect(row.open).toBe(true)
    })
    expect(playable.some((row, index) => row.download && !plain[index]!.download)).toBe(true)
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
        heading={{}}
        onActiveChange={active}
      />
    ), root)

    const video = root.querySelector('video')!
    const download = root.querySelector<HTMLAnchorElement>('.node-output-heading-download')!
    expect(download.getAttribute('href')).toBe('blob:bounded-preview')
    expect(download.download).toBe('preview.webm')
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
    const canvas = document.createElement('canvas')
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
        canvas={canvas}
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
    const canvas = document.createElement('canvas')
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
        canvas={canvas}
      />
    ), root)

    expect(root.querySelector<HTMLAnchorElement>('a[download="mesh.glb"]')?.href).toBe('blob:mesh')
    dispose()
  })
})
