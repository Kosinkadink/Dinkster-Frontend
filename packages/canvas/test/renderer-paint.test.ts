/**
 * Renderer paint regression: drives the REAL CanvasRenderer through its
 * public renderNow() seam with a recording 2D context, proving diagnostic
 * paint reaches the canvas. Scene-side flag derivation (mismatch verdicts,
 * warned pins) is covered in scene.test.ts / dynamic-scene.test.ts; this
 * file owns "given those flags, the right pixels get the right color".
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { asConnectionId, asGraphDefId, asLineageId, asLinkId, asNodeId, asPortId, compile, coreCommandRegistry, DocumentStore, documentResolver, loadDocument, occurrenceDynamicView, occurrenceWalker, parseDinksterSchema, semanticTokensForTheme, type InputSpec, type Json, type NodeSchema, type WidgetKind, type WidgetRegistry, type WidgetView, type WorkflowDocument, builtInWidgetLooks, type WidgetSpec } from '@dinkster/core'
import { buildScene, frameBoundaryGrowthCommands, GROUP_HEADER_HEIGHT, REROUTE_RADIUS, REROUTE_SOCKET_OFFSET, REROUTE_SOCKET_RADIUS, type Scene, type SceneNode } from '../src/scene.js'
import { paintToolboxIcon } from '../src/icons.js'
import { createRegistryPainter } from '../src/registry-painter.js'
import { createInNodeEditorScene, inNodeEditorExamples } from '../gallery/in-node-editors.js'
import { createSaveTargetScene } from '../gallery/save-target-box.js'
import { canvasGridLayer, CanvasRenderer, dropTargetKey, PIN_DIAMOND_SCALE, PIN_SLICE_DIVIDER_SCREEN_PX, sceneVisualBounds, type CompanionDisplay, type PresenceActor } from '../src/renderer.js'
import { BYPASSED_BADGE, ERROR_BADGE, type BadgePlacement, type NodeBadge, hitTestBadge, MUTED_BADGE, PROBLEM_ERROR_BADGE, PROBLEM_WARNING_BADGE, problemBadge, outputRowKey, SUBGRAPH_BADGE, subgraphBadge } from '../src/badges.js'
import { hitTest, hitTestLink, hitTestPin, hoveredNodeAt } from '../src/hit.js'
import { commandForScene } from '../src/interaction.js'
import { CANVAS_DETAIL_MIN_SCALE, canvasColorsForTheme, canvasPaintTokens, canvasTypePaintForTheme, defaultTokens, typeColor, type DesignTokens } from '../src/tokens.js'
import { layoutBoundaryNode, projectNodeLayoutHeight, TITLE_START, widgetChromeRect, withPreviewRegion, type TextMeasurer, type WidgetMeasure, viewMeasure } from '../src/layout.js'
import type { NodePreview } from '../src/previews.js'
import { measureNumbers } from './number-row.js'

// Crisp edges center a side pin on the node's 1 px border, half a pixel
// inside the box's edge, and half a pixel below its row's center.
const PIN_INSET = 0.5
const PIN_DROP = 0.5

// The renderer's rAF loop is irrelevant here: renderNow() paints
// synchronously. Stub the scheduler so construction works under node.
beforeAll(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  vi.stubGlobal('Path2D', class Path2D {
    constructor(readonly d: string) {}
    moveTo() {}
    lineTo() {}
    closePath() {}
  })
  vi.stubGlobal('OffscreenCanvas', undefined)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

interface PaintCall {
  readonly method: string
  readonly args: readonly unknown[]
  readonly strokeStyle: string
  readonly fillStyle: string
  readonly lineWidth: number
  readonly lineCap: CanvasLineCap
  readonly lineDash: readonly number[]
  readonly lineDashOffset: number
  readonly shadowColor: string
  readonly shadowBlur: number
  readonly globalAlpha: number
  readonly font: string
}

/**
 * Proxy-based recording context: the full renderer touches a wide 2D API
 * surface (roundRect, clip, setLineDash, text...), so rather than stubbing
 * each method, record EVERY call with a snapshot of the styles active at
 * call time - which is exactly what would hit the screen. save/restore
 * maintain a real state stack so alpha/style snapshots stay faithful for
 * paths that scope their changes (groups, boundary dashes) - without it a
 * scoped globalAlpha would leak into every later snapshot.
 */
/** The text, or its start cut with three dots to fit a narrow node. */
function fitted(painted: unknown, text: string): boolean {
  const value = String(painted)
  return value === text || (value.endsWith('...') && value.length > 3 && text.startsWith(value.slice(0, -3)))
}

function recordingCtx(calls: PaintCall[] = []): { ctx: CanvasRenderingContext2D; calls: PaintCall[] } {
  let state: Record<string, unknown> = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineDash: [],
    lineDashOffset: 0,
    shadowColor: '',
    shadowBlur: 0,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  }
  const stack: Record<string, unknown>[] = []
  const multiply = (a: number, b: number, c: number, d: number, e: number, f: number) => {
    const m = state.transform as DOMMatrix
    state.transform = { a: m.a * a + m.c * b, b: m.b * a + m.d * b,
      c: m.a * c + m.c * d, d: m.b * c + m.d * d, e: m.a * e + m.c * f + m.e, f: m.b * e + m.d * f + m.f }
  }
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined
      if (prop in state) return state[prop]
      if (prop === 'measureText') return (text: unknown) => ({ width: String(text).length * 6 })
      if (prop === 'getTransform') return () => ({ ...(state.transform as DOMMatrix) })
      if (prop === 'getLineDash') return () => [...state.lineDash as number[]]
      return (...args: unknown[]) => {
        if (prop === 'save') stack.push({ ...state })
        if (prop === 'setTransform') state.transform = typeof args[0] === 'object' ? { ...args[0] } :
          { a: args[0], b: args[1], c: args[2], d: args[3], e: args[4], f: args[5] }
        if (prop === 'resetTransform') state.transform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
        if (prop === 'translate') multiply(1, 0, 0, 1, Number(args[0]), Number(args[1]))
        if (prop === 'scale') multiply(Number(args[0]), 0, 0, Number(args[1]), 0, 0)
        if (prop === 'rotate') { const n = Number(args[0]); multiply(Math.cos(n), Math.sin(n), -Math.sin(n), Math.cos(n), 0, 0) }
        if (prop === 'transform') multiply(...args as [number, number, number, number, number, number])
        calls.push({
          method: prop,
          args,
          strokeStyle: String(state.strokeStyle),
          fillStyle: String(state.fillStyle),
          lineWidth: Number(state.lineWidth),
          lineCap: state.lineCap as CanvasLineCap,
          lineDash: state.lineDash as readonly number[],
          lineDashOffset: Number(state.lineDashOffset),
          shadowColor: String(state.shadowColor),
          shadowBlur: Number(state.shadowBlur),
          globalAlpha: Number(state.globalAlpha),
          font: String(state.font),
        })
        if (prop === 'setLineDash') state.lineDash = [...(args[0] as readonly number[])]
        if (prop === 'restore') state = stack.pop() ?? state
        if (prop === 'createPattern') return {
          toString: () => 'checkerboard',
          setTransform: (matrix: DOMMatrix2DInit) => calls.push({ ...calls.at(-1)!, method: 'patternTransform', args: [matrix] }),
        }
        return undefined
      }
    },
    set(_t, prop, value) {
      if (typeof prop === 'string') state[prop] = value
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

function fakeCanvas(ctx: CanvasRenderingContext2D): HTMLCanvasElement {
  const canvas = {
    getContext: () => ctx,
    clientWidth: 1600,
    clientHeight: 1200,
    width: 0,
    height: 0,
    ownerDocument: { createElement: () => {
      const recording = recordingCtx()
      return { width: 0, height: 0, recording, getContext: () => recording.ctx }
    } },
  }
  Object.assign(ctx, { canvas })
  return canvas as unknown as HTMLCanvasElement
}

function mutableCanvas(ctx: CanvasRenderingContext2D, clientWidth: number, clientHeight: number): {
  canvas: HTMLCanvasElement
  size: { clientWidth: number; clientHeight: number }
  assignments: { width: number; height: number }
} {
  const size = { clientWidth, clientHeight }
  const assignments = { width: 0, height: 0 }
  let width = 0
  let height = 0
  const canvas = {
    ...fakeCanvas(ctx),
    get clientWidth() { return size.clientWidth },
    get clientHeight() { return size.clientHeight },
    get width() { return width },
    set width(value: number) { assignments.width += 1; width = value },
    get height() { return height },
    set height(value: number) { assignments.height += 1; height = value },
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, size, assignments }
}

const measure: TextMeasurer = (text) => text.length * 6
const widgetMeasure: WidgetMeasure = Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks })

it('open wall sockets preserve required and optional semantics on both faces without changing Repeat controls', () => {
  const type = { kind: 'concrete' as const, name: 'INT' }
  const schema: NodeSchema = { type: 'Sockets', displayName: 'Sockets', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'required', type, optional: false },
      { kind: 'input', id: 'optional', type, optional: true },
      { kind: 'output', id: 'guaranteed', type },
      { kind: 'output', id: 'maybe', type, optional: true },
    ] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'wall-sockets', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
      frame: { id: 'frame', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times',
        outputRoles: { guaranteed: { kind: 'last' }, maybe: { kind: 'last' } } } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { inner: { id: 'inner', type: 'Sockets', values: {} } },
      boundary: { body: [
        { kind: 'input', id: 'required', binds: { kind: 'port', node: 'inner', port: 'required' } },
        { kind: 'input', id: 'optional', binds: { kind: 'port', node: 'inner', port: 'optional' } },
        { kind: 'output', id: 'guaranteed', binds: { kind: 'port', node: 'inner', port: 'guaranteed' } },
        { kind: 'output', id: 'maybe', binds: { kind: 'port', node: 'inner', port: 'maybe' } },
      ] } },
  }, view: { graphs: { root: { nodes: { frame: { position: { x: 100, y: 100 }, frame: { open: true } } } },
    body: { nodes: { inner: { position: { x: 40, y: 40 } } } } } } }).document!
  const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure, widgetMeasure })
  const frame = scene.nodes.find((node) => node.id === 'frame')!
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    renderer.setScene(scene)
    renderer.setOverlay({ hoveredNode: frame.id })
    renderer.renderNow()
    const holeRadius = Math.max(canvasPaintTokens.pin.optionalMinRadius,
      defaultTokens.pinRadius * canvasPaintTokens.pin.optionalRadiusRatio)
    for (const pin of frame.layout.pins.filter((pin) => !pin.ghost)) {
      const hollow = pin.portId === 'optional' || pin.portId === 'maybe' || pin.portId === '$times'
      const xs = [pin.x ?? (pin.direction === 'in' ? 0 : frame.layout.width),
        ...(pin.innerX === undefined ? [] : [pin.innerX])]
      for (const x of xs) {
        const arcs = calls.filter((call) => call.method === 'arc' && call.args[0] === frame.x + x && call.args[1] === frame.y + pin.y)
        expect(arcs.some((call) => call.args[2] === defaultTokens.pinRadius), pin.portId).toBe(true)
        expect(arcs.some((call) => call.args[2] === holeRadius), pin.portId).toBe(hollow)
      }
    }
  } finally { renderer.dispose() }
})

it('keeps nested gesture coordinates through late scenes without changing accepted input', () => {
  const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: {} } },
    { kind: 'choice', id: 'enabled', required: true, default: 'off', shared: [],
      options: [{ key: 'off', rows: [] }, { key: 'on', rows: [] }] },
    { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'pending-input', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
      frame: { id: 'frame', type: '#body', values: { $times: 3, amount: 7 }, region: { kind: 'repeat', countPort: '$times' } },
      other: { id: 'other', type: 'Amount', values: { amount: 11 } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { inner: { id: 'inner', type: 'Amount', values: { amount: 3 } } },
      boundary: { body: [
        { kind: 'input', id: 'amount', promoted: true, binds: { kind: 'port', node: 'inner', port: 'amount' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ] } },
  }, view: { graphs: { root: { nodes: { frame: { position: { x: 100, y: 100 }, frame: { open: true } },
    other: { position: { x: 1200, y: 100 } } } },
  body: { nodes: { inner: { position: { x: 40, y: 40 } } } } } } }).document!
  const input = { document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure,
    widgetMeasure: Object.assign((spec: InputSpec['widget']) => ({ viewId: spec?.widgetType === 'BOOLEAN' ? 'core.toggle' : 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) }
  const accepted = buildScene(input)
  const original = structuredClone(accepted)
  const child = accepted.nodes.find((node) => node.source?.nodeId === 'inner')!
  const frame = accepted.nodes.find((node) => node.id === 'frame')!
  const { ctx } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    renderer.setScene(accepted)
    for (const [dx, dy] of [[-80, -40], [0, -40], [-80, 0], [0, 0]] as const) {
      renderer.setOverlay({ resizePreview: { nodeId: frame.id, x: frame.x + dx, y: frame.y + dy,
        width: frame.layout.width + 80, height: frame.layout.height + 40 } })
      const release = renderer.retainGesturePresentation()
      const store = new DocumentStore(document, coreCommandRegistry())
      expect(store.dispatch(commandForScene(renderer.getScene(), { command: 'node.move', params: {
        graphId: 'root', positions: { [child.id]: { x: child.x + 23, y: child.y + 9 } },
      } }, store.doc)).ok).toBe(true)
      expect(store.doc.view.graphs.body!.nodes.inner!.position).toEqual({ x: 63, y: 49 })
      release()
    }
    let layerPosition: { readonly x: number; readonly y: number } | undefined
    renderer.setCanvasLayers([{ id: 'test.pending', position: 'foreground', draw: ({ nodes }) => {
      const node = nodes.find((item) => item.id === child.id)!
      layerPosition = { x: node.x, y: node.y }
    } }])
    let replaced = 0
    renderer.onSceneReplaced(() => { replaced++ })
    renderer.setOverlay({ dragOffsets: new Map([[frame.id, { dx: 37, dy: -19 }], [child.id, { dx: 37, dy: -19 }]]) })
    const releaseFrame = renderer.retainGesturePresentation()
    renderer.setOverlay({ dragOffsets: new Map([[child.id, { dx: 23, dy: 9 }]]) })
    const releaseChild = renderer.retainGesturePresentation()
    expect(replaced).toBe(0)
    const check = () => {
      const scene = renderer.getScene()
      const shown = scene.nodes.find((node) => node.id === child.id)!
      expect(shown.x).toBe(child.x + 60)
      expect(shown.y).toBe(child.y - 10)
      expect(shown.source!.offsetX).toBe(child.source!.offsetX + 37)
      expect(shown.source!.offsetY).toBe(child.source!.offsetY - 19)
      expect(scene.nodes.find((node) => node.id === 'other')!.node.values.amount).toBe(11)
      const hit = hitTest(scene, shown.x + shown.layout.width / 2, shown.y + shown.layout.headerHeight / 2)
      expect(hit).toMatchObject({ kind: 'header', node: { id: child.id } })
    }
    check()
    renderer.renderNow()
    expect(layerPosition).toEqual({ x: child.x + 60, y: child.y - 10 })
    renderer.setScene(buildScene(input))
    check()
    expect(renderer.getScene().nodes.find((node) => node.id === 'frame')!.y).toBe(frame.y - 19)
    expect(frameBoundaryGrowthCommands(renderer.getScene(), document, new Set(['frame']))).not.toEqual([])
    renderer.renderNow()
    expect(layerPosition).toEqual({ x: child.x + 60, y: child.y - 10 })
    expect(accepted).toEqual(original)
    expect(document.graphs.body!.nodes.inner!.values.amount).toBe(3)
    expect(document.view.graphs.body!.nodes.inner!.position).toEqual({ x: 40, y: 40 })
    releaseFrame()
    check()
    releaseChild()
    expect(renderer.getScene().nodes.find((node) => node.id === child.id)).toEqual(child)
    renderer.renderNow()
    expect(layerPosition).toEqual({ x: child.x, y: child.y })
  } finally { renderer.dispose() }
})

it('clears the whole canvas on the next frame while an open frame fades in', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-fade', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
      frame: { id: 'frame', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
      nodes: { inner: { id: 'inner', type: 'Pass', values: {} } },
      boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'out' } }] } },
  }, view: { graphs: { root: { nodes: { frame: { position: { x: 100, y: 100 }, frame: { open: true } } } },
    body: { nodes: { inner: { position: { x: 40, y: 40 } } } } } } }).document!
  const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure, widgetMeasure })
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    renderer.setScene({ ...scene, nodes: [], links: [] })
    renderer.setScene(scene, true)
    now += 40
    renderer.renderNow()
    expect(renderer.nodePresentationForPaint('frame').opacity).toBeLessThan(1)
    calls.length = 0
    renderer.renderNow()
    const background = calls.find((call) => call.method === 'fillRect' && call.fillStyle === defaultTokens.colors.canvasBackground)!
    expect(background.globalAlpha).toBe(1)
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('keeps the toolbox on an opening frame, hides it during drag and restores it afterwards', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const sceneWith = (open: boolean) => {
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-toolbox', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        box: { id: 'box', type: '#body', values: {} },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
        nodes: { inner: { id: 'inner', type: 'Pass', values: {} } },
        boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'out' } }] } },
    }, view: { graphs: { root: { nodes: { box: { position: { x: 100, y: 100 }, frame: { open } } } },
      body: { nodes: { inner: { position: { x: 300, y: 200 } } } } } } }).document!
    return buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure, widgetMeasure })
  }
  const closed = sceneWith(false)
  const opened = sceneWith(true)
  const { ctx } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  const centerX = () => { const box = renderer.getToolboxLayout()!; return box.x + box.width / 2 }
  try {
    renderer.setScene(closed)
    renderer.setToolbox([[{ kind: 'button', button: { id: 'core.delete', icon: 'trash-2', label: 'Delete' } }]])
    renderer.setOverlay({ selection: new Set(['box']) })
    const restingY = renderer.getToolboxLayout()!.y
    renderer.setScene(opened, true)
    now += 40
    renderer.renderNow()
    const painted = renderer.nodeForPaint(renderer.getScene().nodes.find((node) => node.id === 'box')!)
    const committed = renderer.getScene().nodes.find((node) => node.id === 'box')!
    // Mid-opening the frame is wider than closed but not yet at its final width.
    expect(painted.layout.width).toBeGreaterThan(closed.nodes[0]!.layout.width)
    expect(painted.layout.width).toBeLessThan(committed.layout.width)
    expect(centerX()).toBeCloseTo(painted.x + painted.layout.width / 2)
    expect(renderer.getToolboxLayout()!.y).toBeCloseTo(restingY)
    now += 1000
    renderer.renderNow()
    const settledX = centerX()
    expect(settledX).toBeCloseTo(committed.x + committed.layout.width / 2)
    renderer.setOverlay({ selection: new Set(['box']), dragOffsets: new Map([['box', { dx: 37, dy: -23 }]]) })
    expect(renderer.getToolboxLayout()).toBeUndefined()
    renderer.setOverlay({ selection: new Set(['box']) })
    expect(centerX()).toBeCloseTo(settledX)
    expect(renderer.getToolboxLayout()!.y).toBeCloseTo(restingY)
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it.each([false, true])('paints and hits overlapping frames and nodes in sibling order (Repeat: %s)', (repeat) => {
  const type = { kind: 'concrete' as const, name: 'INT' }
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type, optional: true },
      { kind: 'input', id: 'count', displayName: 'Count', type, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 7 } },
      { kind: 'output', id: 'out', type }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-stacking', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
      outer: { id: 'outer', type: 'Pass', title: 'Unrelated node', values: {} },
      frame: { id: 'frame', type: '#body', values: repeat ? { $times: 3 } : {},
        ...(repeat ? { region: { kind: 'repeat', countPort: '$times' } } : {}) },
    }, links: {}, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Open frame', nextOrdinal: 1, nodes: { inner: { id: 'inner', type: 'Pass', values: {} } },
      links: {}, nets: {}, reroutes: {}, boundary: { body: [
        { kind: 'input', id: 'entering', displayName: 'Entering', binds: { kind: 'port', node: 'inner', port: 'in' } },
        { kind: 'output', id: 'leaving', displayName: 'Leaving', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ] } },
  }, view: { graphs: { root: { nodes: { frame: { position: { x: 300, y: 100 }, frame: { open: true } },
    outer: { position: { x: 0, y: 0 } } } }, body: { nodes: { inner: { position: { x: 60, y: 50 } } } } } } }).document!
  const built = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure, widgetMeasure })
  const outer = built.nodes.find((node) => node.id === 'outer')!
  const baseFrame = built.nodes.find((node) => node.id === 'frame')!
  const pin = baseFrame.layout.pins.find((pin) => pin.portId === 'entering')!
  const field = outer.layout.rows.find((row) => row.kind === 'widget')!
  const row = { ...field, label: 'Frame count', inset: defaultTokens.padX, width: defaultTokens.nodeMinWidth,
    y: pin.y + defaultTokens.rowHeight }
  const frame = { ...baseFrame, layout: { ...baseFrame.layout, rows: [...baseFrame.layout.rows, row] } }
  const original = { ...built, nodes: built.nodes.map((node) => node.id === frame.id ? frame : node) }
  const crossingY = frame.y + frame.layout.height + 80
  const crossing: Scene = { ...original,
    nodes: original.nodes.map(node => node.id === frame.id
      ? { ...node, layout: { ...node.layout, height: node.layout.height + 100 } } : node),
    links: [...original.links, {
      id: 'outside', from: { kind: 'port', node: outer.id, port: 'out' },
      to: { kind: 'port', node: outer.id, port: 'in' },
      x1: frame.x - 100, x2: frame.x + frame.layout.width + 100, y1: crossingY, y2: crossingY,
    }] }
  expect(hitTestLink(crossing, frame.x - 50, crossingY)?.id).toBe('outside')
  expect(hitTestLink(crossing, frame.x + 25, crossingY)).toBeUndefined()
  expect(hitTest(crossing, frame.x + 25, crossingY)).toMatchObject({ kind: 'body', node: { id: 'frame' } })
  for (const last of [false, true]) for (const selected of ['frame', 'outer']) {
    const placed = { ...outer, x: frame.x - 40, y: frame.y + pin.y - 20 }
    const rest = original.nodes.filter((node) => node.id !== outer.id)
    const scene = { ...original, nodes: last ? [...rest, placed] : [placed, ...rest] }
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      renderer.setScene(scene)
      renderer.setBadges({ frame: [SUBGRAPH_BADGE] })
      renderer.setOverlay({ selection: new Set([selected]) })
      renderer.renderNow()
      const labelAt = calls.findIndex((call) => call.method === 'fillText' && call.args[0] === 'Entering')
      const outerAt = calls.findIndex((call) => call.method === 'roundRect' && call.args[0] === placed.x &&
        call.args[1] === placed.y && call.args[2] === placed.layout.width && call.args[3] === placed.layout.height)
      expect(labelAt).toBeGreaterThanOrEqual(0)
      expect(outerAt > labelAt).toBe(last)
      if (repeat) {
        const row = frame.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.side === 'out')!
        if (row.kind !== 'widget') throw new Error('Missing Repeat field')
        const fieldAt = calls.findIndex((call) => call.method === 'fillRect' &&
          call.args[0] === frame.x + row.inset && call.args[1] === frame.y + row.y &&
          call.args[2] === row.width)
        expect(fieldAt).toBeGreaterThanOrEqual(0)
        expect(outerAt > fieldAt).toBe(last)
        const fieldX = frame.x + row.inset + row.width! / 2
        const fieldY = frame.y + row.y + row.height / 2
        expect(hitTest(original, fieldX, fieldY).kind).toBe('widget')
        const coveredScene = { ...scene, nodes: scene.nodes.map((node) => node.id === 'outer'
          ? { ...node, x: fieldX - 30, y: fieldY - 10 } : node) }
        const covered = hitTest(coveredScene, fieldX, fieldY)
        expect(covered).toMatchObject(last ? { kind: 'header', node: { id: 'outer' } }
          : { kind: 'widget', node: { id: 'frame' } })
      }
      const hit = hitTest(scene, frame.x, frame.y + pin.y)
      expect(hit).toMatchObject(last ? { kind: 'header', node: { id: 'outer' } }
        : { kind: 'pin', node: { id: 'frame' } })
      expect(hitTestPin(scene, frame.x, frame.y + pin.y)?.node.id).toBe(last ? undefined : 'frame')
      expect(hoveredNodeAt(scene, frame.x, frame.y + pin.y)?.id).toBe(last ? 'outer' : 'frame')
      const fieldAt = calls.findIndex((call) => call.method === 'fillText' && call.args[0] === 'Frame count')
      expect(fieldAt).toBeGreaterThanOrEqual(0)
      expect(outerAt > fieldAt).toBe(last)
      const fieldX = frame.x + row.inset + 20
      const fieldY = frame.y + row.y + row.height / 2
      expect(hitTest(original, fieldX, fieldY)).toMatchObject({ kind: 'widget', node: { id: 'frame' } })
      const fieldScene = { ...scene, nodes: scene.nodes.map((node) => node.id === 'outer'
        ? { ...node, x: fieldX - 40, y: fieldY - 15 } : node) }
      expect(hitTest(fieldScene, fieldX, fieldY)).toMatchObject(last ? { kind: 'header', node: { id: 'outer' } }
        : { kind: 'widget', node: { id: 'frame' } })
      const headerScene = { ...scene, nodes: scene.nodes.map((node) => node.id === 'outer'
        ? { ...node, x: frame.x + 25, y: frame.y - 5 } : node) }
      const headerHit = hitTest(headerScene, frame.x + 50, frame.y + 10)
      expect(headerHit.kind === 'header' ? headerHit.node.id : headerHit.kind).toBe(last ? 'outer' : 'frame')
      const badge = renderer.getNodeBadgeLayout(frame)[0]!
      for (const delta of [70, -12]) {
        renderer.setOverlay({ resizePreview: { nodeId: frame.id, x: frame.x, y: frame.y,
          width: frame.layout.width + delta, height: frame.layout.height } })
        const live = renderer.nodeForPaint(frame)
        expect(renderer.getNodeBadgeLayout(live)[0]!.x).toBe(badge.x + delta)
      }
      renderer.setOverlay({ selection: new Set([selected]) })
      const badgeX = badge.x + badge.width / 2
      const badgeY = badge.y + badge.height / 2
      const badges = { frame: [SUBGRAPH_BADGE] }
      const layout = (node: SceneNode) => renderer.getNodeBadgeLayout(node)
      expect(hitTestBadge(original, badges, badgeX, badgeY, layout)?.node.id).toBe('frame')
      const badgeScene = { ...scene, nodes: scene.nodes.map((node) => node.id === 'outer'
        ? { ...node, x: badgeX - 30, y: badgeY - 10 } : node) }
      expect(hitTestBadge(badgeScene, badges, badgeX, badgeY, layout)?.node.id).toBe(last ? undefined : 'frame')
      expect(hitTestPin(original, frame.x, frame.y + pin.y)?.node.id).toBe('frame')
      const inner = scene.nodes.find((node) => node.source?.frameId === frame.id)!
      for (const held of [outer, frame, inner]) {
        const moving = held === frame ? [frame, inner] : [held]
        renderer.setOverlay({ selection: new Set([held.id]),
          dragOffsets: new Map(moving.map((node) => [node.id, { dx: 37, dy: 19 }])) })
        calls.length = 0
        renderer.renderNow()
        const bodyAt = (id: string) => {
          const node = renderer.nodeForPaint(scene.nodes.find((node) => node.id === id)!)
          const index = calls.findIndex((call) => call.method === 'roundRect' &&
            call.args[0] === node.x && call.args[1] === node.y &&
            call.args[2] === node.layout.width && call.args[3] === node.layout.height)
          expect(index).toBeGreaterThanOrEqual(0)
          return index
        }
        if (held === outer) expect(bodyAt(outer.id)).toBeGreaterThan(bodyAt(inner.id))
        else if (held === frame) {
          expect(bodyAt(frame.id)).toBeGreaterThan(bodyAt(outer.id))
          expect(bodyAt(inner.id)).toBeGreaterThan(bodyAt(frame.id))
        } else {
          expect(bodyAt(inner.id)).toBeGreaterThan(bodyAt(outer.id))
          expect(bodyAt(inner.id)).toBeGreaterThan(bodyAt(frame.id))
        }
      }
      renderer.setOverlay({ selection: new Set([selected]) })
      calls.length = 0
      renderer.renderNow()
      const restoredLabel = calls.findIndex((call) => call.method === 'fillText' && call.args[0] === 'Entering')
      const restoredOuter = calls.findIndex((call) => call.method === 'roundRect' &&
        call.args[0] === placed.x && call.args[1] === placed.y && call.args[2] === placed.layout.width)
      expect(restoredOuter > restoredLabel).toBe(last)
    } finally { renderer.dispose() }
  }
})

it.each(['plain', 'repeat', 'carried', 'fan-out'])('keeps walls fixed during node drags and previews corner resizes with attached wires (%s)', (mode) => {
  const repeat = mode !== 'plain'
  const ports = mode === 'carried' ? ['', '2', '3'] : ['']
  const type = { kind: 'concrete' as const, name: 'INT' }
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: ports.flatMap((suffix) => [{ kind: 'input' as const, id: `in${suffix}`, type, optional: true },
      { kind: 'output' as const, id: `out${suffix}`, type }]) }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'held-frame-wire', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { frame: { id: 'frame', type: '#body',
      values: repeat ? { $times: 3, ...(mode === 'carried' ? { input: 1, input2: 2, input3: 3 } : {}) } : {},
      ...(repeat ? { region: { kind: 'repeat', countPort: '$times', ...(mode === 'carried' ? {
        statePorts: ports.map((suffix) => `input${suffix}`),
        outputRoles: Object.fromEntries(ports.map((suffix) => [`output${suffix}`, { kind: 'state', statePort: `input${suffix}` }])),
      } : {}) } } : {}) } }, links: {}, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { inner: { id: 'inner', type: 'Pass', values: {} },
      ...(mode === 'fan-out' ? { other: { id: 'other', type: 'Pass', values: {} } } : {}) }, links: {}, nets: {}, reroutes: {},
      boundary: { body: ports.flatMap((suffix) => [
        { kind: 'input', id: `input${suffix}`, binds: { kind: 'port', node: 'inner', port: `in${suffix}` },
          ...(mode === 'fan-out' ? { alsoBinds: [{ kind: 'port', node: 'other', port: `in${suffix}` }] } : {}) },
        { kind: 'output', id: `output${suffix}`, binds: { kind: 'port', node: 'inner', port: `out${suffix}` } },
      ]) } },
  }, view: { graphs: { root: { nodes: { frame: { position: { x: 400, y: 200 },
    frame: { open: true, width: 1200, height: 1000, origin: { x: 300, y: 200 } } } } },
    body: { nodes: { inner: { position: { x: 80, y: 70 } },
      ...(mode === 'fan-out' ? { other: { position: { x: 360, y: 250 } } } : {}) } } } } }).document!
  const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure, widgetMeasure })
  const frame = scene.nodes.find((node) => node.id === 'frame')!
  const inner = scene.nodes.find((node) => node.source?.nodeId === 'inner')!
  const gestures = [
    ...([[-260, -120], [400, 200], [-10, 15]] as const).map(([dx, dy]) => ({ dx, dy, handle: '', change: 0 })),
    ...[1, -1].flatMap((change) => ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'].map((handle) => ({
      dx: handle.includes('w') ? -140 * change : 0, dy: handle.includes('n') ? -80 * change : 0, handle, change,
    }))),
  ]
  for (const { dx, dy, handle, change } of gestures) {
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      renderer.setViewport({ x: 0, y: 0, scale: 1 })
      renderer.setScene(scene)
      const resize = handle === '' ? undefined : {
        nodeId: frame.id, x: frame.x + dx, y: frame.y + dy,
        width: frame.layout.width + (handle === 'n' || handle === 's' ? 0 : 140 * change),
        height: frame.layout.height + (handle === 'e' || handle === 'w' ? 0 : 80 * change),
      }
      renderer.setOverlay(resize === undefined
        ? { dragOffsets: new Map([[inner.id, { dx, dy }]]) } : { resizePreview: resize })
      renderer.renderNow()
      const held = renderer.nodeForPaint(frame)
      const store = new DocumentStore(document, coreCommandRegistry())
      store.dispatch(commandForScene(scene, resize === undefined
        ? { command: 'node.move', params: { graphId: 'root', positions: { [inner.id]: { x: inner.x + dx, y: inner.y + dy } } } }
        : { command: 'view.setNodeSize', params: { graphId: 'root', nodeId: frame.id,
          size: { width: resize.width, height: resize.height }, position: { x: resize.x, y: resize.y } } }, document))
      const released = resize === undefined ? frame
        : buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
          tokens: defaultTokens, measure, widgetMeasure }).nodes.find((node) => node.id === frame.id)!
      expect(held.layout.pins).toEqual(released.layout.pins)
      expect(held.layout.rows).toEqual(released.layout.rows)
      expect({ x: held.x, y: held.y, width: held.layout.width, height: held.layout.height }).toEqual({
        x: released.x, y: released.y, width: released.layout.width, height: released.layout.height,
      })
      for (const link of scene.links.filter((link) => link.boundary)) {
        const entering = link.from.kind === 'port' && link.from.node === frame.id
        const edge = entering ? link.from : link.to
        const pin = released.layout.pins.find((pin) => pin.direction === (entering ? 'in' : 'out') &&
          edge.kind === 'port' && pin.portId === edge.port)!
        const ringX = released.x + (pin.innerX ?? pin.x ?? (entering ? 0 : released.layout.width))
        const ringY = released.y + pin.y
        const endpoint = entering ? link.to : link.from
        const moving = resize === undefined && endpoint.kind === 'port' && endpoint.node === inner.id
        const nodeX = (entering ? link.x2 : link.x1) + (moving ? dx : 0)
        const nodeY = (entering ? link.y2 : link.y1) + (moving ? dy : 0)
        const curves = calls.flatMap((call, index) => call.method === 'bezierCurveTo' ? [{ start: calls[index - 1], end: call }] : [])
        expect(curves.some(({ start, end }) => start?.method === 'moveTo' &&
          start.args[0] === (entering ? ringX : nodeX) && start.args[1] === (entering ? ringY : nodeY) &&
          end.args[4] === (entering ? nodeX : ringX) && end.args[5] === (entering ? nodeY : ringY)),
        `whole ${entering ? 'input' : 'output'} wire during (${dx},${dy}) drag`).toBe(true)
      }
    } finally { renderer.dispose() }
  }
})

it('settles automatic frame bounds and both wall-wire anchors without delaying the dragged child or adding undo', () => {
  const type = { kind: 'concrete' as const, name: 'INT' }
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type, optional: true }, { kind: 'output', id: 'out', type }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-settle', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
      frame: { id: 'frame', type: '#body', values: {} }, source: { id: 'source', type: 'Pass', values: {} },
      sink: { id: 'sink', type: 'Pass', values: {} },
    }, links: {
      incoming: { id: 'incoming', from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'input' } },
      outgoing: { id: 'outgoing', from: { node: 'frame', port: 'output' }, to: { node: 'sink', port: 'in' } },
    }, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { inner: { id: 'inner', type: 'Pass', values: {} } },
      links: {}, nets: {}, reroutes: {}, boundary: { body: [
        { kind: 'input', id: 'input', binds: { kind: 'port', node: 'inner', port: 'in' } },
        { kind: 'output', id: 'output', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ] } },
  }, view: { graphs: { root: { nodes: {
    frame: { position: { x: 400, y: 200 }, frame: { open: true } },
    source: { position: { x: 50, y: 100 } }, sink: { position: { x: 1200, y: 100 } },
  } }, body: { nodes: { inner: { position: { x: 80, y: 70 } } } } } } }).document!
  const project = (document: WorkflowDocument) => buildScene({ document, graphId: 'root',
    resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure, widgetMeasure })
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    const original = project(document)
    for (const [dx, dy] of [[430, 170], [-230, -140]] as const) {
      const store = new DocumentStore(document, coreCommandRegistry())
      renderer.setScene(original)
      const frame = renderer.getScene().nodes.find((node) => node.id === 'frame')!
      const child = original.nodes.find((node) => node.source?.nodeId === 'inner')!
      renderer.setOverlay({ dragOffsets: new Map([[child.id, { dx, dy }]]) })
      expect(renderer.nodeForPaint(child)).toMatchObject({ x: child.x + dx, y: child.y + dy })
      const release = renderer.retainGesturePresentation()
      expect(store.dispatch(commandForScene(original, { command: 'node.move', params: {
        graphId: 'root', positions: { [child.id]: { x: child.x + dx, y: child.y + dy } },
      } }, document)).ok).toBe(true)
      const target = project(store.doc)
      renderer.setScene(target, true)
      release()
      const settled = renderer.getScene().nodes.find((node) => node.id === 'frame')!
      const snapshot = structuredClone(store.doc)
      expect(renderer.nodeForPaint(settled).layout.width).toBe(frame.layout.width)
      now += canvasPaintTokens.motion.fold / 2
      calls.length = 0
      renderer.renderNow()
      const shown = renderer.nodeForPaint(settled)
      expect(shown.layout.width).toBeGreaterThan(frame.layout.width)
      expect(shown.layout.width).toBeLessThan(settled.layout.width)
      expect(renderer.nodeForPaint(renderer.getScene().nodes.find((node) => node.id === child.id)!))
        .toMatchObject({ x: child.x + dx, y: child.y + dy })
      const curves = calls.flatMap((call, index) => call.method === 'bezierCurveTo' ? [{ start: calls[index - 1]!, end: call }] : [])
      for (const link of target.links) {
        const internal = link.source?.frameId === 'frame'
        const end = internal ? link.from : link.to
        const entering = end.kind === 'port' && end.node === 'frame'
        const pin = shown.layout.pins.find((pin) => pin.direction === (entering ? 'in' : 'out'))!
        const x = shown.x + ((internal ? pin.innerX : pin.x) ?? (entering ? 0 : shown.layout.width))
        const y = shown.y + pin.y
        const wallAtStart = internal === entering
        expect(curves.filter(({ start }) => start.method === 'moveTo')
          .map(({ start, end }) => [start.args[0], start.args[1], end.args[4], end.args[5]]), link.id).toContainEqual([
          expect.closeTo(wallAtStart ? x : link.x1, 7), expect.closeTo(wallAtStart ? y : link.y1, 7),
          expect.closeTo(wallAtStart ? link.x2 : x, 7), expect.closeTo(wallAtStart ? link.y2 : y, 7),
        ])
      }
      const committedPin = settled.layout.pins.find((pin) => pin.direction === 'out')!
      expect(hitTestPin(renderer.getScene(), settled.x + (committedPin.x ?? settled.layout.width), settled.y + committedPin.y))
        .toMatchObject({ node: { id: 'frame' }, pin: { portId: 'output' } })
      const oldPin = frame.layout.pins.find((pin) => pin.direction === 'out')!
      expect(hitTestPin(renderer.getScene(), frame.x + (oldPin.x ?? frame.layout.width), frame.y + oldPin.y)?.node.id).not.toBe('frame')
      const halfway = { x: shown.x, y: shown.y, width: shown.layout.width }
      renderer.setScene(original, true)
      expect(renderer.nodeForPaint(renderer.getScene().nodes.find((node) => node.id === 'frame')!))
        .toMatchObject({ x: halfway.x, y: halfway.y, layout: { width: halfway.width } })
      renderer.setReducedMotion(true)
      expect(renderer.nodeForPaint(renderer.getScene().nodes.find((node) => node.id === 'frame')!)).toEqual(frame)
      renderer.setScene(target, true)
      expect(renderer.nodeForPaint(renderer.getScene().nodes.find((node) => node.id === 'frame')!)).toEqual(settled)
      renderer.setReducedMotion(false)
      expect(store.doc).toEqual(snapshot)
      expect(store.undo()).toBe(true)
      expect(store.doc.view).toEqual(document.view)
      expect(store.undo()).toBe(false)
      now += 1000
    }
  } finally { renderer.dispose(); vi.restoreAllMocks() }
})

it.each([true, false])('lets opened frames shrink around folded previews and grows them when previews open (declared: %s)', (declared) => {
  const schema: NodeSchema = { type: 'Picture', displayName: 'Picture', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'image', type: { kind: 'variable', templateId: 'media',
      allowedTypes: ['IMAGE', 'MASK'].map((name) => ({ kind: 'concrete', name })) }, ...(declared ? { preview: true } : {}) }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'folded-frame', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { frame: { id: 'frame', type: '#body', values: {} } }, links: {}, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { picture: { id: 'picture', type: 'Picture', values: {} } }, links: {}, nets: {}, reroutes: {} },
  }, view: { graphs: {
    root: { nodes: { frame: { position: { x: 400, y: 200 }, frame: { open: true, width: 1, height: 1 } } } },
    body: { nodes: { picture: { position: { x: 80, y: 70 }, size: { width: 360, height: 900 }, ...(declared ? { previewFolded: true } : {}) } } },
  } } }).document!
  const project = (hasPicture = true) => {
    const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema), tokens: defaultTokens, measure, widgetMeasure })
    const picture = scene.nodes.find((node) => node.source?.nodeId === 'picture')!
    return CanvasRenderer.sceneWithBodyRegions(scene, undefined, defaultTokens, hasPicture ? {
      [picture.id]: { image: {} as CanvasImageSource, width: 320, height: 240 },
    } : {})
  }
  const empty = project(false)
  const emptyPicture = empty.nodes.find((node) => node.source?.nodeId === 'picture')!
  const emptyFrame = empty.nodes.find((node) => node.id === 'frame')!
  expect(emptyFrame.layout.height).toBe(emptyPicture.y + emptyPicture.layout.height + emptyFrame.frame!.padding!.y - emptyFrame.y)
  const folded = project()
  const picture = folded.nodes.find((node) => node.source?.nodeId === 'picture')!
  expect(emptyPicture.layout.preview).toMatchObject({ compact: true })
  expect(picture.layout.preview).toMatchObject({ folded: true })
  expect(picture.layout.height).toBe(emptyPicture.layout.height)
  const frame = folded.nodes.find((node) => node.id === 'frame')!
  const bottom = picture.y + picture.layout.height + frame.frame!.padding!.y - frame.y
  expect(frame.layout.minHeight).toBe(bottom)
  expect(frame.layout.height).toBe(bottom)
  const store = new DocumentStore(document, coreCommandRegistry())
  store.dispatch({ command: 'view.setPreviewFolded', params: { graphId: 'body', nodeId: 'picture', folded: false } })
  const openScene = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema), tokens: defaultTokens, measure, widgetMeasure })
  const opened = CanvasRenderer.sceneWithBodyRegions(openScene, undefined, defaultTokens, {
    [picture.id]: { image: {} as CanvasImageSource, width: 320, height: 240 },
  })
  const openPicture = opened.nodes.find((node) => node.id === picture.id)!
  const openFrame = opened.nodes.find((node) => node.id === 'frame')!
  expect(openFrame.layout.height).toBeGreaterThan(frame.layout.height)
  expect(openFrame.layout.height).toBe(openPicture.y + openPicture.layout.height + openFrame.frame!.padding!.y - openFrame.y)
  const openEmpty = CanvasRenderer.sceneWithBodyRegions(openScene, undefined, defaultTokens)
  const openEmptyPicture = openEmpty.nodes.find((node) => node.id === picture.id)!
  const openEmptyFrame = openEmpty.nodes.find((node) => node.id === 'frame')!
  expect(openEmptyFrame.layout.height).toBe(openEmptyPicture.y + openEmptyPicture.layout.height + openEmptyFrame.frame!.padding!.y - openEmptyFrame.y)
})

it('fits long boundary names to the minimum node width in frames and entered views without cutting short names', () => {
  const names = ['A very long input pin name which must be clipped', 'An equally long output pin name which must be clipped']
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: true },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'boundary-names', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { frame: { id: 'frame', type: '#body', values: {} } }, links: {}, nets: {}, reroutes: {} },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { inner: { id: 'inner', type: 'Pass', values: {} } }, links: {}, nets: {}, reroutes: {},
      boundary: { body: [
        { kind: 'input', id: 'input', displayName: names[0], binds: { kind: 'port', node: 'inner', port: 'in' } },
        { kind: 'output', id: 'output', displayName: names[1], binds: { kind: 'port', node: 'inner', port: 'out' } },
        { kind: 'output', id: 'short', displayName: 'Short', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ] } },
  }, view: { graphs: { root: { nodes: { frame: { position: { x: 0, y: 0 }, frame: { open: true } } } },
    body: { nodes: { inner: { position: { x: 10, y: 10 } } } } } } }).document!
  for (const nodeMinWidth of [defaultTokens.nodeMinWidth, 100]) {
    const tokens = { ...defaultTokens, nodeMinWidth }
    for (const graphId of ['root', 'body']) {
      const scene = buildScene({ document, graphId, resolve: documentResolver(document, () => schema), tokens, measure, widgetMeasure })
      const labels = paintWithTokens(scene, tokens, (renderer) => renderer.setViewport({ x: 600, y: 100, scale: 0.7 }))
        .filter((call) => call.method === 'fillText').map((call) => String(call.args[0]))
      for (const name of names) {
        const shown = labels.find((label) => label.endsWith('...') && name.startsWith(label.slice(0, -3)))
        expect(shown, `${graphId}: ${JSON.stringify(labels)}`).toBeDefined()
        expect(measure(shown!, 'label')).toBeLessThanOrEqual(nodeMinWidth)
        expect(shown).not.toMatch(/\s\.\.\.$/)
        expect(labels).not.toContain(name)
      }
      expect(labels).toContain('Short')
      if (graphId === 'root') expect(scene.nodes.find((node) => node.id === 'frame')!.frame!.padding!.x)
        .toBe(nodeMinWidth + 2 * tokens.padX)
      else for (const panel of scene.boundaryNodes) expect(panel.layout.width)
        .toBeLessThanOrEqual(nodeMinWidth + tokens.pinRadius * 2 + canvasPaintTokens.node.portLabelPadding + tokens.padX * 2)
    }
  }
})

it('dims a mapped Save header only when both real inputs are wired, open or folded', () => {
  for (const unfolded of [false, true]) {
    for (const wiredParts of [[], ['mount'], ['name'], ['mount', 'name']] as const) {
      const scene = createSaveTargetScene(defaultTokens, measure, Object.assign(() => ({ viewId: 'core.saveTarget', rows: 1 }), { representations: builtInWidgetLooks }),
        { x: 0, y: 0 }, { prefix: 'renders/portrait' }, { mapped: true, unfolded, wiredParts })
      const { ctx, calls } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens, (args) => {
        if (args.row.editor) args.ctx.fillText('Save header', args.x, args.y)
      })
      try {
        renderer.setScene(scene)
        renderer.renderNow()
        expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Save header')?.globalAlpha)
          .toBe(wiredParts.length === 2 ? canvasPaintTokens.widget.connectedOpacity : 1)
      } finally { renderer.dispose() }
    }
  }
})

// Two producers and two LATENT sinks: link 'bad' (IMAGE -> LATENT) is a
// proven mismatch, link 'good' (LATENT -> LATENT) is healthy.
const typed = (name: string): { kind: 'concrete'; name: string } => ({ kind: 'concrete', name })
const synthetic = new Map<string, NodeSchema>([
  ['PIMG', {
    type: 'PIMG', displayName: 'ImgSrc', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: typed('IMAGE') }],
  }],
  ['PLAT', {
    type: 'PLAT', displayName: 'LatSrc', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: typed('LATENT') }],
  }],
  ['PFLT', {
    type: 'PFLT', displayName: 'FloatSrc', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: typed('FLOAT') }],
  }],
  ['dinkster.string_to_combo', {
    type: 'dinkster.string_to_combo', displayName: 'Convert String to Combo', category: 'string', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'string', type: typed('STRING'), optional: false },
      { kind: 'output', id: 'choice', type: typed('COMBO') },
    ],
  }],
  ['dinkster.combo_to_string', {
    type: 'dinkster.combo_to_string', displayName: 'Convert Combo to String', category: 'string', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'choice', type: typed('COMBO'), optional: false },
      { kind: 'output', id: 'text', type: typed('STRING') },
    ],
  }],
  ['SinkLatent', {
    type: 'SinkLatent', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type: typed('LATENT'), optional: false }],
  }],
  ['SinkOpt', {
    type: 'SinkOpt', displayName: 'OptSink', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type: typed('LATENT'), optional: true }],
  }],
  ['FSink', {
    type: 'FSink', displayName: 'FloatSink', category: 'test', source: 'v3', isOutputNode: false,
    body: [{
      kind: 'input', id: 'f', type: typed('FLOAT'), optional: true,
      widget: { widgetType: 'FLOAT', options: {}, default: 1 },
    }],
  }],
  // A group whose member holds only a group: the spare member renders nothing, so
  // the node carries a growth affordance row instead (dynamic-scene tests
  // prove the derivation; here we pin its paint).
  ['PSection', {
    type: 'PSection', displayName: 'Sectioned', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'image', type: typed('IMAGE'), optional: false },
      { kind: 'section', id: 'sampling', displayName: 'Sampling', rows: [
        { kind: 'input', id: 'steps', type: typed('INT'), optional: false, widget: { widgetType: 'INT', options: {}, default: 20 } },
      ] },
    ],
  }],
  ['PNest', {
    type: 'PNest', displayName: 'PureNest', category: 'test', source: 'v3', isOutputNode: false,
    body: [{
      kind: 'group', id: 'items',
      member: [{
        kind: 'group', id: 'sub',
        value: { kind: 'input', id: 's', type: typed('IMAGE'), optional: true },
        keys: { kind: 'numbered', prefix: 'sub', start: 0, pad: 0 },
        grows: 'link', minMembers: 0, maxMembers: 4,
      }],
      keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 },
      grows: 'link', minMembers: 0, maxMembers: 5,
    }],
  }],
])

function fixtureScene(kind: 'withMismatch' | 'clean' | 'image' = 'withMismatch'): Scene {
  // Chrome tests supply their own result surfaces. Use a non-media mismatch for the bare node.
  const producer: NodeSchema = { ...synthetic.get('PIMG')!, body: [{ kind: 'output', id: 'out', type: typed('TENSOR') }] }
  const doc: WorkflowDocument = {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: asLineageId('lin1'),
    root: asGraphDefId('g0'),
    graphs: {
      g0: {
        id: asGraphDefId('g0'),
        name: 'g',
        nodes: {
          img: { id: asNodeId('img'), type: 'PIMG', values: {} },
          lat: { id: asNodeId('lat'), type: 'PLAT', values: {} },
          c1: { id: asNodeId('c1'), type: 'SinkLatent', values: {} },
          c2: { id: asNodeId('c2'), type: 'SinkLatent', values: {} },
        },
        links: {
          ...(kind === 'withMismatch'
            ? { bad: { id: asLinkId('bad'), from: { node: asNodeId('img'), port: asPortId('out') }, to: { node: asNodeId('c1'), port: asPortId('in') } } }
            : {}),
          good: { id: asLinkId('good'), from: { node: asNodeId('lat'), port: asPortId('out') }, to: { node: asNodeId('c2'), port: asPortId('in') } },
        },
        nets: {},
        reroutes: {},
        nextOrdinal: 100,
      },
    },
    view: {
      graphs: {
        g0: {
          nodes: {
            img: { position: { x: 40, y: 40 } },
            lat: { position: { x: 40, y: 240 } },
            c1: { position: { x: 420, y: 40 } },
            c2: { position: { x: 420, y: 240 } },
          },
        },
      },
    },
  }
  return buildScene({
    document: doc,
    graphId: 'g0',
    resolve: (t) => t === 'PIMG' && kind !== 'image' ? producer : synthetic.get(t),
    tokens: defaultTokens,
    measure,
    widgetMeasure,
  })
}

it('keeps released gestures painted and hittable until their accepted scene arrives', () => {
  const { ctx } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    const initial = fixtureScene('clean')
    const node = initial.nodes.find((item) => item.id === 'c2')!
    const sceneAt = (dx: number, dy: number): Scene => ({ ...initial,
      nodes: initial.nodes.map((item) => item.id === node.id ? { ...item, x: item.x + dx, y: item.y + dy } : item),
    })
    const check = (dx: number, dy: number) => {
      renderer.renderNow()
      const current = renderer.getScene()
      const painted = renderer.nodeForPaint(current.nodes.find((item) => item.id === node.id)!)
      expect([painted.x, painted.y]).toEqual([node.x + dx, node.y + dy])
      expect(hoveredNodeAt(current, node.x + dx + 50, node.y + dy + 12)?.id).toBe(node.id)
    }
    renderer.setScene(initial)
    renderer.setOverlay({ dragOffsets: new Map([[node.id, { dx: 350, dy: 0 }]]) })
    const first = renderer.retainGesturePresentation()
    renderer.setOverlay({})
    check(350, 0)
    renderer.setOverlay({ dragOffsets: new Map([[node.id, { dx: 220, dy: -27 }]]) })
    const second = renderer.retainGesturePresentation()
    renderer.setOverlay({})
    renderer.setScene(sceneAt(350, 0))
    first()
    check(570, -27)
    renderer.setScene(sceneAt(570, -27))
    second()
    check(570, -27)
    renderer.setOverlay({ dragOffsets: new Map([[node.id, { dx: -80, dy: 35 }]]) })
    const refused = renderer.retainGesturePresentation()
    renderer.setOverlay({})
    check(490, 8)
    refused()
    check(570, -27)
  } finally {
    renderer.dispose()
  }
})

it('morphs a fold with its wire attached while committed hit geometry changes immediately', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    const scene = fixtureScene('clean')
    const target = scene.nodes.find((node) => node.id === 'c2')!
    const closed = { ...target, layout: { ...target.layout,
      height: target.layout.headerHeight, minimized: true as const, rows: [],
      pins: target.layout.pins.map((pin) => ({ ...pin, y: target.layout.headerHeight / 2 })),
    } }
    const next = { ...scene, nodes: scene.nodes.map((node) => node.id === target.id ? closed : node),
      links: scene.links.map((link) => ({ ...link, y2: closed.y + closed.layout.pins[0]!.y })),
    }
    renderer.setScene(scene)
    renderer.setScene(next, true)
    now = 75
    renderer.renderNow()
    const painted = renderer.nodeForPaint(closed)
    expect(renderer.getScene().nodes.find((node) => node.id === target.id)?.layout.height).toBe(closed.layout.height)
    expect(painted.layout.height).toBeGreaterThan(closed.layout.height)
    expect(painted.layout.height).toBeLessThan(target.layout.height)
    const wire = calls.find((call) => call.method === 'bezierCurveTo' && call.args[4] === next.links[0]!.x2)!
    expect(wire.args[5]).toBe(painted.y + painted.layout.pins[0]!.y)
    // A second disclosure starts at the visible shape, not the previous target.
    renderer.setScene(scene, true)
    renderer.renderNow()
    expect(renderer.nodeForPaint(target).layout.height).toBeCloseTo(painted.layout.height)
    renderer.setReducedMotion(true)
    renderer.renderNow()
    expect(renderer.nodeForPaint(target).layout.height).toBe(target.layout.height)
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('fades departing parts while retained sockets and result rows move without dimming, overlap or jumps', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    const base = fixtureScene('clean')
    const target = base.nodes.find((node) => node.id === 'c2')!
    const loose = { ...target.layout.pins[0]!, portId: 'loose', y: target.layout.height - 10 }
    const open = { ...target, layout: { ...target.layout, pins: [...target.layout.pins, loose],
      preview: { x: 8, y: target.layout.height, width: target.layout.width - 16, height: 24, compact: true as const } } }
    const closed = { ...open, layout: { ...open.layout, minimized: true as const, rows: [],
      height: open.layout.headerHeight + 24,
      preview: { ...open.layout.preview, y: open.layout.headerHeight },
      pins: open.layout.pins.map((pin) => ({ ...pin, minimized: true as const, y: open.layout.headerHeight / 2 })) } }
    const scene = (node: SceneNode) => ({ ...base, nodes: base.nodes.map((candidate) => candidate.id === node.id ? node : candidate) })
    const pinAlpha = (node: SceneNode, port: string) => {
      const pin = node.layout.pins.find((pin) => pin.portId === port)!
      return calls.find((call) => call.method === 'arc' && call.args[0] === node.x + PIN_INSET &&
        call.args[1] === node.y + pin.y + PIN_DROP)?.globalAlpha
    }
    renderer.setScene(scene(open))
    renderer.setScene(scene(closed), true)
    now = 40
    renderer.renderNow()
    expect(pinAlpha(renderer.nodeForPaint(closed), 'loose')).toBeLessThan(1)
    now = 100
    calls.length = 0
    renderer.renderNow()
    const painted = renderer.nodeForPaint(closed)
    const alpha = pinAlpha(painted, 'loose')!
    expect(alpha).toBeGreaterThan(0)
    expect(alpha).toBeLessThan(1)
    expect(pinAlpha(painted, target.layout.pins[0]!.portId)).toBe(1)
    for (const row of painted.layout.rows) {
      const presentation = renderer.rowPresentationForPaint(target.id, row)
      expect(presentation.opacity).toBeCloseTo(alpha)
      expect(presentation.clip!.y + presentation.clip!.height).toBeLessThanOrEqual(painted.layout.preview!.y)
    }
    renderer.setScene(scene(open), true)
    calls.length = 0
    renderer.renderNow()
    expect(pinAlpha(renderer.nodeForPaint(open), 'loose')).toBeCloseTo(alpha)
    now += 60
    calls.length = 0
    renderer.renderNow()
    expect(pinAlpha(renderer.nodeForPaint(open), 'loose')).toBeGreaterThan(alpha)
    expect(pinAlpha(renderer.nodeForPaint(open), target.layout.pins[0]!.portId)).toBe(1)
    renderer.setReducedMotion(true)
    renderer.setScene(scene(closed), true)
    renderer.renderNow()
    expect(renderer.nodeForPaint(closed).layout).toBe(renderer.getScene().nodes.find((node) => node.id === target.id)!.layout)
    renderer.setReducedMotion(false)
    const source = base.nodes[0]!
    for (const text of ['124', 'First line\nSecond line\nThird line']) {
      const open = { ...source, previewCapable: true as const }
      const closed = { ...open, layout: { ...open.layout, minimized: true as const, rows: [],
        height: open.layout.headerHeight, pins: open.layout.pins.map((pin) => ({ ...pin, y: open.layout.headerHeight / 2 })) } }
      const scene = (node: SceneNode) => ({ ...base, nodes: [node] })
      renderer.setNodeOutputTexts({ [open.id]: { text } })
      for (const [from, to] of [[open, closed], [closed, open]]) {
        now += 1000
        renderer.setScene(scene(from!))
        const startNode = renderer.getScene().nodes[0]!
        const first = (startNode.layout.preview ?? startNode.layout.textOutput)!
        renderer.setScene(scene(to!), true)
        const lastNode = renderer.getScene().nodes[0]!
        const last = (lastNode.layout.preview ?? lastNode.layout.textOutput)!
        const started = now
        let previous = first.y
        for (const elapsed of [0, 40, 100, 160, 179, 180]) {
          now = started + elapsed
          calls.length = 0
          renderer.renderNow()
          const painted = renderer.nodeForPaint(lastNode)
          const region = (painted.layout.preview ?? painted.layout.textOutput)!
          expect(region.y).toBeGreaterThanOrEqual(Math.min(first.y, last.y))
          expect(region.y).toBeLessThanOrEqual(Math.max(first.y, last.y))
          expect(Math.abs(last.y - region.y)).toBeLessThanOrEqual(Math.abs(last.y - previous))
          if (elapsed === 0) expect(region.y).toBe(first.y)
          if (elapsed === 180) expect(region.y).toBe(last.y)
          const caption = calls.find((call) => call.method === 'fillText' && call.args[0] === 'Preview')!
          expect(caption.globalAlpha).toBe(1)
          previous = region.y
        }
      }
    }
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('folds a nested group and its crossing wire together without placing restored nodes again', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  const scene = fixtureScene('clean')
  const group = { id: 'outer', title: 'Outer', x: 350, y: 130, width: 400, height: 300 }
  const grouped = (folded: boolean) => ({ ...scene,
    groups: [{ ...group, folded }, { id: 'inner', title: 'Inner', x: 390, y: 180, width: 320, height: 200 }],
    groupMembership: { nodes: { c2: 'inner' }, groups: { inner: 'outer' }, reroutes: {}, boundary: {} },
  })
  const paint = () => {
    calls.length = 0
    renderer.renderNow()
    const box = calls.find(call => call.method === 'roundRect' && call.args[0] === group.x)!
    const wire = calls.find(call => call.method === 'bezierCurveTo')!
    return { height: Number(box.args[3]), y: Number(wire.args[5]) }
  }
  try {
    renderer.setScene(grouped(false))
    const open = paint()
    renderer.setScene(grouped(true), true)
    expect(renderer.getScene().groups).toHaveLength(1)
    expect(paint()).toEqual(open)
    now = 25
    expect(paint().y).toBe(open.y)
    now = 55
    const partial = paint()
    expect(partial.height).toBeGreaterThan(GROUP_HEADER_HEIGHT)
    expect(partial.height).toBeLessThan(open.height)
    expect(partial.y).toBeCloseTo(group.y + partial.height)
    expect(partial.y).toBeLessThan(open.y)
    renderer.setScene(grouped(false), true)
    expect(paint()).toEqual(partial)
    expect(renderer.nodePresentationForPaint('c2').scale).toBe(1)
    now += 40
    expect(paint().height).toBeGreaterThan(partial.height)
    renderer.setReducedMotion(true)
    expect(paint()).toEqual(open)
    renderer.setScene(grouped(true), true)
    expect(paint()).toEqual({ height: GROUP_HEADER_HEIGHT, y: group.y + GROUP_HEADER_HEIGHT / 2 })
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('replaces a node type without painting the previous type during disclosure motion', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  const scene = (type: string, collapsed = false) => {
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'replacement', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Replacement', nextOrdinal: 2,
        nodes: { n: { id: 'n', type, values: type === 'PSection' ? { steps: 20 } : { value: 0, width: 640, height: 384 } } },
        links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { n: { position: { x: 40, y: 40 }, collapsed } } } } },
    } as never).document!
    return buildScene({ document, graphId: 'g0', resolve: (type) => synthetic.get(type), tokens: defaultTokens, measure, widgetMeasure })
  }
  try {
    const known = scene('PSection')
    const raw = scene('SolidMask')
    for (const interrupted of [false, true]) {
      renderer.setScene(known)
      if (interrupted) {
        renderer.setScene(scene('PSection', true), true)
        now += 40
        renderer.renderNow()
      }
      renderer.setScene(raw, true)
      calls.length = 0
      renderer.renderNow()
      const painted = renderer.nodeForPaint(renderer.getScene().nodes[0]!)
      expect(painted.layout).toEqual(raw.nodes[0]!.layout)
      const text = calls.filter((call) => call.method === 'fillText').map((call) => String(call.args[0]))
      expect(text).toEqual(expect.arrayContaining(['value', '0', 'width', '640', 'height', '384']))
      expect(text).not.toContain('Sampling')
      renderer.setScene(known, true)
      renderer.renderNow()
      expect(renderer.nodeForPaint(renderer.getScene().nodes[0]!).layout).toEqual(known.nodes[0]!.layout)
    }
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('replaces choice rows without painting the old mode over the new one', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  const schema: NodeSchema = {
    type: 'CropModes', displayName: 'Crop', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'choice', id: 'mode', required: true, shared: [], options: [
      { key: 'rectangle', label: 'Rectangle', rows: [{ kind: 'row', rows: [
        { kind: 'input', id: 'width', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 12 } },
        { kind: 'input', id: 'height', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 8 } },
      ] }] },
      { key: 'edges', label: 'Edges', rows: [{ kind: 'row', rows: [
        { kind: 'input', id: 'left', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 3 } },
        { kind: 'input', id: 'top', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 2 } },
      ] }] },
    ] }],
  }
  const scene = (selected: string) => {
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'crop-modes', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Crop modes', nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
        nodes: { n: { id: 'n', type: schema.type, values: {}, dynamic: { mode: { selected } } } } } },
      view: { graphs: { g0: { nodes: { n: { position: { x: 40, y: 40 } } } } } },
    }).document!
    return buildScene({ document, graphId: 'g0', resolve: documentResolver(document, () => schema),
      tokens: defaultTokens, measure, widgetMeasure })
  }
  try {
    for (const [from, to, oldLabel, newLabel] of [
      ['rectangle', 'edges', 'width', 'left'], ['edges', 'rectangle', 'left', 'width'],
    ] as const) {
      renderer.setScene(scene(from))
      renderer.setScene(scene(to), true)
      now += 75
      calls.length = 0
      renderer.renderNow()
      const text = calls.filter(call => call.method === 'fillText').map(call => String(call.args[0]))
      expect(text).toContain(newLabel)
      expect(text).not.toContain(oldLabel)
    }
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('fades node, section and editor content during opening and finishes with the box', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  const sectionScene = (kind: 'node' | 'section', closed: boolean) => {
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'motion', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Motion', nextOrdinal: 2,
        nodes: { n: { id: 'n', type: 'PSection', values: { steps: 20 } } }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { n: { position: { x: 0, y: 0 },
        collapsed: kind === 'node' && closed,
        sections: { sampling: { collapsed: kind === 'section' && closed } } } } } } },
    } as never).document!
    return buildScene({ document, graphId: 'g0', resolve: (type) => synthetic.get(type), tokens: defaultTokens, measure, widgetMeasure })
  }
  const editorScene = (closed: boolean) => createInNodeEditorScene(defaultTokens, measure,
    Object.assign((spec: WidgetSpec) => ({ viewId: spec.widgetType === 'CURVE' ? 'core.curve' : 'core.line', rows: 1 }), { representations: builtInWidgetLooks }),
    { id: 'curve', card: 35, caption: '', type: 'Sample curve', view: { editors: { curve: { unfolded: !closed } } } }, { x: 0, y: 0 })
  const emptyShare = (node: SceneNode): number => {
    const top = node.layout.headerHeight
    const bottom = node.layout.height
    const spans = node.layout.rows.flatMap((row) => {
      const { opacity, clip } = renderer.rowPresentationForPaint(node.id, row)
      if (opacity === 0) return []
      const start = Math.max(top, row.y, clip?.y ?? top)
      const end = Math.min(bottom, row.y + row.height, clip === undefined ? bottom : clip.y + clip.height)
      return end <= start ? [] : [{ start, end }]
    }).sort((a, b) => a.start - b.start)
    let edge = top
    let painted = 0
    for (const { start, end } of spans) {
      painted += Math.max(0, end - Math.max(start, edge))
      edge = Math.max(edge, end)
    }
    return 1 - painted / (bottom - top)
  }
  try {
    for (const kind of ['node', 'section', 'editor'] as const) {
      const scene = (closed: boolean) => kind === 'editor' ? editorScene(closed) : sectionScene(kind, closed)
      const open = scene(false)
      const closed = scene(true)
      renderer.setScene(open)
      renderer.renderNow()
      const settledEmptyShare = emptyShare(renderer.nodeForPaint(open.nodes[0]!))
      renderer.setScene(closed)
      const started = now
      renderer.setScene(open, true)
      for (const elapsed of [40, 60, 90, 180]) {
        now = started + elapsed
        calls.length = 0
        renderer.renderNow()
        const node = renderer.nodeForPaint(open.nodes[0]!)
        const row = node.layout.rows.find((row) => kind === 'editor' ? row.kind === 'editorSpace' : row.kind === 'widget')!
        const opacity = renderer.rowPresentationForPaint(node.id, row).opacity
        const opening = (node.layout.height - closed.nodes[0]!.layout.height) /
          (open.nodes[0]!.layout.height - closed.nodes[0]!.layout.height)
        expect.soft(opacity, `${kind} at ${elapsed} ms`).toBeCloseTo(opening)
        expect(row.y, kind).toBe(open.nodes[0]!.layout.rows.find((candidate) => candidate.kind === row.kind)!.y)
        if (elapsed === 40 || elapsed === 60) {
          expect.soft(opacity, kind).toBeGreaterThanOrEqual(elapsed === 40 ? 0.60 : 0.75)
          expect.soft(emptyShare(node), kind).toBeLessThanOrEqual(settledEmptyShare + 0.05)
        } else if (elapsed === 90) {
          expect(opacity, kind).toBeGreaterThan(0)
          expect(opacity, kind).toBeLessThan(1)
        } else expect.soft(opacity, kind).toBe(1)
        if (kind !== 'editor') {
          const label = calls.find((call) => call.method === 'fillText' && String(call.args[0]).toLowerCase() === 'steps')!
          expect(label.globalAlpha, kind).toBeCloseTo(opacity)
        }
      }
      renderer.setScene(closed)
      renderer.setReducedMotion(true)
      renderer.setScene(open, true)
      renderer.renderNow()
      expect(renderer.nodeForPaint(open.nodes[0]!).layout.height, kind).toBe(open.nodes[0]!.layout.height)
      renderer.setReducedMotion(false)
    }
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('keeps a folding editor behind the moving row below it in both directions', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  const scene = (unfolded: boolean) => createInNodeEditorScene(defaultTokens, measure,
    Object.assign((spec: WidgetSpec) => ({ viewId: spec.widgetType === 'CURVE' ? 'core.curve' : 'core.line', rows: 1 }), { representations: builtInWidgetLooks }),
    { id: 'curve', card: 35, caption: '', type: 'Sample curve', view: { editors: { curve: { unfolded } } } }, { x: 0, y: 0 })
  try {
    const open = scene(true)
    const closed = scene(false)
    for (const [from, to] of [[open, closed], [closed, open]] as const) {
      renderer.setScene(from)
      renderer.setScene(to, true)
      now += 75
      renderer.renderNow()
      const node = renderer.nodeForPaint(renderer.getScene().nodes.find((node) => node.id === 'curve')!)
      const editor = node.layout.rows.find((row) => row.kind === 'editorSpace')!
      const following = node.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'count')!
      const clip = renderer.rowPresentationForPaint(node.id, editor).clip!
      expect(clip.y).toBe(editor.y)
      expect(clip.height).toBeGreaterThan(0)
      expect(clip.y + clip.height).toBeLessThanOrEqual(following.y)
      expect(clip.height).toBeLessThan(editor.height)
    }
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

it('keeps a dropped wire and preview until arrival, then fades the node and toolbar together', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const offscreen = globalThis.OffscreenCanvas
  try {
    for (const arriving of ['lat', 'c2']) {
      for (const [reduced, cached] of [[false, false], [false, true], [true, false], [true, true]] as const) {
        const { ctx, calls } = recordingCtx()
        if (cached) {
          vi.stubGlobal('OffscreenCanvas', class {
            private readonly paint = recordingCtx()
            set width(_value: number) { this.paint.calls.length = 0 }
            set height(_value: number) { this.paint.calls.length = 0 }
            getContext() { return this.paint.ctx }
            transferToImageBitmap() { return { paintCalls: [...this.paint.calls], close() {} } }
          })
          ctx.drawImage = (image) => {
            if ('paintCalls' in image) calls.push(...image.paintCalls as PaintCall[])
          }
        } else vi.stubGlobal('OffscreenCanvas', undefined)
        const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
        try {
          const full = fixtureScene('clean')
          const scene = { ...full,
            nodes: full.nodes.filter((node) => node.id === 'lat' || node.id === 'c2')
              .map((node) => node.id === 'c2' ? { ...node, y: node.y + 80 } : node),
            links: full.links.map((link) => ({ ...link, y2: link.y2 + 80 })),
          }
          const source = { ...scene, nodes: scene.nodes.filter((node) => node.id !== arriving), links: [] }
          const wire = scene.links[0]!
          renderer.setReducedMotion(reduced)
          renderer.setScene(source)
          renderer.setOverlay({ ghostLink: wire })
          const drawnLength = () => {
            calls.length = 0
            renderer.renderNow()
            const curveIndex = calls.findIndex((call) => call.method === 'bezierCurveTo')
            expect(curveIndex).toBeGreaterThanOrEqual(0)
            const start = calls.slice(0, curveIndex).reverse().find((call) => call.method === 'moveTo')!
            const curve = calls[curveIndex]!
            const [x0, y0] = start.args.map(Number)
            const [x1, y1, x2, y2, x3, y3] = curve.args.map(Number)
            let length = 0
            let previous = { x: x0!, y: y0! }
            for (let step = 1; step <= 32; step++) {
              const t = step / 32
              const u = 1 - t
              const point = {
                x: u ** 3 * x0! + 3 * u ** 2 * t * x1! + 3 * u * t ** 2 * x2! + t ** 3 * x3!,
                y: u ** 3 * y0! + 3 * u ** 2 * t * y1! + 3 * u * t ** 2 * y2! + t ** 3 * y3!,
              }
              length += Math.hypot(point.x - previous.x, point.y - previous.y)
              previous = point
            }
            return length
          }
          let drawn = drawnLength()
          const ghost = { x: 700, y: 450, width: 180, height: 88, title: 'Pending target' }
          const previewTitle = () => calls.find((call) => call.method === 'fillText' && call.args[0] === ghost.title)
          renderer.setPlacementWire(arriving, wire, ghost)
          renderer.setOverlay({})
          now += 40
          expect(drawnLength()).toBeGreaterThanOrEqual(drawn)
          expect(previewTitle()?.globalAlpha).toBeCloseTo(0.6)
          renderer.setScene({ ...source }, true)
          expect(drawnLength()).toBeGreaterThanOrEqual(drawn)
          expect(previewTitle()?.globalAlpha).toBeCloseTo(0.6)
          renderer.setScene(scene, true)
          renderer.setToolbox([[{ kind: 'button', button: { id: 'test.action', label: 'Action', glyph: 'Action' } },
            { kind: 'button', button: { id: 'test.disabled', label: 'Disabled', glyph: 'Disabled', disabled: true } }]])
          renderer.setOverlay({ selection: new Set([arriving]) })
          const placed = now
          for (const elapsed of [0, 16, 40, 80, 100, 140, 200, 300]) {
            now = placed + elapsed
            const next = drawnLength()
            expect(next).toBeGreaterThanOrEqual(drawn)
            drawn = next
            const arrival = renderer.nodePresentationForPaint(arriving)
            expect(previewTitle()).toBeUndefined()
            expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Action')?.globalAlpha).toBeCloseTo(arrival.opacity)
            expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Disabled')?.globalAlpha).toBeCloseTo(arrival.opacity * canvasPaintTokens.toolbox.disabledOpacity)
            expect(arrival.scale).toBe(1)
            if (elapsed === 40 && !reduced) {
              expect(arrival.opacity).toBeGreaterThan(0)
              expect(arrival.opacity).toBeLessThan(1)
            } else if (reduced) expect(arrival.opacity).toBe(1)
          }
          renderer.setScene(source)
          renderer.setPlacementWire(arriving, wire, ghost)
          expect(drawnLength()).toBeGreaterThan(0)
          expect(previewTitle()).toBeDefined()
          renderer.setPlacementWire(arriving, undefined)
          calls.length = 0
          renderer.renderNow()
          expect(calls.some((call) => call.method === 'bezierCurveTo')).toBe(false)
          expect(previewTitle()).toBeUndefined()
          renderer.setOverlay({ selection: new Set([source.nodes[0]!.id]) })
          renderer.setPlacementWire(arriving, wire, ghost)
          expect(drawnLength()).toBeGreaterThan(0)
          renderer.setScene(source)
          calls.length = 0
          renderer.renderNow()
          expect(calls.some((call) => call.method === 'bezierCurveTo')).toBe(false)
          expect(previewTitle()).toBeUndefined()
        } finally { renderer.dispose() }
      }
    }
  } finally {
    clock.mockRestore()
    vi.stubGlobal('OffscreenCanvas', offscreen)
  }
})

it('replaces an inserted-on wire with two complete wires in every arrival frame', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  try {
    for (const reduced of [false, true]) {
      const { ctx, calls } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
      try {
        const full = fixtureScene('clean')
        const wire = full.links[0]!
        const source = { ...full, nodes: full.nodes.filter((node) => node.id === 'lat' || node.id === 'c2') }
        const pass: NodeSchema = { ...synthetic.get('SinkLatent')!, type: 'Pass', body: [
          { kind: 'input', id: 'in', type: typed('LATENT'), optional: false },
          { kind: 'output', id: 'out', type: typed('LATENT') },
        ] }
        const arriving = buildScene({
          document: {
            format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('insert'), root: asGraphDefId('g0'),
            graphs: { g0: { id: asGraphDefId('g0'), name: 'g', nodes: {
              inserted: { id: asNodeId('inserted'), type: pass.type, values: {} },
            }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
            view: { graphs: { g0: { nodes: { inserted: { position: { x: 220, y: 370 } } } } } },
          }, graphId: 'g0', resolve: () => pass, tokens: defaultTokens, measure, widgetMeasure,
        }).nodes[0]!
        const input = arriving.layout.pins.find((pin) => pin.direction === 'in')!
        const output = arriving.layout.pins.find((pin) => pin.direction === 'out')!
        const inserted = { ...source, nodes: [...source.nodes, arriving], links: [
          { ...wire, id: 'first', to: { kind: 'port' as const, node: arriving.id, port: 'in' }, x2: arriving.x, y2: arriving.y + input.y },
          { ...wire, id: 'second', from: { kind: 'port' as const, node: arriving.id, port: 'out' }, x1: arriving.x + arriving.layout.width, y1: arriving.y + output.y },
        ] }
        const endpoints = () => {
          calls.length = 0
          renderer.renderNow()
          return calls.flatMap((call, index) => {
            if (call.method !== 'bezierCurveTo') return []
            const start = calls.slice(0, index).reverse().find((item) => item.method === 'moveTo')!
            return [{ from: start.args.map(Number), to: call.args.slice(4).map(Number) }]
          })
        }
        const complete = (links: Scene['links']) => expect(endpoints()).toEqual(links.map((link) => ({
          from: [link.x1, link.y1], to: [link.x2, link.y2],
        })))
        renderer.setReducedMotion(reduced)
        renderer.setScene(source)
        renderer.setPlacementWire(arriving.id, { linkId: wire.id })
        complete(source.links)
        now += 240
        renderer.setScene({ ...source }, true)
        complete(source.links)
        // Refusal leaves exactly the original wire, including its endpoints.
        renderer.setPlacementWire(arriving.id, undefined)
        complete(source.links)
        renderer.setPlacementWire(arriving.id, { linkId: wire.id })
        renderer.setScene(inserted, true)
        const placed = now
        for (const elapsed of [0, 16, 40, 80, 100, 140, 200, 300]) {
          now = placed + elapsed
          complete(inserted.links)
          const presentation = renderer.nodePresentationForPaint(arriving.id)
          expect(presentation.scale).toBe(1)
          if (reduced) expect(presentation.opacity).toBe(1)
          else if (elapsed === 40) {
            expect(presentation.opacity).toBeGreaterThan(0)
            expect(presentation.opacity).toBeLessThan(1)
          }
        }
      } finally { renderer.dispose() }
    }
  } finally { clock.mockRestore() }
})

it('places new nodes and draws attached wires from output to input, but never animates graph loads', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
  try {
    const full = fixtureScene('clean')
    const scene = { ...full, nodes: full.nodes.filter((node) => node.id === 'lat' || node.id === 'c2') }
    const source = { ...scene, nodes: scene.nodes.filter((node) => node.id === 'c2'), links: [] }
    renderer.setScene(source)
    renderer.setScene(scene, true)
    renderer.renderNow()
    expect(calls.some((call) => call.method === 'bezierCurveTo')).toBe(false)
    expect(calls.some((call) => call.method === 'scale' && Number(call.args[0]) < 1)).toBe(true)
    calls.length = 0
    now = 40
    renderer.renderNow()
    expect(calls.some((call) => call.method === 'bezierCurveTo')).toBe(false)
    calls.length = 0
    now = 100
    renderer.renderNow()
    const scale = Number(calls.find((call) => call.method === 'scale' && Number(call.args[0]) < 1)!.args[0])
    const output = scene.nodes.find((node) => node.id === 'lat')!
    const center = { x: output.x + output.layout.width / 2, y: output.y + output.layout.height / 2 }
    const curveIndex = calls.findIndex((call) => call.method === 'bezierCurveTo')
    const start = calls.slice(0, curveIndex).reverse().find((call) => call.method === 'moveTo')!
    expect(Number(start.args[0])).toBeCloseTo(center.x + (scene.links[0]!.x1 - center.x) * scale)
    expect(Number(start.args[1])).toBeCloseTo(center.y + (scene.links[0]!.y1 - center.y) * scale)
    calls.length = 0
    now = 180
    renderer.renderNow()
    const curve = calls.find((call) => call.method === 'bezierCurveTo')!
    expect(Number(curve.args[4])).toBeGreaterThan(scene.links[0]!.x1)
    expect(Number(curve.args[4])).toBeLessThan(scene.links[0]!.x2)
    calls.length = 0
    renderer.setReducedMotion(true)
    renderer.renderNow()
    expect(calls.find((call) => call.method === 'bezierCurveTo')?.args.slice(4)).toEqual([scene.links[0]!.x2, scene.links[0]!.y2])
    renderer.setReducedMotion(false)
    renderer.setScene(source)
    renderer.setScene(scene)
    calls.length = 0
    renderer.renderNow()
    expect(calls.find((call) => call.method === 'bezierCurveTo')?.args.slice(4)).toEqual([scene.links[0]!.x2, scene.links[0]!.y2])
  } finally {
    renderer.dispose()
    clock.mockRestore()
  }
})

function paintWithTokens(scene: Scene, tokens: DesignTokens, setup?: (r: CanvasRenderer) => void): PaintCall[] {
  const { ctx, calls } = recordingCtx()
  const renderer = new CanvasRenderer(fakeCanvas(ctx), tokens)
  renderer.setScene(scene)
  setup?.(renderer)
  renderer.renderNow()
  renderer.dispose()
  return calls
}

/** `amount` of the way from `base` to `toward`, per channel: a mix written apart from the renderer's. */
const mixHex = (base: string, toward: string, amount: number): string => {
  const channels = (hex: string) => [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16))
  const from = channels(base)
  const to = channels(toward)
  return `#${from.map((value, index) => Math.round(value + (to[index]! - value) * amount).toString(16).padStart(2, '0')).join('')}`
}

const paintWith = (scene: Scene, setup?: (r: CanvasRenderer) => void): PaintCall[] =>
  paintWithTokens(scene, defaultTokens, setup)

const paint = (scene: Scene): PaintCall[] => paintWith(scene)

const emptyScene = (parts: Partial<Scene> = {}): Scene => ({
  graphId: 'bounds', nodes: [], links: [], reroutes: [],
  netStubs: [], groups: [], boundaryNodes: [], diagnostics: [], ...parts,
})

const typedLensLink = (
  id: string,
  typeName: string,
  x1 = 100,
  y1 = 100,
  x2 = 200,
  y2 = 100,
): Scene['links'][number] => ({
  id,
  from: { kind: 'reroute', reroute: `${id}-from` },
  to: { kind: 'reroute', reroute: `${id}-to` },
  x1,
  y1,
  x2,
  y2,
  typeName,
})

describe('viewport animation', () => {
  it('coalesces costly intermediate paints without advancing the visible camera or losing the final target', () => {
    let pending: FrameRequestCallback | undefined
    let clock = 1000
    let charged = false
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { pending = callback; return 1 })
    const { ctx, calls } = recordingCtx()
    const fill = ctx.fillRect.bind(ctx)
    ctx.fillRect = (...args) => {
      fill(...args)
      if (!charged) { clock += 40; charged = true }
    }
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const tick = (at: number) => {
      clock = at
      charged = false
      const callback = pending
      pending = undefined
      if (!callback) throw new Error('Expected a scheduled frame')
      callback(at)
    }
    try {
      renderer.setViewport({ x: 0, y: 0, scale: 1 })
      renderer.animateViewport(() => ({ x: -100, y: -50, scale: 2 }))
      tick(1020)
      const visible = renderer.getViewport()
      const paintedCalls = calls.length
      clock = 1061
      renderer.animateViewport(() => ({ x: -300, y: -150, scale: 4 }))
      tick(1062)
      expect(renderer.getViewport()).toEqual(visible)
      expect(calls).toHaveLength(paintedCalls)
      renderer.invalidate()
      tick(1063)
      expect(calls.length).toBeGreaterThan(paintedCalls)
      expect(renderer.getViewport().scale).toBeGreaterThan(visible.scale)
      tick(1120)
      expect(renderer.getViewport()).toEqual({ x: -300, y: -150, scale: 4 })
      expect(calls.length).toBeGreaterThan(paintedCalls)
      expect(calls.filter(call => call.method === 'scale').at(-1)?.args).toEqual([4, 4])
      expect(pending).toBeUndefined()
      renderer.animateViewport(() => ({ x: 0, y: 0, scale: 2 }))
      renderer.setViewport({ x: 9, y: -7, scale: 0.75 })
      tick(1161)
      expect(renderer.getViewport()).toEqual({ x: 9, y: -7, scale: 0.75 })
      expect(calls.filter(call => call.method === 'scale').at(-1)?.args).toEqual([0.75, 0.75])
      expect(pending).toBeUndefined()
      clock = 1202
      renderer.animateViewport(() => ({ x: 0, y: 0, scale: 2 }))
      tick(1203)
      expect(renderer.getViewport().scale).toBeGreaterThan(0.75)

      // A 13 ms paint fits inside a 16.7 ms 60 Hz vsync budget and must not skip the next frame.
      renderer.cancelViewportAnimation()
      ctx.fillRect = (...args) => {
        fill(...args)
        if (!charged) { clock += 13; charged = true }
      }
      clock = 1400
      renderer.animateViewport(() => ({ x: -120, y: -60, scale: 3 }))
      tick(1416)
      const scaleAfterFirst = renderer.getViewport().scale
      const callsAfterFirst = calls.length
      tick(1433)
      expect(calls.length).toBeGreaterThan(callsAfterFirst)
      expect(renderer.getViewport().scale).toBeGreaterThan(scaleAfterFirst)
    } finally {
      renderer.dispose()
      vi.restoreAllMocks()
      vi.stubGlobal('requestAnimationFrame', () => 0)
    }
  })

  it('advances during flooded input with stale frame timestamps and settles the latest target within its budget', () => {
    let pending: FrameRequestCallback | undefined
    let clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { pending = callback; return 1 })
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const tick = (at: number) => {
      clock = at
      const callback = pending
      pending = undefined
      if (!callback) throw new Error('Expected a scheduled frame')
      // Input can run after a frame's timestamp is fixed but before its callback.
      callback(at - 7)
    }
    try {
      renderer.setViewport({ x: 0, y: 0, scale: 1 })
      let previous = 1
      for (let elapsed = 1; elapsed <= 200; elapsed++) {
        clock = 1000 + elapsed
        renderer.animateViewport((target) => {
          const scale = target.scale * 1.001
          return { x: 320 * (1 - scale), y: 240 * (1 - scale), scale }
        })
        if (elapsed % 16 === 0) {
          tick(clock)
          const current = renderer.getViewport()
          expect(current.scale).toBeGreaterThan(previous)
          expect((320 - current.x) / current.scale).toBeCloseTo(320, 10)
          expect((240 - current.y) / current.scale).toBeCloseTo(240, 10)
          previous = current.scale
        }
      }
      for (let elapsed = 208; elapsed <= 312; elapsed += 16) {
        if (pending) tick(1000 + elapsed)
      }
      expect(renderer.getViewport().scale).toBeCloseTo(1.001 ** 200, 10)
      expect(pending).toBeUndefined()
    } finally {
      renderer.dispose()
      vi.restoreAllMocks()
      vi.stubGlobal('requestAnimationFrame', () => 0)
    }
  })

  it('paints intermediate frames, accumulates targets and yields to an explicit viewport', () => {
    let pending: FrameRequestCallback | undefined
    let clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { pending = callback; return 1 })
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const tick = (at: number) => {
      clock = at
      const callback = pending
      pending = undefined
      if (!callback) throw new Error('Expected a scheduled frame')
      callback(at)
    }
    try {
      renderer.setViewport({ x: 33, y: -17, scale: 1.25 })
      renderer.animateViewport(() => ({ x: -234, y: 204, scale: 2.5 }))
      expect(renderer.getViewport()).toEqual({ x: 33, y: -17, scale: 1.25 })
      tick(1025)
      const middle = renderer.getViewport()
      expect(middle.scale).toBeGreaterThan(1.25)
      expect(middle.scale).toBeLessThan(2.5)
      expect((300 - middle.x) / middle.scale).toBeCloseTo((300 - 33) / 1.25)
      expect((-238 - middle.y) / middle.scale).toBeCloseTo((-238 + 17) / 1.25)
      expect(calls.length).toBeGreaterThan(0)
      renderer.animateViewport((target) => ({ ...target, scale: target.scale * 1.5 }))
      tick(1125)
      expect(renderer.getViewport()).toEqual({ x: -234, y: 204, scale: 3.75 })
      expect(pending).toBeUndefined()
      renderer.animateViewport(() => ({ x: 0, y: 0, scale: 2 }))
      renderer.setViewport({ x: 91, y: -83, scale: 0.75 })
      tick(1300)
      expect(renderer.getViewport()).toEqual({ x: 91, y: -83, scale: 0.75 })
      expect(pending).toBeUndefined()
      renderer.setReducedMotion(true)
      renderer.animateViewport(() => ({ x: 3, y: 5, scale: 1 }))
      expect(renderer.getViewport()).toEqual({ x: 3, y: 5, scale: 1 })
    } finally {
      renderer.dispose()
      vi.restoreAllMocks()
      vi.stubGlobal('requestAnimationFrame', () => 0)
    }
  })
})

describe('typed overview detail', () => {
  it('switches painted text and link controls at the shared detail boundary', () => {
    const scene = fixtureScene('clean')
    const node = scene.nodes[0]!
    const link = scene.links[0]!
    for (const [scale, threshold, contentDetail] of [[0.29, undefined, false], [0.3, undefined, true], [0.5, 0.6, false], [0.6, 0.6, true]] as const) {
      const calls = paintWith(scene, (renderer) => {
        renderer.setViewport({ x: 0, y: 0, scale })
        if (threshold !== undefined) renderer.setDetailMinScale(threshold)
      })
      expect(calls.some((call) => call.method === 'fillText' && call.args[0] === node.layout.title)).toBe(true)
      expect(calls.some((call) =>
        call.method === 'arc' &&
        call.args[0] === (link.x1 + link.x2) / 2 &&
        call.args[1] === (link.y1 + link.y2) / 2 &&
        call.args[2] === 3.5,
      )).toBe(contentDetail)
    }
  })

  it('keeps short overview titles whole and cuts long titles with three dots', () => {
    const base = fixtureScene('clean')
    const node = base.nodes[0]!
    const fittingTitle = 'ImgSrc'
    const oversizedTitle = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    const scene = {
      ...base,
      nodes: [
        { ...node, layout: { ...node.layout, width: 140, title: fittingTitle } },
        { ...node, id: 'oversized-title', x: node.x + 160, layout: { ...node.layout, width: 140, title: oversizedTitle } },
      ],
      links: [],
    }
    const calls = paintWith(scene, (renderer) =>
      renderer.setViewport({ x: 0, y: 0, scale: CANVAS_DETAIL_MIN_SCALE - 0.01 }))

    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === fittingTitle)).toBe(true)
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'ABCDEFGHIJKLMN...')).toBe(true)
  })

})

describe('armed placement ghost', () => {
  it('paints the pending node after the scene at 60 percent alpha with its display name', () => {
    const scene = fixtureScene('clean')
    const calls = paintWith(scene, (renderer) => renderer.setOverlay({
      placementGhost: { x: 100, y: 120, width: 180, height: 88, title: 'KSampler' },
    }))
    const bodyIndex = calls.findIndex((call) => call.method === 'roundRect' && call.args[0] === 100 && call.args[1] === 120 && call.args[2] === 180 && call.args[3] === 88)
    const sceneNodeIndex = calls.findIndex((call) => call.method === 'roundRect' && call.args[0] === scene.nodes[0]?.x && call.args[1] === scene.nodes[0]?.y)
    const body = calls[bodyIndex]
    const title = calls.find((call) => call.method === 'fillText' && call.args[0] === 'KSampler')
    expect(bodyIndex).toBeGreaterThan(sceneNodeIndex)
    expect(body?.globalAlpha).toBeCloseTo(0.6)
    expect(title?.globalAlpha).toBeCloseTo(0.6)
  })
})

describe('canvas hover affordance paint', () => {
  const hoverScene = (): Scene => emptyScene({
    nodes: [{
      id: 'hover-node',
      x: 100,
      y: 100,
      node: { id: 'hover-node', type: 'Hover', values: { amount: 1 } },
      layout: {
        width: 140,
        height: 68,
        headerHeight: 20,
        title: 'Hover',
        rows: [{
          kind: 'widget', inputId: 'amount', valueKey: 'amount', label: 'amount',
          y: 20, height: 24, inset: 9.5, spec: { widgetType: 'FLOAT', options: {} },
        }],
        pins: [
          { portId: 'in', address: { port: 'in' }, direction: 'in', y: 56, type: typed('FLOAT') },
          { portId: 'out', address: { port: 'out' }, direction: 'out', y: 56, type: typed('IMAGE') },
        ],
      },
    } as unknown as SceneNode],
  })

  it.each([false, true])('keeps supplied note text readable and ellipsizes without changing the original, unknown=%s', (unknown) => {
    const scene = hoverScene()
    const node = scene.nodes[0]!
    const text = 'First\nsecond\r\nthird'
    const note = { kind: 'note' as const, noteId: 'result', y: 20, height: 24, inset: 10, width: 80, text, ...(unknown ? { unknown: true as const } : {}) }
    const calls = paint({ ...scene, nodes: [{ ...node, layout: { ...node.layout, rows: [note] } }] })
    const rendered = calls.find((call) => call.method === 'fillText' && call.args[0] === 'First se...')
    expect(rendered?.args).toEqual(['First se...', 116, 132])
    expect(rendered?.globalAlpha).toBe(1)
    expect(rendered?.fillStyle).toBe(defaultTokens.colors.label)
    expect(note.text).toBe(text)
  })

  it('leaves only the row whose field is open unpainted', () => {
    const scene = hoverScene()
    const node = scene.nodes[0]!
    const row = node.layout.rows[0]!
    const twoRows: Scene = {
      ...scene,
      nodes: [{
        ...node,
        node: { ...node.node, values: { amount: 1, other: 2 } },
        layout: { ...node.layout, rows: [row, { ...row, inputId: 'other', valueKey: 'other', label: 'other', y: 44 }] },
      } as SceneNode],
    }
    // Anything drawn inside a row's band, in canvas coordinates.
    const inBand = (calls: readonly PaintCall[], top: number) => calls.filter((call) => {
      if (!['moveTo', 'lineTo', 'fillText', 'roundRect', 'fillRect'].includes(call.method)) return false
      const y = call.args[call.method === 'fillText' ? 2 : 1]
      return typeof y === 'number' && y > top && y < top + 24
    })
    const closed = paintWith(twoRows)
    const open = paintWith(twoRows, (renderer) => renderer.setOpenRow({ nodeId: 'hover-node', valueKey: 'amount' }))
    expect(inBand(closed, 120).length).toBeGreaterThan(0)
    expect(inBand(open, 120)).toEqual([])
    expect(inBand(open, 144)).toEqual(inBand(closed, 144))
    for (const active of [false, true]) {
      const exposed = paintWith(twoRows, (renderer) => {
        renderer.setLensCapabilities({ widgetRowAffordance: () => ({ active, label: 'Expose' }) })
        renderer.setOpenRow({ nodeId: 'hover-node', valueKey: 'amount' })
      })
      const tick = inBand(exposed, 120).filter((call) => call.method === 'roundRect' && call.args[2] === 14)
      expect(tick).toHaveLength(1)
      expect(tick[0]!.args[3]).toBe(14)
      expect(tick[0]!.fillStyle).toBe(active ? defaultTokens.colors.widgetAffordanceActive : defaultTokens.colors.widgetBackground)
      expect(inBand(exposed, 120).some((call) => call.method === 'fillText')).toBe(false)
    }
  })

  it('grows only the hovered node pin, from 11 px to 13 px across', () => {
    const scene = hoverScene()
    const calls = paintWith(scene, (renderer) => renderer.setOverlay({
      hoveredPin: { nodeId: 'hover-node', portId: 'in', direction: 'in' },
    }))
    const hovered = calls.find((call) =>
      call.method === 'arc' && call.args[0] === 100 + PIN_INSET && call.args[1] === 156 + PIN_DROP &&
      call.args[2] === 13 / 2,
    )
    const ordinary = calls.find((call) =>
      call.method === 'arc' && call.args[0] === 240 - PIN_INSET && call.args[1] === 156 + PIN_DROP &&
      call.args[2] === defaultTokens.pinRadius,
    )
    expect(hovered).toBeDefined()
    expect(ordinary).toBeDefined()
  })

  it('enlarges every shared match pin when one is hovered', () => {
    const scene = hoverScene()
    const node = scene.nodes[0]!
    const matchScene: Scene = {
      ...scene,
      nodes: [{
        ...node,
        layout: {
          ...node.layout,
          pins: node.layout.pins.map((pin) => ({ ...pin, matchVariable: 'T' })),
        },
      }],
    }
    const assertAssociated = (calls: readonly PaintCall[]) => {
      expect(calls).toContainEqual(expect.objectContaining({
        method: 'arc', args: [100 + PIN_INSET, 156 + PIN_DROP, 13 / 2, 0, Math.PI * 2],
      }))
      expect(calls).toContainEqual(expect.objectContaining({
        method: 'arc', args: [240 - PIN_INSET, 156 + PIN_DROP, 13 / 2, 0, Math.PI * 2],
      }))
    }
    assertAssociated(paintWith(matchScene, (renderer) => renderer.setOverlay({
      hoveredPin: { nodeId: 'hover-node', portId: 'in', direction: 'in' },
    })))
  })

})

describe('drop target paint for a held wire', () => {
  // One FLOAT field with its input pin on the left and its output pin
  // (widget tap) on the right, both level with its row.
  const fieldScene = (): Scene => emptyScene({
    nodes: [{
      id: 'field-node', x: 100, y: 100,
      node: { id: 'field-node', type: 'Field', values: { amount: 1 } },
      layout: {
        width: 140, height: 52, headerHeight: 20, title: 'Field',
        rows: [{
          kind: 'widget', inputId: 'amount', valueKey: 'amount', label: 'amount',
          y: 20, height: 24, inset: 9.5, spec: { widgetType: 'FLOAT', options: {} },
        }],
        pins: [
          { portId: 'amount', address: { port: 'amount' }, direction: 'in', y: 32, type: typed('FLOAT'), widgetBacked: true },
          { portId: 'amount', address: { port: 'amount' }, direction: 'out', y: 32, type: typed('FLOAT'), widgetTap: true },
        ],
      },
    } as unknown as SceneNode],
  })
  /** The shape of each path stroked in the drop-target color: 'arc' rings a pin, 'roundRect' outlines a row. */
  const dropStrokes = (calls: readonly PaintCall[]): string[] => {
    const shapes: string[] = []
    let shape = ''
    for (const call of calls) {
      if (call.method === 'beginPath') shape = ''
      else if ((call.method === 'arc' || call.method === 'roundRect') && shape === '') shape = call.method
      else if (call.method === 'stroke' && call.strokeStyle === defaultTokens.colors.dropTarget) shapes.push(shape)
    }
    return shapes
  }

  it("outlines only the row, with no ring around the field's pin, when the row takes the wire", () => {
    for (const [direction, widgetTap] of [['in', false], ['out', true]] as const) {
      const dropTargets = new Set([dropTargetKey('field-node', 'amount', direction, widgetTap)])
      expect(dropStrokes(paintWith(fieldScene(), (renderer) => renderer.setOverlay({ dropTargets }))), direction)
        .toEqual(['arc'])
      expect(dropStrokes(paintWith(fieldScene(), (renderer) => renderer.setOverlay({
        dropTargets, dropRow: { nodeId: 'field-node', valueKey: 'amount' },
      }))), direction).toEqual(['roundRect'])
    }
  })
})

describe('link midpoint affordance', () => {

  it.each([
    ['straight', 300, 130, 210, 151],
    ['linear', 210, 100 + 200 * 95 / 370, 300, 130],
    ['soft-elbows', 260, 142, 300, 130],
  ] as const)('keeps %s wires, picking and drag previews on the chosen route', (style, x, y, missX, missY) => {
    const link = typedLensLink('wire', 'INT', 100, 100, 500, 300)
    const scene = emptyScene({ links: [link] })
    expect(hitTestLink(scene, x, y, false, 1, style)?.id).toBe(link.id)
    expect(hitTestLink(scene, missX, missY, false, 1, style)).toBeUndefined()
    const painted = paintWith(scene, (renderer) => renderer.setWireStyle(style))
    const previewed = paintWith(emptyScene(), (renderer) => {
      renderer.setWireStyle(style)
      renderer.setOverlay({ ghostLink: { x1: 100, y1: 100, x2: 500, y2: 300, typeName: 'INT' } })
    })
    const paths = (calls: PaintCall[]) => calls.filter((call) => ['moveTo', 'lineTo', 'bezierCurveTo'].includes(call.method))
      .map((call) => [call.method, ...call.args])
    expect(paths(previewed)).toEqual(paths(painted))
    // Sample what was actually painted, including rounded turns. Picking
    // must follow every span, not only the endpoint and midpoint handles.
    let from = [100, 100]
    for (const [method, ...args] of paths(painted)) {
      if (method === 'moveTo') { from = args as number[]; continue }
      const values = args as number[]
      const end = values.slice(-2)
      for (const t of [0.2, 0.5, 0.8]) {
        const point = (axis: number) => method === 'lineTo'
          ? from[axis]! + t * (end[axis]! - from[axis]!)
          : (1 - t) ** 3 * from[axis]! + 3 * (1 - t) ** 2 * t * values[axis]! +
            3 * (1 - t) * t ** 2 * values[axis + 2]! + t ** 3 * end[axis]!
        expect(hitTestLink(scene, point(0), point(1), false, 1, style)?.id).toBe(link.id)
      }
      from = end
    }
  })

  it('paints no midpoint dot on a net delivery noodle, only its name label', () => {
    const scene = emptyScene({
      links: [{
        id: 'net100:0',
        netId: 'net100',
        netName: 'latents',
        from: { kind: 'port', node: 'a', port: 'out' },
        to: { kind: 'port', node: 'b', port: 'in' },
        x1: 100, y1: 100, x2: 300, y2: 100,
      }],
    } as Partial<Scene>)
    const calls = paint(scene)
    // No dot arc at the midpoint at either the idle or hovered radius.
    expect(calls.some((call) =>
      call.method === 'arc' && call.args[0] === 200 && call.args[1] === 100 &&
      (call.args[2] === 3.5 || call.args[2] === 5),
    )).toBe(false)
    // The name label still marks the midpoint.
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'latents')).toBe(true)
  })
})

describe('graph image reuse', () => {
  it.each([66, 300, 1200])('reuses camera-only images for %i nodes and retires invalidated or departed images', (count) => {
    const fallback = globalThis.OffscreenCanvas
    const images: { close: ReturnType<typeof vi.fn> }[] = []
    const painted = recordingCtx()
    let lost = false
    painted.ctx.isContextLost = () => lost
    vi.stubGlobal('OffscreenCanvas', class {
      width = 0
      height = 0
      private readonly context = recordingCtx(painted.calls).ctx
      constructor(width = 0, height = 0) {
        this.width = width; this.height = height; lost = false
        this.context.isContextLost = () => lost
      }
      getContext() { Reflect.set(this.context, 'canvas', this); return this.context }
      transferToImageBitmap() {
        if (lost) throw new DOMException('ImageBitmap construction failed', 'InvalidStateError')
        const image = { close: vi.fn() }
        images.push(image)
        return image
      }
    })
    const output = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(output.ctx), defaultTokens)
    try {
      const base = fixtureScene('clean')
      const node = base.nodes[0]!
      let offscreenLayoutReads = 0
      let linkEndpointReads = 0
      renderer.setScene({
        ...base,
        nodes: Array.from({ length: count }, (_, i) => ({
          ...node,
          id: `cached-${i}`,
          x: i % 20 * 320,
          y: Math.floor(i / 20) * 180,
          get layout() {
            if (this.x > 4096) offscreenLayoutReads++
            return node.layout
          },
        })),
        links: Array.from({ length: count }, (_, i) => ({
          ...typedLensLink(`cached-link-${i}`, 'FLOAT', i % 20 * 320 + 10, Math.floor(i / 20) * 180 + 10, i % 20 * 320 + 60, Math.floor(i / 20) * 180 + 10),
          from: { kind: 'port' as const, node: `cached-${i}`, port: 'out' },
          to: { kind: 'port' as const, node: `cached-${(i + 1) % count}`, port: 'in' },
          get x1() {
            linkEndpointReads++
            return i % 20 * 320 + 10
          },
        })),
      })
      renderer.setViewport({ x: 0, y: 0, scale: 1 })
      offscreenLayoutReads = 0
      linkEndpointReads = 0
      renderer.renderNow()
      // Geometry is inspected once for binning, then only in intersecting tiles.
      expect(offscreenLayoutReads).toBeLessThanOrEqual(count)
      expect(linkEndpointReads).toBeLessThanOrEqual(count + 128)
      const initial = images.length
      expect(initial).toBeGreaterThan(0)
      expect(painted.calls.some((call) => call.method === 'fillText')).toBe(true)
      painted.calls.length = 0
      output.calls.length = 0
      renderer.setViewport({ x: -1, y: -1, scale: 1 })
      renderer.renderNow()
      expect(images).toHaveLength(initial)
      expect(painted.calls).toHaveLength(0)
      expect(output.calls.filter((call) => call.method === 'drawImage')).toHaveLength(initial)
      expect(initial).toBeLessThanOrEqual(12)

      renderer.setViewport({ x: -513, y: -1, scale: 1 })
      renderer.renderNow()
      expect(images.length).toBeGreaterThan(initial)
      expect(images.slice(0, initial).some((image) => image.close.mock.calls.length === 1)).toBe(true)
      const beforeTheme = images.length
      renderer.setColors({ ...canvasColorsForTheme('dark'), gridDot: '#324144' })
      expect(images.every((image) => image.close.mock.calls.length === 1)).toBe(true)
      renderer.renderNow()
      expect(images.length).toBeGreaterThan(beforeTheme)

      const beforePhase = images.length
      painted.calls.length = 0
      for (const [x, y] of [[-513.25, -1.25], [-513.75, -1.75], [-514.125, -2.125]] as const) {
        output.calls.length = 0
        renderer.setViewport({ x, y, scale: 1 })
        renderer.renderNow()
        expect(renderer.getViewport()).toEqual({ x, y, scale: 1 })
        expect(images).toHaveLength(beforePhase)
        expect(painted.calls).toHaveLength(0)
        expect(output.calls.filter((call) => call.method === 'drawImage').length).toBeLessThanOrEqual(12)
      }
      for (const [step, overlay] of [
        ['select', { selection: new Set(['cached-2']) }],
        ['drag-start', { selection: new Set(['cached-2']), dragOffsets: new Map([['cached-2', { dx: 703, dy: 19 }]]), receivingGroups: new Set<string>() }],
        ['drag-move', { selection: new Set(['cached-2']), dragOffsets: new Map([['cached-2', { dx: -37, dy: 41 }]]), receivingGroups: new Set(['g-target']) }],
        ['drag-end', { selection: new Set(['cached-2']) }],
      ] as const) {
        const live = images.filter((image) => image.close.mock.calls.length === 0)
        const beforeEdit = images.length
        painted.calls.length = 0
        output.calls.length = 0
        renderer.setOverlay(overlay)
        renderer.renderNow()
        if (step === 'drag-move') {
          expect(images.length).toBe(beforeEdit)
          expect(live.every((image) => image.close.mock.calls.length === 0)).toBe(true)
          expect(painted.calls.some((call) => call.method === 'fillText')).toBe(true)
          expect(painted.calls.some((call) => call.method === 'bezierCurveTo')).toBe(true)
          expect(output.calls.some((call) => call.method === 'drawImage')).toBe(true)
        } else if (step === 'drag-start') {
          expect(images.length).toBe(beforeEdit)
          expect(live.every((image) => image.close.mock.calls.length === 0)).toBe(true)
        } else {
          expect(images.length - beforeEdit).toBeGreaterThan(0)
          expect(images.length - beforeEdit).toBeLessThan(live.length)
          expect(live.some((image) => image.close.mock.calls.length === 0)).toBe(true)
        }
      }
      const draggedScene = renderer.getScene()
      renderer.setOverlay({ selection: new Set(['cached-2']), dragOffsets: new Map([['cached-2', { dx: 24, dy: 12 }]]) })
      renderer.renderNow()
      const afterDragStart = images.length
      renderer.setOverlay({ selection: new Set(['cached-2']), dragOffsets: new Map([['cached-2', { dx: 48, dy: 24 }]]) })
      renderer.renderNow()
      expect(images.length).toBe(afterDragStart)
      // Background compile/diagnostic/preview-status refreshes mid-drag must not rebuild retained tiles.
      renderer.setNodePreviews({ 'cached-0': { status: 'loading', download: { src: '/a', name: 'a.png', load: async () => new Blob() } } })
      renderer.renderNow()
      const afterInitialPreview = images.length
      renderer.setScene({
        ...draggedScene,
        diagnostics: [{ severity: 'warning', origin: 'validation', code: 'bg.warn', message: 'background check' }],
        typeAcceptance: { atoms: {}, assetDecoders: [], batchMerges: [] },
        groupMembership: { nodes: { 'cached-2': 'g-1' }, groups: {}, reroutes: {}, boundary: {} },
      })
      renderer.setNodePreviews({ 'cached-0': { status: 'loading', download: { src: '/a', name: 'a.png', load: async () => new Blob() } } })
      renderer.setTypeDisplayNames(renderer.getTokens().typeDisplayNames)
      renderer.setGridVisible(renderer.getGridVisible())
      renderer.setOverlay({ selection: new Set(['cached-2']), dragOffsets: new Map([['cached-2', { dx: 64, dy: 32 }]]) })
      renderer.renderNow()
      expect(images.length).toBe(afterInitialPreview)
      renderer.setNodePreviews({})
      renderer.renderNow()
      const afterPreviewClear = images.length
      renderer.setOverlay({ selection: new Set(['cached-2']), dragOffsets: new Map([['cached-2', { dx: 24, dy: 12 }]]) })
      const release = renderer.retainGesturePresentation()
      renderer.setOverlay({ selection: new Set(['cached-2']) })
      renderer.renderNow()
      const afterReleaseCommit = images.length
      expect(afterReleaseCommit).toBeGreaterThan(afterPreviewClear)
      const acceptedMovedScene: typeof draggedScene = {
        ...draggedScene,
        nodes: draggedScene.nodes.map((node) => node.id === 'cached-2'
          ? { ...node, x: node.x + 24, y: node.y + 12 }
          : node),
        links: draggedScene.links.map((link) => {
          const fromMoved = link.from.kind === 'port' && link.from.node === 'cached-2'
          const toMoved = link.to.kind === 'port' && link.to.node === 'cached-2'
          if (!fromMoved && !toMoved) return link
          return {
            ...link,
            x1: link.x1 + (fromMoved ? 24 : 0),
            y1: link.y1 + (fromMoved ? 12 : 0),
            x2: link.x2 + (toMoved ? 24 : 0),
            y2: link.y2 + (toMoved ? 12 : 0),
          }
        }),
      }
      renderer.setScene(acceptedMovedScene)
      release()
      renderer.renderNow()
      expect(images.length).toBe(afterReleaseCommit)
      const beforeCommit = images.length
      const committedScene = renderer.getScene()
      renderer.setScene({
        ...committedScene,
        nodes: committedScene.nodes.map((node) => node.id === 'cached-2'
          ? { ...node, x: node.x + 17, layout: { ...node.layout, title: 'Edited' } }
          : node),
      })
      renderer.setNodeStates({})
      renderer.setCompanions({})
      renderer.setBadges({})
      renderer.setNodeDecorations({})
      renderer.setNodePreviews({})
      renderer.setNodeOutputTexts({})
      renderer.setInactiveNodes(undefined)
      renderer.setScopeHighlight(undefined)
      renderer.setToolbox([])
      renderer.setPresence([])
      renderer.renderNow()
      expect(images.length - beforeCommit).toBeGreaterThan(0)
      expect(images.length - beforeCommit).toBeLessThan(12)
      const beforeLoss = images.length
      painted.calls.length = 0
      lost = true
      renderer.setViewport({ x: -1025, y: -1, scale: 1 })
      renderer.renderNow()
      expect(painted.calls.some((call) => call.method === 'fillText')).toBe(true)
      expect(images.length).toBeGreaterThan(beforeLoss)
      expect(images.slice(0, beforeLoss).every((image) => image.close.mock.calls.length === 1)).toBe(true)

      const beforeProgrammaticZoom = images.length
      renderer.setViewport({ x: -513.25, y: -1, scale: 1.1 })
      renderer.renderNow()
      expect(images.length).toBeGreaterThan(beforeProgrammaticZoom)
      expect(images.slice(0, beforeProgrammaticZoom).every((image) => image.close.mock.calls.length === 1)).toBe(true)

      // Canvas resize keeps valid tiles and only rasterizes newly exposed columns, even at fractional DPR.
      lost = false
      const prevDpr = globalThis.devicePixelRatio
      globalThis.devicePixelRatio = 1.25
      try {
        const resizeCanvas = fakeCanvas(output.ctx)
        ;(resizeCanvas as { clientWidth: number }).clientWidth = 720
        ;(resizeCanvas as { clientHeight: number }).clientHeight = 540
        const resizeRenderer = new CanvasRenderer(resizeCanvas, defaultTokens)
        try {
          resizeRenderer.setScene(renderer.getScene())
          resizeRenderer.setOverlay({ selection: new Set(['cached-2']) })
          resizeRenderer.setViewport({ x: 0, y: 0, scale: 1 })
          resizeRenderer.renderNow()
          const liveBeforeResize = images.filter((image) => image.close.mock.calls.length === 0)
          const countBeforeResize = images.length
          ;(resizeCanvas as { clientWidth: number }).clientWidth = 1280
          resizeRenderer.renderNow()
          expect(liveBeforeResize.every((image) => image.close.mock.calls.length === 0)).toBe(true)
          expect(images.length).toBeGreaterThan(countBeforeResize)
          expect(images.length - countBeforeResize).toBeLessThanOrEqual(6)

          // The running node shares the rightmost tile but is beyond the viewport.
          const beforeRun = images.length
          resizeRenderer.setNodeStates({ 'cached-5': { state: 'running', value: 0.4 } })
          output.calls.length = 0
          resizeRenderer.renderNow()
          expect(output.calls.some(call => call.method === 'drawImage')).toBe(true)
          expect(output.calls.some(call => call.method === 'fillText')).toBe(false)
          expect(images.length).toBe(beforeRun)
          resizeRenderer.setViewport({ x: -1500, y: 50, scale: 1 })
          output.calls.length = 0
          resizeRenderer.renderNow()
          expect(output.calls.some(call => call.method === 'fill' && call.shadowColor === defaultTokens.stateColors.running)).toBe(true)
        } finally {
          resizeRenderer.dispose()
        }
      } finally {
        globalThis.devicePixelRatio = prevDpr
      }

      // Camera-only zoom reuses painted text until settling, while detail changes repaint immediately.
      vi.useFakeTimers()
      try {
        const zoomCanvas = fakeCanvas(output.ctx)
        ;(zoomCanvas as { clientWidth: number }).clientWidth = 1920
        ;(zoomCanvas as { clientHeight: number }).clientHeight = 1080
        const zoomRenderer = new CanvasRenderer(zoomCanvas, defaultTokens)
        try {
          zoomRenderer.setScene({ ...base, nodes: [node, { ...node, id: 'zoom-edge', x: 1600, y: 700 }], links: [] })
          zoomRenderer.setOverlay({ selection: new Set([node.id]) })
          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1 })
          const beforeSingle = images.length
          zoomRenderer.renderNow()
          const settledAt100 = images.length - beforeSingle
          expect(settledAt100).toBeGreaterThan(0)
          expect(settledAt100).toBeLessThanOrEqual(4)

          const beforeActiveZoom = images.length
          output.calls.length = 0
          painted.calls.length = 0
          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1.25 }, { interactiveZoom: true })
          zoomRenderer.renderNow()
          expect(images.length).toBe(beforeActiveZoom)
          expect(output.calls.some((call) => call.method === 'drawImage')).toBe(true)
          expect(output.calls.some((call) => call.method === 'fillText')).toBe(false)
          expect(painted.calls.some((call) => call.method === 'fillText')).toBe(false)
          expect(zoomRenderer.getViewport()).toEqual({ x: 100, y: 100, scale: 1.25 })

          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1 }, { interactiveZoom: true })
          painted.calls.length = 0
          zoomRenderer.renderNow()
          expect(painted.calls.some((call) => call.method === 'fillText')).toBe(false)
          expect(images.length).toBe(beforeActiveZoom)
          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1.25 }, { interactiveZoom: true })
          zoomRenderer.renderNow()

          vi.advanceTimersByTime(canvasPaintTokens.graphCache.scaleSettleMs + 10)
          zoomRenderer.renderNow()
          const settledAt125 = images.length - beforeActiveZoom
          expect(settledAt125).toBeGreaterThan(0)
          expect(settledAt125).toBeLessThanOrEqual(4)

          zoomRenderer.setDetailMinScale(1.2)
          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1.1 }, { interactiveZoom: true })
          const beforeDetailCrossing = images.length
          output.calls.length = 0
          painted.calls.length = 0
          zoomRenderer.renderNow()
          const overviewText = output.calls.filter((call) => call.method === 'fillText').map((call) => call.args[0])
          expect(overviewText.length).toBeGreaterThan(0)
          expect(images.length).toBe(beforeDetailCrossing)
          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1.3 }, { interactiveZoom: true })
          output.calls.length = 0
          zoomRenderer.renderNow()
          expect(images.length).toBe(beforeDetailCrossing)
          expect(output.calls.some((call) => call.method === 'drawImage')).toBe(true)

          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1.1 })
          zoomRenderer.renderNow()
          const beforeControlsCrossing = images.length
          zoomRenderer.setViewport({ x: 100, y: 100, scale: 1.3 }, { interactiveZoom: true })
          output.calls.length = 0
          painted.calls.length = 0
          zoomRenderer.renderNow()
          const contentText = output.calls.filter((call) => call.method === 'fillText').map((call) => call.args[0])
          expect(contentText.some((text) => !overviewText.includes(text))).toBe(true)
          expect(images.length).toBe(beforeControlsCrossing)
          expect(painted.calls.some((call) => call.method === 'fillText')).toBe(false)
          output.calls.length = 0
          zoomRenderer.setScene({ ...base, nodes: [{ ...node, layout: { ...node.layout, title: 'Updated title' } }], links: [] })
          zoomRenderer.renderNow()
          expect(output.calls.some((call) => call.method === 'fillText' && call.args[0] === 'Updated title')).toBe(true)
          zoomRenderer.invalidate()
          zoomRenderer.renderNow()
          output.calls.length = 0
          zoomRenderer.setBadges({ [node.id]: [{ id: 'fresh', glyph: 'Fresh', color: defaultTokens.colors.label, placement: 'below' }] })
          zoomRenderer.renderNow()
          expect(output.calls.some((call) => call.method === 'fillText' && call.args[0] === 'Fresh')).toBe(true)
        } finally {
          zoomRenderer.dispose()
        }
      } finally {
        vi.useRealTimers()
      }
    } finally {
      renderer.dispose()
      vi.stubGlobal('OffscreenCanvas', fallback)
    }
    expect(images.every((image) => image.close.mock.calls.length === 1)).toBe(true)
  })

  it('keeps cold zoom content fresh when a snapshot completes after invalidation', async () => {
    const fallback = globalThis.OffscreenCanvas
    const capture = globalThis.createImageBitmap
    const pending: ((image: ImageBitmap) => void)[] = []
    const images: { close: ReturnType<typeof vi.fn> }[] = []
    vi.stubGlobal('OffscreenCanvas', class {
      private readonly context = recordingCtx().ctx
      constructor(readonly width: number, readonly height: number) {}
      getContext() { return this.context }
      transferToImageBitmap() { return { close() {} } }
    })
    vi.stubGlobal('createImageBitmap', () => new Promise<ImageBitmap>((resolve) => pending.push(resolve)))
    const output = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(output.ctx), defaultTokens)
    const complete = async () => {
      const image = { close: vi.fn() }
      images.push(image)
      expect(pending.length).toBeGreaterThan(0)
      pending.shift()!(image as unknown as ImageBitmap)
      await Promise.resolve()
    }
    try {
      const scene = fixtureScene('clean')
      renderer.setScene(scene)
      renderer.setDetailMode('fixed')
      renderer.setDetailMinScale(.3)
      renderer.setViewport({ x: 0, y: 0, scale: .24 })
      renderer.renderNow()
      renderer.setViewport({ x: 0, y: 0, scale: .31 }, { interactiveZoom: true })
      renderer.renderNow()
      renderer.setBadges({ [scene.nodes[0]!.id]: [{ id: 'fresh', glyph: 'Fresh', color: defaultTokens.colors.label, placement: 'below' }] })
      await complete()
      output.calls.length = 0
      renderer.setViewport({ x: 0, y: 0, scale: .32 }, { interactiveZoom: true })
      renderer.renderNow()
      expect(output.calls.some((call) => call.method === 'fillText' && call.args[0] === 'Fresh')).toBe(true)
      await complete()
      output.calls.length = 0
      renderer.setViewport({ x: 0, y: 0, scale: .34 }, { interactiveZoom: true })
      renderer.renderNow()
      expect(output.calls.some((call) => call.method === 'fillText')).toBe(false)
      expect(output.calls.some((call) => call.method === 'drawImage')).toBe(true)
      output.calls.length = 0
      renderer.setViewport({ x: 40, y: 0, scale: .33 }, { interactiveZoom: true })
      renderer.renderNow()
      expect(output.calls.some((call) => call.method === 'fillText' && call.args[0] === 'Fresh')).toBe(true)
      renderer.dispose()
      await complete()
      expect(images.every((image) => image.close.mock.calls.length === 1)).toBe(true)
    } finally {
      renderer.dispose()
      vi.stubGlobal('OffscreenCanvas', fallback)
      vi.stubGlobal('createImageBitmap', capture)
    }
  })
})

describe('renderer sizing and scene replacement', () => {
  it('keeps the rounded fractional-DPR backing store stable across renders', () => {
    const previous = globalThis.devicePixelRatio
    vi.stubGlobal('devicePixelRatio', 1.25)
    try {
      const { ctx } = recordingCtx()
      const tracked = mutableCanvas(ctx, 801, 601)
      const renderer = new CanvasRenderer(tracked.canvas, defaultTokens)
      renderer.renderNow()
      expect(tracked.canvas.width).toBe(Math.round(801 * 1.25))
      expect(tracked.canvas.height).toBe(Math.round(601 * 1.25))
      expect(Number.isInteger(tracked.canvas.width)).toBe(true)
      expect(Number.isInteger(tracked.canvas.height)).toBe(true)
      renderer.renderNow()
      expect(tracked.assignments).toEqual({ width: 1, height: 1 })
      renderer.dispose()
    } finally {
      vi.stubGlobal('devicePixelRatio', previous)
    }
  })

  it('skips a zero-size canvas and resumes painting after it expands', () => {
    const { ctx, calls } = recordingCtx()
    const tracked = mutableCanvas(ctx, 0, 601)
    const renderer = new CanvasRenderer(tracked.canvas, defaultTokens)
    renderer.renderNow()
    expect(calls).toEqual([])
    expect(tracked.assignments.width).toBe(0)
    tracked.size.clientWidth = 801
    tracked.size.clientHeight = 601
    renderer.renderNow()
    expect(calls.length).toBeGreaterThan(0)
    expect(tracked.assignments).toEqual({ width: 1, height: 1 })
    renderer.dispose()
  })

  it('notifies scene replacement after installation and honors unsubscribe and dispose', () => {
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const first = emptyScene({ graphId: 'first' })
    const second = emptyScene({ graphId: 'second' })
    const observed: Scene[] = []
    const unsubscribe = renderer.onSceneReplaced((scene) => {
      expect(renderer.getScene()).toBe(scene)
      observed.push(scene)
    })
    renderer.setScene(first)
    unsubscribe()
    renderer.setScene(second)
    expect(observed).toEqual([first])
    renderer.onSceneReplaced((scene) => observed.push(scene))
    renderer.dispose()
    renderer.setScene(first)
    expect(observed).toEqual([first])
  })

})

describe('scene visual bounds and fitting', () => {
  const base = fixtureScene('clean')
  const node = base.nodes[0]!

  it('returns undefined for an empty scene and the exact rect for one node', () => {
    expect(sceneVisualBounds(emptyScene())).toBeUndefined()
    expect(sceneVisualBounds(emptyScene({ nodes: [node] }))).toEqual({
      minX: node.x, minY: node.y, maxX: node.x + node.layout.width, maxY: node.y + node.layout.height,
    })
  })

  it('includes reroutes, groups, net stubs, and boundary nodes', () => {
    const reroute = { id: 'r', x: -100, y: 50 }
    const group = { id: 'g', title: 'g', x: 10, y: -80, width: 900, height: 700 }
    const netStub = { x: 1000, y: 800, width: 50, height: 10 }
    const boundary = { ...base.nodes[1]!, side: 'inputs' as const }
    expect(sceneVisualBounds(emptyScene({ reroutes: [reroute] }))).toEqual({
      minX: -100 - REROUTE_RADIUS, minY: 50 - REROUTE_RADIUS,
      maxX: -100 + REROUTE_RADIUS, maxY: 50 + REROUTE_RADIUS,
    })
    expect(sceneVisualBounds(emptyScene({ groups: [group] }))).toEqual({ minX: 10, minY: -80, maxX: 910, maxY: 620 })
    expect(sceneVisualBounds(emptyScene({ netStubs: [netStub as Scene['netStubs'][number]] })))
      .toEqual({ minX: 1000, minY: 800, maxX: 1050, maxY: 810 })
    expect(sceneVisualBounds(emptyScene({ boundaryNodes: [boundary] }))).toEqual({
      minX: boundary.x, minY: boundary.y,
      maxX: boundary.x + boundary.layout.width, maxY: boundary.y + boundary.layout.height,
    })
    const bounds = sceneVisualBounds(emptyScene({
      reroutes: [reroute], groups: [group], netStubs: [netStub as Scene['netStubs'][number]],
      boundaryNodes: [boundary],
    }))!
    expect(bounds).toEqual({ minX: -100 - REROUTE_RADIUS, minY: -80, maxX: 1050, maxY: 810 })
  })

  it('includes a reverse link control-hull bulge so fit never crops a noodle', () => {
    // Endpoints inside a compact rect, but the reverse cubic bulges far
    // past both horizontally (linkBounds control hull). LINK_PAINT_PAD = 4
    // in renderer.ts covers stroke/dot thickness.
    const reverse = { id: 'rev', x1: 400, y1: 100, x2: 0, y2: 300, from: { kind: 'free' }, to: { kind: 'free' } }
    const bounds = sceneVisualBounds(emptyScene({ links: [reverse as unknown as Scene['links'][number]] }))!
    // dx = max(40, 400*0.5) = 200: hull spans [-200, 600] horizontally.
    expect(bounds).toEqual({ minX: -204, minY: 96, maxX: 604, maxY: 304 })
  })

  it('floats tab lanes 3 px outside state outlines and includes them in camera bounds', () => {
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const list = [{ ...ERROR_BADGE, placement: 'above' as const }, { ...ERROR_BADGE, id: 'below', placement: 'below' as const }]
    renderer.setScene(emptyScene({ nodes: [node] }))
    renderer.setBadges({ [node.id]: list })
    for (const scale of [0.5, 1]) {
      renderer.setViewport({ x: 0, y: 0, scale })
      for (const state of ['pending', 'running', 'done', 'cached', 'skipped', 'error'] as const) {
        renderer.setNodeStates({ [node.id]: { state } })
        for (const selected of [false, true]) {
          renderer.setOverlay({ selection: new Set(selected ? [node.id] : []) })
          const entries = renderer.getNodeBadgeLayout(node)
          const top = entries.find((entry) => entry.badge.placement === 'above')!
          const bottom = entries.find((entry) => entry.badge.placement === 'below')!
          const strong = state === 'running' || state === 'done' || state === 'error'
          const outset = strong ? (scale === 0.5 ? 2 : 1.25) : (scale === 0.5 ? 1 : 0.625)
          expect(top.y + top.height).toBe(node.y - outset - 3)
          expect(bottom.y).toBe(node.y + node.layout.height + outset + 3)
          const bounds = sceneVisualBounds(renderer.getScene(), {}, (current) => renderer.getNodeBadgeBounds(current))!
          expect(bounds.minY).toBe(top.y)
          expect(bounds.maxY).toBe(bottom.y + bottom.height)
        }
      }
    }
    for (const scale of [0.5, 1]) {
      renderer.setViewport({ x: 0, y: 0, scale })
      renderer.setNodeStates({})
      renderer.setScopeHighlight(undefined)
      renderer.setOverlay({ bodyDropNode: node.id })
      const drop = renderer.getNodeBadgeLayout(node)
      const dropOutset = scale === 0.5 ? 3.5 : 2.75
      expect(drop[0]!.y + drop[0]!.height).toBe(node.y - dropOutset - 3)
      renderer.setScopeHighlight({ nodes: new Set([node.id]), reroutes: new Set() })
      const scoped = renderer.getNodeBadgeLayout(node)
      const scopeOutset = scale === 0.5 ? 7 : 6.25
      expect(scoped[0]!.y + scoped[0]!.height).toBe(node.y - scopeOutset - 3)
    }
    renderer.dispose()
  })

  it('paints a tab as a tint of its color over the canvas, with its line and words in that color', () => {
    for (const theme of ['dark'] as const) {
      const colors = canvasColorsForTheme(theme)
      for (const hovered of [false, true]) {
        const calls = paintWithTokens(emptyScene({ nodes: [node] }), { ...defaultTokens, colors }, (renderer) => {
          renderer.setBadges({ [node.id]: [{ id: 'bright', glyph: 'Finished', color: '#00e6a0', placement: 'below' }] })
          if (hovered) renderer.setOverlay({ hoveredBadge: { nodeId: node.id, badgeId: 'bright' } })
        })
        const words = mixHex(colors.title, '#00e6a0', 0.7)
        expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Finished')?.fillStyle).toBe(words)
        // The first bottom tab starts at the node's left edge; its 1 px line is drawn inside the tab.
        const tab = calls.findIndex((call) => call.method === 'roundRect' && call.args[0] === node.x + 0.5 && Number(call.args[1]) > node.y + node.layout.height)
        expect(paintedAfter(calls, tab, 'fill')?.fillStyle).toBe(mixHex(colors.canvasBackground, '#00e6a0', hovered ? 0.3 : 0.16))
        expect(paintedAfter(calls, tab, 'stroke')?.strokeStyle).toBe(hovered ? words : mixHex(colors.canvasBackground, '#00e6a0', 0.65))
      }
    }
  })

  it('paints external tabs when the body is culled, including drag and resize projections', () => {
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const badge = { ...ERROR_BADGE, glyph: 'External', placement: 'above' as const }
    const edge = { ...node, x: 30, y: 1215 }
    renderer.setScene(emptyScene({ nodes: [edge] }))
    renderer.setViewport({ x: 0, y: 0, scale: 1 })
    renderer.setBadges({ [edge.id]: [badge] })
    const paintsLabel = () => calls.some((call) => call.method === 'fillText' && call.args[0] === 'External')
    renderer.renderNow()
    expect(paintsLabel()).toBe(true)
    calls.length = 0
    renderer.setOverlay({ dragOffsets: new Map([[edge.id, { dx: 5, dy: 80 }]]) })
    renderer.renderNow()
    expect(paintsLabel()).toBe(false)
    calls.length = 0
    renderer.setOverlay({ resizePreview: { nodeId: edge.id, x: 50, y: 1214, width: 240, height: edge.layout.height } })
    renderer.renderNow()
    expect(paintsLabel()).toBe(true)
    calls.length = 0
    const minimized = { ...node, x: 30, y: -node.layout.headerHeight - 15, layout: { ...node.layout, height: node.layout.headerHeight, minimized: true as const } }
    renderer.setOverlay({})
    renderer.setScene(emptyScene({ nodes: [minimized] }))
    renderer.setBadges({ [node.id]: [{ ...badge, placement: 'below' }] })
    renderer.renderNow()
    expect(paintsLabel()).toBe(true)
    calls.length = 0
    renderer.setOverlay({ dragOffsets: new Map([[node.id, { dx: 0, dy: -80 }]]) })
    renderer.renderNow()
    expect(paintsLabel()).toBe(false)
    renderer.dispose()
  })

  it('fits known visual bounds and leaves empty or zero-size canvases unchanged', () => {
    const { ctx } = recordingCtx()
    const tracked = mutableCanvas(ctx, 800, 600)
    const renderer = new CanvasRenderer(tracked.canvas, defaultTokens)
    const scene = emptyScene({ groups: [{ id: 'g', title: 'g', x: 100, y: 200, width: 400, height: 100 }] })
    renderer.setScene(scene)
    renderer.fitToScene(50)
    const expectedScale = Math.min(2, Math.max(0.1, Math.min(700 / 400, 500 / 100)))
    expect(renderer.getViewport()).toEqual({
      x: (800 - 400 * expectedScale) / 2 - 100 * expectedScale,
      y: (600 - 100 * expectedScale) / 2 - 200 * expectedScale,
      scale: expectedScale,
    })
    const fitted = renderer.getViewport()
    renderer.setScene(emptyScene())
    renderer.fitToScene()
    expect(renderer.getViewport()).toEqual(fitted)
    tracked.size.clientWidth = 0
    renderer.setScene(scene)
    renderer.fitToScene()
    expect(renderer.getViewport()).toEqual(fitted)
    renderer.dispose()
  })

  it('keeps a fitting scene at the content-detail threshold even when the requested margin would shrink it below', () => {
    const { ctx } = recordingCtx()
    const tracked = mutableCanvas(ctx, 800, 600)
    const renderer = new CanvasRenderer(tracked.canvas, defaultTokens)
    renderer.setDetailMinScale(0.5)
    renderer.setScene(emptyScene({ groups: [{ id: 'g', title: 'g', x: 100, y: 200, width: 1576, height: 1000 }] }))

    renderer.fitToScene(50)

    expect(renderer.getViewport()).toEqual({ x: -44, y: -50, scale: 0.5 })
    renderer.dispose()
  })

  it('still fits a scene below the detail threshold when it cannot fit the viewport at that scale', () => {
    const { ctx } = recordingCtx()
    const tracked = mutableCanvas(ctx, 800, 600)
    const renderer = new CanvasRenderer(tracked.canvas, defaultTokens)
    renderer.setDetailMinScale(0.5)
    renderer.setScene(emptyScene({ groups: [{ id: 'g', title: 'g', x: 100, y: 200, width: 1577, height: 1000 }] }))

    renderer.fitToScene(50)

    expect(renderer.getViewport().scale).toBeCloseTo(700 / 1577)
    expect(renderer.getViewport().scale).toBeLessThan(0.5)
    renderer.dispose()
  })

  it('clamps a degenerate visual span and produces a finite viewport', () => {
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene(emptyScene({ groups: [{ id: 'point', title: '', x: 7, y: 9, width: 0, height: 0 }] }))
    renderer.fitToScene()
    expect(Object.values(renderer.getViewport()).every(Number.isFinite)).toBe(true)
    expect(renderer.getViewport().scale).toBe(2)
    renderer.dispose()
  })
})

describe('automatic node details', () => {
  it.each([
    [40, 0.15], [41, 0.22], [150, 0.22], [151, 0.3],
  ])('uses the visible-node cutoff for %i nodes', (count, cutoff) => {
    vi.useFakeTimers()
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      const template = fixtureScene('clean').nodes[0]!
      const visible = Array.from({ length: count }, (_, i) => ({ ...template, id: `visible-${i}`, x: i % 10 * 30, y: Math.floor(i / 10) * 30 }))
      // The last visible node only intersects the left edge; offscreen nodes do not count.
      visible[count - 1] = { ...visible[count - 1]!, x: -template.layout.width + 1 }
      const outside = Array.from({ length: 200 }, (_, i) => ({ ...template, id: `outside-${i}`, x: 100000, y: 100000 }))
      renderer.setScene(emptyScene({ nodes: [...visible, ...outside] }))
      renderer.setDetailMode('automatic')
      renderer.setViewport({ x: 0, y: 0, scale: cutoff - 0.001 })
      vi.advanceTimersByTime(150)
      expect(renderer.getDetailLevel()).toBe('overview')
      renderer.setViewport({ x: 0, y: 0, scale: cutoff })
      vi.advanceTimersByTime(150)
      expect(renderer.getDetailLevel()).toBe('controls')
    } finally {
      renderer.dispose()
      vi.useRealTimers()
    }
  })

  it('recounts additions and removals but holds the cutoff throughout navigation', () => {
    vi.useFakeTimers()
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      const template = fixtureScene('clean').nodes[0]!
      const nodes = Array.from({ length: 41 }, (_, i) => ({ ...template, id: `n${i}`, x: 10, y: 10 }))
      renderer.setViewport({ x: 0, y: 0, scale: 0.2 })
      renderer.setScene(emptyScene({ nodes: nodes.slice(0, 40) }))
      renderer.setDetailMode('automatic')
      expect(renderer.getDetailLevel()).toBe('controls')
      renderer.setScene(emptyScene({ nodes }))
      expect(renderer.getDetailLevel()).toBe('overview')
      renderer.setViewportGesture(true)
      renderer.setViewport({ x: 100000, y: 0, scale: 0.2 })
      vi.advanceTimersByTime(1000)
      expect(renderer.getDetailLevel()).toBe('overview')
      renderer.setViewportGesture(false)
      expect(renderer.getDetailLevel()).toBe('controls')
      renderer.setViewport({ x: 0, y: 0, scale: 0.2 })
      vi.advanceTimersByTime(149)
      expect(renderer.getDetailLevel()).toBe('controls')
      vi.advanceTimersByTime(1)
      expect(renderer.getDetailLevel()).toBe('overview')
      renderer.setScene(emptyScene({ nodes: nodes.slice(0, 40) }))
      expect(renderer.getDetailLevel()).toBe('controls')
    } finally {
      renderer.dispose()
      vi.useRealTimers()
    }
  })

  it('switches back to the saved fixed threshold without replacing it with an automatic cutoff', () => {
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setViewport({ x: 0, y: 0, scale: 0.2 })
    renderer.setScene(fixtureScene('clean'))
    renderer.setDetailMode('automatic')
    expect(renderer.getDetailLevel()).toBe('controls')
    renderer.setDetailMode('fixed')
    expect(renderer.getDetailLevel()).toBe('overview')
    renderer.setDetailMinScale(0.1)
    expect(renderer.getDetailLevel()).toBe('controls')
    renderer.setDetailMode('automatic')
    renderer.setDetailMinScale(0.75)
    expect(renderer.getDetailLevel()).toBe('controls')
    renderer.setDetailMode('fixed')
    expect(renderer.getDetailLevel()).toBe('overview')
    renderer.setDetailMode('automatic')
    renderer.setViewport({ x: 1, y: 0, scale: 0.2 })
    renderer.setDetailMode('fixed')
    renderer.setViewport({ x: 2, y: 0, scale: 0.2 })
    renderer.setDetailMode('automatic')
    expect(renderer.getDetailLevel()).toBe('controls')
    renderer.dispose()
  })
})

describe('viewport culling regressions', () => {

  it('keeps nodes within the 12px PIN_OVERHANG and culls nodes beyond it', () => {
    const original = fixtureScene('clean').nodes[0]!
    const near = { ...original, id: 'near', x: 100 - original.layout.width - 6, y: 100 }
    const far = { ...original, id: 'far', x: 100 - original.layout.width - 13, y: 300 }
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setGridVisible(false)
    renderer.setViewport({ x: -100, y: 0, scale: 1 })
    renderer.setScene(emptyScene({ nodes: [near, far] }))
    renderer.renderNow()
    expect(calls.some((call) => call.method === 'roundRect' && call.args[0] === near.x)).toBe(true)
    expect(calls.some((call) => call.method === 'roundRect' && call.args[0] === far.x)).toBe(false)
    renderer.dispose()
  })

  it('paints a reverse link whose control hull enters the viewport and culls a far link', () => {
    const reverse = { id: 'reverse', from: { kind: 'reroute' as const, reroute: 'a' }, to: { kind: 'reroute' as const, reroute: 'b' }, x1: 90, y1: 100, x2: -300, y2: 100 }
    const far = { ...reverse, id: 'far', x1: -1000, x2: -1200 }
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setGridVisible(false)
    renderer.setViewport({ x: -100, y: 0, scale: 1 })
    renderer.setScene(emptyScene({ links: [reverse, far] }))
    renderer.renderNow()
    expect(calls.filter((call) => call.method === 'bezierCurveTo')).toHaveLength(1)
    renderer.dispose()
  })

  it('keeps a named wire visible when only its name backing enters the viewport', () => {
    const link = { ...typedLensLink('net', 'FLOAT'), x1: 20, y1: 100, x2: 80, y2: 100,
      netName: 'long signal name', netNameSize: { width: 200, height: defaultTokens.fontSize } }
    const calls = paintWith(emptyScene({ links: [link] }), (renderer) =>
      renderer.setViewport({ x: -100, y: 0, scale: 1 }))
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'long signal name')).toBe(true)
  })

  it('FR6 paints a net-stub lead whose tag is outside the viewport', () => {
    const stub = {
      netId: 'net', name: 'outside', role: 'source', nodeId: 'node', portId: 'out',
      pinX: 110, pinY: 100, x: 70, y: 92, width: 20, height: 16, typeName: 'FLOAT',
    } as Scene['netStubs'][number]
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setGridVisible(false)
    renderer.setViewport({ x: -100, y: 0, scale: 1 })
    renderer.setScene(emptyScene({ netStubs: [stub] }))
    renderer.renderNow()
    expect(calls.some((call) => call.method === 'moveTo' && call.args[0] === 110 && call.args[1] === 100)).toBe(true)
    expect(calls.some((call) => call.method === 'stroke' && call.lineWidth === 2)).toBe(true)
    renderer.dispose()
  })

  it('paints name-only endpoints without a guide curve', () => {
    const source = {
      id: 'setTag', netId: 'net', name: 'latents', role: 'source', nodeId: 'p', portId: 'out',
      pinX: 60, pinY: 100, x: 70, y: 92, width: 20, height: 16, typeName: 'FLOAT',
    } as Scene['netStubs'][number]
    const sink = {
      id: 'getTag', netId: 'net', name: 'latents', role: 'sink', nodeId: 'c', portId: 'in',
      pinX: 240, pinY: 100, x: 200, y: 92, width: 20, height: 16, typeName: 'FLOAT',
    } as Scene['netStubs'][number]

    const hidden = paintWith(emptyScene({ netStubs: [source, sink] }), () => undefined)
    expect(hidden.filter((call) => call.method === 'bezierCurveTo')).toHaveLength(0)
    expect(hidden.filter((call) => call.method === 'fillText').map((call) => call.args[0])).toEqual(['latents', 'latents'])
  })

  it('uses the shared detail threshold for named-net labels', () => {
    const scene = emptyScene({ links: [{ ...typedLensLink('net', 'FLOAT'), netName: 'feed' }] })
    const paintAt = (scale: number) => paintWith(scene, (renderer) =>
      renderer.setViewport({ x: 0, y: 0, scale }))

    expect(paintAt(CANVAS_DETAIL_MIN_SCALE - 0.01)
      .some((call) => call.method === 'fillText' && call.args[0] === 'feed')).toBe(false)
    expect(paintAt(CANVAS_DETAIL_MIN_SCALE)
      .some((call) => call.method === 'fillText' && call.args[0] === 'feed')).toBe(true)
  })
})

describe('lens capability paint', () => {
  it('puts each Results output row on its pin line', () => {
    const outputs = ['images', 'audio', 'fps', 'bit_depth']
    const schema: NodeSchema = {
      type: 'Components', displayName: 'Components', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'video', displayName: 'video', type: typed('VIDEO'), optional: false },
        ...outputs.map((id) => ({ kind: 'output' as const, id, displayName: id.replace('_', ' '), type: typed('INT') })),
      ],
    }
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'data-rows', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Rows', nextOrdinal: 2,
        nodes: { c: { id: 'c', type: 'Components', values: {} } }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { c: { position: { x: 0, y: 0 } } } } } },
    })
    const scene = buildScene({ document: loaded.document!, graphId: 'g0', resolve: () => schema,
      tokens: defaultTokens, measure, widgetMeasure })
    const node = scene.nodes[0]!
    // Stored order differs from pin order, so a top-down stack cannot line up by accident.
    const rows = [...outputs].reverse().map((id, index) => ({ label: id, port: id, text: `${index}` }))
    const calls = paintWith(scene, (renderer) => renderer.setLensCapabilities({ nodeBodyContent: () => rows }))
    const textY = (text: string) => Number(calls.find((call) => call.method === 'fillText' && call.args[0] === text)?.args[2])
    for (const [index, id] of [...outputs].reverse().entries()) {
      const pinY = node.y + node.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === id)!.y
      expect(Math.abs(textY(`${index}`) - pinY)).toBeLessThan(defaultTokens.rowHeight / 2)
    }
  })

  it('drops a count\'s word instead of cutting it when the row is narrow', () => {
    const schema: NodeSchema = {
      type: 'Split', displayName: 'Split', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'images', displayName: 'images', type: typed('IMAGE') }],
    }
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'data-count', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Rows', nextOrdinal: 2,
        nodes: { s: { id: 's', type: 'Split', values: {} } }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { s: { position: { x: 0, y: 0 } } } } } },
    })
    const scene = buildScene({ document: loaded.document!, graphId: 'g0', resolve: () => schema,
      tokens: defaultTokens, measure, widgetMeasure })
    const base = scene.nodes[0]!
    const rows = [{ label: 'images', port: 'images', text: '48 items', shortText: '48' }]
    const painted = new Set<string>()
    for (let width = base.layout.width + 60; width >= base.layout.width - 60; width -= 2) {
      const node = { ...base, layout: { ...base.layout, width } }
      for (const call of paintWith(emptyScene({ nodes: [node] }), (renderer) => renderer.setLensCapabilities({ nodeBodyContent: () => rows }))) {
        if (call.method === 'fillText' && String(call.args[0]).startsWith('4')) painted.add(String(call.args[0]))
      }
    }
    expect([...painted].sort()).toEqual(['48', '48 items'])
  })

  it('gives the title its room before a result mark\'s words', () => {
    const base = nodeOf(fixtureScene('clean'), 'c1')
    const title = 'Get Video Components'
    const mark: NodeBadge = { id: 'core.result', glyph: 'cached', placement: 'title', bare: true, icon: 'ring', color: defaultTokens.colors.label }
    const at = (width: number): SceneNode => ({ ...base, layout: { ...base.layout, title, width } })
    let room = 0
    paintWith(emptyScene({ nodes: [at(base.layout.width)] }), (renderer) => {
      renderer.setBadges({ c1: [mark] })
      room = renderer.getNodeTitleRect(renderer.getScene().nodes[0]!).width
    })
    const painted = (width: number) => paintWith(emptyScene({ nodes: [at(width)] }), (renderer) => renderer.setBadges({ c1: [mark] }))
      .filter((call) => call.method === 'fillText').map((call) => String(call.args[0]))
    // Room for the whole title and a little more, but not for the words after it.
    const narrow = painted(base.layout.width + title.length * 6 + 4 - room)
    expect(narrow).toContain(title)
    expect(narrow).not.toContain('cached')
    const wide = painted(base.layout.width + title.length * 6 + 80 - room)
    expect(wide).toContain(title)
    expect(wide).toContain('cached')
  })
})

const nodeOf = (scene: Scene, id: string): SceneNode => {
  const n = scene.nodes.find((x) => x.id === id)
  expect(n, `scene node '${id}'`).toBeDefined()
  return n!
}

/** The first stroke/fill painted after the call at `index` (what styles that path). */
const paintedAfter = (calls: PaintCall[], index: number, method: 'stroke' | 'fill'): PaintCall | undefined =>
  calls.slice(index + 1).find((c) => c.method === method)

/** The node's outline stroke, drawn inside its box by half its line width. */
const nodeBorder = (calls: PaintCall[], node: SceneNode): PaintCall | undefined => {
  const path = calls.findIndex((call, index) => {
    const stroke = calls[index + 1]
    if (call.method !== 'roundRect' || stroke?.method !== 'stroke') return false
    const inset = (stroke.lineWidth ?? 0) / 2
    return call.args[0] === node.x + inset &&
      call.args[1] === node.y + inset &&
      call.args[2] === node.layout.width - inset * 2 &&
      call.args[3] === node.layout.height - inset * 2
  })
  return path < 0 ? undefined : calls[path + 1]
}

const ERR = defaultTokens.colors.error

describe('diagnostic paint on the live renderer', () => {
  it('marks a retained input row inactive at its right end without marking ordinary rows', () => {
    const base = nodeOf(fixtureScene('clean'), 'c1')
    const node: SceneNode = { ...base, layout: { ...base.layout, width: 280, pins: [], rows: [
      { kind: 'ports', y: base.layout.headerHeight, height: 26,
        input: { portId: 'audio', address: { port: 'audio' }, label: 'Audio', type: typed('AUDIO'), inactive: true, kept: 'Not used.' } },
      { kind: 'ports', y: base.layout.headerHeight + 26, height: 26,
        input: { portId: 'video', address: { port: 'video' }, label: 'Video', type: typed('VIDEO') } },
    ] } }
    const calls = paint(emptyScene({ nodes: [node] }))
    const marks = calls.filter((call) => call.method === 'fillText' && call.args[0] === 'inactive')
    expect(marks).toHaveLength(1)
    expect(marks[0]!.globalAlpha).toBe(canvasPaintTokens.widget.inactiveOpacity)
    expect(marks[0]!.args[1]).toBe(node.x + node.layout.width - defaultTokens.rowGeometry.portLabelInset)
    expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Video')?.globalAlpha).toBe(1)
  })

  it.each([
    ['error', ERR],
    ['warning', PROBLEM_WARNING_BADGE.color],
  ] as const)('a frame pin with a %s changes its name, not its dot or outline', (kind, color) => {
    const base = nodeOf(fixtureScene('clean'), 'c1')
    const frame: SceneNode = { ...base, frame: { graphId: 'body', instancePath: ['c1'], depth: 0,
      offsetX: 0, offsetY: 0, stripHeight: 0, headerExtra: 0 }, layout: { ...base.layout, rows: [],
      pins: [
        { portId: 'value', address: { port: 'value' }, direction: 'in', type: typed('FLOAT'), label: 'Entering', y: 60 },
        { portId: 'value', address: { port: 'value' }, direction: 'out', type: typed('FLOAT'), label: 'Leaving', y: 90 },
      ] } }
    const scene = emptyScene({ nodes: [frame] })
    const ordinary = paint(scene)
    const marked = paintWith(scene, (renderer) => renderer.setRowMarks({ c1: { [outputRowKey('value')]: kind } }))
    expect(marked.find((call) => call.method === 'fillText' && call.args[0] === 'Leaving')?.fillStyle).toBe(color)
    expect(marked.find((call) => call.method === 'fillText' && call.args[0] === 'Entering')?.fillStyle).toBe(defaultTokens.colors.label)
    expect(marked.filter((call) => call.method === 'arc' || call.method === 'roundRect')).toEqual(
      ordinary.filter((call) => call.method === 'arc' || call.method === 'roundRect'))
    const cleared = paintWith(scene, (renderer) => {
      renderer.setRowMarks({ c1: { [outputRowKey('value')]: kind } })
      renderer.setRowMarks({})
      renderer.setBadges({ c1: [PROBLEM_ERROR_BADGE] })
    })
    expect(cleared.find((call) => call.method === 'fillText' && call.args[0] === 'Leaving')?.fillStyle).toBe(defaultTokens.colors.label)
  })

  it.each([false, true])('dims a disabled field once with its problem outline at full strength (read-only %s)', (readOnly) => {
    const base = nodeOf(fixtureScene('clean'), 'c1')
    const node: SceneNode = { ...base, node: { ...base.node, values: { radius: 12 } }, layout: {
      ...base.layout, width: 280, pins: [], rows: [{
        kind: 'widget', y: base.layout.headerHeight, height: 24, inset: 10, inputId: 'radius', valueKey: 'radius',
        address: { port: 'radius' }, label: 'Radius', type: typed('INT'), viewId: 'core.number', rows: 1,
        spec: { widgetType: 'INT', options: {}, default: 12 }, disabled: true, inactive: true, ghost: true,
        ...(readOnly ? { readOnly: true } : {}),
      }],
    } }
    const calls = paintWith(emptyScene({ nodes: [node] }), (renderer) => {
      renderer.setCompanions({ [node.id]: { radius: { value: 24 } } })
      renderer.setRowMarks({ [node.id]: { radius: 'error' } })
    })
    expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Radius')?.globalAlpha)
      .toBe(canvasPaintTokens.widget.inactiveOpacity)
    expect(calls.find((call) => call.method === 'fillText' && call.args[0] === '24')?.globalAlpha)
      .toBe(canvasPaintTokens.widget.inactiveOpacity)
    expect(calls.some((call) => call.method === 'stroke' && call.strokeStyle === defaultTokens.colors.error && call.globalAlpha === 1)).toBe(true)
  })

  it.each([
    ['warning', PROBLEM_WARNING_BADGE.color],
    ['error', ERR],
  ] as const)('a %s mismatch paints its wire and handle; a healthy wire keeps its type color', (kind, color) => {
    const base = fixtureScene()
    const scene = { ...base, links: base.links.map((link) => link.mismatch ? { ...link, mismatchKind: kind } : link) }
    expect(scene.links.find((l) => l.id === 'bad')!.mismatch).toBe(true)
    const calls = paint(scene)
    const strokes = calls.filter((c) => c.method === 'stroke')
    expect(strokes.some((c) => c.strokeStyle === color && c.lineWidth === 3)).toBe(true)
    // Healthy noodle: LATENT's type color at the normal link width.
    const latent = typeColor(defaultTokens, 'LATENT')
    expect(strokes.some((c) => c.strokeStyle === latent && c.lineWidth === 2.5)).toBe(true)
    expect(calls.some((c) => c.method === 'fill' && c.fillStyle === color)).toBe(true)
  })

  it.each([
    ['error', defaultTokens.colors.error],
    ['warning', PROBLEM_WARNING_BADGE.color],
  ] as const)('a %s on an input without a field outlines its row and rings no pin', (kind, color) => {
    const scene = fixtureScene('clean')
    const sink = nodeOf(scene, 'c2')
    const row = sink.layout.rows.find((candidate) => candidate.kind === 'ports' && candidate.input?.portId === 'in')!
    const pin = sink.layout.pins.find((candidate) => candidate.direction === 'in' && candidate.portId === 'in')!
    const px = sink.x + PIN_INSET
    const py = sink.y + pin.y + PIN_DROP
    const calls = paintWith(scene, (renderer) => renderer.setRowMarks({ c2: { in: kind } }))
    const innerWidth = sink.layout.width - defaultTokens.padX * 2
    const chrome = widgetChromeRect(sink.x + defaultTokens.padX, sink.y + row.y,
      row.kind === 'ports' && row.output !== undefined ? innerWidth / 2 : innerWidth, row.height, defaultTokens.rowGeometry.fieldInsetY)
    const outline = calls.findIndex((call) =>
      call.method === 'roundRect' && call.args[0] === chrome.x && call.args[1] === chrome.y &&
      call.args[2] === chrome.width && call.args[3] === chrome.height)
    expect(outline).toBeGreaterThanOrEqual(0)
    expect(paintedAfter(calls, outline, 'stroke')?.strokeStyle).toBe(color)
    expect(calls.some((call) =>
      call.method === 'arc' && call.args[0] === px && call.args[1] === py &&
      call.args[2] === defaultTokens.pinRadius + 3.5)).toBe(false)
  })

  it('a problem on an output outlines the output row', () => {
    const scene = fixtureScene('clean')
    const source = scene.nodes.find((node) => node.layout.rows.some((candidate) => candidate.kind === 'ports' && candidate.output !== undefined))!
    const row = source.layout.rows.find((candidate) => candidate.kind === 'ports' && candidate.output !== undefined)
    if (row?.kind !== 'ports' || row.output === undefined) throw new Error('fixture has no output row')
    const calls = paintWith(scene, (renderer) => renderer.setRowMarks({ [source.id]: { [outputRowKey(row.output!.portId)]: 'warning' } }))
    const innerWidth = source.layout.width - defaultTokens.padX * 2
    const width = row.input === undefined ? innerWidth : innerWidth / 2
    const chrome = widgetChromeRect(source.x + defaultTokens.padX + (row.input === undefined ? 0 : width), source.y + row.y, width,
      row.height, defaultTokens.rowGeometry.fieldInsetY)
    const outline = calls.findIndex((call) =>
      call.method === 'roundRect' && call.args[0] === chrome.x && call.args[1] === chrome.y && call.args[2] === chrome.width)
    expect(outline).toBeGreaterThanOrEqual(0)
    expect(paintedAfter(calls, outline, 'stroke')?.strokeStyle).toBe(PROBLEM_WARNING_BADGE.color)
    for (const side of ['inputs', 'outputs'] as const) {
      const layout = layoutBoundaryNode(side, [{ id: 'value', label: 'Value', type: typed('FLOAT') }], defaultTokens, measure)
      const boundary = { side, x: 200, y: 100, layout }
      const rowKey = side === 'inputs' ? 'value' : outputRowKey('value')
      const marked = paintWith(emptyScene({ boundaryNodes: [boundary] }), (renderer) => {
        renderer.setRowMarks({ [`@boundary:${side}`]: { [rowKey]: 'error' } })
      })
      const chrome = widgetChromeRect(boundary.x + defaultTokens.padX, boundary.y + layout.rows[0]!.y,
        layout.width - defaultTokens.padX * 2, layout.rows[0]!.height, defaultTokens.rowGeometry.fieldInsetY)
      const outline = marked.findIndex((call) => call.method === 'roundRect' && call.args[0] === chrome.x &&
        call.args[1] === chrome.y && call.args[2] === chrome.width && call.args[3] === chrome.height)
      expect(outline).toBeGreaterThanOrEqual(0)
      expect(paintedAfter(marked, outline, 'stroke')?.strokeStyle).toBe(ERR)
    }
  })

  it.each([66, 300, 1200])('bounds panned drawing work for %i nodes without rebuilding link lookups', (count) => {
    const doc = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: `paint-${count}`, root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Paint', nextOrdinal: count, nets: {}, reroutes: {},
        nodes: Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, {
          id: `n${i}`, type: i % 2 === 0 ? 'PLAT' : 'SinkLatent', values: {},
        }])),
        links: Object.fromEntries(Array.from({ length: count / 2 }, (_, i) => [`l${i}`, {
          id: `l${i}`, from: { node: `n${i * 2}`, port: 'out' }, to: { node: `n${i * 2 + 1}`, port: 'in' },
        }])),
      } },
      view: { graphs: { g0: { nodes: Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, {
        position: { x: i % 20 * 320, y: Math.floor(i / 20) * 180 },
      }])) } } },
    }).document!
    const scene = buildScene({ document: doc, graphId: 'g0', resolve: (t) => synthetic.get(t), tokens: defaultTokens, measure, widgetMeasure })
    expect(scene.nodes).toHaveLength(count)
    expect(scene.links).toHaveLength(count / 2)
    let lookupPasses = 0
    const links = new Proxy(scene.links, { get(target, key, receiver) {
      if (key === 'filter') lookupPasses++
      return Reflect.get(target, key, receiver)
    } })
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setCanvasLayers([canvasGridLayer(defaultTokens)])
    renderer.setScene({ ...scene, links })
    expect(lookupPasses).toBe(4)
    renderer.fitToScene()
    renderer.renderNow()
    lookupPasses = 0
    calls.length = 0
    const viewport = renderer.getViewport()
    renderer.setViewport({ ...viewport, x: viewport.x + 11, y: viewport.y - 7 })
    renderer.renderNow()
    expect(lookupPasses).toBe(0)
    expect(calls.filter((c) => c.method === 'createPattern')).toHaveLength(0)
    // The fixed fixtures allow a small drawing margin, the title bar's rule
    // and the six path calls of its minimize arrow on each node, not another
    // per-dot grid path.
    const callLimit = (count === 66 ? 1250 : count === 300 ? 5600 : 21000) + count * 7
    expect(calls.length).toBeLessThanOrEqual(callLimit)
    renderer.dispose()
  })

  it('grid dots: world-anchored, geometric spacing growth, and toggleable', () => {
    // Empty scene: every painted arc is a grid dot, so geometry assertions
    // need no filtering.
    const empty: Scene = {
      graphId: 'g0', nodes: [], links: [], reroutes: [], netStubs: [], groups: [], boundaryNodes: [], diagnostics: [],
    }
    const gridDot = defaultTokens.colors.gridDot
    const frame = (setup?: (r: CanvasRenderer) => void) => {
      const { ctx, calls } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
      renderer.setCanvasLayers([canvasGridLayer(defaultTokens)])
      renderer.setScene(empty)
      setup?.(renderer)
      renderer.renderNow()
      renderer.dispose()
      const tileCalls = calls.filter((c) => c.method === 'createPattern').flatMap((c) =>
        (c.args[0] as { recording: { calls: PaintCall[] } }).recording.calls)
      return [...calls, ...tileCalls]
    }
    const dotXs = (calls: PaintCall[]) =>
      calls.filter((c) => c.method === 'arc').map((c) => c.args[0] as number)

    // Default viewport {x:40,y:40,scale:1}: base spacing 32, dots anchored
    // to WORLD multiples of 32 (panning must not slide the grid).
    const base = frame()
    expect(base.some((c) => c.method === 'fill' && c.fillStyle === gridDot)).toBe(true)
    const xs = dotXs(base)
    expect(xs).toHaveLength(4)
    expect(base.find((c) => c.method === 'patternTransform')?.args).toEqual([{ a: 1, d: 1 }])
    expect(xs.length).toBeGreaterThan(0)
    for (const x of xs) expect(Math.abs(x % 32)).toBe(0)

    // Zoomed out to 0.2: 32 world units shrink under the 12px screen floor,
    // so spacing doubles geometrically (32 -> 64) to bound dot density.
    const zoomed = frame((r) => r.setViewport({ x: 0, y: 0, scale: 0.2 }))
    const zoomedXs = dotXs(zoomed)
    expect(zoomedXs.length).toBeGreaterThan(0)
    for (const x of zoomedXs) expect(Math.abs(x % 64)).toBe(0)
    expect(zoomed.find((c) => c.method === 'patternTransform')?.args).toEqual([{ a: 64 / 13, d: 64 / 13 }])

    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setCanvasLayers([canvasGridLayer(defaultTokens)])
    renderer.setScene(empty)
    renderer.renderNow()
    calls.length = 0
    renderer.setViewport({ x: -57, y: 89, scale: 1 })
    renderer.renderNow()
    expect(calls.filter((c) => c.method === 'createPattern')).toHaveLength(0)
    expect(dotXs(calls)).toHaveLength(0)
    expect(calls.filter((c) => c.method === 'fillRect' && c.fillStyle === 'checkerboard')).toHaveLength(1)
    for (const color of ['#324144', '#324143']) {
      calls.length = 0
      renderer.setColors({ ...canvasColorsForTheme('dark'), gridDot: color })
      renderer.renderNow()
      const tileCalls = calls.filter((call) => call.method === 'createPattern').flatMap((call) =>
        (call.args[0] as { recording: { calls: PaintCall[] } }).recording.calls)
      expect(tileCalls.some((call) => call.method === 'fill' && call.fillStyle === color)).toBe(true)
    }
    renderer.dispose()

    // Preference off: no grid paint at all.
    const hidden = frame((r) => r.setGridVisible(false))
    expect(hidden.some((c) => c.method === 'fill' && c.fillStyle === gridDot)).toBe(false)
    expect(dotXs(hidden)).toHaveLength(0)
  })

  it('paints isolated background and foreground layers on opposite sides of the graph', () => {
    const scene = fixtureScene('clean')
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene(scene)
    renderer.setCanvasLayers([
      {
        id: 'test.background', position: 'background',
        draw: ({ context }) => {
          context.globalAlpha = 0.25
          context.fillStyle = '#010203'
          context.fillRect(-11, -12, 1, 1)
        },
      },
      {
        id: 'test.background-after', position: 'background',
        draw: ({ context }) => {
          context.fillStyle = '#040506'
          context.fillRect(-13, -14, 1, 1)
        },
      },
      {
        id: 'test.foreground', position: 'foreground',
        draw: ({ context }) => {
          context.fillStyle = '#070809'
          context.fillRect(-15, -16, 1, 1)
        },
      },
    ])
    renderer.renderNow()
    renderer.dispose()

    const background = calls.findIndex((call) => call.method === 'fillRect' && call.args[0] === -11)
    const isolatedBackground = calls.findIndex((call) => call.method === 'fillRect' && call.args[0] === -13)
    const graph = calls.findIndex((call) =>
      call.method === 'fillText' && call.args[0] === scene.nodes[0]!.layout.title)
    const foreground = calls.findIndex((call) => call.method === 'fillRect' && call.args[0] === -15)

    expect(background).toBeGreaterThanOrEqual(0)
    expect(graph).toBeGreaterThan(background)
    expect(foreground).toBeGreaterThan(graph)
    expect(calls[background]!.globalAlpha).toBe(0.25)
    expect(calls[isolatedBackground]!.globalAlpha).toBe(1)
  })

  it('freezes layer geometry and reports a failed layer once without stopping siblings', () => {
    const scene = fixtureScene('clean')
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const failures: string[] = []
    renderer.setScene(scene)
    renderer.setCanvasLayers([
      {
        id: 'test.failure', position: 'background',
        draw: () => { throw new Error('paint failed') },
      },
      {
        id: 'test.geometry', position: 'background',
        draw: ({ context, viewport, nodes }) => {
          expect(Object.isFrozen(viewport)).toBe(true)
          expect(Object.isFrozen(nodes)).toBe(true)
          expect(Object.isFrozen(nodes[0])).toBe(true)
          expect(nodes[0]).toEqual(expect.objectContaining({
            id: scene.nodes[0]!.id,
            x: scene.nodes[0]!.x,
            y: scene.nodes[0]!.y,
            width: scene.nodes[0]!.layout.width,
            height: scene.nodes[0]!.layout.height,
          }))
          context.fillRect(-17, -18, 1, 1)
        },
      },
    ], (id) => failures.push(id))

    renderer.renderNow()
    renderer.renderNow()
    renderer.dispose()

    expect(failures).toEqual(['test.failure'])
    expect(calls.filter((call) => call.method === 'fillRect' && call.args[0] === -17)).toHaveLength(2)
  })

})

// ---------------------------------------------------------------------------
// Construct fixture: one real document carrying every non-node construct
// (reroute chain, float source, collapsed net, view groups) so
// each paint contract is proven against buildScene output, not hand-cast
// scene objects. Variants clone-and-tweak.
// ---------------------------------------------------------------------------

const constructsJson = () => ({
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'paint-constructs',
  root: 'g0',
  graphs: {
    g0: {
      id: 'g0',
      name: 'g',
      nodes: {
        lat: { id: 'lat', type: 'PLAT', values: {} },
        lat2: { id: 'lat2', type: 'PLAT', values: {} },
        c1: { id: 'c1', type: 'SinkLatent', values: {} },
        c2: { id: 'c2', type: 'SinkLatent', values: {} },
        flt: { id: 'flt', type: 'PFLT', values: {} },
        fs: { id: 'fs', type: 'FSink', values: {} },
        fs2: { id: 'fs2', type: 'FSink', values: {} },
        opt: { id: 'opt', type: 'SinkOpt', values: {} },
        opt2: { id: 'opt2', type: 'SinkOpt', values: {} },
      },
      links: {
        lv: { id: 'lv', from: { node: 'flt', port: 'out' }, to: { node: 'fs', port: 'f' } },
        s3: { id: 's3', from: { node: 'lat', port: 'out' }, to: { node: 'c1', port: 'in' } },
        ra: { id: 'ra', from: { node: 'lat', port: 'out' }, to: { reroute: 'rr' } },
        rb: { id: 'rb', from: { reroute: 'rr' }, to: { node: 'c2', port: 'in' } },
      },
      nets: {
        n1: { id: 'n1', name: 'feed', source: { node: 'lat2', port: 'out' }, sinks: [{ node: 'opt', port: 'in' }] },
      },
      reroutes: { rr: { id: 'rr' } },
      nextOrdinal: 100,
    },
  },
  view: {
    graphs: {
      g0: {
        nodes: {
          lat: { position: { x: 60, y: 60 } },
          lat2: { position: { x: 60, y: 260 } },
          c1: { position: { x: 760, y: 60 } },
          c2: { position: { x: 760, y: 260 } },
          fs: { position: { x: 760, y: 460 } },
          fs2: { position: { x: 760, y: 640 } },
          opt: { position: { x: 460, y: 640 } },
          opt2: { position: { x: 60, y: 640 } },
          flt: { position: { x: 460, y: 470 } },
        },
        groups: {
          ga: { id: 'ga', title: 'Stage A', bounds: { x: 20, y: 20, width: 380, height: 320 }, color: '#3fa34d' },
          gb: { id: 'gb', title: 'Stage B', bounds: { x: 20, y: 380, width: 200, height: 150 } },
        },
        reroutes: { rr: { position: { x: 460, y: 300 } } },
        collapsedNets: ['n1'],
      },
    },
  },
})

function constructsScene(mutate?: (json: ReturnType<typeof constructsJson>) => void): Scene {
  const json = constructsJson()
  mutate?.(json)
  const loaded = loadDocument(json)
  expect(
    loaded.diagnostics.filter((d) => d.severity === 'error'),
    JSON.stringify(loaded.diagnostics),
  ).toEqual([])
  const doc = loaded.document as WorkflowDocument
  return buildScene({
    document: doc,
    graphId: 'g0',
    resolve: (t) => synthetic.get(t),
    tokens: defaultTokens,
    measure,
    widgetMeasure,
  })
}

const LATENT = typeColor(defaultTokens, 'LATENT')
const FLOATC = typeColor(defaultTokens, 'FLOAT')
const SEL = defaultTokens.colors.selection

describe('node chrome paint on the live renderer', () => {
  it('raises Add and declared buttons until pressed and keeps Remove distinct', () => {
    const schema: NodeSchema = { type: 'Members', displayName: 'Members', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'group', id: 'items', grows: 'button', minMembers: 0, maxMembers: 4, addLabel: 'Add item',
          keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, member: [
            { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: true },
          ] },
        { kind: 'button', id: 'reset', label: 'Reset', steps: [] },
      ] }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'member-action-colors', root: 'g',
      graphs: { g: { id: 'g', name: 'Graph', nextOrdinal: 100, links: {}, nets: {}, reroutes: {}, nodes: {
        n: { id: 'n', type: schema.type, values: {}, dynamic: { items: { members: ['item0', 'item1'] } } },
      } } }, view: { graphs: {} } }).document!
    for (const theme of ['dark', 'light'] as const) {
      const tokens = { ...defaultTokens, colors: canvasColorsForTheme(theme) }
      const roles = semanticTokensForTheme(theme)
      const scene = buildScene({ document, graphId: 'g', resolve: () => schema, tokens, measure, widgetMeasure })
      for (const state of ['idle', 'hover', 'pressed'] as const) {
        const calls = paintWithTokens(scene, tokens, (renderer) => renderer.setOverlay({
          hoveredMember: { nodeId: 'n', construct: 'items', member: 'item0' },
          ...(state === 'idle' ? {} : { hoveredButton: { nodeId: 'n', key: 'growth:items' } }),
          ...(state === 'pressed' ? { pressedButton: { nodeId: 'n', key: 'growth:items' } } : {}),
        }))
        const fill = state === 'pressed' ? roles.button.facePressed
          : state === 'hover' ? roles.button.faceHover : roles.button.face
        for (const label of ['+ Add item', 'Reset']) {
          const index = calls.findIndex((call) => call.method === 'fillText' && call.args[0] === label)
          expect(calls[index]?.fillStyle).toBe(roles.text.primary)
          const paint = calls.slice(0, index).reverse()
          const face = paint.find((call) => call.method === 'fill')
          expect(face?.fillStyle).toBe(label === 'Reset' ? roles.button.face : fill)
          const edge = paint.find((call) => call.method === 'stroke')
          expect(edge?.strokeStyle).toBe(label === 'Reset' || state !== 'pressed' ? roles.button.litEdge : roles.border.box)
        }
        expect(calls.some((call) => call.method === 'stroke' && call.strokeStyle === roles.meaning.danger.foreground)).toBe(true)
      }
    }
  })

  it('draws empty media in its displayed kind even without a declared preview output', () => {
    const source = { ...nodeOf(fixtureScene('clean'), 'img') }
    delete source.previewType
    for (const typeId of ['IMAGE', 'MASK', 'VIDEO', 'list<IMAGE>', 'comfy.IMAGE']) {
      const scene = emptyScene({ nodes: [{ ...source, previewCapable: true }] })
      const calls = paintWith(scene, (renderer) => renderer.setNodePreviews({
        [source.id]: { kind: 'value', typeId, value: { kind: 'message', message: 'Nothing to show.', empty: true } },
      }))
      expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Nothing to show.')?.fillStyle, typeId)
        .toBe(typeColor(defaultTokens, typeId === 'list<IMAGE>' || typeId === 'comfy.IMAGE' ? 'IMAGE' : typeId))
      expect(calls.some((call) => call.method === 'fillText' && call.args[0] === '='), typeId).toBe(false)
    }
  })

  it('keeps minimized preview rows and connected proxies stable while a picture loads', () => {
    const base = fixtureScene('clean')
    const source = nodeOf(base, 'img')
    const output = source.layout.pins.find((pin) => pin.direction === 'out')!
    const minimizedSource = {
      ...source,
      layout: {
        ...source.layout,
        width: 160,
        height: source.layout.headerHeight + defaultTokens.padBottom,
        minWidth: 80,
        minHeight: source.layout.headerHeight + defaultTokens.padBottom,
        rows: [],
        minimized: true as const,
        pins: [
          { ...output, y: source.layout.headerHeight / 2, minimized: true as const },
          {
            ...output,
            portId: 'out2',
            address: { port: 'out2' },
            y: source.layout.headerHeight / 2,
            minimized: true as const,
          },
        ],
      },
    }
    const sinks = [nodeOf(base, 'c1'), nodeOf(base, 'c2')]
    const scene = emptyScene({
      graphId: base.graphId,
      nodes: [minimizedSource, ...sinks],
      links: sinks.map((sink, index) => ({
        id: `link-${index}`,
        from: { kind: 'port' as const, node: minimizedSource.id, port: index === 0 ? 'out' : 'out2' },
        to: { kind: 'port' as const, node: sink.id, port: 'in' },
        x1: 0,
        y1: 0,
        x2: sink.x,
        y2: sink.y,
      })),
    })
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene({
      ...scene,
      nodes: scene.nodes.map((node) => node.id === minimizedSource.id ? { ...node, previewCapable: true as const } : node),
    })
    const minimizedHeight = source.layout.headerHeight + defaultTokens.padBottom + defaultTokens.previewGap + defaultTokens.previewCaptionHeight
    for (const update of [
      () => undefined,
      () => renderer.setNodePreviews({ [minimizedSource.id]: { status: 'loading' } }),
    ]) {
      update()
      const bare = nodeOf(renderer.getScene(), minimizedSource.id)
      expect(bare.layout).toMatchObject({ width: 160, height: minimizedHeight })
      expect(bare.layout.preview).toMatchObject({ compact: true })
      expect(bare.layout.textOutput).toBeUndefined()
    }
    calls.length = 0
    renderer.renderNow()
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'Preview')).toBe(true)
    // A recorded text result is content: its folded caption row shows the
    // start of its first line, upright and in the caption's quieter color.
    renderer.setNodeOutputTexts({ [minimizedSource.id]: { text: 'first line\nsecond line' } })
    const withText = nodeOf(renderer.getScene(), minimizedSource.id)
    expect(withText.layout.width).toBe(160)
    expect(withText.layout.textOutput).toMatchObject({ height: defaultTokens.previewCaptionHeight })
    calls.length = 0
    renderer.renderNow()
    expect(calls.some((call) => call.method === 'fillText' && fitted(call.args[0], 'Preview'))).toBe(true)
    expect(calls.some((call) => call.method === 'fillText' && fitted(call.args[0], 'first line') &&
      call.font === `${defaultTokens.fontSize}px ${defaultTokens.fontFamily}` && call.fillStyle === defaultTokens.colors.valueMark)).toBe(true)
    expect(calls.some((call) => call.method === 'fillText' && fitted(call.args[0], 'second line'))).toBe(false)
    // The same preview entry turning into a decoded picture shows the folded caption.
    const image = { width: 1920, height: 480 } as CanvasImageSource
    renderer.setNodePreviews({ [minimizedSource.id]: { image, width: 1920, height: 480, count: 120, state: 'cached' } })
    const projected = nodeOf(renderer.getScene(), minimizedSource.id)
    expect(projected.layout.width).toBe(160)
    expect(projected.layout.height).toBe(minimizedHeight)
    expect(projected.layout.preview).toMatchObject({ compact: true, folded: true, height: defaultTokens.previewCaptionHeight })
    expect(projected.layout.textOutput).toBeUndefined()
    expect(renderer.getScene().links.every((link) =>
      link.x1 === projected.x + projected.layout.width &&
      link.y1 === projected.y + projected.layout.headerHeight / 2)).toBe(true)
    calls.length = 0
    renderer.renderNow()
    expect(calls.some((call) => call.method === 'drawImage' && call.args[0] === image)).toBe(true)
    const proxyArcs = calls.filter((call) =>
      call.method === 'arc' &&
      call.args[0] === projected.x + projected.layout.width - PIN_INSET &&
      call.args[1] === projected.y + projected.layout.headerHeight / 2 + PIN_DROP &&
      call.args[2] === defaultTokens.pinRadius)
    // One circular proxy contributes one fill path and one outline path.
    expect(proxyArcs).toHaveLength(2)
    // A compatible drag reveals the input without changing its requiredness.
    for (const annotations of [{}, { optional: true as const }, { widgetBacked: true as const }]) {
      renderer.setScene(emptyScene({ nodes: [{
        ...minimizedSource,
        layout: { ...minimizedSource.layout, pins: [
          ...minimizedSource.layout.pins,
          { ...output, ...annotations, portId: 'required', direction: 'in', address: { port: 'required' }, y: source.layout.headerHeight / 2 },
        ] },
      }] }))
      const inputRadii = () => {
        calls.length = 0
        renderer.renderNow()
        return calls.filter((call) => call.method === 'arc' &&
          call.args[0] === source.x + PIN_INSET &&
          call.args[1] === source.y + source.layout.headerHeight / 2 + PIN_DROP).map((call) => call.args[2])
      }
      expect(inputRadii()).toEqual([])
      renderer.setOverlay({ dropTargets: new Set([dropTargetKey(source.id, 'required', 'in')]) })
      const optionalRadius = Math.max(canvasPaintTokens.pin.optionalMinRadius, defaultTokens.pinRadius * canvasPaintTokens.pin.optionalRadiusRatio)
      expect(inputRadii()).toEqual([defaultTokens.pinRadius, defaultTokens.pinRadius, ...('optional' in annotations ? [optionalRadius] : [])])
      renderer.setOverlay({})
      expect(inputRadii()).toEqual([])
      expect(calls.some((call) => call.method === 'arc' &&
        call.args[0] === source.x + minimizedSource.layout.width - PIN_INSET &&
        call.args[1] === source.y + source.layout.headerHeight / 2 + PIN_DROP)).toBe(false)
    }
    renderer.dispose()
  })

  it('paints mounted type pins and links while color-only updates preserve their palette', () => {
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene(fixtureScene('image'))
    for (const [theme, imageColor, latentColor] of [
      ['dark', '#64B5F6', '#FF9CF9'],
    ] as const) {
      renderer.setColors(canvasColorsForTheme(theme), canvasTypePaintForTheme(theme))
      expect(renderer.getTokens().stateColors.pending).toBe('#4F6265')
      expect(renderer.getTokens().stateColors.skipped).toBe('#74888B')
      calls.length = 0
      renderer.renderNow()
      expect(calls.some((call) => call.method === 'fill' && call.fillStyle === imageColor)).toBe(true)
      expect(calls.some((call) => call.method === 'stroke' && call.strokeStyle === latentColor)).toBe(true)
      renderer.setColors({ ...canvasColorsForTheme(theme), gridDot: '#324144' })
      calls.length = 0
      renderer.renderNow()
      expect(calls.some((call) => call.method === 'fill' && call.fillStyle === imageColor)).toBe(true)
      expect(calls.some((call) => call.method === 'stroke' && call.strokeStyle === latentColor)).toBe(true)
    }
    renderer.dispose()
  })

  it('keeps minimized previews compact', () => {
    const base = fixtureScene('clean')
    const source = nodeOf(base, 'img')
    const minimized = {
      ...source,
      layout: {
        ...source.layout,
        width: 200,
        height: source.layout.headerHeight + defaultTokens.padBottom,
        minWidth: 200,
        minHeight: source.layout.headerHeight + defaultTokens.padBottom,
        rows: [],
        minimized: true as const,
        pins: source.layout.pins.map((pin) => ({
          ...pin,
          y: source.layout.headerHeight / 2,
          minimized: true as const,
        })),
      },
    }
    const image = { width: 320, height: 240 } as CanvasImageSource
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene(emptyScene({ nodes: [minimized] }))
    renderer.setBadges({ [minimized.id]: [MUTED_BADGE] })
    renderer.setNodeOutputTexts({ [minimized.id]: { text: 'fps: 24' } })
    renderer.setNodePreviews({ [minimized.id]: { kind: 'video', src: 'clip.mp4', image, width: 320, height: 240 } })
    const projected = nodeOf(renderer.getScene(), minimized.id)
    // Header badges sit in the title bar as on the open node; they do not widen it.
    expect(projected.layout.width).toBe(200)
    expect(projected.layout.preview).toMatchObject({ compact: true, folded: true, height: defaultTokens.previewCaptionHeight })
    renderer.renderNow()
    // Folded, the picture is the caption row's small picture.
    expect(calls.some((call) => call.method === 'drawImage' && call.args[0] === image &&
      Number(call.args[4]) <= canvasPaintTokens.preview.caption.thumbHeight)).toBe(true)
    renderer.dispose()
  })

  it('starts unknown results at caption height unless the user opened them', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const unknown = { [node.id]: { text: '', unknown: true as const } }
    const initial = CanvasRenderer.sceneWithBodyRegions(scene, undefined, defaultTokens, {}, unknown)
    expect(nodeOf(initial, node.id)).toMatchObject({ previewFolded: true,
      layout: { textOutput: { folded: true, height: defaultTokens.previewCaptionHeight } } })
    const opened = CanvasRenderer.sceneWithBodyRegions({ ...scene, nodes: [{ ...node, previewFolded: false }] },
      undefined, defaultTokens, {}, unknown, initial)
    expect(nodeOf(opened, node.id).layout.textOutput!.height).toBeGreaterThan(defaultTokens.previewCaptionHeight)
    const result = CanvasRenderer.sceneWithBodyRegions(scene, undefined, defaultTokens, {},
      { [node.id]: { text: 'one\ntwo' } }, initial)
    expect(nodeOf(result, node.id).layout.textOutput!.height).toBeGreaterThan(defaultTokens.previewCaptionHeight)
  })

  it("counts a text result's own lines in its caption, not the rows it wraps to", () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const long = 'a long first line that wraps over several rows in this node'
    const caption = (text: string) => paintWith(scene, (renderer) => renderer.setNodeOutputTexts({ [node.id]: { text } }))
      .filter((call) => call.method === 'fillText' && /^(\d+ lines?|empty)$/.test(String(call.args[0])))
      .map((call) => call.args[0])
    expect(caption(`${long}\n${long}\nend`)).toEqual(['3 lines'])
    expect(caption('one\r\ntwo\n')).toEqual(['2 lines'])
    expect(caption(long)).toEqual(['1 line'])
    expect(caption('')).toEqual([])
    const empty = paintWith(scene, (renderer) => renderer.setNodeOutputTexts({ [node.id]: { text: '' } }))
      .filter((call) => call.method === 'fillText').map((call) => call.args[0])
    expect(empty).toContain('Preview')
    expect(empty.some((text) => fitted(text, 'nothing yet'))).toBe(true)
    const summary = paintWith(scene, (renderer) => renderer.setNodeOutputTexts({
      [node.id]: { text: '1 latent', summary: true },
    })).filter((call) => call.method === 'fillText').map((call) => call.args[0])
    expect(summary).toContain('1 latent')
    expect(summary).not.toContain('1 line')
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene({ ...scene, nodes: scene.nodes.map((item) => item.id === node.id
      ? { ...item, layout: { ...item.layout, width: 300 } } : item) })
    renderer.setNodeOutputTexts({ [node.id]: { text: '4\n19\n8' } })
    const height = nodeOf(renderer.getScene(), node.id).layout.height
    renderer.setNodeOutputTexts({ [node.id]: { text: '', unknown: true } })
    expect(nodeOf(renderer.getScene(), node.id).layout.height).toBe(height)
    renderer.renderNow()
    const labels = calls.filter((call) => call.method === 'fillText').map((call) => call.args[0])
    expect(labels).toContain('no value yet')
    expect(labels).not.toContain('empty')
    renderer.dispose()
  })

  it('shows a text result when its pending preview is cleared', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene({ ...scene, nodes: scene.nodes.map((item) => item.id === node.id
      ? { ...item, previewCapable: true, textPreview: true } : item) })
    renderer.setNodePreviews({ [node.id]: { statusMessage: 'nothing yet' } })
    renderer.setNodeOutputTexts({ [node.id]: { text: 'first line\nsecond line' } })
    expect(nodeOf(renderer.getScene(), node.id).layout.textOutput).toBeUndefined()
    renderer.setNodePreviews({})
    expect(nodeOf(renderer.getScene(), node.id).layout.textOutput).toBeDefined()
    renderer.renderNow()
    const labels = calls.filter((call) => call.method === 'fillText').map((call) => call.args[0])
    expect(labels).toContain('first line')
    expect(labels).toContain('second line')
    renderer.dispose()
  })

  it('paints capped wrapped output text and a token-driven stale mark', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const calls = paintWith(scene, (renderer) => renderer.setNodeOutputTexts({
      [node.id]: { text: 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight', stale: true },
    }))
    expect(calls.filter((call) => call.method === 'fillText' && ['one', 'two', 'three', 'four', 'five'].includes(String(call.args[0])))).toHaveLength(5)
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === '+3 more lines')).toBe(true)
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'one' && call.fillStyle === defaultTokens.colors.companionUnproven)).toBe(true)
    expect(calls.some((call) => call.method === 'setLineDash' && JSON.stringify(call.args[0]) === '[1,2]')).toBe(true)
    const wrapped = paintWith(scene, (renderer) => renderer.setNodeOutputTexts({
      [node.id]: { text: 'A single unbroken logical line that wraps many times. '.repeat(12) },
    })).filter((call) => call.method === 'fillText').map((call) => call.args[0])
    expect(wrapped).toContain('1 line')
    expect(wrapped).toContain('Text continues')
    const mixed = paintWith(scene, (renderer) => renderer.setNodeOutputTexts({
      [node.id]: { text: `${'A long line that wraps many times. '.repeat(12)}\nlast\n` },
    })).filter((call) => call.method === 'fillText').map((call) => call.args[0])
    expect(mixed).toContain('2 lines')
    expect(mixed).toContain('Text continues')
    const trailingBreak = paintWith(scene, (renderer) => renderer.setNodeOutputTexts({
      [node.id]: { text: 'one\ntwo\nthree\nfour\nfive\nsix\n' },
    })).filter((call) => call.method === 'fillText').map((call) => call.args[0])
    expect(trailingBreak).toContain('6 lines')
    expect(trailingBreak).toContain('+1 more line')
  })

  it('honors a schema without a Preview section while keeping ordinary previews and output data', () => {
    const wire = { emitsPreviews: true, body: [
      { kind: 'note', id: 'summary', text: 'Own result' },
      { kind: 'output', id: 'result', type: { kind: 'concrete', types: ['STRING'] } },
    ] }
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'preview-section', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: 1,
        nodes: { n: { id: 'n', type: 'arbitrary', values: {} } }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: {} },
    }).document!
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    for (const previewSection of [undefined, false, true]) {
      const parsed = parseDinksterSchema('arbitrary', { ...wire, ...(previewSection === undefined ? {} : { previewSection }) })
      expect(parsed.diagnostics).toEqual([])
      for (const minimized of [false, true]) {
        for (const folded of [false, true]) {
          const scene = buildScene({
            document: { ...document, view: { graphs: { g0: { nodes: { n: { collapsed: minimized, previewFolded: folded } } } } } },
            graphId: 'g0', resolve: () => parsed.schema, tokens: defaultTokens, measure, widgetMeasure,
          })
          const baseHeight = nodeOf(scene, 'n').layout.height
          for (const content of ['empty', 'text', 'image'] as const) {
            renderer.setNodePreviews({})
            renderer.setNodeOutputTexts({})
            renderer.setScene(scene)
            if (content === 'text') renderer.setNodeOutputTexts({ n: { text: 'Recorded result' } })
            if (content === 'image') renderer.setNodePreviews({ n: { image: {} as CanvasImageSource, width: 320, height: 180 } })
            calls.length = 0
            renderer.renderNow()
            const layout = nodeOf(renderer.getScene(), 'n').layout
            if (previewSection === false) {
              expect(layout.preview).toBeUndefined()
              expect(layout.textOutput).toBeUndefined()
              expect(layout.height).toBe(baseHeight)
              expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'Preview')).toBe(false)
              if (!minimized) expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'Own result')).toBe(true)
            } else if (content !== 'empty' || !minimized) {
              expect(layout.preview !== undefined || layout.textOutput !== undefined).toBe(true)
              expect(layout.height).toBeGreaterThan(baseHeight)
            }
            if (content === 'text') expect(renderer.getNodeOutputTexts().n?.text).toBe('Recorded result')
            if (content === 'image') expect(renderer.getNodePreviews().n?.width).toBe(320)
          }
        }
      }
    }
    for (const previewSection of [null, 'false', 0, 1]) {
      const parsed = parseDinksterSchema('arbitrary', { ...wire, previewSection })
      expect(parsed.schema).toBeUndefined()
      expect(parsed.diagnostics.some((diagnostic) => diagnostic.message.includes('previewSection must be a boolean'))).toBe(true)
    }
    renderer.dispose()
  })

  it('gives a node that can show a preview its caption row before, with and folded over a picture', () => {
    const scene = fixtureScene('withMismatch')
    const source = { ...nodeOf(scene, 'img'), layout: { ...nodeOf(scene, 'img').layout, width: 260 }, previewCapable: true as const }
    const image = {} as CanvasImageSource
    const regionOf = (node: SceneNode, preview?: NodePreview) => {
      const { ctx, calls } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
      renderer.setScene({ ...scene, nodes: scene.nodes.map((candidate) => candidate.id === node.id ? node : candidate) })
      if (preview !== undefined) renderer.setNodePreviews({ [node.id]: preview })
      renderer.renderNow()
      const layout = nodeOf(renderer.getScene(), node.id).layout
      renderer.dispose()
      return { layout, calls, texts: calls.filter((call) => call.method === 'fillText').map((call) => String(call.args[0])) }
    }
    const before = regionOf(source)
    expect(before.layout.preview).toMatchObject({ compact: true, height: defaultTokens.previewCaptionHeight })
    expect(before.texts).toEqual(expect.arrayContaining(['Preview', 'no picture yet']))
    expect(before.calls.find((call) => call.method === 'fillText' && call.args[0] === 'no picture yet')?.fillStyle).toBe(defaultTokens.colors.label)
    const emptyVideo = regionOf({ ...source, videoPreview: true }, { kind: 'video', state: 'estimate' })
    expect(emptyVideo.layout.preview).toMatchObject({ compact: true })
    expect(emptyVideo.texts).toEqual(expect.arrayContaining(['Preview', 'no picture yet']))
    expect(emptyVideo.calls.find((call) => call.method === 'fillText' && call.args[0] === 'no picture yet')?.fillStyle).toBe(defaultTokens.colors.label)
    const emptyAudio = regionOf({ ...source, audioPreview: true }, { kind: 'audio' })
    expect(emptyAudio.texts).toEqual(expect.arrayContaining(['Preview', 'no sound yet']))
    const open = regionOf(source, { image, width: 320, height: 240 })
    expect(open.layout.preview?.compact).toBeUndefined()
    expect(open.texts).toEqual(expect.arrayContaining(['Preview', '320 x 240']))
    expect(open.calls.find((call) => call.method === 'fillText' && call.args[0] === '320 x 240')?.fillStyle).not.toBe(defaultTokens.colors.label)
    const folded = regionOf({ ...source, previewFolded: true }, { image, width: 320, height: 240 })
    expect(folded.layout.preview).toMatchObject({ compact: true, folded: true, height: defaultTokens.previewCaptionHeight })
    expect(folded.layout.height).toBe(before.layout.height)
    expect(folded.texts).toEqual(expect.arrayContaining(['Preview', '320 x 240']))
  })

  it('loads empty media captions while the scene is pending without changing geometry or known results', () => {
    const scene = fixtureScene('withMismatch')
    const source = { ...nodeOf(scene, 'img'), previewCapable: true as const }
    const { ctx, calls } = recordingCtx()
    const offscreen = globalThis.OffscreenCanvas
    vi.stubGlobal('OffscreenCanvas', class {
      width = 0
      height = 0
      private readonly context = recordingCtx(calls).ctx
      constructor(width = 0, height = 0) { this.width = width; this.height = height }
      getContext() { Reflect.set(this.context, 'canvas', this); return this.context }
      transferToImageBitmap() { return { close() {} } }
    })
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      renderer.setScene({ ...scene, nodes: [source], links: [] })
      const layout = renderer.getScene().nodes[0]!.layout
      const words = () => {
        calls.length = 0
        renderer.renderNow()
        return calls.filter((call) => call.method === 'fillText').map((call) => String(call.args[0]))
      }
      expect(words()).toContain('no picture yet')
      const replaced: Scene[] = []
      renderer.onSceneReplaced((scene) => replaced.push(scene))
      renderer.setNodePreviews({ [source.id]: { status: 'loading' } })
      expect(words()).toContain('loading...')
      renderer.setNodePreviews({})
      expect(words()).toContain('no picture yet')
      expect(replaced).toEqual([])
      renderer.setScenePending(true)
      expect(words()).toContain('loading...')
      expect(renderer.getScene().nodes[0]!.layout).toEqual(layout)
      renderer.setScenePending(false)
      expect(words()).toContain('no picture yet')
      renderer.setNodePreviews({ [source.id]: { kind: 'image', state: 'estimate' } })
      expect(words()).toContain('no picture yet')
      renderer.setScenePending(true)
      expect(words()).toContain('loading...')
      renderer.setNodePreviews({ [source.id]: { statusMessage: 'nothing yet' } })
      renderer.setScenePending(true)
      expect(words()).toContain('loading...')
      renderer.setNodePreviews({ [source.id]: { image: {} as CanvasImageSource, width: 320, height: 192 } })
      expect(words()).toContain('320 x 192')
      expect(replaced.at(-1)).toBe(renderer.getScene())
      renderer.setNodePreviews({ [source.id]: { status: 'unavailable', statusMessage: 'Not kept' } })
      expect(words()).toContain('Not kept')
    } finally {
      renderer.dispose()
      vi.stubGlobal('OffscreenCanvas', offscreen)
    }
  })

  it('keeps the Preview heading at the top while its bottom folds and unfolds', () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      for (const width of [180, 400]) for (const scale of [0.8, 1]) {
        const { ctx, calls } = recordingCtx()
        const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
        try {
          const base = fixtureScene('clean')
          const source = nodeOf(base, 'img')
          const scene = (folded: boolean): Scene => ({ ...base, nodes: [{ ...source,
            previewCapable: true, ...(folded ? { previewFolded: true as const } : {}),
            layout: { ...source.layout, width },
          }] })
          renderer.setViewport({ x: 0, y: 0, scale })
          renderer.setScene(scene(false))
          renderer.setNodePreviews({ img: { image: {} as CanvasImageSource, width: 320, height: 240 } })
          const headingY = () => {
            calls.length = 0
            renderer.renderNow()
            return calls.find((call) => call.method === 'fillText' && call.args[0] === 'Preview')!.args[2]
          }
          const openY = headingY()
          const openHeight = renderer.getScene().nodes[0]!.layout.height
          for (const folded of [true, false]) {
            renderer.setScene(scene(folded), true)
            const started = now
            for (const elapsed of [0, 30, 75, 150, 300]) {
              now = started + elapsed
              expect(headingY()).toBe(openY)
              if (folded && elapsed === 75) {
                const target = renderer.getScene().nodes[0]!
                const height = renderer.nodeForPaint(target).layout.height
                expect(height).toBeGreaterThan(target.layout.height)
                expect(height).toBeLessThan(openHeight)
              }
            }
          }
        } finally {
          renderer.dispose()
        }
      }
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps node widths when paged picture captions arrive, change or clear', () => {
    const scene = fixtureScene('withMismatch')
    const image = {} as CanvasImageSource
    const layoutOf = (width: number, preview: NodePreview, next?: NodePreview) => {
      const { ctx } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
      const node = nodeOf(scene, 'img')
      renderer.setScene({ ...scene, nodes: scene.nodes.map((candidate) => candidate.id === node.id
        ? { ...node, previewCapable: true as const, layout: { ...node.layout, width, minWidth: Math.min(width, node.layout.minWidth) } }
        : candidate) })
      const initialWidth = nodeOf(renderer.getScene(), node.id).layout.width
      renderer.setNodePreviews({ [node.id]: preview })
      if (next !== undefined) renderer.setNodePreviews({ [node.id]: next })
      const layout = nodeOf(renderer.getScene(), node.id).layout
      renderer.setNodePreviews({})
      expect(nodeOf(renderer.getScene(), node.id).layout.width).toBe(initialWidth)
      renderer.dispose()
      return layout
    }
    const picture = { image, width: 480, height: 240, captionControls: true as const, download: { src: 'blob:x', name: 'x.png' } }
    const single = layoutOf(100, { ...picture, count: 1, index: 0 })
    const several = layoutOf(100, { ...picture, count: 12, index: 0 })
    expect(several.minWidth).toBe(single.minWidth)
    expect(several.width).toBe(single.width)
    expect(single.width).toBeGreaterThan(100)
    expect(several.preview!.width).toBe(single.preview!.width)
    expect(layoutOf(600, { ...picture, count: 12, index: 0 }).width).toBe(600)
    const cached = { ...picture, count: 12, index: 0, state: 'cached' as const }
    const retained = layoutOf(200, cached)
    expect(retained.width).toBe(200)
    expect(layoutOf(200, { ...picture, count: 12 }, cached).width).toBe(retained.width)
    expect(layoutOf(200, cached, { ...cached, width: 12345, height: 6789 }).width).toBe(retained.width)
    expect(layoutOf(600, cached).width).toBe(600)
    // Counts and dimensions never set the minimum, with or without host controls.
    expect(layoutOf(100, { image, width: 480, height: 240, count: 12, index: 0 }).minWidth).toBe(single.minWidth)
  })

  it('keeps the earlier state whole at the minimum and drops only whole run facts', () => {
    const source = nodeOf(fixtureScene('clean'), 'img')
    const image = {} as CanvasImageSource
    const paint = (width: number, folded: boolean) => {
      const { ctx, calls } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
      renderer.setScene(emptyScene({ nodes: [{ ...source, previewCapable: true, ...(folded ? { previewFolded: true as const } : {}),
        layout: { ...source.layout, width, minWidth: 0 } }] }))
      renderer.setNodePreviews({ [source.id]: { image, state: 'cached', width: 720, height: 1800 } })
      renderer.renderNow()
      const layout = nodeOf(renderer.getScene(), source.id).layout
      const texts = calls.filter((call) => call.method === 'fillText').map((call) => call.args[0])
      renderer.dispose()
      return { layout, texts }
    }
    for (const folded of [false, true]) {
      const narrow = paint(100, folded)
      expect(narrow.texts).toContain('from earlier')
      expect(narrow.texts).not.toContain('from earlier 720 x 1800')
      const wide = paint(400, folded)
      expect(wide.texts).toContain('from earlier 720 x 1800')
      expect(wide.layout.minWidth).toBe(narrow.layout.minWidth)
    }
  })

  it('gives an audio player the full row when its controls widen the node', () => {
    const source = nodeOf(fixtureScene('clean'), 'img')
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene(emptyScene({ nodes: [{ ...source, previewCapable: true, audioPreview: true,
      layout: { ...source.layout, width: 142, minWidth: 0 } }] }))
    const layout = nodeOf(renderer.getScene(), source.id).layout
    expect(layout.width).toBeGreaterThan(142)
    expect(layout.preview!.width).toBe(layout.width - defaultTokens.padX * 2)
    renderer.dispose()
  })

  it('suppresses the text region when an image preview is active', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const calls = paintWith(scene, (renderer) => {
      renderer.setNodeOutputTexts({ [node.id]: { text: 'hidden by image' } })
      renderer.setNodePreviews({ [node.id]: { status: 'loading' } })
    })
    expect(calls.some((call) => call.method === 'fillText' && fitted(call.args[0], 'loading...'))).toBe(true)
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'hidden by image')).toBe(false)
    const projectedLayout = nodeOf((() => {
      const { ctx } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
      renderer.setScene(scene)
      renderer.setNodeOutputTexts({ [node.id]: { text: 'hidden by image' } })
      renderer.setNodePreviews({ [node.id]: { status: 'loading' } })
      const projected = renderer.getScene()
      renderer.dispose()
      return projected
    })(), node.id).layout
    expect(projectedLayout.preview).toEqual(expect.any(Object))
    expect(projectedLayout).not.toHaveProperty('textOutput')
  })

  it('keeps the checker under a preview picture one device pixel inside the picture', () => {
    // At 1.5 device pixels per screen pixel and zoom 2, a device pixel is a third of a world unit.
    // A checker reaching the picture's edges shows through their partly covered pixels as dashes.
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const image = { width: 320, height: 240 } as CanvasImageSource
    Object.assign(globalThis, { devicePixelRatio: 1.5 })
    try {
      const calls = paintWith(scene, (renderer) => {
        renderer.setViewport({ x: 0, y: 0, scale: 2 })
        renderer.setNodePreviews({ [node.id]: { image, width: 320, height: 240 } })
      })
      const at = calls.findIndex((call) => call.method === 'drawImage' && call.args[0] === image)
      const [x, y, width, height] = calls[at]!.args.slice(1).map(Number) as [number, number, number, number]
      const checker = calls[at - 1]!
      expect(checker).toMatchObject({ method: 'fillRect', fillStyle: 'checkerboard' })
      const [cx, cy, cw, ch] = checker.args.map(Number) as [number, number, number, number]
      expect(cx).toBeCloseTo(x + 1 / 3)
      expect(cy).toBeCloseTo(y + 1 / 3)
      expect(cx + cw).toBeCloseTo(x + width - 1 / 3)
      expect(cy + ch).toBeCloseTo(y + height - 1 / 3)
    } finally {
      delete (globalThis as { devicePixelRatio?: number }).devicePixelRatio
    }
  })

  it('says loading, failed or unavailable in the caption row and keeps a list page\'s panel', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    for (const [status, word] of [['loading', 'loading...'], ['failed', 'failed'], ['unavailable', 'unavailable']] as const) {
      const calls = paintWith(scene, (renderer) => renderer.setNodePreviews({ [node.id]: { status } }))
      expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'Preview')).toBe(true)
      expect(calls.some((call) => call.method === 'fillText' && fitted(call.args[0], word))).toBe(true)
      // A page of a list output keeps its panel, so its paging controls stay.
      const page = paintWith(scene, (renderer) => renderer.setNodePreviews({ [node.id]: { status, count: 3, index: 1 } }))
      expect(page.some((call) => call.method === 'fillText' && fitted(call.args[0], '2/3'))).toBe(true)
      expect(page.some((call) => call.method === 'fillText' && fitted(call.args[0], word))).toBe(status !== 'loading')
    }
    const refusal = 'The preview cannot play this video.'
    const refused = paintWith(scene, (renderer) => renderer.setNodePreviews({
      [node.id]: { kind: 'video', typeId: 'VIDEO', status: 'unavailable', statusMessage: refusal },
    }))
    expect(refused.find((call) => call.method === 'fillText' && fitted(call.args[0], refusal))?.fillStyle)
      .toBe(defaultTokens.colors.label)
    const refusedPage = paintWith(scene, (renderer) => renderer.setNodePreviews({
      [node.id]: { kind: 'video', typeId: 'VIDEO', status: 'unavailable', statusMessage: refusal, count: 3, index: 1 },
    }))
    expect(refusedPage.find((call) => call.method === 'fillText' && call.args[0] === '2/3')?.fillStyle)
      .toBe(typeColor(defaultTokens, 'VIDEO'))
    const picture = paintWith({ ...scene, nodes: scene.nodes.map((item) => item.id === node.id
      ? { ...item, layout: { ...item.layout, width: 400 } } : item) }, (renderer) => renderer.setNodePreviews({
      [node.id]: { kind: 'video', typeId: 'VIDEO', image: {} as CanvasImageSource, width: 320, height: 240 },
    }))
    expect(picture.find((call) => call.method === 'fillText' && String(call.args[0]).includes('320'))?.fillStyle)
      .toBe(typeColor(defaultTokens, 'VIDEO'))
    // A single executed output loading its picture keeps its panel too, so
    // its pager and an open output viewer stay; a bare loading preview folds.
    const projected = (preview: NodePreview) => {
      const { ctx } = recordingCtx()
      const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
      renderer.setScene(scene)
      renderer.setNodePreviews({ [node.id]: preview })
      const layout = nodeOf(renderer.getScene(), node.id).layout
      renderer.dispose()
      return layout
    }
    expect(projected({ status: 'loading', count: 1, index: 0 }).preview?.compact).not.toBe(true)
    expect(projected({ status: 'loading' }).preview?.compact).toBe(true)
    const page = paintWith(scene, (renderer) => renderer.setNodePreviews({
      [node.id]: { image: {} as CanvasImageSource, width: 320, height: 240, count: 3, index: 1 },
    }))
    expect(page.some((call) => call.method === 'fillText' && call.args[0] === '2/3')).toBe(true)
  })

  it('projects preview geometry into scene hit testing', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene(scene)
    renderer.setNodePreviews({ [node.id]: { status: 'loading' } })
    const projected = renderer.getScene()
    const projectedNode = nodeOf(projected, node.id)
    const region = projectedNode.layout.preview!
    expect(hitTest(projected, projectedNode.x + region.x + 2, projectedNode.y + region.y + 2)).toMatchObject({
      kind: 'body', node: { id: node.id },
    })
    renderer.dispose()
  })

  it('projects live resize width into the text result region and rewraps against it', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const resizedWidth = 90
    const calls = paintWith(scene, (renderer) => {
      renderer.setNodeOutputTexts({ [node.id]: { text: 'abcdefghijklmnopqrstuv' } })
      renderer.setOverlay({
        resizePreview: {
          nodeId: node.id,
          x: node.x,
          y: node.y,
          width: resizedWidth,
          height: node.layout.height + defaultTokens.previewGap + defaultTokens.rowHeight * 6,
        },
      })
    })
    expect(calls.some((call) =>
      call.method === 'roundRect' && call.args[2] === resizedWidth - defaultTokens.padX * 2,
    )).toBe(true)
    expect(calls.some((call) =>
      call.method === 'fillText' && String(call.args[0]).startsWith('abc') &&
      call.args[0] !== 'abcdefghijklmnopqrstuv',
    )).toBe(true)
  })

  it('paints a resizing node only at live geometry with live chrome and selection', () => {
    const scene = fixtureScene('withMismatch')
    const node = nodeOf(scene, 'img')
    const image = {} as CanvasImageSource
    const nodePreview = { image, width: 320, height: 180 }
    const preview = {
      nodeId: node.id,
      x: node.x - 35,
      y: node.y - 20,
      width: node.layout.width + 90,
      height: node.layout.height + defaultTokens.previewGap + defaultTokens.previewMinHeight + 70,
    }
    const calls = paintWith(scene, (renderer) => {
      renderer.setNodePreviews({ [node.id]: nodePreview })
      renderer.setOverlay({
        selection: new Set([node.id]),
        resizePreview: preview,
      })
    })

    expect(calls.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === preview.x && call.args[1] === preview.y &&
      call.args[2] === preview.width && call.args[3] === preview.height,
    )).toBe(true)
    expect(calls.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === node.x && call.args[1] === node.y &&
      call.args[2] === node.layout.width && call.args[3] === node.layout.height,
    )).toBe(false)
    expect(calls.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === preview.x + 0.5 && call.args[1] === preview.y + 0.5 &&
      call.args[2] === preview.width - 1 && call.args[3] === preview.height - 1,
    )).toBe(true)
    const outputPin = node.layout.pins.find((pin) => pin.direction === 'out')!
    expect(calls.some((call) =>
      call.method === 'arc' &&
      call.args[0] === preview.x + preview.width - PIN_INSET && call.args[1] === preview.y + outputPin.y + PIN_DROP,
    )).toBe(true)
    const link = scene.links.find((candidate) => candidate.from.kind === 'port' && candidate.from.node === node.id)!
    const linkCurveIndex = calls.findIndex((call) =>
      call.method === 'bezierCurveTo' && call.args[4] === link.x2 && call.args[5] === link.y2,
    )
    expect(linkCurveIndex).toBeGreaterThan(0)
    expect(calls[linkCurveIndex - 1]).toMatchObject({
      method: 'moveTo',
      args: [preview.x + preview.width, preview.y + outputPin.y],
    })
    expect(calls.some((call) =>
      call.method === 'moveTo' && call.args[0] === link.x1 && call.args[1] === link.y1,
    )).toBe(false)
    const projectedLayout = projectNodeLayoutHeight(withPreviewRegion(node.layout, defaultTokens), preview.height, defaultTokens)
    const panel = { ...projectedLayout.preview!, width: preview.width - defaultTokens.padX * 2 }
    // The picture's box sits under the caption row.
    const caption = defaultTokens.previewCaptionHeight
    expect(calls.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === preview.x + panel.x && call.args[1] === preview.y + panel.y + caption &&
      call.args[2] === panel.width && call.args[3] === panel.height - caption,
    )).toBe(true)
    expect(calls.some((call) =>
      call.method === 'setLineDash' && JSON.stringify(call.args[0]) === '[6,4]',
    )).toBe(false)
  })

  it('draws one padded dashed union outline only for multiple selected items', () => {
    const scene = constructsScene()
    const node = nodeOf(scene, 'c1')
    const reroute = scene.reroutes.find((r) => r.id === 'rr')!
    const multi = paintWith(scene, (r) => r.setOverlay({
      selection: new Set(['c1']),
      rerouteSelection: new Set(['rr']),
    }))
    const x1 = Math.min(node.x, reroute.x - REROUTE_RADIUS) - 8
    const y1 = Math.min(node.y, reroute.y - REROUTE_RADIUS) - 8
    const x2 = Math.max(node.x + node.layout.width, reroute.x + REROUTE_RADIUS) + 8
    const y2 = Math.max(node.y + node.layout.height, reroute.y + REROUTE_RADIUS) + 8
    const outline = multi.find((c) =>
      c.method === 'strokeRect' && c.args[0] === x1 && c.args[1] === y1 &&
      c.args[2] === x2 - x1 && c.args[3] === y2 - y1)
    expect(outline).toMatchObject({ strokeStyle: defaultTokens.colors.nodeSelectedBorder, lineWidth: 1 })
    const outlineIndex = multi.indexOf(outline!)
    expect(multi.slice(0, outlineIndex).filter((c) => c.method === 'setLineDash').at(-1)?.args).toEqual([[5, 4]])

    const single = paintWith(scene, (r) => r.setOverlay({ selection: new Set(['c1']) }))
    expect(single.some((c) => c.method === 'setLineDash' && JSON.stringify(c.args[0]) === '[5,4]')).toBe(false)
    expect(single.some((c) => c.method === 'stroke' && c.strokeStyle === defaultTokens.colors.nodeSelectedEdge && c.lineWidth === 1)).toBe(true)
    expect(single.some((c) => c.method === 'fill' && c.fillStyle === defaultTokens.colors.nodeSelectedHeader)).toBe(true)
    expect(single.some((c) => c.method === 'roundRect' && c.args[0] === node.x - 3 && c.args[1] === node.y - 3)).toBe(false)
  })

  it('draws the dashed union outline around the selected nodes\' tabs, not through them', () => {
    const scene = fixtureScene('clean')
    let tabs: BadgePlacement[] = []
    const calls = paintWith(scene, (r) => {
      r.setBadges({ c1: [MUTED_BADGE], c2: [PROBLEM_WARNING_BADGE] })
      r.setOverlay({ selection: new Set(['c1', 'c2']) })
      tabs = ['c1', 'c2'].flatMap((id) => [...r.getNodeBadgeLayout(nodeOf(scene, id))])
    })
    expect(tabs.map((tab) => tab.badge.placement ?? 'above')).toEqual(['above', 'below'])
    const dash = calls.findIndex((c) => c.method === 'setLineDash' && JSON.stringify(c.args[0]) === '[5,4]')
    const outline = calls.slice(dash).find((c) => c.method === 'strokeRect')!
    const [x, y, width, height] = outline.args as number[]
    for (const tab of tabs) {
      expect(tab.x).toBeGreaterThan(x!)
      expect(tab.y).toBeGreaterThan(y!)
      expect(tab.x + tab.width).toBeLessThan(x! + width!)
      expect(tab.y + tab.height).toBeLessThan(y! + height!)
    }
  })

  it('keeps separate outputs and dims a wired alternative-list field without hiding its stored text', () => {
    const integer = { kind: 'concrete', types: ['INT'] }
    const list = { kind: 'list', element: integer }
    for (const sourceType of [list, { kind: 'concrete', types: ['STRING'] }])
    for (const ownRow of [true, false]) for (const schemaSource of ['v3', 'subgraph'] as const) {
      const source = parseDinksterSchema('Source', { body: [{ kind: 'output', id: 'out', type: sourceType }] }).schema!
      const parsed = parseDinksterSchema('Edit', { body: [
        { kind: 'input', id: 'mask', label: 'Mask', type: { kind: 'concrete', types: ['MASK'] } },
        { kind: 'output', id: 'dropped', label: 'Dropped', type: { kind: 'concrete', types: ['IMAGE'] }, ownRow },
        { kind: 'output', id: 'offsets', label: 'Offsets', type: list, ownRow },
        { kind: 'input', id: 'indexes', label: 'Indexes', type: { kind: 'concrete', types: ['STRING'] },
          acceptsList: 'INT', widget: { type: 'STRING', multiline: false }, default: '1,3' },
      ] })
      expect(parsed.diagnostics).toEqual([])
      for (const wired of [false, true]) {
        const document = loadDocument({
          format: 'dinkster-workflow', formatVersion: 1, lineage: 'wired-indexes', root: 'g0',
          graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: 2,
            nodes: { source: { id: 'source', type: 'Source', values: {} },
              edit: { id: 'edit', type: 'Edit', values: { indexes: '1,3' } } },
            links: wired ? { indexes: { id: 'indexes', from: { node: 'source', port: 'out' }, to: { node: 'edit', port: 'indexes' } } } : {},
            nets: {}, reroutes: {} } },
          view: { graphs: { g0: { nodes: { edit: { position: { x: 400, y: 100 } } } } } },
        }).document!
        const scene = buildScene({ document, graphId: 'g0', resolve: (type) => type === 'Edit' ? { ...parsed.schema!, source: schemaSource } : source,
          tokens: defaultTokens, measure, widgetMeasure })
        const calls = paintWith(scene, (renderer) => renderer.setOverlay({ hoveredNode: 'edit' }))
        const text = calls.filter((call) => call.method === 'fillText')
        const mask = text.find((call) => call.args[0] === 'Mask')!
        const dropped = text.find((call) => call.args[0] === 'Dropped')!
        const offsets = text.find((call) => call.args[0] === 'Offsets')!
        if (ownRow && schemaSource !== 'subgraph') expect(dropped.args[2]).toBeGreaterThan(mask.args[2] as number)
        else expect(dropped.args[2]).toBe(mask.args[2])
        expect(offsets.args[2]).toBeGreaterThan(dropped.args[2] as number)
        expect(text.some((call) => call.args[0] === 'Indexes')).toBe(true)
        const literal = text.find((call) => call.args[0] === '1,3')!
        expect(literal).toBeDefined()
        expect(literal.globalAlpha).toBe(wired ? canvasPaintTokens.widget.connectedOpacity : 1)
        expect(document.graphs['g0']!.nodes['edit']!.values['indexes']).toBe('1,3')
        const node = nodeOf(scene, 'edit')
        const pin = node.layout.pins.find((pin) => pin.portId === 'indexes' && pin.direction === 'in')!
        if (wired) {
          const diamond = calls.findIndex((call) => call.method === 'moveTo' &&
            call.args[0] === node.x + PIN_INSET &&
            call.args[1] === node.y + pin.y + PIN_DROP - defaultTokens.pinRadius * canvasPaintTokens.pin.eitherDiamond)
          expect(diamond).toBeGreaterThanOrEqual(0)
          expect(paintedAfter(calls, diamond, 'fill')!.fillStyle).toBe(typeColor(defaultTokens, sourceType === list ? 'INT' : 'STRING'))
        }
        if (!wired) {
          const wedges = calls.flatMap((call, index) => call.method === 'arc' &&
            call.args[0] === node.x + PIN_INSET && call.args[1] === node.y + pin.y + PIN_DROP &&
            call.args[2] === defaultTokens.pinRadius * canvasPaintTokens.pin.eitherDiamond * 2
            ? [paintedAfter(calls, index, 'fill')!.fillStyle] : [])
          expect(wedges).toEqual([typeColor(defaultTokens, 'STRING'), typeColor(defaultTokens, 'INT')])
        }
      }
    }
  })

  it('keeps a file field and its saved choice painted with or without a wire', () => {
    const schema = parseDinksterSchema('LoadVideo', { body: [
      { kind: 'input', id: 'file', label: 'File', type: { kind: 'union', types: ['ASSET', 'VIDEO'] },
        widget: { type: 'ASSET', kind: 'media/video', accept: ['video/*'], allowUpload: true },
        sourceFilename: { kind: 'media/video', category: 'input' },
        fileReader: { nodeType: 'LoadVideo', input: 'file', output: 'video' } },
      { kind: 'output', id: 'video', type: { kind: 'concrete', types: ['VIDEO'] } },
    ] }).schema!
    const file = { digest: 'a'.repeat(64), name: 'clip.mp4', size: 123, mediaType: 'video/mp4' }
    for (const wired of [true, false]) {
      const document = loadDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'wired-file', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: 2,
          nodes: { source: { id: 'source', type: 'LoadVideo', values: { file } },
            target: { id: 'target', type: 'LoadVideo', values: { file } } },
          links: wired ? { file: { id: 'file', from: { node: 'source', port: 'video' }, to: { node: 'target', port: 'file' } } } : {},
          nets: {}, reroutes: {} } },
        view: { graphs: { g0: { nodes: { target: { position: { x: 400, y: 100 } } } } } },
      }).document!
      const scene = buildScene({ document, graphId: 'g0', resolve: () => schema, tokens: defaultTokens, measure, widgetMeasure })
      const target = nodeOf(scene, 'target')
      const row = target.layout.rows.find((candidate) => candidate.kind === 'widget')!
      const calls = paint(scene)
      const label = calls.find((call) => call.method === 'fillText' && call.args[0] === 'File' &&
        (call.args[1] as number) > target.x && (call.args[2] as number) > target.y + row.y)
      expect(label?.globalAlpha).toBeCloseTo(wired ? 0.45 : 1)
      expect(calls.some((call) => call.method === 'roundRect' && call.fillStyle === defaultTokens.colors.widgetBackground &&
        call.args[0] === target.x + row.inset && call.args[1] === target.y + row.y + defaultTokens.rowGeometry.fieldInsetY)).toBe(true)
      expect(target.layout.pins.some((pin) => pin.direction === 'out' && pin.portId === 'video')).toBe(true)
      expect(document.graphs['g0']!.nodes['target']!.values['file']).toEqual(file)
    }
  })

  it('keeps an unknown wired value in its own widget look with the stored value struck through', () => {
    const scene = constructsScene((json) => {
      json.graphs.g0.nodes.fs.values = { f: 3.5 }
    })
    const fs = nodeOf(scene, 'fs')
    const row = fs.layout.rows.find((candidate) => candidate.kind === 'widget')!
    const calls = paint(scene)
    const connectedText = calls.find((c) => c.method === 'fillText' && c.args[0] === row.label &&
      (c.args[2] as number) >= fs.y + row.y && (c.args[2] as number) <= fs.y + row.y + row.height)
    expect(connectedText?.globalAlpha).toBeCloseTo(0.45)
    const valueText = calls.find((c) => c.method === 'fillText' && c.args[0] === '3.5')!
    const strike = calls.slice(calls.indexOf(valueText) + 1).find((c) => c.method === 'stroke')!
    const strikeIndex = calls.indexOf(strike)
    expect(strike).toMatchObject({
      strokeStyle: defaultTokens.colors.value,
      lineWidth: 1.5,
      globalAlpha: 0.45,
    })
    expect(calls[strikeIndex - 2]).toMatchObject({
      method: 'moveTo',
      args: [(valueText.args[1] as number) - 18, fs.y + row.y + defaultTokens.rowHeight / 2],
    })
    expect(calls[strikeIndex - 1]).toMatchObject({
      method: 'lineTo',
      args: [valueText.args[1], fs.y + row.y + defaultTokens.rowHeight / 2],
    })

    const companionCalls = paintWith(scene, (renderer) => {
      renderer.setCompanions({ fs: { f: { value: 2.5 } } })
    })
    expect(companionCalls.some((c) => c.method === 'fillText' && c.args[0] === '3.5')).toBe(false)
    const companionText = companionCalls.find((c) => c.method === 'fillText' && c.args[0] === '2.5')!
    expect(companionText).toMatchObject({
      fillStyle: defaultTokens.colors.companionValue,
      globalAlpha: 1,
    })
    expect(companionCalls.some((c) =>
      c.method === 'stroke' && c.strokeStyle === defaultTokens.colors.value && c.lineWidth === 1.5,
    )).toBe(false)

    const localCalls = paintWith(scene, (renderer) => {
      renderer.setCompanions({ fs: { f: { value: 2.5, state: 'estimate' } } })
    })
    const localText = localCalls.find((c) => c.method === 'fillText' && c.args[0] === '2.5')
    expect(localText).toMatchObject({
      fillStyle: companionText.fillStyle,
      font: companionText.font,
      globalAlpha: companionText.globalAlpha,
    })
    expect(localCalls.some((c) => c.method === 'fillText' && String(c.args[0]).includes('\u2248'))).toBe(false)

    const unprovenCalls = paintWith(scene, (renderer) => {
      renderer.setCompanions({ fs: { f: { value: 2.5, state: 'stale' } } })
    })
    expect(unprovenCalls.find((c) => c.method === 'fillText' && c.args[0] === '2.5')).toMatchObject({
      fillStyle: defaultTokens.colors.companionUnproven,
      globalAlpha: 1,
    })
    expect(unprovenCalls.find((c) =>
      c.method === 'stroke' && c.strokeStyle === defaultTokens.colors.companionUnproven,
    )).toMatchObject({ lineWidth: 1, globalAlpha: 1 })

    const boundaryOnly: Scene = {
      ...scene,
      links: scene.links.map((link) => link.id === 'lv' ? { ...link, boundary: true } : link),
      nodes: scene.nodes.map((node) => node.id === 'fs' ? {
        ...node,
        layout: {
          ...node.layout,
          rows: node.layout.rows.map((candidate) => candidate === row ? {
            ...candidate,
            selector: { construct: 'occurrence-selector' },
          } : candidate),
        },
      } : node),
    }
    const bright = paint(boundaryOnly)
    const brightText = bright.find((c) => c.method === 'fillText' && c.args[1] === fs.x + row.inset + 6)
    expect(brightText?.globalAlpha).toBe(1)
  })

  it('keeps state outline precedence on a colored node', () => {
    const base = fixtureScene('clean')
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((node) => node.id === 'c1' ? { ...node, color: '#355c7d' } : node),
    }
    const node = nodeOf(scene, 'c1')
    const calls = paintWith(scene, (renderer) => {
      renderer.setNodeStates({ c1: { state: 'running', value: 0.5 } })
      renderer.setBadges({ c1: [PROBLEM_ERROR_BADGE] })
    })
    expect(nodeBorder(calls, node)?.strokeStyle).toBe(defaultTokens.colors.error)
    expect(nodeBorder(calls, node)?.lineWidth).toBe(2.5)
  })

  it('outlines a node with an Error in solid red', () => {
    const scene = fixtureScene('clean')
    const node = nodeOf(scene, 'c1')
    const border = nodeBorder(paintWithTokens(scene, defaultTokens,
      (renderer) => renderer.setBadges({ c1: [PROBLEM_ERROR_BADGE] })), node)
    expect(border?.strokeStyle).toBe(ERR)
    expect(border?.lineDash).toEqual([])
  })

  it('muted and bypassed dim the whole node; bypassed also gets the purple wash', () => {
    // Mode->paint is the renderer's contract; mode storage is document
    // state proven elsewhere, so inject the mode on the scene node.
    const base = fixtureScene('clean')
    const withMode = (id: string, mode: 'muted' | 'bypassed'): Scene => ({
      ...base,
      nodes: base.nodes.map((n) => (n.id === id ? { ...n, node: { ...n.node, mode } } : n)),
    })

    const muted = withMode('c1', 'muted')
    const mNode = nodeOf(muted, 'c1')
    const mCalls = paint(muted)
    const mBodyIdx = mCalls.findIndex(
      (c) => c.method === 'roundRect' && c.args[0] === mNode.x && c.args[1] === mNode.y && c.args[3] === mNode.layout.height,
    )
    expect(mBodyIdx).toBeGreaterThanOrEqual(0)
    const mFill = paintedAfter(mCalls, mBodyIdx, 'fill')
    expect(mFill?.fillStyle).toBe(defaultTokens.colors.nodeBody)
    expect(mFill?.globalAlpha).toBeCloseTo(0.45)

    const byp = withMode('c1', 'bypassed')
    const bNode = nodeOf(byp, 'c1')
    const bCalls = paint(byp)
    const bBodyIdx = bCalls.findIndex(
      (c) => c.method === 'roundRect' && c.args[0] === bNode.x && c.args[1] === bNode.y && c.args[3] === bNode.layout.height,
    )
    expect(bBodyIdx).toBeGreaterThanOrEqual(0)
    const bFill = paintedAfter(bCalls, bBodyIdx, 'fill')
    expect(bFill?.fillStyle).toBe(defaultTokens.colors.nodeBody)
    expect(bFill?.globalAlpha).toBeCloseTo(0.45)
    const wash = bCalls.find((c) => c.method === 'fill' && c.fillStyle === defaultTokens.colors.bypassWash)
    expect(wash).toBeDefined()
    expect(wash?.globalAlpha).toBeCloseTo(0.45)
  })

  it('an unrecognized node paints red-hued fills and a triple-width error border', () => {
    const base = fixtureScene('clean')
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((n) => (n.id === 'c1' ? { ...n, unrecognized: true, missingSchema: true } : n)),
    }
    const n = nodeOf(scene, 'c1')
    const calls = paint(scene)
    const bodyIdx = calls.findIndex(
      (c) => c.method === 'roundRect' && c.args[0] === n.x && c.args[1] === n.y && c.args[3] === n.layout.height,
    )
    expect(paintedAfter(calls, bodyIdx, 'fill')?.fillStyle).toBe('#432e2c')
    expect(calls.some((call) => call.method === 'fill' && call.fillStyle === '#663b37')).toBe(true)
    expect(nodeBorder(calls, n)).toMatchObject({
      strokeStyle: defaultTokens.colors.error,
      lineWidth: 3.75,
    })
  })

  it.each([
    ['dark', '#324143'],
  ] as const)('a recognized idle node uses the quiet %s outline without error paint', (theme, outline) => {
    const scene = fixtureScene('clean')
    const node = nodeOf(scene, 'c1')
    const calls = paintWithTokens(scene, { ...defaultTokens, colors: canvasColorsForTheme(theme) })
    expect(calls.some((call) => call.method === 'fill' && (call.fillStyle === '#493031' || call.fillStyle === '#6b3d3b'))).toBe(false)
    expect(nodeBorder(calls, node)?.strokeStyle).toBe(outline)
  })

  it('a document-error tab wins over running with an emphasized red node outline', () => {
    const scene = fixtureScene('clean')
    const node = nodeOf(scene, 'c1')
    const calls = paintWith(scene, (renderer) => {
      renderer.setNodeStates({ c1: { state: 'running', value: 0.5 } })
      renderer.setBadges({ c1: [problemBadge(PROBLEM_ERROR_BADGE, 2)] })
    })
    expect(nodeBorder(calls, node)?.strokeStyle).toBe(defaultTokens.colors.error)
    expect(nodeBorder(calls, node)?.lineWidth).toBe(2.5)
  })

  it('a warning tab leaves the node outline as its run state draws it', () => {
    const scene = fixtureScene('clean')
    const node = nodeOf(scene, 'c1')
    const idle = paintWith(scene, (renderer) => renderer.setBadges({ c1: [PROBLEM_WARNING_BADGE] }))
    expect(nodeBorder(idle, node)?.strokeStyle).toBe(defaultTokens.colors.nodeIdleOutline)
    const running = paintWith(scene, (renderer) => {
      renderer.setNodeStates({ c1: { state: 'running', value: 0.5 } })
      renderer.setBadges({ c1: [PROBLEM_WARNING_BADGE] })
    })
    expect(nodeBorder(running, node)?.strokeStyle).toBe(defaultTokens.stateColors.running)
  })

  it('paints a kept wired value once beside its socket, dimmed, crossed out and not editable', () => {
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'kept-values', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: 3, nodes: {
        source: { id: 'source', type: 'UnavailableSource', values: {} },
        kept: { id: 'kept', type: 'UnavailableTarget', values: { loop_count: 0, unwired: 17 } },
        sink: { id: 'sink', type: 'UnavailableSink', values: {} },
      }, links: {
        value: { id: 'value', from: { node: 'source', port: 'out' }, to: { node: 'kept', port: 'loop_count' } },
        bare: { id: 'bare', from: { node: 'source', port: 'out' }, to: { node: 'kept', port: 'without_value' } },
        output: { id: 'output', from: { node: 'kept', port: 'result' }, to: { node: 'sink', port: 'in' } },
      }, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 40, y: 40 } }, kept: { position: { x: 400, y: 40 } }, sink: { position: { x: 800, y: 40 } },
      } } } },
    }).document!
    const scene = buildScene({ document, graphId: 'g0', resolve: () => undefined, tokens: defaultTokens, measure, widgetMeasure })
    const kept = nodeOf(scene, 'kept')
    const calls = paint(scene)
    const text = calls.filter((call) => call.method === 'fillText')
    expect(text.filter((call) => call.args[0] === 'loop_count')).toHaveLength(1)
    const value = text.find((call) => call.args[0] === '0')!
    expect(value).toMatchObject({ globalAlpha: 0.45 })
    const pin = kept.layout.pins.filter((candidate) => candidate.direction === 'in' && candidate.portId === 'loop_count')
    expect(pin).toHaveLength(1)
    expect(value.args[2]).toBe(kept.y + pin[0]!.y)
    const strikeIndex = calls.findIndex((call, index) => index > calls.indexOf(value) && call.method === 'stroke')
    expect(calls[strikeIndex]).toMatchObject({ strokeStyle: defaultTokens.colors.value, globalAlpha: 0.45 })
    expect(calls[strikeIndex - 2]).toMatchObject({ method: 'moveTo', args: [Number(value.args[1]) - 6, value.args[2]] })
    expect(calls[strikeIndex - 1]).toMatchObject({ method: 'lineTo', args: [value.args[1], value.args[2]] })
    expect(hitTest(scene, Number(value.args[1]) - 3, Number(value.args[2]))).toMatchObject({ kind: 'body', node: { id: 'kept' } })
    expect(text.find((call) => call.args[0] === '17')).toMatchObject({ globalAlpha: 0.75 })
    expect(kept.layout.pins).toEqual(expect.arrayContaining([
      expect.objectContaining({ direction: 'in', portId: 'without_value' }),
      expect.objectContaining({ direction: 'out', portId: 'result' }),
    ]))
    expect(scene.links).toHaveLength(3)
    expect(document.graphs.g0!.nodes.kept!.values).toEqual({ loop_count: 0, unwired: 17 })
  })

  it('fits missing-type row text without squeezing it at natural and manual widths', () => {
    const label = 'previously_saved_sample_count'
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'missing-text', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Missing', nextOrdinal: 1, nodes: {
        missing: { id: 'missing', type: 'Unavailable', values: { [label]: 73 } },
      }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { missing: { position: { x: 40, y: 40 } } } } } },
    }).document!
    const scene = buildScene({ document, graphId: 'g0', resolve: () => undefined,
      tokens: defaultTokens, measure, widgetMeasure })
    const node = scene.nodes[0]!
    for (const width of [node.layout.width, 140]) {
      const calls = paint({ ...scene, nodes: [{ ...node, layout: { ...node.layout, width } }] })
      const texts = calls.filter((call) => call.method === 'fillText')
      const key = texts.find((call) => fitted(call.args[0], label))!
      const value = texts.find((call) => call.args[0] === '73')!
      expect(key).toBeDefined()
      expect(value).toBeDefined()
      expect(key.args).toHaveLength(3)
      expect(value.args).toHaveLength(3)
      expect(Number(key.args[1]) + String(key.args[0]).length * 6)
        .toBeLessThan(Number(value.args[1]) - 2 * 6)
      if (width === node.layout.width) expect(key.args[0]).toBe(label)
      else expect(String(key.args[0])).toMatch(/\.\.\.$/)
    }
  })

  it('a field with an error paints a red outline; undiagnosed rows never do', () => {
    const scene = constructsScene()
    const free = nodeOf(scene, 'fs2')
    const row = free.layout.rows.find((candidate) => candidate.kind === 'widget')!
    const marked = paintWith(scene, (r) => r.setRowMarks({ fs2: { [row.valueKey]: 'error' } }))
    const chrome = widgetChromeRect(
      free.x + row.inset,
      free.y + row.y,
      free.layout.width - row.inset * 2,
      row.height,
      defaultTokens.rowGeometry.fieldInsetY,
    )
    const outline = marked.find(
      (c) =>
        c.method === 'roundRect' &&
        c.strokeStyle === defaultTokens.colors.error &&
        c.args[0] === chrome.x &&
        c.args[1] === chrome.y &&
        c.args[2] === chrome.width &&
        c.args[3] === chrome.height &&
        c.args[4] === chrome.radius,
    )
    expect(outline).toBeDefined()
    expect(outline?.lineWidth).toBe(canvasPaintTokens.widget.diagnosticStroke)
    // No marks installed: no widget row paints the red outline.
    const unmarked = paint(scene)
    expect(
      unmarked.some((c) => c.method === 'roundRect' && c.strokeStyle === defaultTokens.colors.error),
    ).toBe(false)
  })

  it('run states drive the border: running draws a steady 2 px outline at 90% with a breathing glow, and the progress bar', () => {
    const scene = fixtureScene('clean')
    const n = nodeOf(scene, 'c1')
    const running = defaultTokens.stateColors.running
    // Frames at the sine's low point (a quarter period before the next start)
    // and its high point (a quarter period in), 1400 ms per breath.
    const frames: Record<number, PaintCall[]> = {}
    let pending: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { pending = callback; return 1 })
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      renderer.setScene(scene)
      renderer.setNodeStates({ c1: { state: 'running', value: 0.5, max: 20 }, c2: { state: 'error' } })
      for (const at of [1050, 1750]) {
        const frame = pending
        pending = undefined
        if (frame === undefined) throw new Error('the running node scheduled no frame')
        calls.length = 0
        frame(at)
        frames[at] = [...calls]
      }
    } finally {
      renderer.dispose()
      vi.stubGlobal('requestAnimationFrame', () => 0)
    }
    const glowOf = (frame: PaintCall[]) => {
      const at = frame.findIndex((c) => c.method === 'fill' && c.fillStyle === running && c.shadowColor === running)
      const before = frame.slice(0, at).reverse()
      return { glow: frame[at]!, box: before.find((c) => c.method === 'roundRect')!, clip: before.find((c) => c.method === 'clip')! }
    }
    const low = glowOf(frames[1050]!)
    const high = glowOf(frames[1750]!)
    expect(low.glow.shadowBlur).toBeCloseTo(12)
    expect(low.glow.globalAlpha).toBeCloseTo(0.32)
    expect(high.glow.shadowBlur).toBeCloseTo(17)
    expect(high.glow.globalAlpha).toBeCloseTo(0.47)
    // The glow is the node's box grown by 1 px, painted only outside the node.
    expect(low.box.args).toEqual([n.x - 1, n.y - 1, n.layout.width + 2, n.layout.height + 2, defaultTokens.cornerRadius + 1])
    expect(low.clip.args).toEqual(['evenodd'])
    // The outline does not breathe.
    for (const frame of [frames[1050]!, frames[1750]!]) {
      const border = nodeBorder(frame, n)
      expect(border).toMatchObject({ strokeStyle: running, lineWidth: 2, shadowBlur: 0 })
      expect(border!.globalAlpha).toBeCloseTo(0.9)
    }
    const painted = paintWith(scene, (r) =>
      r.setNodeStates({ c1: { state: 'running', value: 0.5, max: 20 }, c2: { state: 'error' } }),
    )
    expect(painted.some((c) =>
      c.method === 'stroke' && c.strokeStyle === defaultTokens.progressBar && c.lineDash.length > 0,
    )).toBe(true)
    expect(
      painted.some((c) => c.method === 'stroke' && c.strokeStyle === defaultTokens.stateColors.error && c.lineWidth === 2.5),
    ).toBe(true)
    // Determinate progress: a bar under the header at exactly value * width.
    const bar = painted.find(
      (c) =>
        c.method === 'fillRect' &&
        c.fillStyle === defaultTokens.progressBar &&
        c.args[0] === n.x &&
        c.args[1] === n.y + n.layout.headerHeight - 3,
    )
    expect(bar).toBeDefined()
    expect(bar!.args[2]).toBeCloseTo(n.layout.width * 0.5)
    expect(bar!.args[3]).toBe(3)
  })

  it('eases only toward reported progress and drops the old fill on reset, reduced motion or finish', () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const scene = fixtureScene('clean')
    const n = nodeOf(scene, 'c1')
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    const report = (value: number) => renderer.setNodeStates({ c1: { state: 'running', value } })
    const fill = () => {
      calls.length = 0
      renderer.renderNow()
      const bar = calls.find((c) => c.method === 'fillRect' && c.fillStyle === defaultTokens.progressBar &&
        c.args[0] === n.x && c.args[1] === n.y + n.layout.headerHeight - 3)
      return bar && Number(bar.args[2]) / n.layout.width
    }
    try {
      renderer.setScene(scene)
      renderer.setNodeStates({ c1: { state: 'running' } })
      report(0.5)
      now = 30
      const partial = fill()
      expect(partial).toBeGreaterThan(0)
      expect(partial).toBeLessThan(0.5)
      report(0.75)
      expect(fill()).toBe(partial)
      now = 150
      expect(fill()).toBeCloseTo(0.75)
      report(1)
      report(0)
      expect(fill()).toBe(0)
      report(0.25)
      renderer.setReducedMotion(true)
      expect(fill()).toBeCloseTo(0.25)
      renderer.setReducedMotion(false)
      report(1)
      renderer.setNodeStates({ c1: { state: 'done' } })
      expect(fill()).toBeUndefined()
      report(0.125)
      expect(fill()).toBeCloseTo(0.125)
    } finally {
      renderer.dispose()
      clock.mockRestore()
    }
  })

  it('nodes that ran draw 2 px: done in its colour at half strength, cached dashed in the neutral outline', () => {
    const scene = fixtureScene('clean')
    const calls = paintWith(scene, (r) => r.setNodeStates({ c1: { state: 'done' }, c2: { state: 'cached' } }))
    const done = nodeBorder(calls, nodeOf(scene, 'c1'))
    expect(done).toMatchObject({ strokeStyle: defaultTokens.stateColors.done, lineWidth: 2, lineDash: [] })
    expect(done!.globalAlpha).toBeCloseTo(0.5)
    const cached = nodeBorder(calls, nodeOf(scene, 'c2'))
    expect(cached).toMatchObject({ strokeStyle: defaultTokens.colors.nodeOutline, lineWidth: 2, globalAlpha: 1 })
    expect(cached!.lineDash.length).toBeGreaterThan(0)
  })

  it('uses a static glow without scheduling animation under reduced motion', () => {
    let pending: FrameRequestCallback | undefined
    let requests = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pending = callback
      requests += 1
      return requests
    })
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      renderer.setScene(fixtureScene('clean'))
      renderer.setReducedMotion(true)
      renderer.setNodeStates({ c1: { state: 'running', value: 0.5 } })
      const callback = pending
      pending = undefined
      if (callback === undefined) throw new Error('initial frame was not scheduled')
      callback(200)

      const running = defaultTokens.stateColors.running
      // Reduced motion holds the breath's midpoint.
      const glow = calls.find((call) => call.method === 'fill' && call.fillStyle === running && call.shadowColor === running)
      expect(glow?.shadowBlur).toBeCloseTo(14.5)
      expect(glow?.globalAlpha).toBeCloseTo(0.395)
      expect(calls.some((call) =>
        call.method === 'stroke' && call.strokeStyle === defaultTokens.progressBar && call.lineDash.length > 0,
      )).toBe(false)
      expect(requests).toBe(1)
      expect(pending).toBeUndefined()
    } finally {
      renderer.dispose()
      vi.stubGlobal('requestAnimationFrame', () => 0)
    }
  })

  it('FR6 a non-finite or negative progress value never paints a NaN or reverse bar', () => {
    const scene = fixtureScene('clean')
    const n = nodeOf(scene, 'c1')
    const bars = (value: number) => paintWith(scene, (renderer) =>
      renderer.setNodeStates({ c1: { state: 'running', value } }),
    ).filter((call) =>
      call.method === 'fillRect' && call.fillStyle === defaultTokens.progressBar &&
      call.args[0] === n.x && call.args[1] === n.y + n.layout.headerHeight - 3,
    )
    expect(bars(Number.NaN)).toEqual([])
    expect(bars(Number.POSITIVE_INFINITY)).toEqual([])
    expect(bars(Number.NEGATIVE_INFINITY)).toEqual([])
    const negative = bars(-0.5)
    expect(negative.length === 0 || negative[0]!.args[2] === 0).toBe(true)
    expect(bars(2)[0]!.args[2]).toBe(n.layout.width)
  })

  it('an unconnected optional input paints the donut: filled type-color disc with a hollow center', () => {
    const scene = constructsScene()
    const n = nodeOf(scene, 'opt2')
    const pin = n.layout.pins.find((p) => p.direction === 'in')!
    const px = n.x + PIN_INSET
    const py = n.y + pin.y + PIN_DROP
    const calls = paint(scene)
    // Outer disc: FILLED with the type color (not a stroked ring).
    const discIdx = calls.findIndex(
      (c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius,
    )
    expect(discIdx).toBeGreaterThanOrEqual(0)
    const disc = paintedAfter(calls, discIdx, 'fill')
    expect(disc?.fillStyle).toBe(LATENT)
    // Center hole: punched in the canvas background, so the donut reads as
    // a colored body with a hollow middle - never a ring around a color dot.
    const dotR = Math.max(1.5, defaultTokens.pinRadius * 0.32)
    const holeIdx = calls.findIndex((c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === dotR)
    expect(holeIdx).toBeGreaterThan(discIdx)
    expect(paintedAfter(calls, holeIdx, 'fill')?.fillStyle).toBe(defaultTokens.colors.canvasBackground)
  })

  it('a required single-type pin remains a solid type-colored circle without a center hole', () => {
    const scene = constructsScene()
    const n = nodeOf(scene, 'c1')
    const pin = n.layout.pins.find((p) => p.direction === 'in')!
    const px = n.x + PIN_INSET
    const py = n.y + pin.y + PIN_DROP
    const calls = paint(scene)
    const outerIdx = calls.findIndex(
      (c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius,
    )
    expect(paintedAfter(calls, outerIdx, 'fill')?.fillStyle).toBe(LATENT)
    const dotR = Math.max(1.5, defaultTokens.pinRadius * 0.32)
    expect(calls.some((c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === dotR)).toBe(false)
  })

  it('a maybe-absent output stays type-colored and hollow even when connected', () => {
    const base = fixtureScene('clean')
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((node) => node.id === 'lat'
        ? {
            ...node,
            layout: {
              ...node.layout,
              pins: node.layout.pins.map((pin) => pin.direction === 'out'
                ? { ...pin, maybeAbsent: true as const }
                : pin),
            },
          }
        : node),
    }
    const maybeNode = nodeOf(scene, 'lat')
    const maybePin = maybeNode.layout.pins.find((pin) => pin.direction === 'out')!
    const maybeX = maybeNode.x + maybeNode.layout.width - PIN_INSET
    const maybeY = maybeNode.y + maybePin.y + PIN_DROP
    const ordinaryNode = nodeOf(scene, 'img')
    const ordinaryPin = ordinaryNode.layout.pins.find((pin) => pin.direction === 'out')!
    const ordinaryX = ordinaryNode.x + ordinaryNode.layout.width - PIN_INSET
    const ordinaryY = ordinaryNode.y + ordinaryPin.y + PIN_DROP
    const calls = paint(scene)
    const dotR = Math.max(1.5, defaultTokens.pinRadius * 0.32)

    const discIdx = calls.findIndex((call) =>
      call.method === 'arc' && call.args[0] === maybeX && call.args[1] === maybeY && call.args[2] === defaultTokens.pinRadius)
    expect(discIdx).toBeGreaterThanOrEqual(0)
    expect(paintedAfter(calls, discIdx, 'fill')?.fillStyle).toBe(LATENT)
    const holeIdx = calls.findIndex((call) =>
      call.method === 'arc' && call.args[0] === maybeX && call.args[1] === maybeY && call.args[2] === dotR)
    expect(holeIdx).toBeGreaterThan(discIdx)
    expect(paintedAfter(calls, holeIdx, 'fill')?.fillStyle).toBe(defaultTokens.colors.canvasBackground)
    expect(calls.some((call) =>
      call.method === 'arc' && call.args[0] === ordinaryX && call.args[1] === ordinaryY && call.args[2] === dotR)).toBe(false)
  })

  it('a three-type pin paints three colored slices with background divider radii', () => {
    const base = constructsScene()
    const union = { kind: 'union' as const, names: ['IMAGE', 'MASK', 'LATENT'] }
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((n) => n.id === 'c1'
        ? { ...n, layout: { ...n.layout, pins: n.layout.pins.map((p) => ({ ...p, type: union })) } }
        : n),
    }
    const n = nodeOf(scene, 'c1')
    const pin = n.layout.pins.find((p) => p.direction === 'in')!
    const px = n.x + PIN_INSET
    const py = n.y + pin.y + PIN_DROP
    const calls = paint(scene)
    const sliceFills = calls.filter((c) => c.method === 'fill' && [
      typeColor(defaultTokens, 'IMAGE'),
      typeColor(defaultTokens, 'MASK'),
      LATENT,
    ].includes(c.fillStyle))
    expect(new Set(sliceFills.map((c) => c.fillStyle))).toEqual(new Set([
      typeColor(defaultTokens, 'IMAGE'),
      typeColor(defaultTokens, 'MASK'),
      LATENT,
    ]))
    // Divider lines overshoot the outline (r * 2) and clip to the pin shape.
    const dividerLines = calls.filter((c) =>
      c.method === 'lineTo' &&
      Math.abs(Math.hypot(Number(c.args[0]) - px, Number(c.args[1]) - py) - defaultTokens.pinRadius * 2) < 1e-9)
    expect(dividerLines).toHaveLength(3)
    for (const line of dividerLines) {
      const stroke = calls.slice(calls.indexOf(line) + 1).find((c) => c.method === 'stroke')
      expect(stroke?.strokeStyle).toBe(defaultTokens.colors.canvasBackground)
      expect(stroke?.lineWidth).toBe(PIN_SLICE_DIVIDER_SCREEN_PX)
    }
  })

  it('a definitely-list pin paints a diamond in the element type color', () => {
    const base = constructsScene()
    const list = { kind: 'list' as const, element: { kind: 'concrete' as const, name: 'LATENT' } }
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((n) => n.id === 'c1'
        ? { ...n, layout: { ...n.layout, pins: n.layout.pins.map((p) => ({ ...p, type: list })) } }
        : n),
    }
    const n = nodeOf(scene, 'c1')
    const pin = n.layout.pins.find((p) => p.direction === 'in')!
    const px = n.x + PIN_INSET
    const py = n.y + pin.y + PIN_DROP
    const calls = paint(scene)
    const r = defaultTokens.pinRadius * PIN_DIAMOND_SCALE
    // Diamond outline: top vertex moveTo, then the three remaining vertices.
    const topIdx = calls.findIndex((c) => c.method === 'moveTo' && c.args[0] === px && c.args[1] === py - r)
    expect(topIdx).toBeGreaterThanOrEqual(0)
    expect(calls.some((c) => c.method === 'lineTo' && c.args[0] === px + r && c.args[1] === py)).toBe(true)
    expect(calls.some((c) => c.method === 'lineTo' && c.args[0] === px && c.args[1] === py + r)).toBe(true)
    expect(calls.some((c) => c.method === 'lineTo' && c.args[0] === px - r && c.args[1] === py)).toBe(true)
    // Color stays the ELEMENT type's: shape carries cardinality, color data.
    expect(paintedAfter(calls, topIdx, 'fill')?.fillStyle).toBe(LATENT)
    // No circular body at this pin: the diamond replaces the disc outright.
    expect(calls.some((c) =>
      c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius,
    )).toBe(false)
  })

  it('a pin name starts where a text or choice field\'s label starts and centers its capitals on the pin', () => {
    const scene = constructsScene()
    const calls = paint(scene)
    // Noto Sans capitals are 0.714 em tall; their middle is half that above the baseline.
    const capitalsMiddle = defaultTokens.fontSize * 0.714 / 2
    // A text or choice field's box sits 8 px inside the node and its label 6 px inside the box.
    const fieldLabelInset = 8 + 6
    const sink = nodeOf(scene, 'c1')
    const input = sink.layout.pins.find((p) => p.direction === 'in')!
    const inputLabel = calls.find((c) => c.method === 'fillText' && c.args[0] === 'in')
    expect(inputLabel?.args[1]).toBe(sink.x + fieldLabelInset)
    expect(inputLabel?.args[2]).toBeCloseTo(sink.y + input.y + PIN_DROP + capitalsMiddle, 9)
    const source = nodeOf(scene, 'lat')
    const output = source.layout.pins.find((p) => p.direction === 'out')!
    const outputLabel = calls.find((c) => c.method === 'fillText' && c.args[0] === 'out')
    expect(outputLabel?.args[1]).toBe(source.x + source.layout.width - fieldLabelInset)
    expect(outputLabel?.args[2]).toBeCloseTo(source.y + output.y + PIN_DROP + capitalsMiddle, 9)
  })

  it('an input that takes one value or a list paints the list diamond behind a smaller ringed circle', () => {
    const base = constructsScene()
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((n) => n.id === 'c1'
        ? { ...n, layout: { ...n.layout, pins: n.layout.pins.map((p) => ({ ...p, type: variable })) } }
        : n),
    }
    const n = nodeOf(scene, 'c1')
    const pin = n.layout.pins.find((p) => p.direction === 'in')!
    const px = n.x + PIN_INSET
    const py = n.y + pin.y + PIN_DROP
    const calls = paint(scene)
    // Sizes picked on 2026-11-19 as multiples of an ordinary pin's radius.
    const diamond = defaultTokens.pinRadius * 1.65
    const top = calls.findIndex((c) => c.method === 'moveTo' && c.args[0] === px && c.args[1] === py - diamond)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(calls[top + 1]).toMatchObject({ method: 'lineTo', args: [px + diamond, py] })
    expect(calls[top + 2]).toMatchObject({ method: 'lineTo', args: [px, py + diamond] })
    expect(calls[top + 3]).toMatchObject({ method: 'lineTo', args: [px - diamond, py] })
    const diamondFill = paintedAfter(calls, top, 'fill')!
    const circle = calls.findIndex((c, index) => index > top &&
      c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius * 0.75)
    expect(circle).toBeGreaterThan(top)
    expect(paintedAfter(calls, circle, 'fill')?.fillStyle).toBe(diamondFill.fillStyle)
    const ring = paintedAfter(calls, calls.indexOf(paintedAfter(calls, circle, 'fill')!), 'stroke')
    expect(ring?.strokeStyle).toBe(defaultTokens.colors.canvasBackground)
    expect(ring?.lineWidth).toBeCloseTo(defaultTokens.pinRadius * 0.22, 9)
    // No square: no path corner sits diagonally off the pin center.
    expect(calls.some((c) => (c.method === 'moveTo' || c.method === 'lineTo') &&
      c.args[0] !== px && c.args[1] !== py &&
      Math.abs(Math.abs(Number(c.args[0]) - px) - Math.abs(Number(c.args[1]) - py)) < 1e-9 &&
      Math.abs(Number(c.args[0]) - px) <= diamond)).toBe(false)
    // As a drop target its ring clears the diamond's corners by the ring gap every pin gets.
    const target = paintWith(scene, (renderer) => renderer.setOverlay({ dropTargets: new Set([dropTargetKey('c1', pin.portId, 'in')]) }))
    expect(target.some((c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py &&
      Math.abs(Number(c.args[2]) - (diamond + canvasPaintTokens.pin.statusRingGap)) < 1e-9)).toBe(true)
  })

  it('an input that accepts a list keeps the one-value-or-list pin after its type is matched', () => {
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const join: NodeSchema = {
      type: 'Join', displayName: 'Join', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'items', type: variable, optional: false, acceptsList: true },
        { kind: 'input', id: 'single', type: variable, optional: false },
        { kind: 'output', id: 'out', type: { kind: 'list', element: variable } },
      ],
    }
    const link = (id: string, port: string) => ({
      id, from: { node: 'img', port: 'out' }, to: { node: 'join', port },
    })
    const doc = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'accepts-list-pin', root: 'root',
      graphs: { root: {
        id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {},
        nodes: {
          img: { id: 'img', type: 'PIMG', values: {} },
          join: { id: 'join', type: 'Join', values: {} },
        },
        links: { a: link('a', 'items'), b: link('b', 'single') },
      } },
      view: { graphs: { root: { nodes: {
        img: { position: { x: 40, y: 40 } },
        join: { position: { x: 400, y: 40 } },
      } } } },
    }).document!
    const resolve = documentResolver(doc, (type) => type === 'Join' ? join : synthetic.get(type))
    const scene = buildScene({ document: doc, graphId: 'root', resolve, tokens: defaultTokens, measure, widgetMeasure })
    const n = nodeOf(scene, 'join')
    const diamond = defaultTokens.pinRadius * 1.65
    const centerOf = (portId: string) => {
      const pin = n.layout.pins.find((p) => p.direction === 'in' && p.portId === portId)!
      // Both inputs are matched to the same concrete type by their wires.
      expect(pin.type).toEqual(typed('IMAGE'))
      return { px: n.x + PIN_INSET, py: n.y + pin.y + PIN_DROP }
    }
    const calls = paint(scene)
    const diamondTopAt = ({ px, py }: { px: number; py: number }) =>
      calls.findIndex((c) => c.method === 'moveTo' && c.args[0] === px && c.args[1] === py - diamond)
    const circleAt = ({ px, py }: { px: number; py: number }, radius: number) =>
      calls.findIndex((c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === radius)

    const items = centerOf('items')
    const top = diamondTopAt(items)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(paintedAfter(calls, top, 'fill')?.fillStyle).toBe(typeColor(defaultTokens, 'IMAGE'))
    expect(circleAt(items, defaultTokens.pinRadius * 0.75)).toBeGreaterThan(top)

    const single = centerOf('single')
    expect(diamondTopAt(single)).toBe(-1)
    const circle = circleAt(single, defaultTokens.pinRadius)
    expect(circle).toBeGreaterThanOrEqual(0)
    expect(paintedAfter(calls, circle, 'fill')?.fillStyle).toBe(typeColor(defaultTokens, 'IMAGE'))
  })

  it('a subgraph input that feeds only inputs accepting a list draws the one-value-or-list pin on the subgraph node and in its Inputs panel', () => {
    const image = typed('IMAGE')
    const join: NodeSchema = {
      type: 'Join', displayName: 'Join', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'items', type: image, optional: false, acceptsList: true },
        { kind: 'output', id: 'list', type: { kind: 'list', element: image } },
      ],
    }
    const single: NodeSchema = {
      type: 'Single', displayName: 'Single', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type: image, optional: false }],
    }
    const doc = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'accepts-list-boundary', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 10, links: {}, nets: {}, reroutes: {}, nodes: {
          sub: { id: 'sub', type: '#body', values: {} },
        } },
        body: { id: 'body', name: 'Body', nextOrdinal: 10, links: {}, nets: {}, reroutes: {}, nodes: {
          lists: { id: 'lists', type: 'Join', values: {} },
          mixed: { id: 'mixed', type: 'Join', values: {} },
          single: { id: 'single', type: 'Single', values: {} },
        }, boundary: {
          body: [
            { kind: 'input', id: 'lists', binds: { kind: 'port', node: 'lists', port: 'items' } },
            { kind: 'input', id: 'mixed', binds: { kind: 'port', node: 'mixed', port: 'items' }, alsoBinds: [{ kind: 'port', node: 'single', port: 'image' }] },
          ],
        } },
      },
      view: { graphs: {
        root: { nodes: { sub: { position: { x: 400, y: 40 } } } },
        body: { nodes: {
          lists: { position: { x: 400, y: 40 } },
          mixed: { position: { x: 400, y: 200 } },
          single: { position: { x: 400, y: 360 } },
        } },
      } },
    }).document!
    const resolve = documentResolver(doc, (type) => type === 'Join' ? join : type === 'Single' ? single : undefined)
    const diamond = defaultTokens.pinRadius * 1.65
    const shapesAt = (scene: Scene, centers: Record<string, { px: number; py: number }>) => {
      const calls = paint(scene)
      return Object.fromEntries(Object.entries(centers).map(([id, { px, py }]) => [id, {
        diamond: calls.some((c) => c.method === 'moveTo' && c.args[0] === px && c.args[1] === py - diamond),
        circle: calls.some((c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius),
      }]))
    }

    const outside = buildScene({ document: doc, graphId: 'root', resolve, tokens: defaultTokens, measure, widgetMeasure })
    const node = nodeOf(outside, 'sub')
    const nodeCenter = (portId: string) => {
      const pin = node.layout.pins.find((p) => p.direction === 'in' && p.portId === portId)!
      return { px: node.x + PIN_INSET, py: node.y + pin.y + PIN_DROP }
    }
    expect(shapesAt(outside, { lists: nodeCenter('lists'), mixed: nodeCenter('mixed') })).toEqual({
      lists: { diamond: true, circle: false },
      mixed: { diamond: false, circle: true },
    })

    // Minimized, the one pin per side keeps that shape only when every input it stands for has it.
    const minimizedDoc = { ...doc, view: { ...doc.view, graphs: { ...doc.view.graphs, root: { nodes: { sub: { position: { x: 400, y: 40 }, collapsed: true } } } } } }
    const minimized = buildScene({ document: minimizedDoc, graphId: 'root', resolve, tokens: defaultTokens, measure, widgetMeasure })
    const small = nodeOf(minimized, 'sub')
    expect(small.layout.minimized).toBe(true)
    const proxy = { px: small.x + PIN_INSET, py: small.y + small.layout.headerHeight / 2 + PIN_DROP }
    const withInputs = (ids: readonly string[]): Scene => ({
      ...minimized,
      links: ids.map((port) => ({
        id: port, from: { kind: 'port', node: 'source', port: 'image' }, to: { kind: 'port', node: 'sub', port },
        x1: 0, y1: 0, x2: small.x, y2: small.y + small.layout.headerHeight / 2,
      })),
    })
    expect(shapesAt(withInputs(['lists']), { proxy }).proxy!.diamond).toBe(true)
    expect(shapesAt(withInputs(['lists', 'mixed']), { proxy }).proxy!.circle).toBe(true)

    const inside = buildScene({ document: doc, graphId: 'body', resolve, tokens: defaultTokens, measure, widgetMeasure })
    const panel = inside.boundaryNodes.find((b) => b.side === 'inputs')!
    const panelCenter = (portId: string) => {
      const pin = panel.layout.pins.find((p) => p.portId === portId)!
      return { px: panel.x + panel.layout.width - PIN_INSET, py: panel.y + pin.y + PIN_DROP }
    }
    expect(shapesAt(inside, { lists: panelCenter('lists'), mixed: panelCenter('mixed') })).toEqual({
      lists: { diamond: true, circle: false },
      mixed: { diamond: false, circle: true },
    })
  })

  it('Any input and output pins use a neutral fill and dashed outer ring', () => {
    const base = constructsScene()
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((n) => n.id === 'c1'
        ? { ...n, layout: { ...n.layout, pins: n.layout.pins.map((p) => ({ ...p, type: { kind: 'wildcard' as const } })) } }
        : n),
    }
    const n = nodeOf(scene, 'c1')
    const calls = paint(scene)
    for (const pin of n.layout.pins) {
      const px = pin.direction === 'in' ? n.x + PIN_INSET : n.x + n.layout.width - PIN_INSET
      const py = n.y + pin.y + PIN_DROP
      const arc = calls.findIndex((c) =>
        c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius)
      expect(arc).toBeGreaterThanOrEqual(0)
      expect(paintedAfter(calls, arc, 'fill')?.fillStyle).toBe(defaultTokens.colors.linkDefault)
      expect(calls.slice(arc).some((c) => c.method === 'setLineDash' && (c.args[0] as number[]).length > 0)).toBe(true)
    }
  })

  it('a ghost pin renders hollow and dimmed, never filled', () => {
    const base = fixtureScene('clean')
    // Ghost derivation (dynamic affordances) is proven in dynamic-scene
    // tests; inject the flag to pin the renderer's hollow-paint contract.
    const scene: Scene = {
      ...base,
      nodes: base.nodes.map((n) =>
        n.id === 'c2'
          ? { ...n, layout: { ...n.layout, pins: n.layout.pins.map((p) => ({ ...p, ghost: true as const })) } }
          : n,
      ),
    }
    const n = nodeOf(scene, 'c2')
    const pin = n.layout.pins[0]!
    const px = n.x + PIN_INSET
    const py = n.y + pin.y + PIN_DROP
    const calls = paint(scene)
    const arcIdx = calls.findIndex(
      (c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius,
    )
    expect(arcIdx).toBeGreaterThanOrEqual(0)
    const next = calls.slice(arcIdx + 1).find((c) => c.method === 'stroke' || c.method === 'fill')
    expect(next?.method).toBe('stroke')
    expect(next?.strokeStyle).toBe(LATENT)
    expect(next?.lineWidth).toBe(1.5)
    expect(next?.globalAlpha).toBeCloseTo(0.45)

    const names = ['IMAGE', 'MASK', 'LATENT']
    const multi = paint({ ...scene, nodes: scene.nodes.map((node) => node !== n ? node : {
      ...n, layout: { ...n.layout, pins: [{ ...pin, type: { kind: 'union', names } }] },
    }) })
    const rings = multi.flatMap((call, i) => call.method === 'arc' && call.args[0] === px &&
      call.args[1] === py && call.args[2] === defaultTokens.pinRadius ? [paintedAfter(multi, i, 'stroke')?.strokeStyle] : [])
    expect(rings).toEqual(names.map((name) => typeColor(defaultTokens, name)))
  })

  it('a section is an outlined box with its name on a header row, and no filled bar', () => {
    const doc: WorkflowDocument = {
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: asLineageId('lin1'),
      root: asGraphDefId('g0'),
      graphs: {
        g0: {
          id: asGraphDefId('g0'),
          name: 'g',
          nodes: { p: { id: asNodeId('p'), type: 'PSection', values: {} } },
          links: {},
          nets: {},
          reroutes: {},
          nextOrdinal: 100,
        },
      },
      view: { graphs: { g0: { nodes: { p: { position: { x: 100, y: 100 } } } } } },
    }
    const scene = buildScene({
      document: doc,
      graphId: 'g0',
      resolve: (t) => synthetic.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const n = nodeOf(scene, 'p')
    const header = n.layout.rows.find((r) => r.kind === 'section')!
    const [box] = n.layout.boxes!
    const calls = paint(scene)
    const half = canvasPaintTokens.node.box.stroke / 2
    const outline = calls.findIndex((c) =>
      c.method === 'roundRect' && c.args[0] === n.x + box!.x + half && c.args[1] === n.y + box!.y + half)
    expect(outline).toBeGreaterThanOrEqual(0)
    expect(calls.slice(outline).find((c) => c.method === 'stroke')?.strokeStyle).toBe(defaultTokens.colors.boxOutline)
    // The old bar filled the whole header row in the field color.
    expect(calls.some((c) => c.method === 'fillRect' && c.fillStyle === defaultTokens.colors.widgetBackground &&
      (c.args[1] as number) >= n.y + header.y && (c.args[1] as number) < n.y + header.y + header.height)).toBe(false)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'Sampling')).toBe(true)
  })

  it('a widget-backed pin shows only when connected or its node is hovered', () => {
    const scene = constructsScene()
    // fs is driven by the float source (pin shows); fs2 is dormant (hidden).
    const hidden = nodeOf(scene, 'fs2')
    const shown = nodeOf(scene, 'fs')
    const hPin = hidden.layout.pins.find((p) => p.widgetBacked === true)!
    const sPin = shown.layout.pins.find((p) => p.widgetBacked === true)!
    const at = (calls: PaintCall[], n: SceneNode, pinY: number) =>
      calls.some((c) => c.method === 'arc' && c.args[0] === n.x + PIN_INSET && c.args[1] === n.y + pinY + PIN_DROP)
    const calls = paint(scene)
    expect(at(calls, shown, sPin.y)).toBe(true)
    expect(at(calls, hidden, hPin.y)).toBe(false)
    // Selecting the dormant node does not reveal it.
    const selCalls = paintWith(scene, (r) => r.setOverlay({ selection: new Set(['fs2']) }))
    expect(at(selCalls, hidden, hPin.y)).toBe(false)
    // Pointing at the node reveals it for wiring.
    const hovCalls = paintWith(scene, (r) => r.setOverlay({ hoveredNode: 'fs2' }))
    expect(at(hovCalls, hidden, hPin.y)).toBe(true)
    // Hovering a DIFFERENT node leaves it hidden.
    const otherCalls = paintWith(scene, (r) => r.setOverlay({ hoveredNode: 'fs' }))
    expect(at(otherCalls, hidden, hPin.y)).toBe(false)
  })
})

describe('badge and toolbox paint on the live renderer', () => {
  it('hides the selection toolbox throughout a live resize preview', () => {
    const scene = fixtureScene('clean')
    const node = nodeOf(scene, 'c1')
    const { ctx } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    renderer.setScene(scene)
    renderer.setToolbox([[
      { kind: 'button', button: { id: 'core.delete', icon: 'trash-2', label: 'Delete' } },
    ]])
    renderer.setOverlay({
      selection: new Set([node.id]),
      resizePreview: {
        nodeId: node.id,
        x: node.x,
        y: node.y,
        width: node.layout.width + 20,
        height: node.layout.height + 20,
      },
    })
    expect(renderer.getToolboxLayout()).toBeUndefined()
    renderer.dispose()
  })

  it('paints only genuinely renamed node titles in italic', () => {
    const base = fixtureScene('clean')
    const target = nodeOf(base, 'c1')
    const renamed = {
      ...base,
      nodes: base.nodes.map((node) => node.id === target.id
        ? { ...node, layout: { ...node.layout, title: 'Custom', titleRenamed: true } }
        : node),
    }
    const italic = paint(renamed).find((call) => call.method === 'fillText' && call.args[0] === 'Custom')
    expect(italic?.font).toBe(`italic 600 ${defaultTokens.titleFontSize}px ${defaultTokens.fontFamily}`)

    const normal = paint(base).find((call) => call.method === 'fillText' && call.args[0] === target.layout.title)
    expect(normal?.font).toBe(`600 ${defaultTokens.titleFontSize}px ${defaultTokens.fontFamily}`)
  })

  it('adds a resolved kind to changeable preview titles but not fixed-kind titles', () => {
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const schemas = new Map<string, NodeSchema>([
      ['LoadVideo', {
        type: 'LoadVideo', displayName: 'Load Video', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'file', type: { kind: 'union', names: ['ASSET', 'VIDEO'] }, optional: true },
          { kind: 'output', id: 'out', type: typed('VIDEO'), preview: true },
        ],
      }],
      ...['Crop', 'Preview'].map((type): [string, NodeSchema] => [type, {
        type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'in', type: variable, optional: false },
          { kind: 'output', id: 'out', type: variable, preview: true },
          { kind: 'output', id: 'drawn', type: typed('IMAGE'), preview: true, hidden: true },
        ],
      }]),
    ])
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'title-kinds', root: 'root',
      graphs: { root: {
        id: 'root', name: 'Root', nextOrdinal: 4, nets: {}, reroutes: {},
        nodes: {
          load: { id: 'load', type: 'LoadVideo', values: {} },
          crop: { id: 'crop', type: 'Crop', values: {} },
          preview: { id: 'preview', type: 'Preview', values: {} },
          unresolved: { id: 'unresolved', type: 'Preview', values: {} },
        },
        links: Object.fromEntries(['crop', 'preview'].map((id) => [`link-${id}`, {
          id: `link-${id}`, from: { node: 'load', port: 'out' }, to: { node: id, port: 'in' },
        }])),
      } }, view: { graphs: { root: { nodes: {} } } },
    })
    expect(loaded.document, JSON.stringify(loaded)).toBeDefined()
    const document = loaded.document!
    const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, (type) => schemas.get(type)),
      tokens: defaultTokens, measure, widgetMeasure })
    for (const [id, title, suffix] of [
      ['load', 'Load Video', undefined], ['crop', 'Crop', 'video'],
      ['preview', 'Preview', 'video'], ['unresolved', 'Preview', undefined],
    ] as const) {
      const calls = paint(emptyScene({ nodes: [nodeOf(scene, id)] })).filter((call) => call.method === 'fillText')
      expect(calls.some((call) => call.args[0] === title), id).toBe(true)
      expect(calls.filter((call) => call.args[0] === 'video' || call.args[0] === 'image').map((call) => call.args[0]), id)
        .toEqual(suffix === undefined ? [] : [suffix])
    }
  })

  it('paints host-owned node decoration color, title suffix, and status', () => {
    const base = fixtureScene('clean')
    const target = nodeOf(base, 'c1')
    const scene = {
      ...base,
      nodes: base.nodes.map((node) => {
        if (node.id !== target.id) return node
        const { color: _color, ...withoutColor } = node
        return withoutColor
      }),
    }
    const baseline = paint(scene)
    const decorated = paintWith(scene, (renderer) => renderer.setNodeDecorations({
      [target.id]: { color: '#ff0000', titleSuffix: 'decorated', status: 'ready' },
    }))

    const spacious = {
      ...scene,
      nodes: scene.nodes.map((node) => node.id === target.id
        ? { ...node, layout: { ...node.layout, width: 280 } }
        : node),
    }
    const fitting = paintWith(spacious, (renderer) => renderer.setNodeDecorations({
      [target.id]: { color: '#ff0000', titleSuffix: 'decorated', status: 'ready' },
    }))
    expect(fitting.some((call) =>
      call.method === 'fillText' && call.args[0] === `${target.layout.title} (ready)` && call.args.length === 3,
    )).toBe(true)
    const suffix = fitting.find((call) => call.method === 'fillText' && call.args[0] === 'decorated')
    expect([suffix?.font, suffix?.fillStyle]).toEqual([`${defaultTokens.titleFontSize}px ${defaultTokens.fontFamily}`, defaultTokens.colors.label])
    expect(decorated.filter((call) => call.method === 'fill').map((call) => call.fillStyle))
      .not.toEqual(baseline.filter((call) => call.method === 'fill').map((call) => call.fillStyle))
  })

  it('draws the declared title suffix before an extension\'s, gives it way before the title, and hides it while renaming', () => {
    const base = fixtureScene('clean')
    const target = nodeOf(base, 'c1')
    // The recording context measures 6 px a character; the suffix starts one space after the title.
    const withRoom = (suffixRoom: number, titleSuffix: string) => ({
      ...base,
      nodes: base.nodes.map((node) => node.id === target.id
        ? { ...node, layout: { ...node.layout, titleSuffix, width: TITLE_START + defaultTokens.padX + canvasPaintTokens.node.titleBadgeGap + 6 * (target.layout.title.length + 1) + suffixRoom } }
        : node),
    })
    const texts = (calls: ReturnType<typeof paint>) => calls.filter((call) => call.method === 'fillText').map((call) => call.args[0])
    const decorate = (renderer: CanvasRenderer) => renderer.setNodeDecorations({ [target.id]: { titleSuffix: 'decorated' } })

    expect(texts(paintWith(withRoom(200, '4 steps'), decorate))).toEqual(expect.arrayContaining([target.layout.title, '4 steps decorated']))
    // Too narrow for the whole suffix: it is cut, and the title stays whole.
    expect(texts(paint(withRoom(60, 'twelve steps more')))).toEqual(expect.arrayContaining([target.layout.title, 'twelve...']))
    // Fewer than three of its characters would show: dropped whole.
    const dropped = texts(paint(withRoom(30, 'twelve steps more')))
    expect(dropped).toContain(target.layout.title)
    expect(dropped.filter((text) => String(text).startsWith('tw'))).toEqual([])
    expect(texts(paintWith(withRoom(200, '4 steps'), (renderer) => renderer.setRenamingNode(target.id)))).not.toContain('4 steps')
  })

  it('paints only rendered virtual note text through scope previews and node modes', () => {
    const base = nodeOf(fixtureScene('clean'), 'c1')
    const text = '[Model](https://example.com/model)'
    for (const scale of [1, 0.4]) for (const mode of ['active', 'muted', 'bypassed'] as const) {
      const node: SceneNode = {
        ...base,
        node: { ...base.node, mode, values: { text } },
        virtual: { format: 'markdown', text },
        layout: {
          ...base.layout, width: 360, height: 200, pins: [],
          rows: [{ kind: 'widget', inputId: 'text', valueKey: 'text', label: 'text',
            y: 30, height: 150, inset: 10, rows: 1, address: { port: 'text' }, type: typed('STRING'), viewId: 'core.text',
            spec: { widgetType: 'STRING', options: {} } }],
        },
      }
      for (const scope of [undefined, new Set([node.id]), new Set<string>()]) {
        const calls = paintWith(emptyScene({ nodes: [node] }), (renderer) => {
          renderer.setViewport({ x: 0, y: 0, scale })
          renderer.setScopeHighlight(scope === undefined ? undefined : { nodes: scope, reroutes: new Set() })
        })
        const painted = calls.filter(call => call.method === 'fillText')
        expect(painted.some(call => String(call.args[0]).includes('https://'))).toBe(false)
        const rendered = painted.filter(call => call.args[0] === 'Model')
        expect(rendered).toHaveLength(1)
        const modeAlpha = mode === 'active' ? 1 : canvasPaintTokens.node.modeOpacity
        expect(rendered[0]!.globalAlpha).toBeCloseTo(modeAlpha * (scope?.has(node.id) === false ? 0.72 : 1))
      }
    }
  })

  it('scope preview accents included nodes and only mildly dims excluded nodes', () => {
    const scene = fixtureScene('clean')
    const included = nodeOf(scene, 'c1')
    const calls = paintWith(scene, (r) => r.setScopeHighlight({
      nodes: new Set(['c1']),
      reroutes: new Set(),
    }))
    expect(calls.some((c) =>
      c.method === 'stroke' &&
      c.strokeStyle === defaultTokens.colors.selection &&
      c.lineWidth === 2.5
    )).toBe(true)
    const excludedBody = calls.find((c) =>
      c.method === 'roundRect' && c.args[0] !== included.x && c.globalAlpha === 0.72
    )
    expect(excludedBody).toBeDefined()
    expect(excludedBody!.globalAlpha).toBeGreaterThan(0.45)
  })

  it('dims only compiler-derived lazy-switch inactive nodes without a topology walk', () => {
    const scene = fixtureScene('clean')
    const inactive = nodeOf(scene, 'c1')
    const active = scene.nodes.find((node) => node.id !== inactive.id)!
    const calls = paintWith(scene, (renderer) => renderer.setInactiveNodes(new Set([inactive.id])))
    expect(calls.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === inactive.x &&
      call.args[1] === inactive.y &&
      call.globalAlpha === 0.72
    )).toBe(true)
    expect(calls.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === active.x &&
      call.args[1] === active.y &&
      call.globalAlpha === 1
    )).toBe(true)
    expect(calls.some((call) => call.method === 'stroke' && call.globalAlpha === 0.72)).toBe(true)

    const cleared = paintWith(scene, (renderer) => {
      renderer.setInactiveNodes(new Set([inactive.id]))
      renderer.setInactiveNodes(undefined)
    })
    expect(cleared.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === inactive.x &&
      call.args[1] === inactive.y &&
      call.globalAlpha === 0.72
    )).toBe(false)
  })

  it('keeps only the subgraph mark in the title bar and cuts the title before it', () => {
    const plain = nodeOf(fixtureScene('clean'), 'c1')
    const n = { ...plain, layout: { ...plain.layout, title: 'A title long enough to run under the subgraph mark' } }
    const scene = emptyScene({ nodes: [n] })
    const header = { top: n.y, bottom: n.y + n.layout.headerHeight }
    const calls = paintWith(scene, (renderer) => renderer.setBadges({ c1: [ERROR_BADGE, MUTED_BADGE, BYPASSED_BADGE, subgraphBadge(12)] }))
    for (const [word, side] of [['Error', 'below'], ['Muted', 'above'], ['Bypassed', 'above']] as const) {
      const call = calls.find((candidate) => candidate.method === 'fillText' && candidate.args[0] === word)!
      expect(side === 'above' ? Number(call.args[2]) < header.top : Number(call.args[2]) > n.y + n.layout.height).toBe(true)
    }
    // The mark: 3 px padding, a 14 px icon, a 3 px gap and "12" (6 px a character here), ending 3 px before the right edge.
    const markX = n.x + n.layout.width - 3 - (3 + 14 + 3 + 12 + 3)
    const count = calls.find((call) => call.method === 'fillText' && call.args[0] === '12')!
    expect(count.args[1]).toBe(markX + 3 + 14 + 3)
    expect(Number(count.args[2])).toBeGreaterThan(header.top)
    expect(Number(count.args[2])).toBeLessThan(header.bottom)
    const title = calls.find((call) => call.method === 'fillText' && call.args[1] === n.x + TITLE_START && fitted(call.args[0], n.layout.title))!
    expect(title.args[0]).not.toBe(n.layout.title)
    expect(String(title.args[0]).length * 6).toBeLessThanOrEqual(markX - n.x - TITLE_START - canvasPaintTokens.node.titleBadgeGap)

    const unmarked = paintWith(scene, (renderer) => renderer.setBadges({ c1: [MUTED_BADGE, ERROR_BADGE] }))
    const fullWidth = unmarked.find((call) => call.method === 'fillText' && call.args[1] === n.x + TITLE_START && fitted(call.args[0], n.layout.title))!
    expect(String(fullWidth.args[0]).length).toBeGreaterThan(String(title.args[0]).length)
  })

  it('paints an icon at exactly the size it is given; a toolbox button sets its own icon inside it', () => {
    // Lucide's 24-unit box, moved to the given corner and scaled to the given size, with nothing kept clear.
    for (const size of [7, 14, 20]) {
      const { ctx, calls } = recordingCtx()
      paintToolboxIcon(ctx, 'subgraph', 3, 5, size, '#fff')
      const at = calls.findIndex((call) => call.method === 'translate')
      expect(calls[at]!.args).toEqual([3, 5])
      expect(calls[at + 1]).toMatchObject({ method: 'scale', args: [size / 24, size / 24] })
    }
    // A 28 px toolbox button draws its icon 16.8 px, centered: 5.6 px clear on each side.
    const calls = paintWith(fixtureScene('clean'), (r) => {
      r.setOverlay({ selection: new Set(['c1']) })
      r.setToolbox([[{ kind: 'button' as const, button: { id: 'core.delete', icon: 'trash-2' as const, label: 'Delete' } }]])
    })
    const button = [...calls].reverse().find((call) => call.method === 'roundRect' && call.args[2] === 28)!
    const at = calls.findIndex((call) => call.method === 'translate' &&
      Math.abs(Number(call.args[0]) - (Number(button.args[0]) + 5.6)) < 1e-9 &&
      Math.abs(Number(call.args[1]) - (Number(button.args[1]) + 5.6)) < 1e-9)
    expect(calls[at + 1]).toMatchObject({ method: 'scale', args: [16.8 / 24, 16.8 / 24] })
  })

  it('draws a tab\'s icon 14 px in its 20 px tab and the title mark\'s 14 px in its 20 px box', () => {
    const n = nodeOf(fixtureScene('clean'), 'c1')
    const calls = paintWith(emptyScene({ nodes: [n] }), (renderer) => renderer.setBadges({ c1: [MUTED_BADGE, SUBGRAPH_BADGE] }))
    // An icon is drawn by moving to its corner, then scaling Lucide's 24-unit box.
    const scaleAfter = (x: number, y: number) =>
      calls[calls.findIndex((call) => call.method === 'translate' && call.args[0] === x && call.args[1] === y) + 1]
    const markX = n.x + n.layout.width - 3 - 20
    const markY = n.y + n.layout.headerHeight / 2 - 10
    expect(scaleAfter(markX + 3, markY + 3)).toMatchObject({ method: 'scale', args: [14 / 24, 14 / 24] })
    // The tab's words follow its 14 px icon and a 4 px gap; the tab's top is 10.5 above them.
    const words = calls.find((call) => call.method === 'fillText' && call.args[0] === 'Muted')!
    const tabTop = Number(words.args[2]) - canvasPaintTokens.badge.baselineOffset - 10
    expect(scaleAfter(Number(words.args[1]) - 4 - 14, tabTop + 3)).toMatchObject({ method: 'scale', args: [14 / 24, 14 / 24] })
  })

  it('paints the minimize arrow before the title, down when open and right when minimized', () => {
    const plain = nodeOf(fixtureScene('clean'), 'c1')
    const cx = plain.x + 12
    const cy = plain.y + plain.layout.headerHeight / 2
    const arrow = (calls: readonly PaintCall[]) => {
      const start = calls.findIndex((call) => call.method === 'moveTo' && Math.abs(Number(call.args[0]) - cx) <= 4 && Math.abs(Number(call.args[1]) - cy) <= 4)
      return calls.slice(start, start + 3).map((call) => call.args)
    }
    const open = paint(emptyScene({ nodes: [plain] }))
    expect(arrow(open)).toEqual([[cx - 4, cy - 2.5], [cx + 4, cy - 2.5], [cx, cy + 3.5]])
    expect(open.find((call) => call.method === 'fillText' && call.args[0] === plain.layout.title)?.args[1]).toBe(plain.x + 23)

    const minimized = { ...plain, layout: { ...plain.layout, minimized: true as const } }
    expect(arrow(paint(emptyScene({ nodes: [minimized] })))).toEqual([[cx - 2.5, cy - 4], [cx + 3.5, cy], [cx - 2.5, cy + 4]])

    const hovered = paintWith(emptyScene({ nodes: [plain] }), (renderer) => renderer.setOverlay({ hoveredMinimize: plain.id }))
    expect(arrow(hovered)).toEqual(arrow(open))
    expect(hovered).toContainEqual(expect.objectContaining({ method: 'roundRect', args: [plain.x + 4, cy - 8, 16, 16, 3] }))
  })

  it('paints mode badges with the active theme tokens', () => {
    const scene = fixtureScene('clean')
    const tokens: DesignTokens = {
      ...defaultTokens,
      colors: {
        ...defaultTokens.colors,
        label: '#123456',
        bypassedBadge: '#654321',
      },
    }
    const calls = paintWithTokens(scene, tokens, (renderer) =>
      renderer.setBadges({ c1: [MUTED_BADGE, BYPASSED_BADGE] }))

    expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Muted')?.fillStyle).toBe(mixHex(tokens.colors.title, '#123456', 0.7))
    expect(calls.find((call) => call.method === 'fillText' && call.args[0] === 'Bypassed')?.fillStyle).toBe(mixHex(tokens.colors.title, '#654321', 0.7))
  })

  it('the selection toolbox draws above the selection; active buttons fill, plain ones stay flat', () => {
    const scene = fixtureScene('clean')
    const n = nodeOf(scene, 'c1')
    const buttons = [
      { id: 'core.mode.muted', icon: 'volume-x' as const, label: 'Mute', active: true },
      { id: 'core.delete', icon: 'trash-2' as const, label: 'Delete' },
    ]
    let panel: { x: number; y: number; width: number; height: number } | undefined
    const calls = paintWith(scene, (r) => {
      r.setOverlay({ selection: new Set(['c1']) })
      r.setToolbox([buttons.map((button) => ({ kind: 'button' as const, button }))])
      panel = r.getToolboxLayout()!.rows[0]!.panel
    })
    const mIdx = calls.length - 1 - [...calls].reverse().findIndex(
      (c) => c.method === 'stroke' && c.strokeStyle === defaultTokens.colors.canvasBackground,
    )
    expect(mIdx).toBeGreaterThanOrEqual(0)
    // Active: filled with the selection color, icon inverted for contrast.
    const mFill = calls.slice(0, mIdx).reverse().find((c) => c.method === 'fill')
    expect(mFill?.fillStyle).toBe(SEL)
    const xIdx = calls.findIndex((c, index) => index > mIdx && c.method === 'stroke' && c.strokeStyle === defaultTokens.colors.label)
    expect(xIdx).toBeGreaterThan(mIdx)
    const xFill = calls.slice(0, xIdx).reverse().find((c) => c.method === 'fill')
    expect(xFill?.fillStyle).toBe(defaultTokens.colors.widgetBackground)
    // The painted panel stays wholly outside the white selection outline,
    // with the layout's exact 16 screen-pixel clearance at identity zoom.
    expect(panel!.y + panel!.height).toBe(n.y - 4 - 16)
    expect(calls.some((call) =>
      call.method === 'roundRect' &&
      call.args[0] === panel!.x && call.args[1] === panel!.y &&
      call.args[2] === panel!.width && call.args[3] === panel!.height
    )).toBe(true)
    const iconTranslate = calls.slice(0, mIdx).reverse().find((c) => c.method === 'translate')
    expect(iconTranslate?.args[1] as number).toBeLessThan(n.y)
  })

  it('dims disabled selection toolbox buttons', () => {
    const scene = fixtureScene('clean')
    let separator: { x: number; y: number; width: number; height: number } | undefined
    const calls = paintWith(scene, (r) => {
      r.setOverlay({ selection: new Set(['c1']) })
      r.setToolbox([[{
        kind: 'button', button: { id: 'core.queueUpToHere', glyph: 'U', label: 'Execute up to' },
      }, {
        kind: 'separator',
      }, {
        kind: 'button', button: { id: 'core.queueBetween', glyph: 'B', label: 'Execute between', disabled: true },
      }]])
      const entry = r.getToolboxLayout()!.rows[0]!.entries[1]!
      if (entry.kind === 'separator') separator = entry
    })
    const enabled = calls.find((call) => call.method === 'fillText' && call.args[0] === 'U')
    const disabled = calls.find((call) => call.method === 'fillText' && call.args[0] === 'B')
    expect(enabled?.globalAlpha).toBe(1)
    expect(disabled?.globalAlpha).toBe(0.4)
    expect(separator).toBeDefined()
    const separatorX = separator!.x + separator!.width / 2
    const separatorStart = calls.findIndex((call) => call.method === 'moveTo'
      && call.args[0] === separatorX && call.args[1] === separator!.y)
    expect(separatorStart).toBeGreaterThanOrEqual(0)
    expect(calls.slice(separatorStart + 1).find((call) => call.method === 'lineTo')).toMatchObject({
      args: [separatorX, separator!.y + separator!.height],
    })
    expect(calls.slice(separatorStart + 1).find((call) => call.method === 'stroke')).toMatchObject({
      strokeStyle: defaultTokens.colors.nodeBorder,
      lineWidth: separator!.width,
    })
  })

  it('no selection, no toolbox; buttons alone never paint', () => {
    const scene = fixtureScene('clean')
    const calls = paintWith(scene, (r) => r.setToolbox([[
      { kind: 'button', button: { id: 'core.delete', glyph: 'X', label: 'Delete' } },
    ]]))
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'X')).toBe(false)
  })
})

describe('construct paint on the live renderer', () => {
  it('groups: tinted body, denser title band, border and title in the group color', () => {
    const scene = constructsScene()
    expect(scene.groups.map((g) => g.id)).toEqual(['ga', 'gb'])
    const calls = paint(scene)
    // Colored group: every band uses the declared color at its own alpha.
    const bodyIdx = calls.findIndex((c) => c.method === 'roundRect' && c.args[0] === 20 && c.args[1] === 20 && c.args[2] === 380)
    expect(bodyIdx).toBeGreaterThanOrEqual(0)
    const body = paintedAfter(calls, bodyIdx, 'fill')
    expect(body?.fillStyle).toBe('#3fa34d')
    expect(body?.globalAlpha).toBeCloseTo(0.14)
    const bandIdx = calls.findIndex(
      (c) => c.method === 'roundRect' && c.args[0] === 20 && c.args[1] === 20 && c.args[3] === GROUP_HEADER_HEIGHT,
    )
    expect(paintedAfter(calls, bandIdx, 'fill')?.globalAlpha).toBeCloseTo(0.45)
    expect(
      calls.some((c) => c.method === 'stroke' && c.strokeStyle === '#3fa34d' && Math.abs(c.globalAlpha - 0.8) < 1e-9),
    ).toBe(true)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'Stage A')).toBe(true)
    // Uncolored group falls back to the semantic neutral default.
    expect(calls.some((c) => c.method === 'fill' && c.fillStyle === defaultTokens.colors.groupDefault)).toBe(true)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'Stage B')).toBe(true)

    const selected = paintWith(scene, (renderer) => renderer.setOverlay({ groupSelection: new Set(['gb']) }))
    const outline = selected.findIndex((c) =>
      c.method === 'strokeRect' && c.args[0] === 18 && c.args[1] === 378 && c.args[2] === 204 && c.args[3] === 154,
    )
    expect(outline).toBeGreaterThanOrEqual(0)
    expect(selected[outline]).toMatchObject({ strokeStyle: defaultTokens.colors.nodeSelectedBorder, lineWidth: 2 })
    expect(selected.slice(0, outline).filter((c) => c.method === 'setLineDash').at(-1)?.args).toEqual([[6, 4]])
  })

  it('a reroute paints as a large junction dot in the traced type color', () => {
    const scene = constructsScene()
    const rr = scene.reroutes.find((r) => r.id === 'rr')!
    expect(rr.typeName).toBe('LATENT')
    const calls = paint(scene)
    const dotIdx = calls.findIndex(
      (c) => c.method === 'arc' && c.args[0] === rr.x && c.args[1] === rr.y && c.args[2] === REROUTE_RADIUS,
    )
    expect(dotIdx).toBeGreaterThanOrEqual(0)
    expect(paintedAfter(calls, dotIdx, 'fill')?.fillStyle).toBe(LATENT)
  })

  it('dims kept and muted wires through chained reroutes without changing ordinary wires or type colors', () => {
    const int = { kind: 'concrete', name: 'INT' } as const
    const source: NodeSchema = {
      type: 'Choice', displayName: 'Choice', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'choice', id: 'mode', displayName: 'Mode', required: true, shared: [], options: [
        { key: 'fast', label: 'Fast', rows: [] },
        { key: 'fine', label: 'Fine', rows: [
          { kind: 'input', id: 'passes', type: int, optional: false, widget: { widgetType: 'INT', options: {}, default: 7 } },
        ] },
      ] }, { kind: 'output', id: 'out', type: int }],
    }
    const sink: NodeSchema = { ...source, type: 'Sink', body: [
      { kind: 'input', id: 'in', type: int, optional: false },
    ] }
    for (const state of ['kept', 'ordinary', 'muted']) {
      const selected = state === 'kept' ? 'fast' : 'fine'
      const document = loadDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'kept-route', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Kept', nextOrdinal: 2, nodes: {
          source: { id: 'source', type: 'Choice', values: {}, dynamic: { mode: { selected } },
            ...(state === 'muted' ? { mode: 'muted' } : {}) },
          sink: { id: 'sink', type: 'Sink', values: {} },
        }, links: {
          first: { id: 'first', from: state === 'muted' ? { node: 'source', port: 'out' } : { node: 'source', tap: 'mode.passes' }, to: { reroute: 'a' } },
          middle: { id: 'middle', from: { reroute: 'a' }, to: { reroute: 'b' } },
          last: { id: 'last', from: { reroute: 'b' }, to: { node: 'sink', port: 'in' } },
        }, nets: {}, reroutes: { a: { id: 'a' }, b: { id: 'b' } } } },
        view: { graphs: { g0: { nodes: {
          source: { position: { x: 20, y: 20 } }, sink: { position: { x: 900, y: 20 } },
        }, reroutes: { a: { position: { x: 450, y: 120 } }, b: { position: { x: 600, y: 120 } } } } } },
      }).document!
      const scene = buildScene({ document, graphId: 'g0', resolve: (type) => type === 'Choice' ? source : sink,
        tokens: defaultTokens, measure, widgetMeasure })
      for (const scale of [1, 0.25]) {
        const reroutes = [...scene.reroutes, ...Array.from({ length: 256 }, (_, i) => ({ id: `extra${i}`, x: 5000 + i * 30, y: 5000 }))]
        const links = [...scene.links, ...Array.from({ length: 256 }, (_, i) => ({
          ...scene.links[0]!, id: `extraLink${i}`, x1: 5000 + i * 30, y1: 5000, x2: 5020 + i * 30, y2: 5000,
        }))]
        const calls = paintWith({ ...scene, reroutes, links }, (renderer) => {
          renderer.setDetailMode('fixed')
          renderer.setDetailMinScale(0.3)
          renderer.setViewport({ x: 0, y: 0, scale })
        })
        const alpha = state === 'kept' ? canvasPaintTokens.widget.inactiveOpacity : state === 'muted' ? canvasPaintTokens.node.modeOpacity : 1
        for (const dot of scene.reroutes) {
          const arc = calls.findIndex((call) => call.method === 'arc' && call.args[0] === dot.x && call.args[1] === dot.y)
          expect(arc).toBeGreaterThanOrEqual(0)
          const fill = paintedAfter(calls, arc, 'fill')!
          expect(fill.globalAlpha).toBeCloseTo(alpha)
          expect(fill.fillStyle).toBe(typeColor(defaultTokens, 'INT'))
        }
        for (const link of scene.links) {
          const move = calls.findIndex((call) => call.method === 'moveTo' && call.args[0] === link.x1 && call.args[1] === link.y1)
          expect(move).toBeGreaterThanOrEqual(0)
          expect(paintedAfter(calls, move, 'stroke')?.globalAlpha).toBeCloseTo(alpha)
        }
      }
    }
  })

  it('a hovered reroute reveals ghost sockets left and right; unhovered paints none', () => {
    const scene = constructsScene()
    const rr = scene.reroutes.find((r) => r.id === 'rr')!
    const socketArc = (calls: PaintCall[], x: number) =>
      calls.findIndex(
        (c) => c.method === 'arc' && c.args[0] === x && c.args[1] === rr.y && c.args[2] === REROUTE_SOCKET_RADIUS,
      )
    // Unhovered: no socket circles anywhere near the junction.
    const idle = paint(scene)
    expect(socketArc(idle, rr.x - REROUTE_SOCKET_OFFSET)).toBe(-1)
    expect(socketArc(idle, rr.x + REROUTE_SOCKET_OFFSET)).toBe(-1)
    // Hovered: hollow sockets on both sides, stroked in the traced type
    // color over a canvas-background fill (they read as empty pins).
    const hovered = paintWith(scene, (r) => r.setOverlay({ hoveredReroute: 'rr' }))
    for (const dir of [-1, 1]) {
      const idx = socketArc(hovered, rr.x + dir * REROUTE_SOCKET_OFFSET)
      expect(idx, `socket at dir ${dir}`).toBeGreaterThanOrEqual(0)
      expect(paintedAfter(hovered, idx, 'fill')?.fillStyle).toBe(defaultTokens.colors.canvasBackground)
      expect(paintedAfter(hovered, idx, 'stroke')?.strokeStyle).toBe(LATENT)
      // The stem connecting dot edge to socket, in the same color.
      const stemIdx = hovered.findIndex(
        (c, i) =>
          c.method === 'moveTo' &&
          c.args[0] === rr.x + dir * REROUTE_RADIUS &&
          c.args[1] === rr.y &&
          hovered[i + 1]?.method === 'lineTo' &&
          hovered[i + 1]?.args[0] === rr.x + dir * (REROUTE_SOCKET_OFFSET - REROUTE_SOCKET_RADIUS),
      )
      expect(stemIdx, `stem at dir ${dir}`).toBeGreaterThanOrEqual(0)
      expect(paintedAfter(hovered, stemIdx, 'stroke')?.strokeStyle).toBe(LATENT)
    }
    // Hovering ANOTHER id paints nothing here.
    const other = paintWith(scene, (r) => r.setOverlay({ hoveredReroute: 'nope' }))
    expect(socketArc(other, rr.x + REROUTE_SOCKET_OFFSET)).toBe(-1)
  })

  it('a collapsed net paints endpoint tags: lead line, tag body, and the net name at both ends', () => {
    const scene = constructsScene()
    expect(scene.netStubs).toHaveLength(2)
    expect(new Set(scene.netStubs.map((s) => s.role))).toEqual(new Set(['source', 'sink']))
    const calls = paint(scene)
    for (const stub of scene.netStubs) {
      // Lead line from the pin, stroked in the net's type color. The pin
      // may also anchor noodle beziers, so require the stub's signature:
      // a horizontal lineTo straight to the tag edge right after the move.
      const edge = stub.role === 'source' ? stub.x : stub.x + stub.width
      const leadIdx = calls.findIndex(
        (c, i) =>
          c.method === 'moveTo' &&
          c.args[0] === stub.pinX &&
          c.args[1] === stub.pinY &&
          calls[i + 1]?.method === 'lineTo' &&
          calls[i + 1]?.args[0] === edge &&
          calls[i + 1]?.args[1] === stub.pinY,
      )
      expect(leadIdx, `lead for ${stub.role}`).toBeGreaterThanOrEqual(0)
      const lead = paintedAfter(calls, leadIdx, 'stroke')
      expect(lead?.strokeStyle).toBe(LATENT)
      expect(lead?.lineWidth).toBe(2)
      // Tag body + centered name.
      const tagIdx = calls.findIndex(
        (c) => c.method === 'roundRect' && c.args[0] === stub.x && c.args[1] === stub.y && c.args[2] === stub.width,
      )
      expect(tagIdx, `tag for ${stub.role}`).toBeGreaterThanOrEqual(0)
      expect(paintedAfter(calls, tagIdx, 'fill')?.fillStyle).toBe(defaultTokens.colors.widgetBackground)
      expect(
        calls.some((c) => c.method === 'fillText' && c.args[0] === 'feed' && c.args[1] === stub.x + stub.width / 2),
      ).toBe(true)
    }
  })

  it.each([
    ['warning', PROBLEM_WARNING_BADGE.color],
    ['error', ERR],
  ] as const)('a %s endpoint tag takes its problem color while a healthy tag keeps its type color', (kind, color) => {
    const base = constructsScene()
    const scene: Scene = {
      ...base,
      netStubs: base.netStubs.map((stub) =>
        stub.role === 'source' ? { ...stub, mismatch: true, mismatchKind: kind } : stub,
      ),
    }
    const source = scene.netStubs.find((stub) => stub.role === 'source')!
    const sink = scene.netStubs.find((stub) => stub.role === 'sink')!
    const calls = paint(scene)

    const leadAfter = (stub: Scene['netStubs'][number]) => {
      const edge = stub.role === 'source' ? stub.x : stub.x + stub.width
      const index = calls.findIndex((call, i) =>
        call.method === 'moveTo' && call.args[0] === stub.pinX && call.args[1] === stub.pinY &&
        calls[i + 1]?.method === 'lineTo' && calls[i + 1]?.args[0] === edge,
      )
      expect(index).toBeGreaterThanOrEqual(0)
      return paintedAfter(calls, index, 'stroke')!
    }
    expect(leadAfter(source)).toMatchObject({ strokeStyle: color, lineWidth: 3 })
    expect(leadAfter(sink)).toMatchObject({ strokeStyle: LATENT, lineWidth: 2 })

    const tagStroke = (stub: Scene['netStubs'][number]) => {
      const index = calls.findIndex((call) =>
        call.method === 'roundRect' && call.args[0] === stub.x && call.args[1] === stub.y &&
        call.args[2] === stub.width && call.args[3] === stub.height,
      )
      expect(index).toBeGreaterThanOrEqual(0)
      return paintedAfter(calls, index, 'stroke')!
    }
    expect(tagStroke(source)).toMatchObject({ strokeStyle: color, lineWidth: 2 })
    expect(tagStroke(sink)).toMatchObject({ strokeStyle: LATENT, lineWidth: 1 })
  })

})

// ---------------------------------------------------------------------------
// Boundary pseudo-node fixture: a subgraph definition whose Inputs/Outputs
// panels must render with the dashed derived-not-real border, the trailing
// hollow expose affordance, and binding noodles that advertise no grab dot.
// ---------------------------------------------------------------------------

function boundaryScene(): Scene {
  const json = {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: 'paint-boundary',
    root: 'g0',
    graphs: {
      g0: {
        id: 'g0',
        name: 'g',
        nodes: { inst: { id: 'inst', type: '#sub', values: {} } },
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 10,
      },
      sub: {
        id: 'sub',
        name: 'sub',
        nodes: {
          lat: { id: 'lat', type: 'PLAT', values: {} },
          snk: { id: 'snk', type: 'SinkLatent', values: {} },
        },
        links: {},
        nets: {},
        reroutes: {},
        boundary: {
          body: [
            { kind: 'input', id: 'image-in', binds: { kind: 'port', node: 'snk', port: 'in' } },
            { kind: 'output', id: 'image-out', binds: { kind: 'port', node: 'lat', port: 'out' } },
          ],
        },
        nextOrdinal: 10,
      },
    },
    view: {
      graphs: {
        g0: { nodes: {} },
        sub: {
          nodes: { lat: { position: { x: 700, y: 60 } }, snk: { position: { x: 300, y: 60 } } },
          boundary: { inputs: { position: { x: 40, y: 60 } }, outputs: { position: { x: 1000, y: 60 } } },
        },
      },
    },
  }
  const loaded = loadDocument(json)
  expect(
    loaded.diagnostics.filter((d) => d.severity === 'error'),
    JSON.stringify(loaded.diagnostics),
  ).toEqual([])
  const doc = loaded.document as WorkflowDocument
  return buildScene({
    document: doc,
    graphId: 'sub',
    resolve: documentResolver(doc, (t) => synthetic.get(t)),
    tokens: defaultTokens,
    measure,
    widgetMeasure,
  })
}

describe('boundary pseudo-node paint on the live renderer', () => {
  it('delivers numbered members through each fanout binding without borrowing a definition member', () => {
    const schema: NodeSchema = { type: 'Grouped', displayName: 'Grouped', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'group', id: 'items', grows: 'button', minMembers: 0, maxMembers: 4,
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, member: [
          { kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
            widget: { widgetType: 'FLOAT', options: {}, default: 0 } },
        ] }] }
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'numbered-fanout', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 100, links: {
        fiveWire: { id: 'fiveWire', from: { node: 'five', tap: 'items.item0.amount' }, to: { node: 'first', port: 'exposed.item0.amount' } },
        tenWire: { id: 'tenWire', from: { node: 'ten', tap: 'items.item0.amount' }, to: { node: 'first', port: 'exposed.item1.amount' } },
      }, nets: {}, reroutes: {}, nodes: {
        five: { id: 'five', type: 'Grouped', values: { 'items.item0.amount': 5 }, dynamic: { items: { members: ['item0'] } } },
        ten: { id: 'ten', type: 'Grouped', values: { 'items.item0.amount': 10 }, dynamic: { items: { members: ['item0'] } } },
        first: { id: 'first', type: '#detail', values: { 'exposed.item0.amount': 5, 'exposed.item1.amount': 10 },
          dynamic: { exposed: { members: ['item0', 'item1'] } } },
      } },
      detail: { id: 'detail', name: 'Detail', nextOrdinal: 100, links: {}, nets: {}, reroutes: {}, nodes: {
        sample: { id: 'sample', type: 'Grouped', values: { 'items.item0.amount': 0.9 }, dynamic: { items: { members: ['item0'] } } },
        alias: { id: 'alias', type: 'Grouped', values: {}, dynamic: { items: { members: [] } } },
      }, boundary: { body: [{ kind: 'input', id: 'exposed', binds: { kind: 'construct', node: 'sample', port: 'items' },
        alsoBinds: [{ kind: 'construct', node: 'alias', port: 'items' }] }] } },
    }, view: { graphs: {} } })
    if (!loaded.document) throw new Error(JSON.stringify(loaded.diagnostics))
    const document = loaded.document, resolve = documentResolver(document, (type) => type === schema.type ? schema : undefined)
    const scene = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure, widgetMeasure,
      occurrence: { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true },
      occurrenceView: occurrenceDynamicView(document, resolve, ['first']),
    })
    const { ctx } = recordingCtx(), renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens)
    try {
      renderer.setScene(scene)
      expect(['item1', 'item2'].map((key) => renderer.fieldCompanion('sample', `items.${key}.amount`)?.value))
        .toEqual([5, 10])
      expect(['item0', 'item1'].map((key) => renderer.fieldCompanion('alias', `items.${key}.amount`)?.value))
        .toEqual([5, 10])
      const counted: NodeSchema = { ...schema, body: schema.body.map((row) => row.kind === 'group' ? { ...row, grows: { count: '2' } } : row) }
      const local = loadDocument({ ...document, graphs: {
        root: { ...document.graphs.root!, links: {}, nodes: {
          first: { ...document.graphs.root!.nodes.first!, dynamic: {} },
        } },
        detail: { ...document.graphs.detail!, nodes: {
          sample: { ...document.graphs.detail!.nodes.sample!, dynamic: {} },
          alias: { ...document.graphs.detail!.nodes.alias!, dynamic: {} },
          driver: { id: 'driver', type: 'Grouped', values: { 'items.item0.amount': 42 } },
        }, links: { localWire: { id: 'localWire', from: { node: 'driver', tap: 'items.item0.amount' }, to: { node: 'alias', port: 'items.item0.amount' } } } },
      } }).document!
      const localResolve = documentResolver(local, (type) => type === schema.type ? counted : undefined)
      renderer.setScene(buildScene({ document: local, graphId: 'detail', resolve: localResolve, tokens: defaultTokens, measure, widgetMeasure,
        occurrence: { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true },
        occurrenceView: occurrenceDynamicView(local, localResolve, ['first']),
      }))
      const companions = occurrenceWalker(local, localResolve).sourcesOf({ graphId: 'detail', instancePath: ['first'] })
      renderer.setCompanions(Object.fromEntries([...companions].map(([node, ports]) => [node, Object.fromEntries([...ports]
        .flatMap(([port, source]) => source.kind === 'literal' ? [[port, { value: source.value }]] : []))])))
      expect(['item0', 'item1'].map((key) => renderer.fieldCompanion('sample', `items.${key}.amount`)?.value)).toEqual([5, 10])
      expect(['item0', 'item1'].map((key) => renderer.fieldCompanion('alias', `items.${key}.amount`)?.value)).toEqual([42, 10])
      const reversed = loadDocument({ ...local, graphs: { ...local.graphs, detail: { ...local.graphs.detail!, links: {
        localWire: { id: 'localWire', from: { node: 'driver', tap: 'items.item0.amount' }, to: { node: 'sample', port: 'items.item0.amount' } },
      } } } }).document!
      const reversedResolve = documentResolver(reversed, (type) => type === schema.type ? counted : undefined)
      renderer.setScene(buildScene({ document: reversed, graphId: 'detail', resolve: reversedResolve, tokens: defaultTokens, measure, widgetMeasure,
        occurrence: { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true },
        occurrenceView: occurrenceDynamicView(reversed, reversedResolve, ['first']),
      }))
      const reversedCompanions = occurrenceWalker(reversed, reversedResolve).sourcesOf({ graphId: 'detail', instancePath: ['first'] })
      renderer.setCompanions(Object.fromEntries([...reversedCompanions].map(([node, ports]) => [node, Object.fromEntries([...ports]
        .flatMap(([port, source]) => source.kind === 'literal' ? [[port, { value: source.value }]] : []))])))
      expect(['item0', 'item1'].map((key) => renderer.fieldCompanion('sample', `items.${key}.amount`)?.value)).toEqual([42, 10])
      expect(['item0', 'item1'].map((key) => renderer.fieldCompanion('alias', `items.${key}.amount`)?.value)).toEqual([5, 10])
    } finally { renderer.dispose() }
  })

  it('paints the calculated Inputs value on the inner field instead of its unused default', () => {
    const schema: NodeSchema = { type: 'Calculated', displayName: 'Calculated', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'total', type: { kind: 'concrete', name: 'INT' }, optional: false,
        automatic: { formula: '21 * 2' }, widget: { widgetType: 'INT', options: {}, default: 9 } }] }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'calculated-panel-paint', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 100 },
      detail: { id: 'detail', name: 'Detail', nodes: { sample: { id: 'sample', type: 'Calculated', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
        boundary: { body: [{ kind: 'input', id: 'result', promoted: true, binds: { kind: 'port', node: 'sample', port: 'total' } }] } },
    }, view: { graphs: { detail: { nodes: { sample: { position: { x: 500, y: 100 } } },
      boundary: { inputs: { position: { x: 50, y: 100 } } } } } } }).document!
    const scene = buildScene({ document, graphId: 'detail', resolve: documentResolver(document, (type) => type === schema.type ? schema : undefined),
      tokens: defaultTokens, measure, widgetMeasure: measureNumbers() })
    const calls = paint(scene)
    const innerText = calls.filter((call) => call.method === 'fillText' && Number(call.args[1]) >= 500).map((call) => call.args[0])
    expect(innerText).toContain('42')
    expect(innerText).not.toContain('9')
  })

  it('both panels draw dashed borders, their titles, and hollow expose-affordance pins', () => {
    const scene = boundaryScene()
    expect(scene.boundaryNodes.map((b) => b.side).sort()).toEqual(['inputs', 'outputs'])
    const calls = paint(scene)
    // The derived-not-real signal: one [5,3] dash per panel border.
    const dashes = calls.filter(
      (c) => c.method === 'setLineDash' && JSON.stringify(c.args[0]) === JSON.stringify([5, 3]),
    )
    expect(dashes.length).toBeGreaterThanOrEqual(2)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'Inputs')).toBe(true)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'Outputs')).toBe(true)
    // Every boundary panel ends with the trailing ghost pin, drawn hollow.
    for (const bn of scene.boundaryNodes) {
      const ghost = bn.layout.pins.find((p) => p.ghost === true)
      expect(ghost, `${bn.side} expose pin`).toBeDefined()
      const px = ghost!.direction === 'in' ? bn.x + PIN_INSET : bn.x + bn.layout.width - PIN_INSET
      const py = bn.y + ghost!.y + PIN_DROP
      const arcIdx = calls.findIndex(
        (c) => c.method === 'arc' && c.args[0] === px && c.args[1] === py && c.args[2] === defaultTokens.pinRadius,
      )
      expect(arcIdx, `${bn.side} expose arc`).toBeGreaterThanOrEqual(0)
      const next = calls.slice(arcIdx + 1).find((c) => c.method === 'stroke' || c.method === 'fill')
      expect(next?.method).toBe('stroke')
      expect(next?.globalAlpha).toBeCloseTo(0.45)
    }
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'expose input...')).toBe(true)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'expose output...')).toBe(true)
  })

})

describe('wire dashes', () => {
  // Dashed means only "may carry nothing" or "carries nothing".
  const maybeDash = [...canvasPaintTokens.dash.maybeAbsentLink.world]
  const curveFrom = (calls: PaintCall[], x: number, y: number): PaintCall => {
    const move = calls.findIndex((call) => call.method === 'moveTo' && call.args[0] === x && call.args[1] === y)
    expect(move).toBeGreaterThanOrEqual(0)
    return calls.slice(move).find((call) => call.method === 'bezierCurveTo')!
  }
  const linkTarget = (): string => {
    const to = fixtureScene('clean').links.find((candidate) => candidate.id === 'good')!.to
    if (to.kind !== 'port') throw new Error('fixture wire must end at a node')
    return to.node
  }
  const wire = (over: Partial<Scene['links'][number]>, modes: Readonly<Record<string, 'muted' | 'bypassed'>> = {}) => {
    const scene = fixtureScene('clean')
    const link = scene.links.find((candidate) => candidate.id === 'good')!
    const from = nodeOf(scene, 'lat')
    const pin = from.layout.pins.find((candidate) => candidate.direction === 'out')!
    const calls = paint({
      ...scene,
      nodes: scene.nodes.map((node) => {
        const mode = modes[node.id]
        return mode === undefined ? node : { ...node, node: { ...node.node, mode } }
      }),
      links: scene.links.map((candidate) => candidate === link ? { ...candidate, ...over } : candidate),
    })
    return curveFrom(calls, from.x + from.layout.width, from.y + pin.y)
  }

  it('draws an ordinary wire solid and a wire that may carry nothing dashed', () => {
    expect(wire({}).lineDash).toEqual([])
    expect(wire({ maybeAbsent: true }).lineDash).toEqual(maybeDash)
  })

  it('draws a retained inactive wire dashed and faded', () => {
    const curve = wire({ dimmed: true })
    expect(curve.lineDash).toEqual(maybeDash)
    expect(curve.globalAlpha).toBeCloseTo(canvasPaintTokens.widget.inactiveOpacity)
  })

  it('fades the input pin a muted node\'s wire enters, and no other input pin', () => {
    const scene = fixtureScene('clean')
    const link = scene.links.find((candidate) => candidate.id === 'good')!
    if (link.to.kind !== 'port') throw new Error('fixture wire must end at a node')
    const target = nodeOf(scene, link.to.node)
    const pin = target.layout.pins.find((candidate) => candidate.direction === 'in' && candidate.portId === (link.to as { port: string }).port)!
    const at = { x: target.x, y: target.y + pin.y }
    const pinAlpha = (over: Partial<Scene['links'][number]>) => {
      const calls = paint({ ...scene, links: scene.links.map((candidate) => candidate === link ? { ...candidate, ...over } : candidate) })
      // The pin sits on the node's edge, nudged at most a pixel for crisp edges.
      const outline = calls.findIndex((call) => call.method === 'arc' && Math.abs(Number(call.args[0]) - at.x) <= 1 && Math.abs(Number(call.args[1]) - at.y) <= 1)
      expect(outline).toBeGreaterThanOrEqual(0)
      return calls[outline]!.globalAlpha
    }
    const plain = pinAlpha({})
    expect(pinAlpha({ sourceMuted: true })).toBeCloseTo(plain * canvasPaintTokens.node.modeOpacity)
    expect(pinAlpha({ dimmed: true })).toBeCloseTo(plain)
    expect(pinAlpha({ maybeAbsent: true })).toBeCloseTo(plain)
  })

  it('draws a wire out of a muted node at that node\'s opacity, in its type\'s color, with no dashes of its own', () => {
    const plain = wire({})
    const maybe = wire({ maybeAbsent: true })
    const muted = wire({ sourceMuted: true })
    expect(muted.globalAlpha).toBeCloseTo(plain.globalAlpha * canvasPaintTokens.node.modeOpacity)
    expect(muted.strokeStyle).toBe(plain.strokeStyle)
    expect(muted.lineDash).toEqual([])
    const mutedMaybe = wire({ sourceMuted: true, maybeAbsent: true })
    expect(mutedMaybe.lineDash).toEqual(maybeDash)
    expect(mutedMaybe.globalAlpha).toBeCloseTo(maybe.globalAlpha * canvasPaintTokens.node.modeOpacity)
  })

  it('does not fade a wire into a muted or bypassed node, or out of a bypassed one', () => {
    const plain = wire({})
    for (const modes of [{ lat: 'bypassed' }, { [linkTarget()]: 'muted' }, { [linkTarget()]: 'bypassed' }] as const) {
      const curve = wire({}, modes)
      expect([curve.lineDash, curve.globalAlpha], JSON.stringify(modes)).toEqual([plain.lineDash, plain.globalAlpha])
    }
  })

  it('draws a dragged wire solid, while a group being resized keeps its dashed outline', () => {
    const scene = emptyScene({ groups: [{ id: 'g', title: 'g', x: 100, y: 200, width: 400, height: 100 }] })
    const calls = paintWith(scene, (renderer) => renderer.setOverlay({
      ghostLink: { x1: 10, y1: 20, x2: 300, y2: 60, typeName: 'IMAGE' },
      ghostLinks: [{ x1: 10, y1: 400, x2: 300, y2: 460, typeName: 'IMAGE' }],
      groupResizeGhost: { groupId: 'g', x: 100, y: 200, width: 450, height: 120 },
    }))
    expect(curveFrom(calls, 10, 20).lineDash).toEqual([])
    expect(curveFrom(calls, 10, 400).lineDash).toEqual([])
    const outline = calls.find((call) => call.method === 'roundRect' && call.args[0] === 100 && call.args[2] === 450)
    expect(outline?.lineDash.length).toBeGreaterThan(0)
  })
})

describe('presence paint (remote participants)', () => {
  const CURSOR_COLOR = 'hsl(200 70% 55%)'
  const actor = (over: Partial<PresenceActor> = {}): PresenceActor => ({
    id: 'remote-1', label: 'remote', color: CURSOR_COLOR, selection: new Set<string>(), ...over,
  })

  it('paints a selection ring in the actor color around each selected node, outside the local halo', () => {
    const scene = fixtureScene('clean')
    const n = scene.nodes.find((node) => node.id === 'img')
    if (n === undefined) throw new Error('fixture node missing')
    const calls = paintWith(scene, (r) => r.setPresence([actor({ selection: new Set(['img']) })]))
    const ringIdx = calls.findIndex(
      (c) => c.method === 'roundRect' && c.args[0] === n.x - 7 && c.args[1] === n.y - 7 && c.args[2] === n.layout.width + 14,
    )
    expect(ringIdx).toBeGreaterThanOrEqual(0)
    const stroke = paintedAfter(calls, ringIdx, 'stroke')
    expect(stroke?.strokeStyle).toBe(CURSOR_COLOR)
    expect(stroke?.lineWidth).toBe(2)
    // No ring around unselected nodes.
    const other = scene.nodes.find((node) => node.id === 'lat')
    if (other === undefined) throw new Error('fixture node missing')
    expect(calls.some((c) => c.method === 'roundRect' && c.args[0] === other.x - 7 && c.args[1] === other.y - 7)).toBe(false)
  })

  it('paints the cursor at its world position with the label, filled in the actor color', () => {
    const calls = paintWith(fixtureScene('clean'), (r) =>
      r.setPresence([actor({ cursor: { x: 111, y: 222 } })]))
    expect(calls.some((c) => c.method === 'translate' && c.args[0] === 111 && c.args[1] === 222)).toBe(true)
    expect(calls.some((c) => c.method === 'fill' && c.fillStyle === CURSOR_COLOR)).toBe(true)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'remote')).toBe(true)
  })

  it('setPresence([]) clears every presence mark', () => {
    const calls = paintWith(fixtureScene('clean'), (r) => {
      r.setPresence([actor({ cursor: { x: 50, y: 60 }, selection: new Set(['img']) })])
      r.setPresence([])
    })
    expect(calls.some((c) => c.strokeStyle === CURSOR_COLOR || c.fillStyle === CURSOR_COLOR)).toBe(false)
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === 'remote')).toBe(false)
  })

  it('paints a remote presence noodle from its semantic port origin in the actor color', () => {
    const scene = fixtureScene('clean')
    const node = scene.nodes.find((candidate) => candidate.id === 'img')
    const pin = node?.layout.pins.find((candidate) => candidate.direction === 'out' && candidate.widgetTap !== true)
    if (node === undefined || pin === undefined) throw new Error('fixture output pin missing')
    const calls = paintWith(scene, (renderer) => renderer.setPresence([actor({
      link: {
        origin: { kind: 'port', node: node.id, port: pin.portId, side: 'out' },
        cursor: { x: node.x + node.layout.width + 100, y: node.y + pin.y + 40 },
      },
    })]))
    const move = calls.findIndex((call) =>
      call.method === 'moveTo' && call.args[0] === node.x + node.layout.width && call.args[1] === node.y + pin.y,
    )
    expect(move).toBeGreaterThanOrEqual(0)
    const stroke = paintedAfter(calls, move, 'stroke')
    expect(stroke?.strokeStyle).toBe(CURSOR_COLOR)
    expect(stroke?.globalAlpha).toBeCloseTo(0.55)
    // Solid: a dashed wire means only that it may carry nothing.
    expect(stroke?.lineDash).toEqual([])
  })

  it('an in-progress remote drag paints a dashed ghost at the offset; the real node stays put', () => {
    const scene = fixtureScene('clean')
    const n = scene.nodes.find((node) => node.id === 'img')
    const other = scene.nodes.find((node) => node.id === 'lat')
    if (n === undefined || other === undefined) throw new Error('fixture node missing')
    const calls = paintWith(scene, (r) =>
      r.setPresence([actor({ drag: new Map([['img', { dx: 40, dy: 25 }]]) })]))
    const ghostIdx = calls.findIndex(
      (c) =>
        c.method === 'roundRect' &&
        c.args[0] === n.x + 40 && c.args[1] === n.y + 25 &&
        c.args[2] === n.layout.width && c.args[3] === n.layout.height,
    )
    expect(ghostIdx).toBeGreaterThanOrEqual(0)
    const stroke = paintedAfter(calls, ghostIdx, 'stroke')
    expect(stroke?.strokeStyle).toBe(CURSOR_COLOR)
    expect(stroke?.globalAlpha).toBeCloseTo(0.55)
    // Dashed: the ghost dash is set inside its own save/restore scope, so
    // nothing painted after the scope can inherit it.
    const dashes = calls.slice(0, ghostIdx).map((c, i) => (c.method === 'setLineDash' ? i : -1)).filter((i) => i >= 0)
    const dashIdx = dashes[dashes.length - 1] ?? -1
    expect(calls[dashIdx]?.args).toEqual([[6, 4]])
    expect(calls.slice(dashIdx, ghostIdx).some((c) => c.method === 'restore')).toBe(false) // same scope
    expect(calls.slice(ghostIdx).some((c) => c.method === 'restore')).toBe(true) // scope closes
    // The REAL node still paints at its scene position (presence never moves layout).
    expect(calls.some((c) => c.method === 'roundRect' && c.args[0] === n.x && c.args[1] === n.y)).toBe(true)
    // Nodes outside the drag map get no ghost.
    expect(calls.some(
      (c) => c.method === 'roundRect' && c.args[0] === other.x + 40 && c.args[1] === other.y + 25,
    )).toBe(false)
  })

  it('paints a remotely-selected reroute halo in the actor color', () => {
    const scene = constructsScene()
    const reroute = scene.reroutes.find((r) => r.id === 'rr')
    if (reroute === undefined) throw new Error('fixture reroute missing')
    const calls = paintWith(scene, (r) =>
      r.setPresence([actor({ rerouteSelection: new Set(['rr']) })]))
    const haloIdx = calls.findIndex(
      (c) => c.method === 'arc' && c.args[0] === reroute.x && c.args[1] === reroute.y && c.args[2] === REROUTE_RADIUS + 6,
    )
    expect(haloIdx).toBeGreaterThanOrEqual(0)
    const stroke = paintedAfter(calls, haloIdx, 'stroke')
    expect(stroke?.strokeStyle).toBe(CURSOR_COLOR)
    expect(stroke?.lineWidth).toBe(2)
    expect(stroke?.globalAlpha).toBeCloseTo(0.9)
  })

  it('coexists across actors and preserves node presence alongside reroutes', () => {
    const scene = constructsScene()
    const node = scene.nodes.find((n) => n.id === 'lat')
    const reroute = scene.reroutes.find((r) => r.id === 'rr')
    if (node === undefined || reroute === undefined) throw new Error('fixture entity missing')
    const otherColor = 'hsl(20 70% 55%)'
    const calls = paintWith(scene, (r) => r.setPresence([
      actor({ id: 'remote-2', color: otherColor, rerouteSelection: new Set(['rr']) }),
      actor({ selection: new Set(['lat']), rerouteSelection: new Set(['rr']) }),
    ]))
    const nodeRing = calls.findIndex(
      (c) => c.method === 'roundRect' && c.args[0] === node.x - 7 && c.args[1] === node.y - 7,
    )
    expect(paintedAfter(calls, nodeRing, 'stroke')?.strokeStyle).toBe(CURSOR_COLOR)
    const rerouteHalos = calls
      .map((c, i) => c.method === 'arc' && c.args[0] === reroute.x && c.args[1] === reroute.y &&
        (c.args[2] === REROUTE_RADIUS + 6 || c.args[2] === REROUTE_RADIUS + 9) ? i : -1)
      .filter((i) => i >= 0)
    expect(rerouteHalos).toHaveLength(2)
    const colorsByRadius = new Map(rerouteHalos.map((i) => [calls[i]?.args[2], paintedAfter(calls, i, 'stroke')?.strokeStyle]))
    expect(colorsByRadius.get(REROUTE_RADIUS + 6)).toBe(CURSOR_COLOR)
    expect(colorsByRadius.get(REROUTE_RADIUS + 9)).toBe(otherColor)
  })
})

describe('an editor row fed a value known before a run', () => {
  // Stand-ins for the widgets package's views, drawing what they draw: a
  // curve's square, its point count and how its points are joined; a frame's name.
  const views: readonly WidgetView[] = [
    {
      id: 'core.curve', kind: 'CURVE', isCompatible: () => true, measure: () => ({ rows: 2 }),
      drawCompact: (scene, value) => {
        const points = (value as { points?: unknown[] } | null)?.points
        scene.rect(0, 0, 1, 2, { role: 'curveSketch', samples: [], points: [], held: [] })
        scene.text(1, 0, `${points?.length ?? 0} points`, { role: 'widgetValue', align: 'right', width: 1 })
        if (points !== undefined) scene.text(0, 1, 'Monotone cubic', { role: 'curveJoin' })
      },
    },
    {
      id: 'core.webcam', kind: 'WEBCAM', isCompatible: () => true, measure: () => ({ rows: 1 }),
      drawCompact: (scene) => scene.text(1, 0, 'No frame yet', { role: 'widgetValue', align: 'right', width: 1, placeholder: true }),
    },
  ]
  const kindOf = (type: string): WidgetKind => ({
    type, valueSchema: { version: 1, validate: (v): v is Json => v !== undefined }, defaultValue: () => null, validate: () => [], defaultView: () => views.find((view) => view.kind === type)!.id,
  })
  const registry: WidgetRegistry = {
    registerKind: () => () => {}, registerView: () => () => {}, registerEditor: () => () => {}, registerPreviewRenderer: () => () => {},
    kind: (type) => views.some((view) => view.kind === type) ? kindOf(type) : undefined,
    viewsFor: (type) => views.filter((view) => view.kind === type),
    editorFor: () => undefined, previewRendererFor: () => undefined,
  }
  const editorMeasure: WidgetMeasure = Object.assign((spec: WidgetSpec) => {
    const view = views.find((candidate) => candidate.kind === spec.widgetType)
    return view === undefined ? { viewId: 'core.line', rows: 1 } : viewMeasure(view, spec)
  }, { representations: builtInWidgetLooks })
  const curve: Json = { interpolation: 'monotone_cubic', points: [{ position: 0, value: 0 }, { position: 0.4, value: 0.6 }, { position: 1, value: 1 }] }
  const frame: Json = { name: 'webcam.png', mediaType: 'image/png' }

  const paintFed = (exampleId: string, key: string, companion: CompanionDisplay, named: { text?: string }) => {
    const { view: _unfolded, summaries: _summaries, ...example } = inNodeEditorExamples.find((item) => item.id === exampleId)!
    const scene = createInNodeEditorScene(defaultTokens, measure, editorMeasure, example, { x: 0, y: 0 })
    const { ctx, calls } = recordingCtx()
    const renderer = new CanvasRenderer(fakeCanvas(ctx), defaultTokens, createRegistryPainter(registry))
    renderer.setScene(scene)
    // The host shows the wire's value as a companion and summarizes the editor row from it.
    renderer.setCompanions({ [example.id]: { [key]: companion } })
    renderer.setEditorSummaries({ [example.id]: { [key]: { ...named, value: companion.value } } })
    renderer.renderNow()
    renderer.dispose()
    return calls
  }

  it.each([
    ['curve-folded-wired-before', 'curve', curve, {}, '3 points'],
    ['webcam-wired-before', 'image', frame, { text: 'webcam.png' }, 'webcam.png'],
  ] as const)('%s with a value known exactly reads as the row does after a run', (exampleId, key, value, named, shown) => {
    // A Primitive or a widget tap gives a value known exactly.
    const calls = paintFed(exampleId, key, { value }, named)
    const text = calls.find((call) => call.method === 'fillText' && call.args[0] === shown)
    expect(text).toBeDefined()
    expect(text!.font.startsWith('italic')).toBe(false)
    expect(text!.fillStyle).toBe(defaultTokens.colors.value)
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'Monotone cubic')).toBe(key === 'curve')
  })

  it('draws a locally computed editor value as it does after a run', () => {
    const calls = paintFed('curve-folded-wired-before', 'curve', { value: curve, state: 'estimate' }, {})
    const text = calls.find((call) => call.method === 'fillText' && String(call.args[0]).endsWith('3 points'))
    expect(text?.font.startsWith('italic')).toBe(false)
    expect(text?.fillStyle).toBe(defaultTokens.colors.value)
    expect(calls.some((call) => call.method === 'fillText' && call.args[0] === 'Monotone cubic')).toBe(true)
  })
})
