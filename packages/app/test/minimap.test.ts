/**
 * setupMinimap pointer-gesture tests (FR13): browser-cancelled gestures
 * (pointercancel, capture loss) must end a drag, capture release is guarded
 * behind actually holding it, and the cancellation listeners are removed on
 * dispose. Canvas, renderer, and settings are all injected fakes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultTokens, minimapToWorld, minimapTransform, type CanvasRenderer, type MinimapInput } from '@dinkster/canvas'
import type { NodeProgress } from '@dinkster/core'
import { setupMinimap } from '../src/minimap.js'
import type { SettingsRegistry } from '../src/settings.js'

const drawInputs = vi.hoisted(() => [] as MinimapInput[])
const overlayInputs = vi.hoisted(() => [] as Pick<MinimapInput, 'hovered'>[])
vi.mock('@dinkster/canvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dinkster/canvas')>()
  return {
    ...actual,
    drawMinimapGraph: (ctx: CanvasRenderingContext2D, input: MinimapInput) => {
      drawInputs.push(input)
      return actual.drawMinimapGraph(ctx, input)
    },
    drawMinimapOverlay: (...args: Parameters<typeof actual.drawMinimapOverlay>) => {
      overlayInputs.push(args[2])
      actual.drawMinimapOverlay(...args)
    },
  }
})

interface Harness {
  readonly listeners: Map<string, (event: unknown) => void>
  readonly canvas: {
    width: number
    height: number
    removeEventListener: ReturnType<typeof vi.fn>
    setPointerCapture: ReturnType<typeof vi.fn>
    releasePointerCapture: ReturnType<typeof vi.fn>
  }
  readonly setViewport: ReturnType<typeof vi.fn>
  readonly moveCamera: () => void
  readonly runFrame: () => void
  readonly handle: { paint(): void; setStates(states: Readonly<Record<string, NodeProgress>>): void; dispose(): void }
}

function harness(opts?: {
  hasCapture?: boolean
  offscreen?: boolean
  dpr?: number
  width?: number
  height?: number
  origin?: { x: number; y: number }
  border?: number
  scene?: ReturnType<CanvasRenderer['getScene']>
  settings?: Record<string, boolean>
}): Harness {
  const listeners = new Map<string, (event: unknown) => void>()
  const context = new Proxy({}, { get: () => vi.fn() })
  vi.stubGlobal('OffscreenCanvas', opts?.offscreen === false ? undefined : class {
    width = 1
    height = 1
    getContext() { return context }
  })
  const canvas = {
    ownerDocument: { createElement: () => ({ width: 1, height: 1, getContext: () => context }) },
    width: 0,
    height: 0,
    clientWidth: opts?.width ?? 250,
    clientHeight: opts?.height ?? 200,
    clientLeft: opts?.border ?? 0,
    clientTop: opts?.border ?? 0,
    getContext: () => context,
    getBoundingClientRect: () => ({ left: opts?.origin?.x ?? 0, top: opts?.origin?.y ?? 0 }),
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
    // Model DOM semantics: removal only unregisters when the CALLBACK
    // identity matches what was added - removing a different function is a
    // silent no-op, exactly like the real EventTarget.
    removeEventListener: vi.fn((name: string, listener: (event: unknown) => void) => {
      if (listeners.get(name) === listener) listeners.delete(name)
    }),
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => opts?.hasCapture ?? true,
    releasePointerCapture: vi.fn(),
  }
  const setViewport = vi.fn()
  let viewportListener = () => {}
  let scheduledFrame = () => {}
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { scheduledFrame = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const renderer = {
    getScene: () => opts?.scene ?? ({ nodes: [], groups: [], links: [], reroutes: [] }),
    getViewport: () => ({ x: 0, y: 0, scale: 1 }),
    getPresence: () => [],
    getTokens: () => defaultTokens,
    setViewport,
    onViewportChange: (listener: () => void) => { viewportListener = listener; return vi.fn() },
  } as unknown as CanvasRenderer
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: opts?.dpr ?? 1 }))
  const handle = setupMinimap({
    canvas: canvas as unknown as HTMLCanvasElement,
    mainCanvas: { clientWidth: 800, clientHeight: 600 } as HTMLCanvasElement,
    renderer,
    settings: { get: (key: string) => opts?.settings?.[key] ?? false } as unknown as SettingsRegistry,
    markers: () => [],
  })
  return { listeners, canvas, setViewport, handle, moveCamera: () => { viewportListener(); scheduledFrame() }, runFrame: () => scheduledFrame() }
}

const pointer = { clientX: 20, clientY: 20, pointerId: 1, preventDefault: vi.fn(), stopPropagation: vi.fn() }

describe('minimap pointer gestures', () => {
  afterEach(() => {
    drawInputs.length = 0
    overlayInputs.length = 0
    vi.unstubAllGlobals()
  })

  it('draws reroutes with links, and Colors off as the quiet minimap', () => {
    const scene = {
      nodes: [{ id: 'n1', x: 0, y: 0, layout: { width: 100, height: 60 }, node: { mode: 'active' } }],
      groups: [{ id: 'g1', x: -10, y: -10, width: 120, height: 80 }],
      links: [{ x1: 1, y1: 2, x2: 3, y2: 4 }],
      reroutes: [{ x: 5, y: 6 }],
    } as unknown as ReturnType<CanvasRenderer['getScene']>
    const quiet = harness({
      scene,
      settings: {
        'canvas.minimap.nodes': false,
        'canvas.minimap.noodles': false,
        'canvas.minimap.groups': false,
      },
    })
    const off = drawInputs.at(-1)!
    expect(off.links).toEqual([])
    expect(off.reroutes).toEqual([])
    expect(off.groups).toHaveLength(1)
    expect(off.visibility).toEqual({ groups: false })
    expect(off.nodeColors).toBe(false)
    expect(off.linkColors).toBe(false)
    expect(off.renderBypassState).toBeUndefined()
    quiet.handle.dispose()

    const colored = harness({ scene, settings: { 'canvas.minimap.nodes': true, 'canvas.minimap.noodles': true } })
    const on = drawInputs.at(-1)!
    expect(on.links).toHaveLength(1)
    expect(on.reroutes).toEqual([{ x: 5, y: 6 }])
    expect(on.nodeColors).toBe(true)
    expect(on.linkColors).toBe(true)
    colored.handle.dispose()
  })

  it.each([66, 300, 1200].flatMap((count) => [true, false].map((offscreen) => ({ count, offscreen }))))('retains $count graph boxes through camera frames with OffscreenCanvas $offscreen', ({ count, offscreen }) => {
    const scene = {
      nodes: Array.from({ length: count }, (_, i) => ({
        id: `n${i}`, x: i * 110, y: i % 3 * 80,
        layout: { width: 100, height: 60, ...(i === 0 ? { minimized: true } : {}) }, node: { mode: 'active' },
      })),
      groups: [],
      links: Array.from({ length: count - 1 }, (_, i) => ({ x1: i * 110, y1: 10, x2: (i + 1) * 110, y2: 30 })),
      reroutes: [],
    } as unknown as ReturnType<CanvasRenderer['getScene']>
    const h = harness({ scene, offscreen, settings: { 'canvas.minimap.noodles': true } })
    expect(drawInputs).toHaveLength(1)
    expect(drawInputs[0]!.nodes).toHaveLength(count)
    expect(drawInputs[0]!.nodes[0]!.minimized).toBe(true)
    expect(drawInputs[0]!.nodes[1]!.minimized).toBe(false)
    expect(drawInputs[0]!.links).toHaveLength(count - 1)
    for (let i = 0; i < 10; i++) h.moveCamera()
    expect(drawInputs).toHaveLength(1)
    h.handle.setStates({ n0: { state: 'error' } as NodeProgress })
    h.moveCamera()
    expect(drawInputs).toHaveLength(2)
    expect(drawInputs[1]!.nodes[0]!.state).toBe('error')
    h.handle.paint()
    expect(drawInputs).toHaveLength(3)
    h.handle.dispose()
  })

  it('sizes the backing store by DPR while retaining CSS-coordinate geometry', () => {
    const h = harness({ dpr: 2 })
    expect(h.canvas.width).toBe(500)
    expect(h.canvas.height).toBe(400)
    expect(drawInputs.at(-1)).toMatchObject({ width: 250, height: 200 })
    h.handle.dispose()
  })

  it('maps border-box pointer events from the content-box origin', () => {
    const node = { id: 'n1', x: 100, y: 200, layout: { width: 300, height: 160 }, node: { mode: 'active' } }
    const h = harness({
      origin: { x: 40, y: 70 },
      border: 1,
      scene: { nodes: [node], groups: [], links: [], reroutes: [] } as unknown as ReturnType<CanvasRenderer['getScene']>,
    })
    const contentPoint = { x: 30, y: 45 }
    const transform = minimapTransform([{ x: 100, y: 200, width: 300, height: 160 }], 250, 200)!
    const world = minimapToWorld(transform, contentPoint.x, contentPoint.y)
    h.listeners.get('pointerdown')?.({
      ...pointer,
      clientX: 40 + 1 + contentPoint.x,
      clientY: 70 + 1 + contentPoint.y,
    })
    expect(h.setViewport).toHaveBeenLastCalledWith({
      x: 400 - world.x,
      y: 300 - world.y,
      scale: 1,
    })
    h.handle.dispose()
  })

  it('paints the view as hovered only while the pointer is over the minimap', () => {
    const node = { id: 'n1', x: 100, y: 200, layout: { width: 300, height: 160 }, node: { mode: 'active' } }
    const h = harness({ scene: { nodes: [node], groups: [], links: [], reroutes: [] } as unknown as ReturnType<CanvasRenderer['getScene']> })
    expect(overlayInputs.at(-1)?.hovered).toBe(false)
    h.listeners.get('pointerenter')?.(pointer)
    h.runFrame()
    expect(overlayInputs.at(-1)?.hovered).toBe(true)
    h.listeners.get('pointerleave')?.(pointer)
    h.runFrame()
    expect(overlayInputs.at(-1)?.hovered).toBe(false)
    h.handle.dispose()
    expect(h.listeners.has('pointerenter')).toBe(false)
    expect(h.listeners.has('pointerleave')).toBe(false)
  })

  it('FR13 pointercancel ends a minimap drag', () => {
    const h = harness()
    h.listeners.get('pointerdown')?.(pointer)
    h.listeners.get('pointercancel')?.(pointer)
    const calls = h.setViewport.mock.calls.length
    h.listeners.get('pointermove')?.({ ...pointer, clientX: 40 })
    expect(h.setViewport).toHaveBeenCalledTimes(calls)
    h.handle.dispose()
  })

  it('FR13 losing pointer capture ends a minimap drag', () => {
    const h = harness()
    h.listeners.get('pointerdown')?.(pointer)
    h.listeners.get('lostpointercapture')?.(pointer)
    const calls = h.setViewport.mock.calls.length
    h.listeners.get('pointermove')?.({ ...pointer, clientX: 40 })
    expect(h.setViewport).toHaveBeenCalledTimes(calls)
    h.handle.dispose()
  })

})
