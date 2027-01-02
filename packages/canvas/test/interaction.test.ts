/**
 * InteractionController depends on a real canvas, DOM pointer capture, and a
 * renderer. There is no interaction event harness in this package, so keep
 * modifier precedence covered through the pure decision used by pointerdown.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  asNodeId, asPortId, compile, coreCommandRegistry, createTransactionBuilder, deriveBoundarySchema, documentResolver, DocumentStore, executeCommand, loadDocument, occurrenceDynamicView,
  lifecycleFlattenFingerprint, parseDinksterSchema, planFlattenBoundaryRoutes, planOccurrenceLinkCommand, type DinksterWireSchema,
  planClipboardPaste, serializeSelection,
  type CommandInvocation, type Json, type JsonObject, type NodeSchema, type TypeExpr, type WorkflowDocument,
  boundaryOf,
  boundaryItems,
  builtInWidgetLooks,
} from '@dinkster/core'
import { InteractionController, commandForScene, connectivityRangeSelection, resizedNodeBounds, type CanvasHoverTarget, type InteractionHost, type LinkDropContext } from '../src/interaction.js'
import { subgraphMarkRect } from '../src/registry-painter.js'
import { hitTestBoundaryPin, PIN_HIT_RADIUS } from '../src/hit.js'
import { BOUNDARY_ADD_SLOT, layoutNode, memberAt, sectionSubgraphMarkRect, type LayoutRow } from '../src/layout.js'
import { CanvasRenderer, dropTargetKey, previewSurfaceAffordanceRect, widgetRowAffordanceRect, type RendererLensCapabilities } from '../src/renderer.js'
import { buildScene, groupItemGeometry, nodesInGroup, replacementInputType, REROUTE_SOCKET_OFFSET, scenesEqual, type Scene, type SceneNode } from '../src/scene.js'
import { layoutNodeBadges, SUBGRAPH_BADGE } from '../src/badges.js'
import { canvasPaintTokens, defaultTokens } from '../src/tokens.js'
import type { ToolboxLayout } from '../src/toolbox.js'
import { boundarySample, resolveBoundarySample } from '../../core/test/fixtures/boundary-sample.js'
import { historicalSchemas } from './historical-schemas.js'
import { planNodeDrop } from '../src/node-drop.js'
import { measureNumbers, numberRow } from './number-row.js'

function interactionHarness(
  scene: Scene,
  hostOverrides: Partial<InteractionHost> = {},
  badges: Record<string, readonly any[]> = {},
  toolbox?: ToolboxLayout | (() => ToolboxLayout | undefined),
  lensCapabilities: RendererLensCapabilities = {},
) {
  const listeners = new Map<string, (event: any) => void>()
  const windowListeners = new Map<string, (event: any) => void>()
  const sceneReplacedListeners: Array<(scene: Scene) => void> = []
  const capturedPointers = new Set<number>()
  const setPointerCapture = vi.fn((pointerId: number) => capturedPointers.add(pointerId))
  const releasePointerCapture = vi.fn((pointerId: number) => {
    capturedPointers.delete(pointerId)
    // Browsers synchronously report capture loss, including during cleanup.
    listeners.get('lostpointercapture')?.({ pointerId })
  })
  const canvas = {
    style: {},
    addEventListener: (name: string, listener: (event: any) => void) => listeners.set(name, listener),
    removeEventListener: () => undefined,
    setPointerCapture,
    hasPointerCapture: (pointerId: number) => capturedPointers.has(pointerId),
    releasePointerCapture,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  } as unknown as HTMLCanvasElement
  const overlays: unknown[] = []
  let overlay: Record<string, unknown> = {}
  let viewportOffset = { x: 0, y: 0 }
  let viewportScale = 1
  let currentScene = scene
  const renderer = {
    getScene: () => currentScene,
    measureWidgetText: (text: string) => text.length * 6,
    toWorld: (x: number, y: number) => ({ x: x / viewportScale + viewportOffset.x, y: y / viewportScale + viewportOffset.y }),
    getViewport: () => ({ x: -viewportOffset.x * viewportScale, y: -viewportOffset.y * viewportScale, scale: viewportScale }),
    getDetailLevel: () => viewportScale < 0.5 ? 'overview' : viewportScale < 0.75 ? 'content' : 'controls',
    getWireStyle: () => 'curves',
    setViewport: vi.fn(),
    cancelViewportAnimation: () => undefined,
    setViewportGesture: () => undefined,
    setScene: (next: Scene) => {
      currentScene = next
      for (const listener of sceneReplacedListeners) listener(next)
    },
    getToolboxLayout: () => typeof toolbox === 'function' ? toolbox() : toolbox,
    getBadges: () => badges,
    getNodeBadgeLayout: (node: SceneNode) => layoutNodeBadges(node, badges[node.id] ?? [], { tokens: defaultTokens }),
    getLensCapabilities: () => lensCapabilities,
    getDesignTokens: () => defaultTokens,
    textBoxScroll: () => undefined,
    widgetRowStepperZone: () => defaultTokens.rowGeometry.stepperZone,
    widgetContentWidth: (node: SceneNode, row: Extract<LayoutRow, { kind: 'widget' }>) =>
      CanvasRenderer.prototype.widgetContentWidth.call({ tokens: defaultTokens, lensCapabilities } as unknown as CanvasRenderer, node, row),
    widgetPaintState: (node: SceneNode, row: Extract<LayoutRow, { kind: 'widget' }>, driven?: { readonly value?: Json }) => ({
      value: row.derivedValue ?? node.node.values[row.valueKey],
      ...(driven?.value === undefined ? {} : { companion: { value: driven.value } }),
      connected: driven !== undefined,
    }),
    getOverlay: () => overlay,
    getLineListLayout: () => CanvasRenderer.prototype.getLineListLayout.call({
      scene: currentScene, overlay, tokens: defaultTokens,
      canvas: { getContext: () => ({ save() {}, restore() {}, measureText: (text: string) => ({ width: text.length * 6 }) }) },
    } as unknown as CanvasRenderer),
    setOverlay: (next: Record<string, unknown>) => {
      overlay = next
      overlays.push(next)
    },
    onSceneReplaced: (listener: (scene: Scene) => void) => {
      sceneReplacedListeners.push(listener)
      return () => undefined
    },
  } as unknown as CanvasRenderer
  const dispatched: unknown[] = []
  const host: InteractionHost = {
    dispatch: (invocation) => { dispatched.push(invocation); return { ok: true } },
    ...hostOverrides,
  }
  vi.stubGlobal('window', {
    addEventListener: (name: string, listener: (event: any) => void) => windowListeners.set(name, listener),
    removeEventListener: () => undefined,
  })
  vi.stubGlobal('HTMLElement', class {})
  const controller = new InteractionController(canvas, renderer, host)
  const fire = (name: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
    listeners.get(name)?.({
      type: name, clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: '',
      shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
      timeStamp: 0, target: canvas,
      preventDefault: () => undefined, ...extra,
    })
  const fireWindow = (name: string, extra: Record<string, unknown> = {}) =>
    windowListeners.get(name)?.({
      type: name, clientX: 0, clientY: 0, button: 0, pointerId: 1, pointerType: '',
      shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
      timeStamp: 0, target: {}, preventDefault: () => undefined, ...extra,
    })
  const swapScene = (next: Scene) => { currentScene = next }
  const clickSocket = (x: number, y: number, modifiers: Partial<MouseEvent> = {}) => {
    fire('pointermove', x, y, { pointerType: 'mouse', buttons: 0 })
    fire('pointerdown', x, y, { pointerType: 'mouse', buttons: 1, ...modifiers })
    fire('pointerup', x, y, { pointerType: 'mouse', buttons: 0, ...modifiers })
  }
  const replaceScene = (next: Scene) => {
    currentScene = next
    for (const l of sceneReplacedListeners) l(next)
  }
  return {
    controller, renderer, fire, fireWindow, clickSocket, dispatched, overlays, replaceScene, swapScene,
    setViewportOffset: (x: number, y: number) => { viewportOffset = { x, y } },
    setViewportTransform: (x: number, y: number, scale: number) => { viewportOffset = { x, y }; viewportScale = scale },
    setPointerCapture, releasePointerCapture,
  }
}

it.each(['click', 'drag'])('revives a kept list input through the frame or entered wall with one Undo and Redo (%s)', (mode) => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const list: TypeExpr = { kind: 'list', element: image }
  const schema: NodeSchema = { type: 'List', displayName: 'List', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'list', type: list, optional: false }, { kind: 'output', id: 'result', type: list }] }
  for (const entered of [false, true]) for (const reverse of [false, true]) {
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'revive-list', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
        use: { id: 'use', type: '#body', values: {} }, source: { id: 'source', type: 'List', values: {} },
      }, links: { feed: { id: 'feed', from: { node: 'source', port: 'result' }, to: { node: 'use', port: 'list' } } } },
      body: { id: 'body', name: 'Body', keepUnusedPins: true, nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
        old: { id: 'old', type: 'List', values: {} }, fresh: { id: 'fresh', type: 'List', values: {} },
      }, boundary: { body: [{ kind: 'input', id: 'list', binds: { kind: 'port', node: 'old', port: 'list' } }] } },
    }, view: { graphs: {
      root: { nodes: { use: { position: { x: 400, y: 100 }, frame: { open: true } }, source: { position: { x: 0, y: 100 } } } },
      body: { nodes: { old: { position: { x: 100, y: 100 } }, fresh: { position: { x: 350, y: 300 } } } },
    } } }).document!
    const resolve = () => schema
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    expect(store.dispatch({ command: 'node.remove', params: { graphId: 'body', nodeIds: ['old'] } }).ok).toBe(true)
    const before = store.doc
    const sceneOf = () => buildScene({ document: store.doc, graphId: entered ? 'body' : 'root',
      resolve: documentResolver(store.doc, resolve), tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers(),
      ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true } } : {}),
    })
    const scene = sceneOf()
    const wall = entered ? scene.boundaryNodes.find((node) => node.side === 'inputs')! : scene.nodes.find((node) => node.id === 'use')!
    const wallPin = wall.layout.pins.find((pin) => pin.portId === 'list')!
    if (!entered) expect(wallPin.kept).toBeDefined()
    const target = scene.nodes.find((node) => node.id === 'fresh' || node.source?.nodeId === 'fresh')!
    const input = target.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'list')!
    const a = { x: wall.x + (entered ? wall.layout.width : wallPin.innerX ?? wallPin.x ?? 0), y: wall.y + wallPin.y }
    const b = { x: target.x + (input.x ?? 0), y: target.y + input.y }
    const harness = interactionHarness(scene, { dispatch: (invocation) => {
      const result = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      return result
    } })
    const [start, end] = reverse ? [b, a] : [a, b]
    if (mode === 'click') {
      harness.clickSocket(start.x, start.y)
      expect(store.doc).toEqual(before)
      harness.clickSocket(end.x, end.y)
    } else {
      harness.fire('pointerdown', start.x, start.y)
      harness.fire('pointermove', end.x, end.y)
      harness.fire('pointerup', end.x, end.y)
    }
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')[0]!.binds, `${entered}/${reverse}`).toEqual({ kind: 'port', node: 'fresh', port: 'list' })
    expect(store.doc.graphs.root).toEqual(before.graphs.root)
    const after = store.doc
    const live = sceneOf()
    const pin = entered ? live.boundaryNodes.find((node) => node.side === 'inputs')!.layout.pins.find((pin) => pin.portId === 'list')!
      : live.nodes.find((node) => node.id === 'use')!.layout.pins.find((pin) => pin.portId === 'list')!
    expect(pin.kept).toBeUndefined()
    expect(live.links.filter((link) => link.dimmed)).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(after)
    harness.controller.dispose()
  }
})

it('returns moved wires from refusing pins and still detaches on empty canvas', () => {
  const int = { kind: 'concrete', name: 'INT' } as const
  const image = { kind: 'concrete', name: 'IMAGE' } as const
  const schema: NodeSchema = { type: 'Ports', displayName: 'Ports', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: int },
      { kind: 'input', id: 'radius', type: int, optional: false },
      { kind: 'input', id: 'image', type: image, optional: false }] }
  for (const view of ['bare', 'open', 'entered', 'closed'] as const) {
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'refused-move', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
          source: { id: 'source', type: 'Ports', values: {} },
          sink: { id: 'sink', type: view === 'bare' ? 'Ports' : '#body', values: {} },
          preview: { id: 'preview', type: 'Ports', values: {} },
        }, links: { wire: { id: 'wire', from: { node: 'source', port: 'out' }, to: { node: 'sink', port: 'radius' } } }, nets: {}, reroutes: {} },
        body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: {
          inner: { id: 'inner', type: 'Ports', values: {} },
          preview: { id: 'preview', type: 'Ports', values: {} },
        }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'input', id: 'radius', binds: { kind: 'port', node: 'inner', port: 'radius' } },
        ] } },
      },
      view: { graphs: {
        root: { nodes: { source: { position: { x: 40, y: 100 } },
          sink: { position: { x: 400, y: 100 }, ...(view === 'open' ? { frame: { open: true } } : {}) },
          preview: { position: { x: 1100, y: 100 } } } },
        body: { nodes: { inner: { position: { x: 100, y: 100 } }, preview: { position: { x: 500, y: 100 } } } },
      } },
    })
    expect(loaded.diagnostics).toEqual([])
    const resolve = () => schema
    const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const scene = buildScene({ document: store.doc, graphId: view === 'entered' ? 'body' : 'root',
      resolve: documentResolver(store.doc, resolve), tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers() })
    const host: Partial<InteractionHost> = {
      dispatch: (invocation) => store.dispatch(commandForScene(scene, invocation, store.doc)),
      dispatchOccurrenceMutation: (intent) => store.dispatch(planOccurrenceLinkCommand(store.doc, resolve, {
        ...intent, command: `occurrence.link.${intent.kind}`,
      })!.invocation),
    }
    const wire = view === 'open' || view === 'entered'
      ? scene.links.find((link) => link.boundary && link.to.kind === 'port' && link.to.port === 'radius')!
      : scene.links.find((link) => link.id === 'wire')!
    expect(wire, view).toBeDefined()
    const preview = scene.nodes.find((node) => node.id === 'preview')!
    const wrongType = preview.layout.pins.find((pin) => pin.portId === 'image')!
    const wrongDirection = preview.layout.pins.find((pin) => pin.direction === 'out')!
    const before = store.doc
    for (const target of [
      { x: preview.x, y: preview.y + wrongType.y },
      { x: preview.x + preview.layout.width, y: preview.y + wrongDirection.y },
    ]) {
      const harness = interactionHarness(scene, host)
      harness.fire('pointerdown', wire.x2, wire.y2)
      harness.fire('pointermove', target.x, target.y)
      harness.fire('pointerup', target.x, target.y)
      expect(store.doc, view).toBe(before)
      expect(store.undo(), view).toBe(false)
      harness.controller.dispose()
    }
    const empty = interactionHarness(scene, host)
    empty.fire('pointerdown', wire.x2, wire.y2)
    empty.fire('pointermove', 1600, 800)
    empty.fire('pointerup', 1600, 800)
    expect(store.doc, view).not.toBe(before)
    expect(store.undo(), view).toBe(true)
    expect(store.doc, view).toEqual(before)
    empty.controller.dispose()
  }
})

it('refuses a fresh record wire at an unconnected field pin but stays silent away from pins', () => {
  const integer = { kind: 'concrete', name: 'INT' } as const
  const record = { kind: 'record', name: 'settings', fields: [{ id: 'seed', name: 'seed', type: integer, optional: false }] } as const
  const schemas: Record<string, NodeSchema> = {
    Source: { type: 'Source', displayName: 'Settings', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'settings', type: record }] },
    Sink: { type: 'Sink', displayName: 'Seed', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'seed', type: integer, optional: false, widget: { widgetType: 'INT', options: {} } }] },
  }
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'fresh-field-refusal', root: 'root',
    graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 2, nodes: {
      source: { id: 'source', type: 'Source', values: {} }, sink: { id: 'sink', type: 'Sink', values: {} },
    }, links: {}, nets: {}, reroutes: {} } },
    view: { graphs: { root: { nodes: { source: { position: { x: 100, y: 100 } }, sink: { position: { x: 500, y: 200 } } } } } },
  })
  const resolve = (type: string) => schemas[type]
  const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
    () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const before = store.doc
  const scene = buildScene({ document: before, graphId: 'root', resolve, tokens: defaultTokens,
    measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const source = scene.nodes.find((node) => node.id === 'source')!
  const sink = scene.nodes.find((node) => node.id === 'sink')!
  const output = source.layout.pins.find((pin) => pin.direction === 'out')!
  const input = sink.layout.pins.find((pin) => pin.direction === 'in')!
  const start = { x: source.x + source.layout.width, y: source.y + output.y }
  for (const target of ['pin', 'body', 'empty'] as const) {
    const refused: Parameters<NonNullable<InteractionHost['onLinkTypeRefused']>>[0][] = []
    const harness = interactionHarness(scene, {
      dispatch: (invocation) => store.dispatch(invocation),
      onLinkTypeRefused: (context) => { refused.push(context) },
    })
    const end = target === 'pin' ? { x: sink.x, y: sink.y + input.y }
      : target === 'body' ? { x: sink.x + sink.layout.width / 2, y: sink.y + sink.layout.headerHeight / 2 }
      : { x: 900, y: 700 }
    harness.fire('pointermove', start.x, start.y)
    harness.fire('pointerdown', start.x, start.y)
    harness.fire('pointermove', end.x, end.y)
    harness.fire('pointerup', end.x, end.y)
    expect(store.doc).toBe(before)
    expect(refused).toHaveLength(target === 'pin' ? 1 : 0)
    if (target === 'pin') expect(refused[0]).toMatchObject({
      from: { node: 'source', port: 'settings' }, to: { node: 'sink', port: 'seed' }, fromType: record, toType: integer,
    })
    harness.controller.dispose()
  }
})

it('keeps a moved frame input wire when dropped on an incompatible field socket', () => {
  const image = { kind: 'concrete', name: 'IMAGE' } as const
  const float = { kind: 'concrete', name: 'FLOAT' } as const
  const schemas: Record<string, NodeSchema> = {
    Image: { type: 'Image', displayName: 'Image', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: image }] },
    Sink: { type: 'Sink', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type: image, optional: false }] },
    Float: { type: 'Float', displayName: 'Float', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: float, optional: false, widget: { widgetType: 'FLOAT', options: {} } }] },
  }
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'refused-field-move', root: 'root',
    graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
        source: { id: 'source', type: 'Image', values: {} },
        frame: { id: 'frame', type: '#body', values: {} },
        float: { id: 'float', type: 'Float', values: { value: 0 } },
      }, links: { wire: { id: 'wire', from: { node: 'source', port: 'image' }, to: { node: 'frame', port: 'image' } } }, nets: {}, reroutes: {} },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { inner: { id: 'inner', type: 'Sink', values: {} } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'input', id: 'image', binds: { kind: 'port', node: 'inner', port: 'image' } },
        ] } },
    }, view: { graphs: { root: { nodes: {
      source: { position: { x: 40, y: 100 } }, frame: { position: { x: 450, y: 100 }, frame: { open: true } },
      float: { position: { x: 40, y: 600 } },
    } } } },
  })
  expect(loaded.diagnostics).toEqual([])
  const resolve = (type: string) => schemas[type]
  const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
    () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const scene = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const wire = scene.links.find((link) => link.id === 'wire')!
  const node = scene.nodes.find((node) => node.id === 'float')!
  const pin = node.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'value')!
  const before = store.doc
  const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(commandForScene(scene, invocation, store.doc)) })
  for (const hoverBeforeRelease of [true, false]) {
    harness.fire('pointerdown', wire.x2, wire.y2)
    harness.fire('pointermove', hoverBeforeRelease ? node.x : 1700, hoverBeforeRelease ? node.y + pin.y : 900)
    harness.fire('pointerup', node.x, node.y + pin.y)
    expect(store.doc).toBe(before)
    expect(store.undo()).toBe(false)
  }
  harness.fire('pointerdown', wire.x2, wire.y2)
  harness.fire('pointermove', 1700, 900)
  harness.fire('pointerup', 1700, 900)
  expect(store.doc).not.toBe(before)
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(before)
  harness.controller.dispose()
})

describe('field-line rail', () => {
  it.each([false, true])('folds from the full rail without changing fields or dragging (reorderable member: %s)', (member) => {
    const fields: NodeSchema['body'] = [{ kind: 'row', rows: ['first', 'last'].map((id) => ({ kind: 'input', id,
      type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } })) }]
    const schema: NodeSchema = { type: 'Fields', displayName: 'Fields', category: 'test', source: 'v3', isOutputNode: false,
      body: member ? [{ kind: 'group', id: 'layers', member: fields, reorderable: true,
        keys: { kind: 'numbered', prefix: 'layer', start: 0, pad: 0 }, grows: 'button', minMembers: 2, maxMembers: 4 }] : fields,
    }
    const key = member ? 'layers.layer1.first' : 'first'
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'rail', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Fields', nextOrdinal: 2, nodes: { n1: { id: 'n1', type: 'Fields', values: { first: 7, last: 19 },
        ...(member ? { dynamic: { layers: { members: ['layer0', 'layer1'] } } } : {}) } },
        links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 20, y: 30 }, lines: { [key]: { folded: false } } } } } } },
    })
    expect(loaded.diagnostics).toEqual([])
    const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => () => schema }))
    const scene = () => buildScene({ document: store.doc, graphId: 'g0', resolve: () => schema, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const open = scene()
    const node = open.nodes[0]!
    const line = node.layout.lines!.find((line) => line.key === key)!
    const first = node.layout.rows[line.first]!
    const last = node.layout.rows[line.last]!
    const x = node.x + line.railInset! + 6
    const harness = interactionHarness(open, {
      dispatch: (invocation) => store.dispatch(invocation),
      nodeView: (node) => store.doc.view.graphs.g0?.nodes[node.id],
    })
    for (const y of [node.y + first.y + 1, node.y + last.y + last.height - 1]) {
      harness.fire('pointermove', x, y)
      expect(harness.renderer.getOverlay().hoveredLine).toEqual({ nodeId: 'n1', key })
      harness.fire('pointerdown', x, y)
      harness.fire('pointerup', x, y)
      expect(scene().nodes[0]!.layout.lines!.find((line) => line.key === key)!.folded).toBe(true)
      harness.fire('pointerdown', x, y)
      harness.fire('pointerup', x, y)
      expect(store.doc.view.graphs.g0!.nodes.n1!.lines![key]!.folded).toBe(false)
      expect(store.undo()).toBe(true)
      expect(store.undo()).toBe(true)
      expect(scene()).toEqual(open)
    }
    if (member) {
      if (first.kind !== 'widget' || first.reorder === undefined) throw new Error('expected member grip')
      expect(memberAt(node.layout, last.y + last.height / 2)?.member).toBe('layer1')
      const gripX = node.x + first.reorder.gripX
      const targetX = node.x + node.layout.width / 2
      const targetY = node.y + node.layout.rows[node.layout.lines![0]!.first]!.y - 2
      harness.fire('pointerdown', gripX, node.y + first.y + first.height / 2)
      harness.fire('pointermove', targetX, targetY)
      harness.fire('pointerup', targetX, targetY)
      expect(store.doc.graphs.g0!.nodes.n1!.dynamic).toEqual({ layers: { members: ['layer1', 'layer0'] } })
      expect(store.undo()).toBe(true)
      expect(scene()).toEqual(open)
    }
    harness.fire('pointerdown', x, node.y + first.y + 5)
    harness.fire('pointermove', x, node.y + first.y + 18)
    harness.fire('pointerup', x, node.y + first.y + 18)
    expect(scene()).toEqual(open)
    harness.fire('pointerdown', node.x + node.layout.width / 2, node.y + last.y + 12)
    harness.fire('pointerup', node.x + node.layout.width / 2, node.y + last.y + 12)
    expect(scene().nodes[0]!.layout.lines!.find((line) => line.key === key)!.folded).toBe(false)
    expect(store.doc.graphs.g0).toEqual(loaded.document!.graphs.g0)
    harness.controller.dispose()
  })
})

describe('lens widget-row affordance', () => {
  it('claims the whole row and activates without opening or editing the field', () => {
    const scene = interactionScene()
    const activateAffordance = vi.fn()
    const activateWidget = vi.fn()
    const row = scene.nodes[0]!.layout.rows[0]!
    if (row.kind !== 'widget') throw new Error('expected widget row')
    const rect = widgetRowAffordanceRect(
      scene.nodes[0]!.layout.width - row.inset * 2,
      defaultTokens.rowHeight,
    )
    const harness = interactionHarness(
      scene,
      { onWidgetRowAffordanceActivate: activateAffordance, onWidgetActivate: activateWidget },
      {},
      undefined,
      { widgetRowAffordance: () => ({ active: false, label: 'Expose in app view' }) },
    )
    const x = scene.nodes[0]!.x + row.inset + rect.x + rect.width / 2
    const y = scene.nodes[0]!.y + row.y + rect.y + rect.height / 2
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)

    expect(activateAffordance).toHaveBeenCalledOnce()
    expect(activateWidget).not.toHaveBeenCalled()
    expect(harness.dispatched).toEqual([])

    // The whole row is the target: a press on the number's plus toggles the row and edits nothing.
    const plusX = scene.nodes[0]!.x + row.inset + rect.x - 4 - defaultTokens.rowGeometry.stepperCenter
    harness.fire('pointerdown', plusX, y)
    harness.fire('pointerup', plusX, y)
    expect(harness.dispatched).toEqual([])
    expect(activateAffordance).toHaveBeenCalledTimes(2)
    expect(activateWidget).not.toHaveBeenCalled()
  })

})

describe('lens preview-surface affordance', () => {
  it('claims its preview control and activates without starting a node drag', () => {
    const base = interactionScene()
    const node = base.nodes[0]!
    const previewNode = {
      ...node,
      layout: {
        ...node.layout,
        height: 140,
        preview: { x: 10, y: 56, width: 80, height: 72 },
      },
    }
    const scene = { ...base, nodes: [previewNode, ...base.nodes.slice(1)] } as Scene
    const activate = vi.fn()
    const rect = previewSurfaceAffordanceRect(previewNode)!
    const harness = interactionHarness(
      scene,
      { onPreviewSurfaceAffordanceActivate: activate },
      {},
      undefined,
      { previewSurfaceAffordance: () => ({ active: false, label: 'Expose preview in app view' }) },
    )
    const x = previewNode.x + rect.x + rect.width / 2
    const y = previewNode.y + rect.y + rect.height / 2
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)

    expect(activate).toHaveBeenCalledOnce()
    expect(harness.dispatched).toEqual([])
  })
})

describe('preview caption row', () => {
  const withRegion = (folded: boolean, minimized: boolean, region: 'panel' | 'pending') => {
    const base = interactionScene()
    const node = base.nodes[0]!
    const previewNode = {
      ...node,
      ...(folded && !minimized ? { previewFolded: true as const } : {}),
      ...(!folded && minimized ? { minimizedPreviewOpen: true as const } : {}),
      layout: {
        ...node.layout,
        ...(minimized ? { minimized: true as const } : {}),
        height: 140,
        preview: region === 'panel'
          ? { x: 10, y: 56, width: 80, height: 72 }
          : { x: 10, y: 56, width: 80, height: 22, compact: true as const },
      },
    }
    return { scene: { ...base, nodes: [previewNode, ...base.nodes.slice(1)] } as Scene, node: previewNode }
  }

  it.each([false, true])('reverses accepted preview folds before redraw (minimized: %s)', (minimized) => {
    const shown = withRegion(minimized, minimized, 'panel')
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'preview-toggle', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Preview', nextOrdinal: 2,
        nodes: { n1: shown.node.node }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: shown.node.x, y: shown.node.y }, collapsed: minimized } } } } },
    })
    expect(loaded.diagnostics).toEqual([])
    const store = new DocumentStore(loaded.document!, coreCommandRegistry())
    const harness = interactionHarness(shown.scene, {
      dispatch: (invocation) => store.dispatch(invocation),
      nodeView: (node) => store.doc.view.graphs.g0?.nodes[node.id],
    })
    const x = shown.node.x + 50
    const y = shown.node.y + 67
    for (const folded of [!minimized, minimized, !minimized]) {
      harness.fire('pointerdown', x, y)
      harness.fire('pointerup', x, y)
      const view = store.doc.view.graphs.g0!.nodes.n1!
      expect(minimized ? view.minimizedPreviewOpen !== true : view.previewFolded === true).toBe(folded)
    }
    harness.controller.dispose()
  })

  it('folds or opens the preview on a click, and leaves a drag and a pending caption alone', () => {
    const open = withRegion(false, false, 'panel')
    const harness = interactionHarness(open.scene)
    const x = open.node.x + 50
    const y = open.node.y + 56 + 11
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)
    expect(harness.dispatched).toEqual([{
      command: 'view.setPreviewFolded',
      params: { graphId: open.scene.graphId, nodeId: open.node.id, folded: true },
    }])
    // A minimized node starts folded: its caption opens it.
    const minimized = withRegion(true, true, 'pending')
    const folded = { ...minimized.node, layout: { ...minimized.node.layout, preview: { ...minimized.node.layout.preview!, folded: true as const } } }
    const minimizedHarness = interactionHarness({ ...minimized.scene, nodes: [folded, ...minimized.scene.nodes.slice(1)] } as Scene)
    minimizedHarness.fire('pointerdown', x, y)
    minimizedHarness.fire('pointerup', x, y)
    expect(minimizedHarness.dispatched).toEqual([{
      command: 'view.setPreviewFolded',
      params: { graphId: open.scene.graphId, nodeId: open.node.id, folded: false },
    }])
    const dragHarness = interactionHarness(open.scene)
    dragHarness.fire('pointerdown', x, y)
    dragHarness.fire('pointermove', x + 30, y + 30)
    dragHarness.fire('pointerup', x + 30, y + 30)
    expect(JSON.stringify(dragHarness.dispatched)).not.toContain('view.setPreviewFolded')
    // "No picture yet", loading and failed captions have nothing to open.
    const pending = withRegion(false, false, 'pending')
    const pendingHarness = interactionHarness(pending.scene)
    pendingHarness.fire('pointerdown', x, y)
    pendingHarness.fire('pointerup', x, y)
    expect(pendingHarness.dispatched).toEqual([])
  })

  it('sizes only the node height from the bottom edge of an open preview, and nothing when it is folded', () => {
    const open = withRegion(false, false, 'panel')
    const harness = interactionHarness(open.scene)
    // Off center, so a corner or width change would show; 2 below the edge.
    const x = open.node.x + 30
    const bottom = open.node.y + open.node.layout.height
    harness.fire('pointermove', x, bottom + 2)
    expect(harness.overlays.at(-1)).toMatchObject({ previewEdge: open.node.id })
    harness.fire('pointerdown', x, bottom + 2)
    harness.fire('pointermove', x + 40, bottom + 32)
    harness.fire('pointerup', x + 40, bottom + 32)
    expect(harness.dispatched).toEqual([{
      command: 'view.setNodeSize',
      params: {
        graphId: open.scene.graphId, nodeId: open.node.id,
        size: { width: open.node.layout.width, height: open.node.layout.height + 30 },
        position: { x: open.node.x, y: open.node.y },
        previewHeight: 102,
      },
    }])
    const pending = withRegion(false, false, 'pending')
    const pendingHarness = interactionHarness(pending.scene)
    pendingHarness.fire('pointermove', x, bottom + 2)
    expect(pendingHarness.overlays.at(-1) ?? {}).not.toHaveProperty('previewEdge')
    pendingHarness.fire('pointerdown', x, bottom + 2)
    pendingHarness.fire('pointermove', x + 40, bottom + 32)
    pendingHarness.fire('pointerup', x + 40, bottom + 32)
    expect(JSON.stringify(pendingHarness.dispatched)).not.toContain('view.setNodeSize')
  })

  it('steps a pressed bar 10 for a picture and one row for an open text result, and gives a folded text result no bar', () => {
    const open = withRegion(false, false, 'panel')
    const x = open.node.x + 30
    const bottom = open.node.y + open.node.layout.height
    const size = (height: number) => ({
      command: 'view.setNodeSize',
      params: { graphId: open.scene.graphId, nodeId: open.node.id, size: { width: open.node.layout.width, height } },
    })
    const picture = interactionHarness(open.scene)
    picture.fire('pointerdown', x, bottom + 2)
    picture.fire('pointerup', x, bottom + 2)
    expect(picture.dispatched).toEqual([])
    picture.fireWindow('keydown', { key: 'ArrowDown', code: 'ArrowDown' })
    picture.fireWindow('keydown', { key: 'ArrowUp', code: 'ArrowUp' })
    expect(picture.dispatched).toEqual([
      { ...size(150), params: { ...size(150).params, previewHeight: 82 } },
      { ...size(130), params: { ...size(130).params, previewHeight: 62 } },
    ])
    picture.fireWindow('keydown', { key: 'Escape', code: 'Escape' })
    picture.fireWindow('keydown', { key: 'ArrowDown', code: 'ArrowDown' })
    expect(picture.dispatched).toHaveLength(2)

    const { preview: _preview, ...layout } = open.node.layout
    const withText = (folded: boolean) => {
      const node = {
        ...open.node,
        layout: { ...layout, minHeight: 100, textOutput: { x: 10, y: 56, width: 80, height: folded ? 22 : 72, ...(folded ? { folded: true as const } : {}) } },
      }
      return { ...open.scene, nodes: [node, ...open.scene.nodes.slice(1)] } as Scene
    }
    const text = interactionHarness(withText(false))
    text.fire('pointermove', x, bottom + 2)
    expect(text.overlays.at(-1)).toMatchObject({ previewEdge: open.node.id })
    text.fire('pointerdown', x, bottom + 2)
    text.fire('pointerup', x, bottom + 2)
    text.fireWindow('keydown', { key: 'ArrowDown', code: 'ArrowDown' })
    expect(text.dispatched).toEqual([size(140 + defaultTokens.rowHeight)])

    const foldedText = interactionHarness(withText(true))
    foldedText.fire('pointermove', x, bottom + 2)
    expect(foldedText.overlays.at(-1) ?? {}).not.toHaveProperty('previewEdge')
    foldedText.fire('pointerdown', x, bottom + 2)
    foldedText.fire('pointermove', x + 40, bottom + 32)
    foldedText.fire('pointerup', x + 40, bottom + 32)
    foldedText.fireWindow('keydown', { key: 'ArrowDown', code: 'ArrowDown' })
    expect(JSON.stringify(foldedText.dispatched)).not.toContain('view.setNodeSize')
  })
})

function interactionScene(): Scene {
  const widget = (inputId: string, widgetType: 'INT' | 'FLOAT', value: number, options: Record<string, number> = {}) => ({
    kind: 'widget' as const,
    inputId,
    valueKey: inputId,
    label: inputId,
    type: { kind: 'concrete' as const, name: widgetType },
    y: 20,
    height: 24,
    inset: 9.5,
    ...numberRow({ widgetType, options, default: value }),
  })
  const node = (id: string, x: number, row = widget('amount', 'FLOAT', 0.2, { step: 0.1, min: 0, max: 0.3 })) => ({
    id, x, y: 10, node: { id, type: 'Numeric', values: { amount: 0.2 } },
    layout: {
      width: 100, height: 44, minWidth: 80, minHeight: 40,
      headerHeight: 20, rows: [row], pins: [], title: id,
    },
  })
  return {
    graphId: 'g0',
    nodes: [node('n1', 10), node('n2', 200)],
    links: [],
    reroutes: [{ id: 'r1', x: 400, y: 100, typeName: 'FLOAT' }],
    netStubs: [], groups: [], boundaryNodes: [], diagnostics: [],
  } as unknown as Scene
}

describe('folded curve promotion mark', () => {
  it.each([false, true])('selects the boundary at its name rather than over the sketch (unknown %s)', (unknown) => {
    const scene = interactionScene()
    const base = scene.nodes[0]!
    const value = unknown ? null : { points: [] }
    const row: Extract<LayoutRow, { kind: 'widget' }> = {
      kind: 'widget', y: 20, height: 52, inset: 10, inputId: 'curve', valueKey: 'curve',
      address: { port: 'curve' }, label: 'Curve', type: { kind: 'concrete', name: 'CURVE' },
      viewId: 'core.curve', rows: 1, spec: { widgetType: 'CURVE', options: {}, default: value },
      readOnly: true, subgraphMark: { item: 'curve', label: 'Curve' },
    }
    const node = { ...base, node: { ...base.node, values: { curve: value } },
      layout: { ...base.layout, width: 300, height: 72, rows: [row] } }
    const activated: string[] = []
    const harness = interactionHarness({ ...scene, nodes: [node] }, {
      onSubgraphMarkActivate: (item) => activated.push(item),
    })
    Object.assign(harness.renderer, { widgetPaintState: () => ({ value, connected: true }) })
    // The opener takes 20 px, the lock 18 px, then 6 px label padding.
    // The sketch is at the right, so the mark stays at the row's center.
    const x = node.x + row.inset + 51
    const y = node.y + row.y + 12
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)
    expect(activated).toEqual(['curve'])
    harness.fire('pointerdown', node.x + row.inset + 92, y)
    harness.fire('pointerup', node.x + row.inset + 92, y)
    expect(activated).toEqual(['curve'])
  })
})

describe('persistent host overlays', () => {
  it('preserves an armed placement ghost across selection overlay updates', () => {
    const { controller, renderer } = interactionHarness(interactionScene())
    const ghost = { x: 10, y: 20, width: 180, height: 88, title: 'KSampler' }
    controller.setPlacementGhost(ghost)
    controller.setSelection(['n1'])
    expect(renderer.getOverlay().placementGhost).toEqual(ghost)
    controller.setPlacementGhost(undefined)
    expect(renderer.getOverlay().placementGhost).toBeUndefined()
    controller.dispose()
  })
})

/** A harness on the card editing look, where a number row draws its mode as a chip. */
function cardHarness(scene: Scene, hostOverrides: Partial<InteractionHost> = {}) {
  const harness = interactionHarness(scene, hostOverrides)
  Object.assign(harness.renderer, { getDesignTokens: () => ({ ...defaultTokens, widgetEditing: 'card' }) })
  return harness
}

function controllerScene(mode: 'fixed' | 'increment' | 'decrement' | 'randomize', connected = false): Scene {
  const scene = interactionScene() as any
  scene.nodes[0].layout.rows[0].controllerMode = mode
  if (connected) scene.links = [{
    id: 'l1', from: { kind: 'port', node: 'n2', port: 'out' },
    to: { kind: 'port', node: 'n1', port: 'amount' }, x1: 0, y1: 0, x2: 0, y2: 0,
  }]
  return scene
}

afterEach(() => vi.unstubAllGlobals())

it('edits and moves shared inner nodes through their frame without moving the body when the frame moves', () => {
  const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: { min: 0, max: 100 }, default: 7 } },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-edit', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 3, nets: {}, reroutes: {}, links: {}, nodes: {
      first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
      nodes: { inner: { id: 'inner', type: 'Amount', values: { amount: 7 } }, target: { id: 'target', type: 'Amount', values: {} } } },
  }, view: { graphs: {
    root: { nodes: { first: { position: { x: 200, y: 100 }, frame: { open: true } }, second: { position: { x: 900, y: 200 } } } },
    body: { nodes: { inner: { position: { x: 45, y: 30 } }, target: { position: { x: 350, y: 100 } } } },
  } } }).document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const harness = interactionHarness(scene(), { dispatch: (invocation) => store.dispatch(invocation) })
  const child = harness.renderer.getScene().nodes.find((node) => node.source?.nodeId === 'inner')!
  const row = child.layout.rows.find((row) => row.kind === 'widget')!
  harness.fire('pointerdown', child.x + child.layout.width - 12, child.y + row.y + row.height / 2)
  harness.fire('pointerup', child.x + child.layout.width - 12, child.y + row.y + row.height / 2)
  expect(store.doc.graphs.body!.nodes.inner!.values.amount).toBe(8)
  expect(store.doc.graphs.root!.nodes.first!.values).toEqual({})
  const target = harness.renderer.getScene().nodes.find((node) => node.source?.nodeId === 'target')!
  const output = child.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'out')!
  const input = target.layout.pins.find((pin) => pin.direction === 'in')!
  harness.fire('pointerdown', child.x + child.layout.width, child.y + output.y)
  harness.fire('pointermove', target.x, target.y + input.y)
  harness.fire('pointerup', target.x, target.y + input.y)
  expect(Object.values(store.doc.graphs.body!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual([
    { from: { node: 'inner', port: 'out' }, to: { node: 'target', port: 'amount' } },
  ])
  expect(store.doc.graphs.root!.links).toEqual({})
  const bodyLink = scene().links.find((link) => link.source?.graphId === 'body' && !link.boundary)!
  expect(store.dispatch({ command: 'node.add', params: {
    graphId: 'body', type: 'Amount', position: { x: 700, y: 250 },
  } }).ok).toBe(true)
  harness.replaceScene(scene())
  const alternate = scene().nodes.find((node) => node.source?.graphId === 'body' &&
    node.source.nodeId !== 'inner' && node.source.nodeId !== 'target')!
  const alternateInput = alternate.layout.pins.find((pin) => pin.direction === 'in')!
  harness.fire('pointerdown', target.x, target.y + input.y)
  harness.fire('pointermove', alternate.x, alternate.y + alternateInput.y)
  harness.fire('pointerup', alternate.x, alternate.y + alternateInput.y)
  const linkId = bodyLink.source!.id
  expect(store.doc.graphs.body!.links[linkId]!.to).toEqual({ node: alternate.source!.nodeId, port: 'amount' })
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body!.links[linkId]!.to).toEqual({ node: 'target', port: 'amount' })
  harness.replaceScene(scene())
  const alternateOutput = alternate.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'out')!
  harness.fire('pointerdown', child.x + child.layout.width, child.y + output.y, { shiftKey: true })
  harness.fire('pointermove', alternate.x + alternate.layout.width, alternate.y + alternateOutput.y, { shiftKey: true })
  harness.fire('pointerup', alternate.x + alternate.layout.width, alternate.y + alternateOutput.y, { shiftKey: true })
  expect(store.doc.graphs.body!.links[linkId]!.from).toEqual({ node: alternate.source!.nodeId, port: 'out' })
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body!.links[linkId]!.from).toEqual({ node: 'inner', port: 'out' })
  expect(store.undo()).toBe(true)
  harness.replaceScene(scene())
  const insertion = { x: child.x + 285, y: child.y + 85 }
  expect(store.dispatch(commandForScene(scene(), { command: 'reroute.insert', params: {
    graphId: 'root', linkId: bodyLink.id, position: insertion,
  } })).ok).toBe(true)
  const rerouteId = Object.keys(store.doc.graphs.body!.reroutes)[0]!
  expect(store.doc.view.graphs.body!.reroutes![rerouteId]!.position).toEqual({ x: 330, y: 115 })
  harness.replaceScene(scene())
  const dot = harness.renderer.getScene().reroutes.find((item) => item.source?.id === rerouteId)!
  harness.fire('pointerdown', dot.x, dot.y)
  harness.fire('pointermove', dot.x + 43, dot.y + 19)
  harness.fire('pointerup', dot.x + 43, dot.y + 19)
  expect(store.doc.view.graphs.body!.reroutes![rerouteId]!.position).toEqual({ x: 373, y: 134 })
  expect(store.undo()).toBe(true)
  const beforeReconnect = store.doc
  expect(store.dispatch(commandForScene(scene(), { command: 'link.connect', params: {
    graphId: 'root', from: { reroute: dot.id }, to: { node: target.id, port: 'amount' },
  } })).ok).toBe(true)
  expect(Object.values(store.doc.graphs.body!.links).map((link) => ({ from: link.from, to: link.to }))).toContainEqual({
    from: { reroute: rerouteId }, to: { node: 'target', port: 'amount' },
  })
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body!.links).toEqual(beforeReconnect.graphs.body!.links)
  expect(store.doc.graphs.root).toEqual(beforeReconnect.graphs.root)
  const downstream = scene().links.find((link) => link.to.kind === 'port' && link.to.node === target.id)!
  expect(store.dispatch(commandForScene(scene(), { command: 'link.disconnect', params: {
    graphId: 'root', linkId: downstream.id,
  } })).ok).toBe(true)
  expect(Object.keys(store.doc.graphs.body!.links)).toHaveLength(1)
  expect(store.undo()).toBe(true)
  expect(store.dispatch(commandForScene(scene(), { command: 'graph.deleteItems', params: {
    graphId: 'root', nodeIds: ['second'], linkIds: [downstream.id], rerouteIds: [dot.id], netSinks: [],
  } })).ok).toBe(true)
  expect(store.doc.graphs.root!.nodes.second).toBeUndefined()
  expect(store.doc.graphs.body!.reroutes).toEqual({})
  expect(store.doc.graphs.body!.links).toEqual({})
  expect(store.doc.graphs.body!.nodes.inner).toBeDefined()
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.root!.nodes.second).toBeDefined()
  expect(Object.keys(store.doc.graphs.body!.links)).toHaveLength(2)
  expect(store.undo()).toBe(true)
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body!.links).toEqual({})
  for (const [dx, dy] of [[-250, 0], [0, -160], [500, 0], [0, 350]]) {
    const before = scene()
    const moving = before.nodes.find((node) => node.source?.nodeId === 'inner')!
    const stationary = before.nodes.find((node) => node.source?.nodeId === 'target')!
    const frame = before.nodes.find((node) => node.id === 'first')!
    expect(store.dispatch(commandForScene(before, { command: 'node.move', params: {
      graphId: 'root', positions: { [moving.id]: { x: moving.x + dx!, y: moving.y + dy! } },
    } })).ok).toBe(true)
    const after = scene()
    const moved = after.nodes.find((node) => node.id === moving.id)!
    const still = after.nodes.find((node) => node.id === stationary.id)!
    const grown = after.nodes.find((node) => node.id === 'first')!
    expect({ x: moved.x, y: moved.y }).toEqual({ x: moving.x + dx!, y: moving.y + dy! })
    expect({ x: still.x, y: still.y }).toEqual({ x: stationary.x, y: stationary.y })
    expect(moved.x).toBeGreaterThanOrEqual(grown.x + grown.frame!.padding!.x)
    expect(moved.y).toBeGreaterThanOrEqual(grown.y + grown.layout.headerHeight + grown.frame!.padding!.y)
    expect(moved.x + moved.layout.width).toBeLessThanOrEqual(grown.x + grown.layout.width - grown.frame!.padding!.x)
    expect(moved.y + moved.layout.height).toBeLessThanOrEqual(grown.y + grown.layout.height - grown.frame!.padding!.y)
    expect(store.doc.view.graphs.root!.nodes.second!.position).toEqual({ x: 900, y: 200 })
    expect(grown.layout.width >= frame.layout.width && grown.layout.height >= frame.layout.height).toBe(true)
    expect(store.undo()).toBe(true)
    expect(scene()).toEqual(before)
  }
  expect(store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'second', open: true } }).ok).toBe(true)
  for (const frameId of ['first', 'second']) {
    const current = scene()
    const moving = current.nodes.find((node) => node.source?.frameId === frameId && node.source.nodeId === 'inner')!
    expect(store.dispatch(commandForScene(current, { command: 'node.move', params: {
      graphId: 'root', positions: { [moving.id]: { x: moving.x + 1, y: moving.y + 1 } },
    } })).ok).toBe(true)
  }
  const sharedBefore = store.doc
  const sharedScene = scene()
  const sharedMoving = sharedScene.nodes.find((node) => node.source?.frameId === 'first' && node.source.nodeId === 'inner')!
  expect(store.dispatch(commandForScene(sharedScene, { command: 'node.move', params: {
    graphId: 'root', positions: { [sharedMoving.id]: { x: sharedMoving.x - 250, y: sharedMoving.y - 160 } },
  } })).ok).toBe(true)
  const sharedAfter = scene()
  const peerFrame = sharedAfter.nodes.find((node) => node.id === 'second')!
  const peerNode = sharedAfter.nodes.find((node) => node.source?.frameId === 'second' && node.source.nodeId === 'inner')!
  expect({ x: peerFrame.x, y: peerFrame.y }).toEqual({ x: 900, y: 200 })
  expect(peerNode.x).toBeGreaterThanOrEqual(peerFrame.x + peerFrame.frame!.padding!.x)
  expect(peerNode.y).toBeGreaterThanOrEqual(peerFrame.y + peerFrame.layout.headerHeight + peerFrame.frame!.padding!.y)
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(sharedBefore)
  expect(scene()).toEqual(sharedScene)
  expect(store.undo()).toBe(true)
  expect(store.undo()).toBe(true)
  expect(store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'second', open: false } }).ok).toBe(true)
  harness.replaceScene(scene())
  harness.fire('pointerdown', child.x + 35, child.y + 10)
  harness.fire('pointermove', child.x + 66, child.y + 27)
  harness.fire('pointerup', child.x + 66, child.y + 27)
  expect(store.doc.view.graphs.body!.nodes.inner!.position).toEqual({ x: 76, y: 47 })
  harness.replaceScene(scene())
  harness.controller.setSelection(['first', child.id])
  harness.fire('pointerdown', 235, 110)
  harness.fire('pointermove', 288, 139)
  harness.fire('pointerup', 288, 139)
  expect(store.doc.view.graphs.root!.nodes.first!.position).toEqual({ x: 253, y: 129 })
  expect(store.doc.view.graphs.body!.nodes.inner!.position).toEqual({ x: 76, y: 47 })
  expect(store.undo()).toBe(true)
  expect(store.doc.view.graphs.root!.nodes.first!.position).toEqual({ x: 200, y: 100 })
  expect(store.undo()).toBe(true)
  expect(store.doc.view.graphs.body!.nodes.inner!.position).toEqual({ x: 45, y: 30 })
  expect(store.doc.view.graphs.root!.nodes.second?.frame?.open).not.toBe(true)
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body!.nodes.inner!.values.amount).toBe(7)
  expect(store.dispatch(commandForScene(scene(), { command: 'graph.deleteItems', params: {
    graphId: 'root', nodeIds: [child.id], linkIds: [], rerouteIds: [], netSinks: [],
  } })).ok).toBe(true)
  expect(store.doc.graphs.body!.nodes.inner).toBeUndefined()
  expect(Object.keys(store.doc.graphs.root!.nodes)).toEqual(['first', 'second'])
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.body!.nodes.inner!.values.amount).toBe(7)
})

it('distinguishes Repeat band drops in either direction from the times field', () => {
  const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-times-drop', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
      source: { id: 'source', type: 'Amount', values: {} },
      frame: { id: 'frame', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 2, nets: {}, reroutes: {}, links: {}, nodes: {
      inner: { id: 'inner', type: 'Amount', values: {} },
    }, boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'out' } }] } },
  }, view: { graphs: {
    root: { nodes: { source: { position: { x: 0, y: 0 } }, frame: { position: { x: 300, y: 180 }, frame: { open: true, height: 320 } } } },
    body: { nodes: { inner: { position: { x: 40, y: 30 } } } },
  } } }).document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const scene = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(commandForScene(scene, invocation, store.doc)) })
  const source = scene.nodes.find((node) => node.id === 'source')!
  const output = source.layout.pins.find((pin) => pin.direction === 'out')!
  const frame = scene.nodes.find((node) => node.id === 'frame')!
  const inner = scene.nodes.find(node => node.source?.nodeId === 'inner')!
  for (const node of [inner, source]) {
    const input = node.layout.pins.find(pin => pin.direction === 'in')!
    const x = frame.x + canvasPaintTokens.region.wallWidth - 3, y = frame.y + frame.layout.height / 2
    harness.fire('pointerdown', node.x, node.y + input.y)
    harness.fire('pointermove', x, y)
    expect(harness.renderer.getOverlay().bodyDropNode).toBe(frame.id)
    harness.fire('pointerup', x, y)
    if (node === inner) {
      expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')).toMatchObject([
        { binds: { kind: 'port', node: 'inner', port: 'value' } },
      ])
    } else {
      expect(Object.values(store.doc.graphs.root!.links)).toMatchObject([
        { from: { node: 'frame', port: 'value' }, to: { node: 'source', port: 'value' } },
      ])
      expect(store.doc.graphs.root!.nodes.frame!.region?.outputRoles?.value?.kind).toBe('last')
    }
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.body!.boundary).toEqual(document.graphs.body!.boundary)
    expect(store.doc.graphs.root!.nodes.frame!.region).toEqual(document.graphs.root!.nodes.frame!.region)
    expect(store.doc.graphs.root!.links).toEqual({})
  }
  const times = frame.layout.rows.find((row): row is Extract<LayoutRow, { kind: 'widget' }> => row.kind === 'widget' && row.inputId === '$times')!
  const x = frame.x + times.inset + times.width! / 2, y = frame.y + times.y + times.height / 2
  harness.fire('pointerdown', source.x + source.layout.width, source.y + output.y)
  harness.fire('pointermove', x, y)
  harness.fire('pointerup', x, y)
  expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: { node: 'source', port: 'out' }, to: { node: 'frame', port: '$times' } },
  ])
})

it('keeps a Repeat body stationary when its count strip frame grows or is resized', () => {
  const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-growth', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
      frame: { id: 'frame', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 2, nets: {}, reroutes: {}, links: {}, nodes: {
      moving: { id: 'moving', type: 'Amount', values: {} }, still: { id: 'still', type: 'Amount', values: {} },
    }, boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'moving', port: 'out' } }] } },
  }, view: { graphs: {
    root: { nodes: { frame: { position: { x: 300, y: 180 }, frame: { open: true } } } },
    body: { nodes: { moving: { position: { x: 40, y: 30 } }, still: { position: { x: 360, y: 120 } } } },
  } } })
  const document = loaded.document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, (type) => type === 'Amount' ? schema : undefined),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const before = scene()
  const frame = before.nodes.find((node) => node.id === 'frame')!
  const moving = before.nodes.find((node) => node.source?.nodeId === 'moving')!
  const still = before.nodes.find((node) => node.source?.nodeId === 'still')!
  expect(frame.frame!.stripHeight).toBeGreaterThan(0)
  expect(store.dispatch(commandForScene(before, commandForScene(before, { command: 'node.move', params: {
    graphId: 'root', positions: { [moving.id]: { x: moving.x - 210, y: moving.y - 150 } },
  } }))).ok).toBe(true)
  const grown = scene()
  const grownFrame = grown.nodes.find((node) => node.id === frame.id)!
  expect(grown.nodes.find((node) => node.id === moving.id)).toMatchObject({ x: moving.x - 210, y: moving.y - 150 })
  expect(grown.nodes.find((node) => node.id === still.id)).toMatchObject({ x: still.x, y: still.y })
  expect(grownFrame.y).toBe(moving.y - 150 - frame.layout.headerHeight - frame.frame!.padding!.y - frame.frame!.stripHeight)
  expect(grownFrame.y + grownFrame.layout.height).toBe(frame.y + frame.layout.height)
  expect(store.undo()).toBe(true)
  expect(scene()).toEqual(before)
  expect(store.dispatch(commandForScene(before, commandForScene(before, { command: 'view.setNodeSize', params: {
    graphId: 'root', nodeId: frame.id, position: { x: frame.x - 90, y: frame.y - 70 },
    size: { width: frame.layout.width + 90, height: frame.layout.height + 70 },
  } }))).ok).toBe(true)
  const resized = scene()
  expect(resized.nodes.find((node) => node.id === frame.id)).toMatchObject({ x: frame.x - 90, y: frame.y - 70,
    layout: { width: frame.layout.width + 90, height: frame.layout.height + 70 } })
  expect(resized.nodes.find((node) => node.id === moving.id)).toMatchObject({ x: moving.x, y: moving.y })
  expect(resized.nodes.find((node) => node.id === still.id)).toMatchObject({ x: still.x, y: still.y })
  expect(store.undo()).toBe(true)
  expect(scene()).toEqual(before)
})

it('moves and resizes persisted groups inside nested frames without adopting covered nodes', () => {
  const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-groups', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
      first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, boundary: { body: [] },
      nodes: { nested: { id: 'nested', type: '#leaf', values: {} } } },
    leaf: { id: 'leaf', name: 'Leaf', nextOrdinal: 1, nets: {}, links: {}, boundary: { body: [] }, reroutes: { bend: { id: 'bend' } }, nodes: {
      member: { id: 'member', type: 'Amount', values: {} }, covered: { id: 'covered', type: 'Amount', values: {} },
    } },
  }, view: { graphs: {
    root: { nodes: { first: { position: { x: 500, y: 350 }, frame: { open: true } },
      second: { position: { x: 2000, y: 350 }, frame: { open: true } } },
      groupMembership: { nodes: {}, reroutes: {}, groups: {}, boundary: {} } },
    body: { nodes: { nested: { position: { x: 50, y: 40 }, frame: { open: true } } } },
    leaf: { nodes: { member: { position: { x: 60, y: 80 } }, covered: { position: { x: 300, y: 100 } } },
      reroutes: { bend: { position: { x: 200, y: 200 } } },
      groups: { work: { id: 'work', title: 'Work', bounds: { x: 20, y: 20, width: 650, height: 330 } },
        child: { id: 'child', title: 'Child', bounds: { x: 40, y: 60, width: 220, height: 220 } } },
      groupMembership: { nodes: { member: 'child' }, reroutes: { bend: 'child' }, groups: { child: 'work' }, boundary: {} } },
  } } }).document!
  const build = (document: WorkflowDocument, graphId: string) => buildScene({ document, graphId, resolve: documentResolver(document, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => undefined, { representations: builtInWidgetLooks }) })
  let geometryReads = 0
  const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined, undefined, undefined, undefined, undefined,
    (document, graphId) => { geometryReads++; return groupItemGeometry(build(document, graphId)) })
  const scene = () => build(store.doc, 'root')
  const before = scene()
  const group = before.groups.filter((item) => item.title === 'Work').sort((a, b) => a.x - b.x)[0]!
  const member = before.nodes.find((item) => item.source?.nodeId === 'member')!
  expect(nodesInGroup(before, group)).toEqual([member.id])
  const harness = interactionHarness(before, { dispatch: (invocation) => store.dispatch(commandForScene(scene(), invocation, store.doc)) })
  const dx = -450, dy = -250
  harness.fire('pointerdown', group.x + 30, group.y + 12)
  harness.fire('pointermove', group.x + 30 + dx, group.y + 12 + dy)
  harness.fire('pointerup', group.x + 30 + dx, group.y + 12 + dy)
  expect(store.doc.view.graphs.leaf!.groups!.work!.bounds).toEqual({ x: -430, y: -230, width: 650, height: 330 })
  expect(store.doc.view.graphs.leaf!.groups!.child!.bounds).toEqual({ x: -410, y: -190, width: 220, height: 220 })
  expect(store.doc.view.graphs.leaf!.nodes.member!.position).toEqual({ x: -390, y: -170 })
  expect(store.doc.view.graphs.leaf!.nodes.covered!.position).toEqual({ x: 300, y: 100 })
  expect(store.doc.view.graphs.leaf!.reroutes!.bend!.position).toEqual({ x: -250, y: -50 })
  for (const stationary of before.nodes.filter((item) => item.source?.nodeId === 'covered'))
    expect(scene().nodes.find((item) => item.id === stationary.id)).toMatchObject({ x: stationary.x, y: stationary.y })
  for (const moved of before.groups.filter((item) => item.title === 'Work'))
    expect(scene().groups.find((item) => item.id === moved.id)).toMatchObject({ x: moved.x + dx, y: moved.y + dy })
  expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).document).toEqual(store.doc)
  expect(store.undo()).toBe(true)
  expect(scene()).toEqual(before)
  harness.replaceScene(scene())
  harness.fire('pointerdown', group.x + group.width, group.y + group.height)
  harness.fire('pointermove', group.x + group.width + 85, group.y + group.height + 47)
  harness.fire('pointerup', group.x + group.width + 85, group.y + group.height + 47)
  expect(store.doc.view.graphs.leaf!.groups!.work!.bounds).toEqual({ x: 20, y: 20, width: 735, height: 377 })
  expect(store.doc.view.graphs.leaf!.nodes).toEqual(document.view.graphs.leaf!.nodes)
  for (const stationary of before.nodes.filter((item) => item.source?.nodeId === 'covered'))
    expect(scene().nodes.find((item) => item.id === stationary.id)).toMatchObject({ x: stationary.x, y: stationary.y })
  expect(store.undo()).toBe(true)
  expect(scene()).toEqual(before)
  harness.controller.dispose()

  const frame = scene().nodes.find((node) => node.id === 'first')!
  const wrapped = store.dispatch({ command: 'view.createGroup', params: { graphId: 'root', title: 'Wrapper',
    bounds: { x: frame.x - 10, y: frame.y - 10, width: frame.layout.width + 20, height: frame.layout.height + 20 } } })
  expect(wrapped.ok).toBe(true)
  expect(wrapped.diagnostics.filter((diagnostic) => diagnostic.code === 'doc.view.danglingGroupMember')).toEqual([])
  const wrapper = Object.keys(store.doc.view.graphs.root!.groups!)[0]!
  const membership = { nodes: { first: wrapper }, reroutes: {}, groups: {}, boundary: {} }
  expect(store.doc.view.graphs.root!.groupMembership).toEqual(membership)
  expect(store.doc.view.graphs.leaf!.groupMembership).toEqual(document.view.graphs.leaf!.groupMembership)
  const readsBeforeFold = geometryReads
  for (const collapsed of [true, false]) {
    expect(store.dispatch({ command: 'view.setNodeCollapsed', params: { graphId: 'root', nodeIds: ['first'], collapsed } }).ok).toBe(true)
    expect(store.doc.view.graphs.root!.groupMembership).toEqual(membership)
    expect(nodesInGroup(scene(), scene().groups.find((group) => group.id === wrapper)!)).toEqual(['first'])
  }
  expect(geometryReads).toBe(readsBeforeFold)
  expect(store.undo()).toBe(true)
  expect(scene().nodes.find((node) => node.id === 'first')!.layout.minimized).toBe(true)
  expect(store.redo()).toBe(true)
  expect(scene().nodes.find((node) => node.id === 'first')!.layout.minimized).not.toBe(true)
  expect(store.doc.view.graphs.root!.groupMembership).toEqual(membership)
})

it('connects an outside source to a member of an already exposed construct without creating a sibling pin', () => {
  const source: NodeSchema = { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }] }
  const list: NodeSchema = { type: 'List', displayName: 'List', category: 'test', source: 'v3', isOutputNode: false, body: [
    { kind: 'group', id: 'images', keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 }, grows: 'filled', minMembers: 1,
      member: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }] },
  ] }
  for (const depth of [1, 2]) {
    const graph = (id: string, nodes: unknown, body?: unknown) => ({ id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
      ...(body === undefined ? {} : { boundary: { body } }) })
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'exposed-member-crossing', root: 'root', graphs: {
      root: graph('root', {
        ...Object.fromEntries([0, 1, 2].map((index) => [`outside${index}`, { id: `outside${index}`, type: 'Source', values: {} }])),
        frame: { id: 'frame', type: depth === 1 ? '#body' : '#wrapper', values: {} },
      }),
      body: graph('body', { list: { id: 'list', type: 'List', values: {} } },
        [{ kind: 'input', id: 'exposed', binds: { kind: 'construct', node: 'list', port: 'images' } }]),
      ...(depth === 1 ? {} : { wrapper: graph('wrapper', { nested: { id: 'nested', type: '#body', values: {} } },
        [{ kind: 'input', id: 'exposed', binds: { kind: 'construct', node: 'nested', port: 'exposed' } }]) }),
    }, view: { graphs: {
      root: { nodes: { ...Object.fromEntries([0, 1, 2].map((index) => [`outside${index}`, { position: { x: 0, y: index * 200 } }])),
        frame: { position: { x: 400, y: 0 }, frame: { open: true } } } },
      wrapper: { nodes: { nested: { position: { x: 40, y: 40 }, frame: { open: true } } } },
      body: { nodes: { list: { position: { x: 80, y: 80 } } } },
    } } })
    expect(loaded.document, JSON.stringify(loaded)).toBeDefined()
    const document = loaded.document!
    const resolve = (type: string) => type === 'List' ? list : type === 'Source' ? source : undefined
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: (doc) => documentResolver(doc, resolve) }))
    for (const index of [0, 1, 2]) {
      const scene = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve), tokens: defaultTokens,
        measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
      const inner = scene.nodes.find((node) => node.source?.nodeId === 'list')!
      const input = inner.layout.pins.find((pin) => pin.portId === `images.image${index}.value`)!
      expect(input, `${depth}/${index}: ${JSON.stringify(inner.layout.pins)}`).toBeDefined()
      const from = { node: `outside${index}`, port: 'image' }
      const connect: CommandInvocation = { command: 'link.connect', params: { graphId: 'root', from,
        to: { node: inner.id, port: input.portId } } }
      const invocation: CommandInvocation = input.materialize === undefined ? connect : { command: 'batch', params: { invocations: [
        { command: 'dynamic.materialize', params: { graphId: 'root', nodeId: inner.id, frames: input.materialize as unknown as Json } },
        connect as unknown as Json,
      ] } }
      expect(store.dispatch(commandForScene(scene, commandForScene(scene, invocation), store.doc)).ok).toBe(true)
    }
    expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([0, 1, 2].map((index) =>
      ({ from: { node: `outside${index}`, port: 'image' }, to: { node: 'frame', port: `exposed.image${index}.value` } })))
    expect(store.doc.graphs.body!.boundary).toEqual(document.graphs.body!.boundary)
    expect(store.doc.graphs.body!.links).toEqual({})
    expect(store.doc.graphs.body!.nodes.list).toEqual(document.graphs.body!.nodes.list)
    expect(store.doc.graphs.root!.nodes.frame!.dynamic?.exposed?.members).toEqual(['image0', 'image1', 'image2'])
    if (depth === 2) expect(store.doc.graphs.wrapper).toEqual(document.graphs.wrapper)
    expect(store.undo()).toBe(true)
    expect(Object.keys(store.doc.graphs.root!.links)).toHaveLength(2)
    expect(store.redo()).toBe(true)
    const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
    expect(Object.values(reopened.graphs.root!.links).map((link) => link.to)).toEqual([0, 1, 2].map((index) =>
      ({ node: 'frame', port: `exposed.image${index}.value` })))
  }
})

it('connects through nested frame edges atomically and reuses their boundary pins', () => {
  const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-crossing', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
      frame: { id: 'frame', type: '#body', values: {} },
      source: { id: 'source', type: 'Amount', values: {} }, sink: { id: 'sink', type: 'Amount', values: {} },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
      nodes: { nested: { id: 'nested', type: '#leaf', values: {} } } },
    leaf: { id: 'leaf', name: 'Leaf', nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
      nodes: { inner: { id: 'inner', type: 'Amount', values: {} } } },
  }, view: { graphs: {
    root: { nodes: { frame: { position: { x: 400, y: 100 }, frame: { open: true } },
      source: { position: { x: -100, y: 100 } }, sink: { position: { x: 1400, y: 100 } } } },
    body: { nodes: { nested: { position: { x: 50, y: 40 }, frame: { open: true } } } },
    leaf: { nodes: { inner: { position: { x: 40, y: 35 } } } },
  } } }).document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const harness = interactionHarness(scene(), { dispatch: (invocation) => store.dispatch(commandForScene(scene(), invocation, store.doc)) })
  const inner = scene().nodes.find((node) => node.source?.nodeId === 'inner')!
  const source = scene().nodes.find((node) => node.id === 'source')!
  const output = source.layout.pins.find((pin) => pin.direction === 'out')!
  const input = inner.layout.pins.find((pin) => pin.direction === 'in')!
  harness.fire('pointerdown', source.x + source.layout.width, source.y + output.y)
  harness.fire('pointermove', inner.x, inner.y + input.y)
  harness.fire('pointerup', inner.x, inner.y + input.y)
  expect(store.doc.graphs.leaf!.boundary?.body).toEqual([
    { kind: 'input', id: 'amount', binds: { kind: 'port', node: 'inner', port: 'amount' } },
  ])
  expect(store.doc.graphs.body!.boundary?.body).toEqual([
    { kind: 'input', id: 'amount', binds: { kind: 'port', node: 'nested', port: 'amount' } },
  ])
  expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'amount' } },
  ])
  expect(store.doc.graphs.leaf!.links).toEqual({})
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.leaf!.boundary).toBeUndefined()
  expect(store.doc.graphs.body!.boundary).toBeUndefined()
  expect(store.doc.graphs.root!.links).toEqual({})
  expect(store.redo()).toBe(true)
  const connect = (from: string, to: string, port = 'amount') => store.dispatch(commandForScene(scene(), {
    command: 'link.connect', params: { graphId: 'root', from: { node: from, port: 'out' }, to: { node: to, port } },
  }, store.doc))
  expect(connect('source', inner.id).ok).toBe(true)
  expect(store.doc.graphs.leaf!.boundary?.body).toHaveLength(1)
  expect(store.doc.graphs.body!.boundary?.body).toHaveLength(1)
  expect(connect(inner.id, 'sink').ok).toBe(true)
  expect(store.doc.graphs.leaf!.boundary?.body).toHaveLength(2)
  expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toContainEqual(
    { from: { node: 'frame', port: 'out' }, to: { node: 'sink', port: 'amount' } },
  )
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs.leaf!.boundary?.body).toHaveLength(1)
  const before = store.doc
  expect(connect(inner.id, 'missing').ok).toBe(false)
  expect(store.doc).toBe(before)
  const hidden = new DocumentStore({ ...document, graphs: { ...document.graphs,
    leaf: { ...document.graphs.leaf!, boundary: { body: [{ kind: 'input', id: 'shown',
      binds: { kind: 'port', node: asNodeId('inner'), port: asPortId('amount') }, promoted: true, wireHidden: true }] } },
  } }, coreCommandRegistry())
  expect(hidden.dispatch(commandForScene(scene(), { command: 'link.connect', params: {
    graphId: 'root', from: { node: 'source', port: 'out' }, to: { node: inner.id, port: 'amount' },
  } }, hidden.doc)).ok).toBe(true)
  expect(hidden.doc.graphs.leaf!.boundary?.body).toEqual([{ kind: 'input', id: 'shown',
    binds: { kind: 'port', node: 'inner', port: 'amount' }, promoted: true }])
  expect(hidden.undo()).toBe(true)
  expect(hidden.doc.graphs.leaf!.boundary?.body[0]).toHaveProperty('wireHidden', true)
  const driven = new DocumentStore(loadDocument({ ...document, graphs: { ...document.graphs,
    leaf: { ...document.graphs.leaf!, nodes: { ...document.graphs.leaf!.nodes,
      old: { id: 'old', type: 'Amount', values: {} } },
      links: { oldWire: { id: 'oldWire', from: { node: 'old', port: 'out' }, to: { node: 'inner', port: 'amount' } } } },
  } }).document!, coreCommandRegistry())
  expect(driven.dispatch(commandForScene(scene(), { command: 'link.connect', params: {
    graphId: 'root', from: { node: 'source', port: 'out' }, to: { node: inner.id, port: 'amount' },
  } }, driven.doc)).ok).toBe(true)
  expect(driven.doc.graphs.leaf!.links).toEqual({})
  expect(driven.undo()).toBe(true)
  expect(driven.doc.graphs.leaf!.links.oldWire?.from).toEqual({ node: 'old', port: 'out' })
  expect(driven.doc.graphs.leaf!.boundary).toBeUndefined()
  const rewired = new DocumentStore(loadDocument({ ...document, graphs: { ...document.graphs,
    root: { ...document.graphs.root!, links: { original: { id: 'original',
      from: { node: 'source', port: 'out' }, to: { node: 'sink', port: 'amount' } } } },
    leaf: { ...document.graphs.leaf!, nodes: { ...document.graphs.leaf!.nodes,
      old: { id: 'old', type: 'Amount', values: {} } },
      reroutes: { bend: { id: 'bend' } },
      links: { inside: { id: 'inside', from: { node: 'inner', port: 'out' }, to: { node: 'old', port: 'amount' } } } },
  }, view: { graphs: { ...document.view.graphs,
    leaf: { ...document.view.graphs.leaf!, reroutes: { bend: { position: { x: -160, y: -75 } } } },
  } } }).document!, coreCommandRegistry())
  const rewireScene = () => buildScene({ document: rewired.doc, graphId: 'root',
    resolve: documentResolver(rewired.doc, () => schema), tokens: defaultTokens, measure: (text) => text.length * 6,
    widgetMeasure: measureNumbers() })
  const rewire = (linkId: string, node: string) => rewired.dispatch(commandForScene({ ...rewireScene() }, {
    command: 'link.rewire', params: { graphId: 'root', linkId, to: { node, port: 'amount' } },
  }, rewired.doc))
  const original = rewired.doc
  const bodyPositions = () => {
    const current = rewireScene()
    return [...current.nodes.filter((node) => node.frame === undefined), ...current.reroutes]
      .map((node) => ({ id: node.id, x: node.x, y: node.y }))
  }
  const originalPositions = bodyPositions()
  expect(rewire('original', inner.id).ok).toBe(true)
  expect(bodyPositions()).toEqual(originalPositions)
  expect(rewired.doc.graphs.root!.links.original).toEqual({ id: 'original',
    from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'amount' } })
  expect(rewired.doc.graphs.leaf!.boundary?.body).toEqual([
    { kind: 'input', id: 'amount', binds: { kind: 'port', node: 'inner', port: 'amount' } },
  ])
  expect(rewired.undo()).toBe(true)
  expect(rewired.doc).toEqual(original)
  const insideLink = rewireScene().links.find((link) => link.source?.id === 'inside')!
  const beforeInvalid = rewired.doc
  expect(rewire(insideLink.id, 'missing').ok).toBe(false)
  expect(rewired.doc).toBe(beforeInvalid)
  expect(rewire(insideLink.id, 'sink').ok).toBe(true)
  expect(bodyPositions()).toEqual(originalPositions)
  expect(rewired.doc.graphs.leaf!.links).toEqual({})
  expect(Object.values(rewired.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: { node: 'frame', port: 'out' }, to: { node: 'sink', port: 'amount' } },
  ])
  expect(rewired.undo()).toBe(true)
  expect(rewired.doc.graphs.root!.links).toEqual(original.graphs.root!.links)
  expect(rewired.doc.graphs.leaf!.links).toEqual(original.graphs.leaf!.links)
  expect(rewired.doc.graphs.leaf!.boundary).toBeUndefined()
  expect(rewired.doc.graphs.body!.boundary).toBeUndefined()
  const fanout = new DocumentStore(loadDocument({ ...document, graphs: { ...document.graphs,
    root: { ...document.graphs.root!, nodes: { ...document.graphs.root!.nodes,
      secondSink: { id: 'secondSink', type: 'Amount', values: {} } }, links: {
      first: { id: 'first', from: { node: 'source', port: 'out' }, to: { node: 'sink', port: 'amount' } },
      second: { id: 'second', from: { node: 'source', port: 'out' }, to: { node: 'secondSink', port: 'amount' } },
    } },
  } }).document!, coreCommandRegistry())
  const fanoutBefore = fanout.doc
  const fanoutScene = () => buildScene({ document: fanout.doc, graphId: 'root',
    resolve: documentResolver(fanout.doc, () => schema), tokens: defaultTokens, measure: (text) => text.length * 6,
    widgetMeasure: measureNumbers() })
  const fanoutHarness = interactionHarness(fanoutScene(), {
    dispatch: (invocation) => fanout.dispatch(commandForScene(fanoutScene(), invocation, fanout.doc)),
  })
  const fanoutInner = fanoutScene().nodes.find((node) => node.source?.nodeId === 'inner')!
  const innerOutput = fanoutInner.layout.pins.find((pin) => pin.direction === 'out')!
  fanoutHarness.fire('pointerdown', source.x + source.layout.width, source.y + output.y, { shiftKey: true })
  fanoutHarness.fire('pointermove', fanoutInner.x + fanoutInner.layout.width, fanoutInner.y + innerOutput.y, { shiftKey: true })
  fanoutHarness.fire('pointerup', fanoutInner.x + fanoutInner.layout.width, fanoutInner.y + innerOutput.y, { shiftKey: true })
  expect(fanout.doc.graphs.root!.links).toEqual({
    first: { id: 'first', from: { node: 'frame', port: 'out' }, to: { node: 'sink', port: 'amount' } },
    second: { id: 'second', from: { node: 'frame', port: 'out' }, to: { node: 'secondSink', port: 'amount' } },
  })
  expect(boundaryItems(fanout.doc.graphs.leaf!.boundary, 'outputs')).toHaveLength(1)
  expect(boundaryItems(fanout.doc.graphs.body!.boundary, 'outputs')).toHaveLength(1)
  expect(fanout.undo()).toBe(true)
  expect(fanout.doc).toEqual(fanoutBefore)
  fanoutHarness.controller.dispose()
  const outward = new DocumentStore(loadDocument({ ...document, graphs: { ...document.graphs,
    leaf: { ...document.graphs.leaf!, nodes: { ...document.graphs.leaf!.nodes,
      firstSink: { id: 'firstSink', type: 'Amount', values: {} }, secondSink: { id: 'secondSink', type: 'Amount', values: {} } },
      links: {
        first: { id: 'first', from: { node: 'inner', port: 'out' }, to: { node: 'firstSink', port: 'amount' } },
        second: { id: 'second', from: { node: 'inner', port: 'out' }, to: { node: 'secondSink', port: 'amount' } },
      } },
  }, view: { graphs: { ...document.view.graphs, leaf: { nodes: {
    ...document.view.graphs.leaf!.nodes,
    firstSink: { position: { x: 350, y: 200 } }, secondSink: { position: { x: 350, y: 0 } },
  } } } } }).document!, coreCommandRegistry())
  const outwardBefore = outward.doc
  const outwardScene = () => buildScene({ document: outward.doc, graphId: 'root', resolve: documentResolver(outward.doc, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const movedLinks = outwardScene().links.filter((link) => link.source?.graphId === 'leaf').map((link) => link.id)
  const moveFanout = (node: string) => outward.dispatch(commandForScene(outwardScene(), { command: 'link.rewireSource',
    params: { graphId: 'root', linkIds: movedLinks, from: { node, port: 'out' } },
  }, outward.doc))
  expect(moveFanout('source').ok).toBe(true)
  expect(outward.doc.graphs.leaf!.links).toEqual({})
  expect(Object.values(outward.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'amount' } },
  ])
  expect(boundaryItems(outward.doc.graphs.leaf!.boundary, 'inputs')).toMatchObject([
    { id: 'amount', binds: { kind: 'port', node: 'firstSink', port: 'amount' },
      alsoBinds: [{ kind: 'port', node: 'secondSink', port: 'amount' }] },
  ])
  expect(boundaryItems(outward.doc.graphs.body!.boundary, 'inputs')).toMatchObject([
    { id: 'amount', binds: { kind: 'port', node: 'nested', port: 'amount' } },
  ])
  const sharedScene = outwardScene()
  const upperTarget = sharedScene.nodes.find((node) => node.source?.nodeId === 'secondSink')!
  const upperY = upperTarget.y + upperTarget.layout.pins.find((pin) => pin.direction === 'in')!.y
  for (const frame of sharedScene.nodes.filter((node) => node.frame !== undefined)) {
    expect(frame.layout.pins.filter((pin) => pin.direction === 'in')).toHaveLength(1)
    expect(frame.y + frame.layout.pins.find((pin) => pin.direction === 'in')!.y).toBe(upperY)
  }
  expect(outward.undo()).toBe(true)
  expect(outward.doc).toEqual({ ...outwardBefore, graphs: { ...outwardBefore.graphs,
    root: { ...outwardBefore.graphs.root!, nextOrdinal: 3 },
  } })
  const outwardUndone = outward.doc
  expect(moveFanout('missing').ok).toBe(false)
  expect(outward.doc).toEqual(outwardUndone)
  const connectInward = (target: string, port = 'amount') => {
    const current = outwardScene()
    const inner = current.nodes.find((node) => node.source?.nodeId === target)!
    return outward.dispatch(commandForScene(current, { command: 'link.connect', params: {
      graphId: 'root', from: { node: 'source', port: 'out' }, to: { node: inner.id, port },
    } }, outward.doc))
  }
  expect(connectInward('firstSink').ok).toBe(true)
  const oneInput = outward.doc
  expect(connectInward('secondSink').ok).toBe(true)
  expect(Object.values(outward.doc.graphs.root!.links)).toHaveLength(1)
  expect(boundaryItems(outward.doc.graphs.body!.boundary, 'inputs')).toHaveLength(1)
  expect(boundaryItems(outward.doc.graphs.leaf!.boundary, 'inputs')).toMatchObject([
    { id: 'amount', binds: { kind: 'port', node: 'firstSink', port: 'amount' },
      alsoBinds: [{ kind: 'port', node: 'secondSink', port: 'amount' }] },
  ])
  expect(outward.doc.graphs.leaf!.links).toEqual({})
  const twoInputs = outward.doc
  expect(outward.dispatch(commandForScene(outwardScene(), { command: 'link.connect', params: {
    graphId: 'root', from: { node: 'source', port: 'out' }, to: { node: 'missing', port: 'amount' },
  } }, outward.doc)).ok).toBe(false)
  expect(outward.doc).toBe(twoInputs)
  expect(outward.undo()).toBe(true)
  expect(outward.doc.graphs.leaf).toEqual(oneInput.graphs.leaf)
  expect(outward.doc.graphs.body).toEqual(oneInput.graphs.body)
  expect(Object.values(outward.doc.graphs.root!.links).map(({ from, to }) => ({ from, to })))
    .toEqual(Object.values(oneInput.graphs.root!.links).map(({ from, to }) => ({ from, to })))
  const routed = new DocumentStore(loadDocument({ ...document, graphs: { ...document.graphs,
    leaf: { ...document.graphs.leaf!, reroutes: { first: { id: 'first' }, last: { id: 'last' } }, links: {
      feed: { id: 'feed', from: { node: 'inner', port: 'out' }, to: { reroute: 'first' } },
      bend: { id: 'bend', from: { reroute: 'first' }, to: { reroute: 'last' } },
    } },
  }, view: { graphs: { ...document.view.graphs, leaf: { ...document.view.graphs.leaf!, reroutes: {
    first: { position: { x: 250, y: 65 } }, last: { position: { x: 340, y: 115 } },
  } } } } }).document!, coreCommandRegistry())
  const routedBefore = routed.doc
  const routedScene = () => buildScene({ document: routed.doc, graphId: 'root', resolve: documentResolver(routed.doc, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const routedHarness = interactionHarness(routedScene(), {
    dispatch: (invocation) => routed.dispatch(commandForScene(routedScene(), invocation, routed.doc)),
  })
  const last = routedScene().reroutes.find((dot) => dot.source?.id === 'last')!
  const routedSink = routedScene().nodes.find((node) => node.id === 'sink')!
  const routedInput = routedSink.layout.pins.find((pin) => pin.direction === 'in')!
  routedHarness.fire('pointerdown', last.x, last.y, { altKey: true })
  routedHarness.fire('pointermove', routedSink.x, routedSink.y + routedInput.y)
  routedHarness.fire('pointerup', routedSink.x, routedSink.y + routedInput.y)
  expect(boundaryItems(routed.doc.graphs.leaf!.boundary, 'outputs').map((item) => item.binds)).toEqual([
    { kind: 'port', node: 'inner', port: 'out', viaReroute: 'last' },
  ])
  expect(Object.values(routed.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: { node: 'frame', port: 'out' }, to: { node: 'sink', port: 'amount' } },
  ])
  expect(routed.doc.graphs.leaf!.links).toEqual(routedBefore.graphs.leaf!.links)
  expect(routedScene().links.some((link) => link.boundary && link.from.kind === 'reroute' && link.from.reroute === last.id)).toBe(true)
  const savedRoute = loadDocument(JSON.parse(JSON.stringify(routed.doc))).document!
  expect(savedRoute).toEqual(routed.doc)
  const enteredRoute = buildScene({ document: savedRoute, graphId: 'leaf', resolve: documentResolver(savedRoute, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  expect(enteredRoute.links.some((link) => link.boundary && link.from.kind === 'reroute' && link.from.reroute === 'last')).toBe(true)
  expect(routed.undo()).toBe(true)
  expect(routed.doc.graphs.leaf).toEqual(routedBefore.graphs.leaf)
  expect(routed.doc.graphs.body).toEqual(routedBefore.graphs.body)
  expect(routed.doc.graphs.root!.links).toEqual({})
  routedHarness.controller.dispose()
  const dangling = new DocumentStore(routedBefore, coreCommandRegistry())
  const danglingSchema: NodeSchema = { ...schema, body: [...schema.body,
    { kind: 'input', id: 'text', type: { kind: 'concrete', name: 'STRING' }, optional: true }] }
  const danglingScene = () => buildScene({ document: dangling.doc, graphId: 'root',
    resolve: documentResolver(dangling.doc, () => danglingSchema), tokens: defaultTokens,
    measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const danglingHarness = interactionHarness(danglingScene(), {
    dispatch: (invocation) => dangling.dispatch(commandForScene(danglingScene(), invocation, dangling.doc)),
  })
  const danglingSource = danglingScene().nodes.find((node) => node.id === 'source')!
  const danglingOutput = danglingSource.layout.pins.find((pin) => pin.direction === 'out')!
  const danglingBend = danglingScene().reroutes.find((dot) => dot.source?.id === 'last')!
  danglingHarness.fire('pointerdown', danglingSource.x + danglingSource.layout.width, danglingSource.y + danglingOutput.y)
  danglingHarness.fire('pointermove', danglingBend.x, danglingBend.y)
  danglingHarness.fire('pointerup', danglingBend.x, danglingBend.y)
  expect(boundaryItems(dangling.doc.graphs.leaf!.boundary, 'inputs')).toEqual([
    { kind: 'input', id: 'out', displayName: 'out', binds: {
      kind: 'unbound', type: { kind: 'concrete', name: 'INT' }, viaReroute: 'last',
    } },
  ])
  expect(dangling.doc.graphs.leaf!.links).toEqual({ feed: routedBefore.graphs.leaf!.links.feed })
  expect(Object.values(dangling.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'out' } },
  ])
  const danglingSaved = dangling.doc
  expect(loadDocument(JSON.parse(JSON.stringify(danglingSaved))).document).toEqual(danglingSaved)
  expect(deriveBoundarySchema(danglingSaved.graphs.leaf!, () => schema).diagnostics).toEqual([])
  expect(danglingScene().links.some((link) => link.boundary && link.to.kind === 'reroute' && link.to.reroute === danglingBend.id)).toBe(true)
  const siblingDocument = loadDocument({ ...danglingSaved, graphs: { ...danglingSaved.graphs,
    root: { ...danglingSaved.graphs.root!, nodes: { ...danglingSaved.graphs.root!.nodes,
      other: { id: 'other', type: '#sibling', values: {} } } },
    body: { ...danglingSaved.graphs.body!, boundary: { body: boundaryItems(danglingSaved.graphs.body!.boundary, 'inputs')
      .map((item) => ({ ...item, kind: 'input', displayName: 'Outer entry' })) } },
    leaf: { ...danglingSaved.graphs.leaf!, boundary: { body: boundaryItems(danglingSaved.graphs.leaf!.boundary, 'inputs')
      .map((item) => ({ ...item, kind: 'input', displayName: 'Inner entry' })) } },
    sibling: { id: 'sibling', name: 'Sibling', nextOrdinal: 1, nets: {}, links: {},
      reroutes: { empty: { id: 'empty' } }, nodes: { target: { id: 'target', type: 'Amount', values: {} } } },
  }, view: { graphs: { ...danglingSaved.view.graphs,
    root: { ...danglingSaved.view.graphs.root!, nodes: { ...danglingSaved.view.graphs.root!.nodes,
      other: { position: { x: 1800, y: 100 }, frame: { open: true } } } },
    sibling: { nodes: { target: { position: { x: 240, y: 160 } } },
      reroutes: { empty: { position: { x: 70, y: 80 } } } },
  } } })
  expect(siblingDocument.diagnostics).toEqual([])
  const sibling = new DocumentStore(siblingDocument.document!, coreCommandRegistry())
  const siblingBefore = sibling.doc
  const siblingScene = () => buildScene({ document: sibling.doc, graphId: 'root',
    resolve: documentResolver(sibling.doc, () => schema), tokens: defaultTokens,
    measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const siblingHarness = interactionHarness(siblingScene(), {
    dispatch: (invocation) => sibling.dispatch(commandForScene(siblingScene(), invocation, sibling.doc)),
  })
  const fed = siblingScene().reroutes.find((dot) => dot.source?.graphId === 'leaf' && dot.source.id === 'last')!
  const empty = siblingScene().reroutes.find((dot) => dot.source?.graphId === 'sibling')!
  siblingHarness.fire('pointerdown', fed.x, fed.y, { altKey: true })
  siblingHarness.fire('pointermove', empty.x, empty.y)
  siblingHarness.fire('pointerup', empty.x, empty.y)
  expect(boundaryItems(sibling.doc.graphs.sibling!.boundary, 'inputs')).toEqual([
    { kind: 'input', id: 'out', displayName: 'out', binds: {
      kind: 'unbound', type: { kind: 'concrete', name: 'INT' }, viaReroute: 'empty',
    } },
  ])
  const crossedSibling = sibling.doc
  expect(loadDocument(JSON.parse(JSON.stringify(crossedSibling))).document).toEqual(crossedSibling)
  expect(sibling.dispatch({ command: 'link.connect', params: { graphId: 'sibling',
    from: { reroute: 'empty' }, to: { node: 'target', port: 'amount' },
  } }).ok).toBe(true)
  const siblingRun = compile({ document: sibling.doc, revision: 1, resolve: () => schema,
    scope: { kind: 'full' }, connection: 'test' as never, schemaHash: 'test' })
  expect(siblingRun.ok).toBe(true)
  if (siblingRun.ok) expect(siblingRun.artifact.prompt['other.target']!.inputs.amount).toEqual(['source', 0])
  expect(sibling.undo()).toBe(true)
  expect(sibling.doc.graphs.sibling!.boundary).toEqual(crossedSibling.graphs.sibling!.boundary)
  expect(sibling.undo()).toBe(true)
  for (const graphId of ['root', 'body', 'leaf', 'sibling']) {
    expect(sibling.doc.graphs[graphId]!.boundary).toEqual(siblingBefore.graphs[graphId]!.boundary)
    expect(sibling.doc.graphs[graphId]!.links).toEqual(siblingBefore.graphs[graphId]!.links)
  }
  siblingHarness.controller.dispose()
  const danglingInner = danglingScene().nodes.find((node) => node.source?.nodeId === 'inner')!
  const mismatchHarness = interactionHarness(danglingScene(), {
    dispatch: (invocation) => dangling.dispatch(commandForScene(danglingScene(), invocation, dangling.doc)),
  })
  const incompatible = danglingInner.layout.pins.find((pin) => pin.portId === 'text')!
  mismatchHarness.fire('pointerdown', danglingBend.x, danglingBend.y, { altKey: true })
  mismatchHarness.fire('pointermove', danglingInner.x, danglingInner.y + incompatible.y)
  mismatchHarness.fire('pointerup', danglingInner.x, danglingInner.y + incompatible.y)
  expect(dangling.doc).toBe(danglingSaved)
  mismatchHarness.controller.dispose()
  expect(dangling.dispatch(commandForScene(danglingScene(), { command: 'link.connect', params: {
    graphId: 'root', from: { reroute: danglingBend.id }, to: { node: danglingInner.id, port: 'amount' },
  } }, dangling.doc)).ok).toBe(true)
  expect(dangling.doc.graphs.leaf!.boundary).toEqual(danglingSaved.graphs.leaf!.boundary)
  expect(deriveBoundarySchema(dangling.doc.graphs.leaf!, () => schema).diagnostics).toEqual([])
  const danglingRun = compile({ document: dangling.doc, revision: 1, resolve: () => schema,
    scope: { kind: 'full' }, connection: 'test' as never, schemaHash: 'test' })
  expect(danglingRun.ok).toBe(true)
  if (danglingRun.ok) expect(danglingRun.artifact.prompt['frame.nested.inner']!.inputs.amount).toEqual(['source', 0])
  const beforeRefeed = dangling.doc
  expect(dangling.dispatch(commandForScene(danglingScene(), { command: 'link.connect', params: {
    graphId: 'root', from: { node: 'source', port: 'out' }, to: { reroute: danglingBend.id },
  } }, dangling.doc)).ok).toBe(true)
  expect(dangling.doc.graphs.leaf).toEqual(beforeRefeed.graphs.leaf)
  expect(dangling.doc.graphs.body).toEqual(beforeRefeed.graphs.body)
  expect(dangling.undo()).toBe(true)
  expect(dangling.undo()).toBe(true)
  expect(dangling.doc.graphs.leaf).toEqual({ ...danglingSaved.graphs.leaf, nextOrdinal: 2 })
  expect(dangling.undo()).toBe(true)
  expect(dangling.doc.graphs.leaf).toEqual({ ...routedBefore.graphs.leaf, nextOrdinal: 2 })
  expect(dangling.doc.graphs.body).toEqual(routedBefore.graphs.body)
  expect(dangling.doc.graphs.root!.links).toEqual(routedBefore.graphs.root!.links)
  danglingHarness.controller.dispose()
  const inwardDocument = loadDocument({ ...routedBefore, graphs: { ...routedBefore.graphs,
    leaf: { ...routedBefore.graphs.leaf!, nodes: { ...routedBefore.graphs.leaf!.nodes,
      authority: { id: 'authority', type: 'Amount', values: {} },
      target: { id: 'target', type: 'Amount', values: {} } },
      links: {
        branch: { id: 'branch', from: { reroute: 'first' }, to: { node: 'authority', port: 'amount' } },
        ...routedBefore.graphs.leaf!.links,
        consume: { id: 'consume', from: { reroute: 'last' }, to: { node: 'target', port: 'amount' } },
      } },
  } })
  expect(inwardDocument.diagnostics).toEqual([])
  const inwardRoute = new DocumentStore(inwardDocument.document!, coreCommandRegistry())
  const inwardBefore = inwardRoute.doc
  const inwardScene = () => buildScene({ document: inwardRoute.doc, graphId: 'root',
    resolve: documentResolver(inwardRoute.doc, () => schema), tokens: defaultTokens,
    measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const inwardHarness = interactionHarness(inwardScene(), {
    dispatch: (invocation) => inwardRoute.dispatch(commandForScene(inwardScene(), invocation, inwardRoute.doc)),
  })
  const entering = inwardScene().nodes.find((node) => node.id === 'source')!
  const enteringPin = entering.layout.pins.find((pin) => pin.direction === 'out')!
  const firstBend = inwardScene().reroutes.find((dot) => dot.source?.id === 'first')!
  inwardHarness.fire('pointerdown', entering.x + entering.layout.width, entering.y + enteringPin.y)
  inwardHarness.fire('pointermove', firstBend.x, firstBend.y)
  inwardHarness.fire('pointerup', firstBend.x, firstBend.y)
  expect(boundaryItems(inwardRoute.doc.graphs.leaf!.boundary, 'inputs').map((item) => item.binds)).toEqual([
    { kind: 'port', node: 'authority', port: 'amount', viaReroute: 'first' },
  ])
  expect(Object.values(inwardRoute.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'amount' } },
  ])
  expect(inwardRoute.doc.graphs.leaf!.links).toEqual({
    branch: inwardBefore.graphs.leaf!.links.branch,
    bend: inwardBefore.graphs.leaf!.links.bend, consume: inwardBefore.graphs.leaf!.links.consume,
  })
  expect(deriveBoundarySchema(inwardRoute.doc.graphs.leaf!, () => schema).diagnostics).toEqual([])
  expect(inwardScene().links.some((link) => link.boundary && link.to.kind === 'reroute' && link.to.reroute === firstBend.id)).toBe(true)
  expect(loadDocument(JSON.parse(JSON.stringify(inwardRoute.doc))).document).toEqual(inwardRoute.doc)
  const beforePass = inwardRoute.doc
  const passScene = inwardScene()
  const exitBend = passScene.reroutes.find((dot) => dot.source?.id === 'last')!
  const pass = inwardRoute.dispatch(commandForScene(passScene, { command: 'link.connect', params: {
    graphId: 'root', from: { reroute: exitBend.id }, to: { node: 'sink', port: 'amount' },
  } }, inwardRoute.doc))
  expect(pass.ok).toBe(true)
  const passed = inwardRoute.doc
  expect(passed.graphs.leaf!.links).toEqual(beforePass.graphs.leaf!.links)
  for (const graphId of ['body', 'leaf']) {
    const derived = deriveBoundarySchema(passed.graphs[graphId]!, documentResolver(passed, () => schema))
    expect(derived.diagnostics).toEqual([])
    const frame = inwardScene().nodes.find((node) => node.frame?.graphId === graphId)!
    expect(frame.layout.pins.map((pin) => ({ direction: pin.direction, label: pin.label, type: pin.type }))).toEqual([
      { direction: 'in', label: 'amount', type: { kind: 'concrete', name: 'INT' } },
      { direction: 'out', label: 'amount', type: { kind: 'concrete', name: 'INT' } },
    ])
  }
  expect(loadDocument(JSON.parse(JSON.stringify(passed))).document).toEqual(passed)
  const renamed = new DocumentStore(passed, coreCommandRegistry())
  const leafOutput = boundaryItems(passed.graphs.leaf!.boundary, 'outputs')[0]!
  expect(renamed.dispatch({ command: 'boundary.renameItem', params: {
    graphId: 'leaf', side: 'inputs', itemId: 'amount', displayName: 'Entry',
  } }).ok).toBe(true)
  expect(renamed.dispatch({ command: 'boundary.renameItem', params: {
    graphId: 'leaf', side: 'outputs', itemId: leafOutput.id, displayName: 'Exit',
  } }).ok).toBe(true)
  const renamedScene = buildScene({ document: renamed.doc, graphId: 'root', resolve: documentResolver(renamed.doc, () => schema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  expect(renamedScene.nodes.find((node) => node.frame?.graphId === 'leaf')!.layout.pins.map((pin) => pin.label)).toEqual(['Entry', 'Exit'])
  const forRun = { ...passed, graphs: { ...passed.graphs,
    root: { ...passed.graphs.root!, nodes: { ...passed.graphs.root!.nodes,
      source: { ...passed.graphs.root!.nodes.source!, values: { amount: 7 } } } },
    leaf: { ...passed.graphs.leaf!, nodes: { ...passed.graphs.leaf!.nodes,
      inner: { ...passed.graphs.leaf!.nodes.inner!, values: { amount: 9 } } } },
  } }
  const directLinks = Object.fromEntries(Object.entries(forRun.graphs.root.links).map(([id, link]) =>
    [id, 'node' in link.to && link.to.node === 'sink' ? { ...link, from: { node: asNodeId('source'), port: asPortId('out') } } : link]))
  const runPass = (document: WorkflowDocument) => compile({ document, revision: 1, resolve: () => schema,
    scope: { kind: 'full' }, connection: 'test' as never, schemaHash: 'test' })
  const passRun = runPass(forRun)
  const directRun = runPass({ ...forRun, graphs: { ...forRun.graphs, root: { ...forRun.graphs.root, links: directLinks } } })
  expect(passRun.ok).toBe(true)
  expect(directRun.ok).toBe(true)
  if (passRun.ok && directRun.ok) {
    expect(passRun.artifact.prompt.sink!.inputs.amount).toEqual(['source', 0])
    expect(passRun.artifact.prompt['frame.nested.target']!.inputs.amount).toEqual(['source', 0])
    expect(passRun.artifact.prompt).toEqual(directRun.artifact.prompt)
  }
  const refed = new DocumentStore(forRun, coreCommandRegistry())
  expect(refed.dispatch({ command: 'link.connect', params: {
    graphId: 'leaf', from: { node: 'inner', port: 'out' }, to: { reroute: 'last' },
  } }).ok).toBe(true)
  expect(refed.doc.graphs.leaf!.boundary).toEqual(forRun.graphs.leaf!.boundary)
  expect(refed.doc.graphs.leaf!.links.consume).toEqual(forRun.graphs.leaf!.links.consume)
  expect(refed.doc.graphs.leaf!.links.bend).toBeUndefined()
  expect(deriveBoundarySchema(refed.doc.graphs.leaf!, () => schema).diagnostics).toEqual([])
  const refedRun = runPass(refed.doc)
  expect(refedRun.ok).toBe(true)
  if (refedRun.ok) {
    expect(refedRun.artifact.prompt.sink!.inputs.amount).toEqual(['frame.nested.inner', 0])
    expect(refedRun.artifact.prompt['frame.nested.target']!.inputs.amount).toEqual(['frame.nested.inner', 0])
    expect(refedRun.artifact.prompt['frame.nested.authority']!.inputs.amount).toEqual(['source', 0])
  }
  expect(loadDocument(JSON.parse(JSON.stringify(refed.doc))).document).toEqual(refed.doc)
  expect(refed.undo()).toBe(true)
  expect(refed.doc.graphs.leaf!.boundary).toEqual(forRun.graphs.leaf!.boundary)
  expect(refed.doc.graphs.leaf!.links).toEqual(forRun.graphs.leaf!.links)
  expect(inwardRoute.undo()).toBe(true)
  expect(inwardRoute.doc.graphs.leaf).toEqual(beforePass.graphs.leaf)
  expect(inwardRoute.doc.graphs.body).toEqual(beforePass.graphs.body)
  expect(inwardRoute.doc.graphs.root!.links).toEqual(beforePass.graphs.root!.links)
  expect(inwardRoute.undo()).toBe(true)
  expect(inwardRoute.doc.graphs.leaf).toEqual(inwardBefore.graphs.leaf)
  expect(inwardRoute.doc.graphs.body).toEqual(inwardBefore.graphs.body)
  expect(inwardRoute.doc.graphs.root!.links).toEqual({})
  inwardHarness.controller.dispose()
  const unfedRoute = new DocumentStore({ ...inwardBefore, graphs: { ...inwardBefore.graphs,
    leaf: { ...inwardBefore.graphs.leaf!, links: {
      bend: inwardBefore.graphs.leaf!.links.bend!, consume: inwardBefore.graphs.leaf!.links.consume!,
    } },
  } }, coreCommandRegistry())
  const unfedBefore = unfedRoute.doc
  const unfedScene = buildScene({ document: unfedBefore, graphId: 'root',
    resolve: documentResolver(unfedBefore, () => schema), tokens: defaultTokens,
    measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const refusals: string[] = []
  const unfedHarness = interactionHarness(unfedScene, {
    dispatch: (invocation) => unfedRoute.dispatch(commandForScene(unfedScene, invocation, unfedRoute.doc)),
    onLinkDropRefused: (code) => refusals.push(code),
  })
  const unfedBend = unfedScene.reroutes.find((dot) => dot.source?.id === 'first')!
  const outsideTarget = unfedScene.nodes.find((node) => node.id === 'sink')!
  const outsideInput = outsideTarget.layout.pins.find((pin) => pin.direction === 'in')!
  unfedHarness.fire('pointerdown', unfedBend.x, unfedBend.y, { altKey: true })
  unfedHarness.fire('pointermove', outsideTarget.x, outsideTarget.y + outsideInput.y)
  unfedHarness.fire('pointerup', outsideTarget.x, outsideTarget.y + outsideInput.y)
  expect(refusals).toEqual(['wire.rerouteUnfed'])
  expect(unfedRoute.doc).toBe(unfedBefore)
  expect(unfedRoute.canUndo).toBe(false)
  unfedHarness.controller.dispose()
  const tapped = new DocumentStore(loadDocument({ ...routedBefore, graphs: { ...routedBefore.graphs,
    leaf: { ...routedBefore.graphs.leaf!, nodes: { ...routedBefore.graphs.leaf!.nodes,
      field: { id: 'field', type: 'Amount', values: { amount: 7 } } },
      boundary: { body: [{ kind: 'output', id: 'retained', binds: { kind: 'widgetTap', node: 'field', tap: 'amount', viaReroute: 'last' } }] },
      links: { ...routedBefore.graphs.leaf!.links,
        feed: { id: 'feed', from: { node: 'field', tap: 'amount' }, to: { reroute: 'first' } },
        driver: { id: 'driver', from: { node: 'inner', port: 'out' }, to: { node: 'field', port: 'amount' } },
      } },
  } }).document!, coreCommandRegistry())
  const tappedBefore = tapped.doc
  const tappedSchema: NodeSchema = { ...schema, body: schema.body.map((slot) => slot.kind === 'input'
    ? { ...slot, widget: { widgetType: 'INT', options: {}, default: 7 } } : slot) }
  const tappedScene = () => buildScene({ document: tapped.doc, graphId: 'root', resolve: documentResolver(tapped.doc, () => tappedSchema),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const tappedHarness = interactionHarness(tappedScene(), {
    dispatch: (invocation) => tapped.dispatch(commandForScene(tappedScene(), invocation, tapped.doc)),
  })
  const tappedLast = tappedScene().reroutes.find((dot) => dot.source?.id === 'last')!
  const tappedSink = tappedScene().nodes.find((node) => node.id === 'sink')!
  const tappedInput = tappedSink.layout.pins.find((pin) => pin.direction === 'in')!
  tappedHarness.fire('pointerdown', tappedLast.x, tappedLast.y, { altKey: true })
  tappedHarness.fire('pointermove', tappedSink.x, tappedSink.y + tappedInput.y)
  tappedHarness.fire('pointerup', tappedSink.x, tappedSink.y + tappedInput.y)
  expect(boundaryItems(tapped.doc.graphs.leaf!.boundary, 'outputs')).toEqual(boundaryItems(tappedBefore.graphs.leaf!.boundary, 'outputs'))
  expect(boundaryItems(tapped.doc.graphs.body!.boundary, 'outputs').map((item) => item.binds)).toEqual([
    { kind: 'port', node: 'nested', port: 'retained' },
  ])
  expect(tapped.doc.graphs.leaf!.links).toEqual(tappedBefore.graphs.leaf!.links)
  expect(tapped.undo()).toBe(true)
  expect(tapped.doc.graphs.leaf).toEqual(tappedBefore.graphs.leaf)
  expect(tapped.doc.graphs.body).toEqual(tappedBefore.graphs.body)
  tappedHarness.controller.dispose()
  const searches: LinkDropContext[] = []
  const searchScene = scene()
  const searchHarness = interactionHarness(searchScene, { onLinkDropOnEmpty: (drop) => searches.push(drop) })
  const outer = searchScene.nodes.find((node) => node.id === 'frame')!
  const nested = searchScene.nodes.find((node) => node.source?.nodeId === 'nested')!
  const searchInner = searchScene.nodes.find((node) => node.source?.nodeId === 'inner')!
  const dropFrom = (node: SceneNode, x: number, y: number): void => {
    const output = node.layout.pins.find((pin) => pin.direction === 'out')!
    searchHarness.fire('pointerdown', node.x + node.layout.width, node.y + output.y)
    searchHarness.fire('pointermove', x, y)
    searchHarness.fire('pointerup', x, y)
  }
  dropFrom(source, outer.x + 10, outer.y + outer.layout.height - 12)
  expect(searches.at(-1)?.destination).toEqual({ graphId: 'body', frameId: outer.id })
  dropFrom(source, nested.x + 12, nested.y + nested.layout.height - 12)
  expect(searches.at(-1)?.destination?.graphId).toBe('leaf')
  dropFrom(searchInner, nested.x, nested.y + nested.layout.height - 12)
  expect(searches.at(-1)?.destination?.frameId).toBe(outer.id)
  dropFrom(searchInner, outer.x, outer.y + outer.layout.height - 12)
  expect(searches.at(-1)?.destination).toEqual({ graphId: 'root' })
  const count = searches.length
  dropFrom(source, searchInner.x, searchInner.y + input.y)
  expect(searches).toHaveLength(count)
  expect(store.doc).toBe(before)
  const beforeMove = scene()
  const moving = beforeMove.nodes.find((node) => node.source?.nodeId === 'inner')!
  expect(store.dispatch(commandForScene(beforeMove, { command: 'node.move', params: {
    graphId: 'root', positions: { [moving.id]: { x: moving.x - 220, y: moving.y - 170 } },
  } })).ok).toBe(true)
  const moved = scene().nodes.find((node) => node.id === moving.id)!
  expect({ x: moved.x, y: moved.y }).toEqual({ x: moving.x - 220, y: moving.y - 170 })
  for (const id of ['source', 'sink']) {
    const old = beforeMove.nodes.find((node) => node.id === id)!
    const next = scene().nodes.find((node) => node.id === id)!
    expect({ x: next.x, y: next.y }).toEqual({ x: old.x, y: old.y })
  }
  expect(store.undo()).toBe(true)
  expect(scene()).toEqual(beforeMove)
})

describe('node resize geometry', () => {
  const start = { x: 100, y: 80, width: 200, height: 120 }

  it('clamps moving edges without moving the anchored corner', () => {
    const nw = resizedNodeBounds(start, 300, 200, 600, 580, 'nw', 80, 60)
    expect(nw).toEqual({ x: 220, y: 140, width: 80, height: 60 })
    expect(nw.x + nw.width).toBe(300)
    expect(nw.y + nw.height).toBe(200)
    const se = resizedNodeBounds(start, 100, 80, -400, -420, 'se', 80, 60)
    expect(se).toEqual({ x: 100, y: 80, width: 80, height: 60 })
  })

})

describe('node selection modifiers', () => {
  const linkedScene = (): Scene => {
    const scene = interactionScene() as any
    const base = scene.nodes[1]
    scene.nodes.push(
      { ...base, id: 'n3', x: 390, node: { ...base.node, id: 'n3' } },
      { ...base, id: 'n4', x: 580, node: { ...base.node, id: 'n4' } },
    )
    scene.links = [
      { id: 'l1', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'in' }, x1: 0, y1: 0, x2: 0, y2: 0 },
      { id: 'l2', from: { kind: 'port', node: 'n2', port: 'out' }, to: { kind: 'port', node: 'n3', port: 'in' }, x1: 0, y1: 0, x2: 0, y2: 0 },
    ]
    return scene
  }

  it('Shift-click selects every node on the directed path between endpoints', () => {
    const changed = vi.fn()
    const harness = interactionHarness(linkedScene(), { onSelectionChange: changed })
    harness.controller.setSelection(['n1'])

    harness.fire('pointerdown', 410, 15, { shiftKey: true })

    expect(new Set(changed.mock.calls.at(-1)![0])).toEqual(new Set(['n1', 'n2', 'n3']))
  })

  it('Shift-click with an empty selection toggles the clicked node', () => {
    const changed = vi.fn()
    const harness = interactionHarness(linkedScene(), { onSelectionChange: changed })

    harness.fire('pointerdown', 410, 15, { shiftKey: true })

    expect(changed).toHaveBeenLastCalledWith(
      new Set(['n3']), new Set(), new Set(), new Set(),
    )
  })

  it('Ctrl and Meta clicks still toggle nodes additively', () => {
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      const changed = vi.fn()
      const harness = interactionHarness(interactionScene(), { onSelectionChange: changed })
      harness.controller.setSelection(['n1'])
      harness.fire('pointerdown', 220, 15, modifier)
      expect(changed).toHaveBeenLastCalledWith(
        new Set(['n1', 'n2']), new Set(), new Set(), new Set(),
      )
    }
  })

  it('Ctrl+Shift remains an alias for the directed connectivity range', () => {
    const scene = linkedScene()
    expect([...connectivityRangeSelection(scene, new Set(['n1']), 'n3')!.nodes]).toEqual(['n1', 'n2', 'n3'])
    expect([...connectivityRangeSelection(scene, new Set(['n3']), 'n1')!.nodes]).toEqual(['n3', 'n1', 'n2'])

    const changed = vi.fn()
    const harness = interactionHarness(scene, { onSelectionChange: changed })
    harness.controller.setSelection(['n1'])
    harness.fire('pointerdown', 410, 15, { ctrlKey: true, shiftKey: true })
    expect(new Set(changed.mock.calls.at(-1)![0])).toEqual(new Set(['n1', 'n2', 'n3']))
  })

  it('Shift-click on an unconnected node falls back to additive toggle', () => {
    const changed = vi.fn()
    const harness = interactionHarness(linkedScene(), { onSelectionChange: changed })
    harness.controller.setSelection(['n1'])
    harness.fire('pointerdown', 600, 15, { shiftKey: true })
    expect(changed).toHaveBeenLastCalledWith(
      new Set(['n1', 'n4']), new Set(), new Set(), new Set(),
    )
  })

  it('Shift-click on a selected unconnected node toggles it off', () => {
    const changed = vi.fn()
    const harness = interactionHarness(linkedScene(), { onSelectionChange: changed })
    harness.controller.setSelection(['n1', 'n4'])

    harness.fire('pointerdown', 600, 15, { shiftKey: true })

    expect(changed).toHaveBeenLastCalledWith(
      new Set(['n1']), new Set(), new Set(), new Set(),
    )
  })

  it('Shift-click keeps previously selected nodes outside the connecting path', () => {
    const changed = vi.fn()
    const harness = interactionHarness(linkedScene(), { onSelectionChange: changed })
    harness.controller.setSelection(['n1', 'n4'])

    harness.fire('pointerdown', 410, 15, { shiftKey: true })

    expect(new Set(changed.mock.calls.at(-1)![0])).toEqual(new Set(['n1', 'n2', 'n3', 'n4']))
  })

  it('a drag started by Shift-click moves the whole connectivity range', () => {
    const harness = interactionHarness(linkedScene())
    harness.controller.setSelection(['n1'])

    harness.fire('pointerdown', 410, 15, { shiftKey: true })
    harness.fire('pointermove', 420, 25, { shiftKey: true })
    harness.fire('pointerup', 420, 25, { shiftKey: true })

    expect(harness.dispatched).toEqual([{
      command: 'node.move',
      params: {
        graphId: 'g0',
        positions: {
          n1: { x: 20, y: 20 },
          n2: { x: 210, y: 20 },
          n3: { x: 400, y: 20 },
        },
      },
    }])
  })

  it('Shift-click selects reroutes on the connecting path but not unrelated reroutes', () => {
    const scene = linkedScene() as any
    scene.reroutes.push({ id: 'r2', x: 500, y: 100, typeName: 'FLOAT' })
    scene.links = [
      { id: 'l1', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'reroute', reroute: 'r1' }, x1: 0, y1: 0, x2: 0, y2: 0 },
      { id: 'l2', from: { kind: 'reroute', reroute: 'r1' }, to: { kind: 'port', node: 'n2', port: 'in' }, x1: 0, y1: 0, x2: 0, y2: 0 },
    ]
    const changed = vi.fn()
    const harness = interactionHarness(scene, { onSelectionChange: changed })
    harness.controller.setSelection(['n1'])

    harness.fire('pointerdown', 220, 15, { shiftKey: true })

    expect(changed).toHaveBeenLastCalledWith(
      new Set(['n1', 'n2']), new Set(), new Set(['r1']), new Set(),
    )
  })

  it('a drag started by a rerouted Shift-click range moves its reroutes', () => {
    const scene = linkedScene() as any
    scene.reroutes.push({ id: 'r2', x: 500, y: 100, typeName: 'FLOAT' })
    scene.links = [
      { id: 'l1', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'reroute', reroute: 'r1' }, x1: 0, y1: 0, x2: 0, y2: 0 },
      { id: 'l2', from: { kind: 'reroute', reroute: 'r1' }, to: { kind: 'port', node: 'n2', port: 'in' }, x1: 0, y1: 0, x2: 0, y2: 0 },
    ]
    const harness = interactionHarness(scene)
    harness.controller.setSelection(['n1'])

    harness.fire('pointerdown', 220, 15, { shiftKey: true })
    harness.fire('pointermove', 230, 25, { shiftKey: true })
    harness.fire('pointerup', 230, 25, { shiftKey: true })

    expect(harness.dispatched).toEqual([{
      command: 'selection.move',
      params: {
        graphId: 'g0',
        nodes: { n1: { x: 20, y: 20 }, n2: { x: 210, y: 20 } },
        reroutes: { r1: { x: 410, y: 110 } },
      },
    }])
  })
})

describe('marquee selection', () => {
  it('includes reroute dots inside the rectangle', () => {
    const changed = vi.fn()
    const harness = interactionHarness(interactionScene(), { onSelectionChange: changed })

    harness.fire('pointerdown', 380, 80, { ctrlKey: true })
    harness.fire('pointermove', 420, 120, { ctrlKey: true })
    harness.fire('pointerup', 420, 120, { ctrlKey: true })

    expect(changed).toHaveBeenLastCalledWith(
      new Set(), new Set(), new Set(['r1']), new Set(),
    )
  })

  it('Select All matches a full-canvas marquee across every selectable citizen kind', () => {
    const scene = interactionScene() as any
    scene.groups = [{ id: 'grp0', title: 'all', x: 0, y: 0, width: 700, height: 200 }]
    scene.boundaryNodes = [{
      side: 'inputs', x: 720, y: 20,
      layout: { width: 100, height: 80, headerHeight: 24, pins: [], rows: [], title: 'Inputs' },
    }]
    const changed = vi.fn()
    const harness = interactionHarness(scene, { onSelectionChange: changed })

    harness.fire('pointerdown', -100, -100, { ctrlKey: true })
    harness.fire('pointermove', 900, 300, { ctrlKey: true })
    harness.fire('pointerup', 900, 300, { ctrlKey: true })
    const marquee = changed.mock.calls.at(-1)

    harness.controller.setSelection([])
    harness.controller.selectAll()
    const selectAll = changed.mock.calls.at(-1)

    expect(selectAll).toEqual(marquee)
    expect(selectAll).toEqual([
      new Set(['n1', 'n2', '@boundary:inputs']),
      new Set(),
      new Set(['r1']),
      new Set(['grp0']),
    ])
  })

  it('Select All reads only the current graph scene after entering a subgraph', () => {
    const root = interactionScene()
    const changed = vi.fn()
    const harness = interactionHarness(root, { onSelectionChange: changed })
    const subgraph = {
      ...interactionScene(),
      graphId: 'gSub',
      nodes: [interactionScene().nodes[0]!],
      reroutes: [],
      groups: [],
      boundaryNodes: [],
    }

    harness.controller.selectAll()
    harness.replaceScene(subgraph)
    expect(changed).toHaveBeenLastCalledWith(
      new Set(), new Set(), new Set(), new Set(),
    )
    harness.controller.selectAll()

    expect(changed).toHaveBeenLastCalledWith(
      new Set(['n1']), new Set(), new Set(), new Set(),
    )
  })

})

describe('canvas hover targets', () => {
  it('offers whole pin names and types at frame names and rings and entered boundary rows', () => {
    const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'FLOAT' } }] }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'pin-help', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { frame: { id: 'frame', type: '#body', values: {} } }, links: {}, nets: {}, reroutes: {} },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { inner: { id: 'inner', type: 'Pass', values: {} } }, links: {}, nets: {}, reroutes: {},
        boundary: { body: [
          { kind: 'input', id: 'input', displayName: 'A long input name that is cut on the frame', binds: { kind: 'port', node: 'inner', port: 'in' } },
          { kind: 'output', id: 'output', displayName: 'Short', binds: { kind: 'port', node: 'inner', port: 'out' } },
        ] } },
    }, view: { graphs: { root: { nodes: { frame: { position: { x: 300, y: 100 }, frame: { open: true } } } },
      body: { nodes: { inner: { position: { x: 70, y: 70 } } } } } } }).document!
    const resolve = documentResolver(document, () => schema)
    const scene = buildScene({ document, graphId: 'root', resolve, tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    const frame = scene.nodes.find((node) => node.id === 'frame')!
    const hover = vi.fn()
    const harness = interactionHarness(scene, { onHoverTarget: hover })
    for (const pin of frame.layout.pins) {
      const x = frame.x + (pin.direction === 'in' ? 0 : frame.layout.width)
      const y = frame.y + pin.y
      harness.fire('pointermove', x, y)
      expect(hover.mock.lastCall?.[0]).toMatchObject({ kind: 'pin', hit: { pin: { label: pin.label }, type: pin.type } })
      const nameX = x + (pin.direction === 'in' ? 30 : -30)
      harness.fire('pointermove', nameX, y - defaultTokens.fontSize)
      expect(hover.mock.lastCall?.[0]).toMatchObject({ kind: 'pin', hit: { pin: { label: pin.label }, type: pin.type } })
      const inner = scene.nodes.find((node) => node.source?.nodeId === 'inner')!
      const { source: _source, ...outside } = inner
      harness.replaceScene({ ...scene, nodes: [...scene.nodes, { ...outside, id: 'outside',
        x: nameX - 10, y: y - defaultTokens.fontSize - 10 }] })
      harness.fire('pointermove', nameX, y - defaultTokens.fontSize)
      expect(hover.mock.lastCall?.[0]).not.toMatchObject({ kind: 'pin', hit: { node: { id: 'frame' } } })
      harness.replaceScene(scene)
    }
    const entered = buildScene({ document, graphId: 'body', resolve, tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    harness.replaceScene(entered)
    for (const panel of entered.boundaryNodes) {
      const pin = panel.layout.pins[0]!
      for (const x of [panel.x + panel.layout.width / 2, panel.x + (pin.direction === 'in' ? 0 : panel.layout.width)]) {
        harness.fire('pointermove', x, panel.y + pin.y)
        expect(hover.mock.lastCall?.[0]).toMatchObject({ kind: 'boundary-pin', hit: { item: pin.portId, type: pin.type } })
      }
      const x = panel.x + panel.layout.width / 2
      const y = panel.y + pin.y
      const hiddenFrame = { ...frame, x: x - defaultTokens.padX - 30,
        y: y - frame.layout.pins[0]!.y + defaultTokens.fontSize }
      harness.replaceScene({ ...entered, nodes: [...entered.nodes, hiddenFrame] })
      harness.fire('pointermove', x, y)
      expect(hover.mock.lastCall?.[0]).toMatchObject({ kind: 'boundary-pin', hit: { item: pin.portId } })
      harness.replaceScene(entered)
    }
    harness.fire('pointermove', 5000, 5000)
    expect(hover.mock.lastCall?.[0]).toBeUndefined()
    harness.controller.dispose()
  })

  const sceneWithPins = (): Scene => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      {
        portId: 'input', address: { port: 'input' }, label: 'input', direction: 'in',
        y: 20, type: { kind: 'concrete', name: 'INT' },
      },
      {
        portId: 'output', address: { port: 'output' }, label: 'output', direction: 'out',
        y: 20, type: { kind: 'concrete', name: 'FLOAT' },
      },
    ]
    scene.nodes[1].layout.pins = [{
      portId: 'input', address: { port: 'input' }, label: 'input', direction: 'in',
      y: 20, type: { kind: 'concrete', name: 'FLOAT' },
    }]
    return scene
  }

  const sceneWithWidgetTap = (): Scene => {
    const scene = sceneWithPins() as any
    scene.nodes[0].layout.pins.push({
      portId: 'amount', address: { port: 'amount' }, label: 'Amount value', direction: 'out',
      y: 32, type: { kind: 'concrete', name: 'FLOAT' }, widgetTap: true,
    })
    return scene
  }

  it('sets distinct input and output pin hover identities only when they change', () => {
    const harness = interactionHarness(sceneWithPins())

    harness.fire('pointermove', 10, 30)
    expect(harness.overlays.at(-1)).toMatchObject({
      hoveredPin: { nodeId: 'n1', portId: 'input', direction: 'in' },
    })
    const inputPaints = harness.overlays.length
    harness.fire('pointermove', 11, 30)
    expect(harness.overlays).toHaveLength(inputPaints)

    harness.fire('pointermove', 110, 30)
    expect(harness.overlays.at(-1)).toMatchObject({
      hoveredPin: { nodeId: 'n1', portId: 'output', direction: 'out' },
    })
  })

  it('retains keyboard-focused pin identity across pointer overlay updates', () => {
    const harness = interactionHarness(sceneWithPins())
    harness.controller.setFocusedTarget({ nodeId: 'n1', pin: { portId: 'input', direction: 'in' } })
    expect(harness.overlays.at(-1)).toMatchObject({ focusedTarget: { nodeId: 'n1', pin: { portId: 'input', direction: 'in' } } })
    harness.fire('pointermove', 110, 30)
    expect(harness.overlays.at(-1)).toMatchObject({
      focusedTarget: { nodeId: 'n1', pin: { portId: 'input', direction: 'in' } },
      hoveredPin: { nodeId: 'n1', portId: 'output', direction: 'out' },
    })
    const paints = harness.overlays.length
    harness.controller.setFocusedTarget({ nodeId: 'n1', pin: { portId: 'input', direction: 'in', widgetTap: true } })
    expect(harness.overlays).toHaveLength(paints + 1)
    expect(harness.overlays.at(-1)).toMatchObject({
      focusedTarget: { nodeId: 'n1', pin: { portId: 'input', direction: 'in', widgetTap: true } },
    })
    harness.controller.setFocusedTarget(undefined)
    expect(harness.overlays.at(-1)).not.toHaveProperty('focusedTarget')
  })

  it('sets widget-row hover and clears detailed hover on leave and scene replacement', () => {
    const harness = interactionHarness(sceneWithPins())

    harness.fire('pointermove', 50, 35)
    expect(harness.overlays.at(-1)).toMatchObject({
      hoveredWidget: { nodeId: 'n1', valueKey: 'amount' },
    })
    harness.fire('pointerleave', 50, 35)
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredWidget')

    harness.fire('pointermove', 10, 30)
    expect(harness.overlays.at(-1)).toHaveProperty('hoveredPin')
    harness.replaceScene(sceneWithPins())
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredPin')
  })

  it('exposes a note original text only within its own shared-line cell', () => {
    const base = interactionScene()
    const node = base.nodes[0]!
    const note = { kind: 'note' as const, noteId: 'result', y: 20, height: 24, inset: 10, width: 40, text: 'First\nsecond line' }
    const scene = { ...base, nodes: [{ ...node, layout: { ...node.layout, rows: [note] } }] }
    const targets: (CanvasHoverTarget | undefined)[] = []
    const harness = interactionHarness(scene, { onHoverTarget: (target) => targets.push(target) })
    harness.fire('pointermove', 40, 40)
    expect(targets.at(-1)).toMatchObject({ kind: 'note', row: { text: 'First\nsecond line' } })
    harness.fire('pointermove', 61, 40)
    expect(targets.at(-1)).toBeUndefined()
    harness.fire('pointermove', 40, 40)
    harness.replaceScene({ ...scene, nodes: [{ ...node, layout: { ...node.layout, rows: [{ ...note, text: '' }] } }] })
    harness.controller.refreshHover()
    expect(targets.at(-1)).toBeUndefined()
  })

  it('uses the full multiline row rectangle for widget hover', () => {
    const scene = sceneWithPins() as any
    // Leave ordinary node body below the row so the outside sample proves
    // the row boundary, not merely the node boundary.
    scene.nodes[0].layout.height = 110
    scene.nodes[0].layout.rows[0].height = 72
    scene.nodes[0].layout.rows[0].viewId = 'core.text'
    delete scene.nodes[0].layout.rows[0].numberField
    scene.nodes[0].layout.rows[0].rows = 2
    scene.nodes[0].layout.rows[0].spec = { widgetType: 'STRING', options: {}, multiline: true }
    const harness = interactionHarness(scene)

    harness.fire('pointermove', 50, 92)
    expect(harness.overlays.at(-1)).toMatchObject({
      hoveredWidget: { nodeId: 'n1', valueKey: 'amount' },
    })
    expect(harness.overlays.at(-1)).not.toHaveProperty('textBoxEdge')
    // The band along the box's bottom edge belongs to its height bar.
    harness.fire('pointermove', 50, 99)
    expect(harness.overlays.at(-1)).toMatchObject({ textBoxEdge: { nodeId: 'n1', valueKey: 'amount' } })
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredWidget')
    harness.fire('pointermove', 50, 106)
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredWidget')
    expect(harness.overlays.at(-1)).not.toHaveProperty('textBoxEdge')
  })

  it('idle hover over a visible widget tap sets tap identity on the second tap move and clears on leave and scene replacement', () => {
    const hover = vi.fn()
    const harness = interactionHarness(sceneWithWidgetTap(), { onHoverTarget: hover })

    harness.fire('pointermove', 110, 42)
    harness.fire('pointermove', 110, 42)
    expect(harness.overlays.at(-1)).toMatchObject({
      hoveredPin: { nodeId: 'n1', portId: 'amount', direction: 'out', widgetTap: true },
    })
    expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'widgetTap',
      hit: expect.objectContaining({ input: 'amount' }),
    }))
    const tapPaints = harness.overlays.length
    harness.fire('pointermove', 110, 42)
    expect(harness.overlays).toHaveLength(tapPaints)

    harness.fire('pointerleave', 110, 42)
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredPin')
    harness.fire('pointermove', 50, 35)
    harness.fire('pointermove', 110, 42)
    harness.replaceScene(sceneWithWidgetTap())
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredPin')
  })

  it('clears pin hover at gesture ownership and does not churn it during the drag', () => {
    const harness = interactionHarness(sceneWithPins())
    harness.fire('pointermove', 110, 30)
    harness.fire('pointerdown', 110, 30)
    const afterOwnership = harness.overlays.length
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredPin')

    harness.fire('pointermove', 200, 30, { buttons: 1 })
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredPin')
    expect((harness.overlays.at(-1) as any).dropTargets).toContain('n2:input:in')
    expect(harness.overlays.length).toBeGreaterThanOrEqual(afterOwnership)
    expect(harness.overlays.slice(afterOwnership)).not.toContainEqual(
      expect.objectContaining({ hoveredPin: expect.anything() }),
    )
  })

  it('refreshes source hover at wire release without another pointer move', () => {
    const harness = interactionHarness(sceneWithPins())
    harness.fire('pointermove', 110, 30)
    harness.fire('pointerdown', 110, 30)
    harness.fire('pointermove', 200, 30, { buttons: 1 })
    expect((harness.overlays.at(-1) as any).dropTargets).toContain('n2:input:in')
    harness.fire('pointerup', 200, 30)
    expect(harness.overlays.at(-1)).toMatchObject({ hoveredNode: 'n2' })
    harness.fire('pointermove', 50, 35)
    expect(harness.overlays.at(-1)).toMatchObject({ hoveredNode: 'n1' })
  })

  it('toolbox separator and padding suppress graph hover targets underneath', () => {
    const hover = vi.fn()
    const nodeHover = vi.fn()
    const toolbox: ToolboxLayout = {
      x: 5,
      y: 5,
      width: 100,
      height: 35,
      rows: [{
        x: 10,
        y: 8,
        width: 90,
        height: 28,
        panel: { x: 5, y: 5, width: 100, height: 35 },
        entries: [{ kind: 'separator', x: 50, y: 14, width: 1, height: 16.8 }],
      }],
      buttons: [],
    }
    const harness = interactionHarness(interactionScene(), { onHoverTarget: hover, onNodeHover: nodeHover }, {}, toolbox)

    harness.fire('pointermove', 50.5, 20)

    expect(hover).toHaveBeenLastCalledWith(undefined)
    expect(nodeHover).not.toHaveBeenCalledWith('n1')
    expect(harness.overlays.at(-1)).not.toMatchObject({ hoveredNode: 'n1' })
  })

  it('emits wire hover targets so the host can resolve mismatch, record and recorded-value help', () => {
    const hover = vi.fn()
    const scene = interactionScene() as any
    scene.links = [
      {
        id: 'bad', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'in' },
        x1: 110, y1: 70, x2: 200, y2: 70, mismatch: true,
        diagnostics: [{ severity: 'warning', message: 'types do not match' }],
      },
      {
        id: 'good', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'in' },
        x1: 110, y1: 90, x2: 200, y2: 90,
      },
      {
        id: 'record', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'in' },
        x1: 110, y1: 110, x2: 200, y2: 110,
        fromType: { kind: 'record', name: 'Settings', fields: [] },
      },
    ]
    const harness = interactionHarness(scene, { onHoverTarget: hover })

    harness.fire('pointermove', 155, 70)
    expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'link',
      hit: expect.objectContaining({ midpoint: true, link: expect.objectContaining({ id: 'bad' }) }),
    }))

    harness.fire('pointermove', 125, 70)
    expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'link',
      hit: expect.objectContaining({ midpoint: false, link: expect.objectContaining({ id: 'bad' }) }),
    }))

    harness.fire('pointermove', 155, 90)
    expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'link', hit: expect.objectContaining({ link: expect.objectContaining({ id: 'good' }) }),
    }))

    for (const x of [125, 155]) {
      harness.fire('pointermove', x, 110)
      expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({
        kind: 'link', hit: expect.objectContaining({ link: expect.objectContaining({ id: 'record' }) }),
      }))
    }
  })

  it('refreshHover re-announces the stationary pointer hover against the replaced scene', () => {
    const hover = vi.fn()
    const scene = interactionScene() as any
    scene.links = [{
      id: 'bad', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'in' },
      x1: 110, y1: 70, x2: 200, y2: 70, mismatch: true,
      diagnostics: [{ severity: 'warning', message: 'types do not match' }],
    }]
    const harness = interactionHarness(scene, { onHoverTarget: hover })

    harness.fire('pointermove', 155, 70)
    const rebuilt = structuredClone(scene)
    harness.replaceScene(rebuilt)
    hover.mockClear()

    harness.controller.refreshHover()
    expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'link',
      hit: expect.objectContaining({ midpoint: true, link: expect.objectContaining({ id: 'bad' }) }),
    }))
    // The re-announced hit must belong to the replaced scene, not the stale one.
    expect((hover.mock.calls.at(-1)![0] as any).hit.link).toBe(rebuilt.links[0])

    harness.fire('pointerleave', 155, 70)
    hover.mockClear()
    harness.controller.refreshHover()
    expect(hover).not.toHaveBeenCalled()
  })

  it('refreshHover stays silent after a gesture: the pre-drag idle position is stale', () => {
    const hover = vi.fn()
    const scene = interactionScene() as any
    scene.links = [{
      id: 'bad', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'in' },
      x1: 110, y1: 70, x2: 200, y2: 70, mismatch: true,
      diagnostics: [{ severity: 'warning', message: 'types do not match' }],
    }]
    const harness = interactionHarness(scene, { onHoverTarget: hover })

    harness.fire('pointermove', 155, 70) // idle hover over the midpoint
    harness.fire('pointerdown', 400, 300) // a gesture takes ownership elsewhere
    harness.fire('pointermove', 420, 320)
    harness.fire('pointerup', 420, 320)
    hover.mockClear()

    // The idle position predates the gesture; re-announcing it would hover
    // whatever happens to sit at the pre-drag coordinates.
    harness.controller.refreshHover()
    expect(hover).not.toHaveBeenCalled()
  })

  it('emits a badge before the underlying node header', () => {
    const hover = vi.fn()
    const badge = { id: 'core.subgraph', glyph: 'Subgraph', placement: 'title' as const, color: '#f00' }
    const harness = interactionHarness(interactionScene(), { onHoverTarget: hover }, { n1: [badge] })

    // n1 mark rect: x=84..100, y=12..28. This is also inside the header.
    harness.fire('pointermove', 95, 20)

    expect(hover).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'badge', x: 95, y: 20,
      hit: expect.objectContaining({ badge, node: expect.objectContaining({ id: 'n1' }) }),
    }))
  })

  it('FR5 scene replacement clears hover for a departed node', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointermove', 50, 15)
    expect(harness.overlays.at(-1)).toMatchObject({ hoveredNode: 'n1' })
    harness.replaceScene({ ...interactionScene(), nodes: [] })
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredNode')
  })

  it('FR5 a cross-graph replacement stales hover even when the id survives', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointermove', 50, 15)
    expect(harness.overlays.at(-1)).toMatchObject({ hoveredNode: 'n1' })
    harness.replaceScene({ ...interactionScene(), graphId: 'g1' })
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredNode')
  })

  it('FR5 a surviving marquee keeps its rectangle when hover is pruned', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointermove', 50, 15)
    harness.fire('pointerdown', 800, 500, { ctrlKey: true })
    harness.fire('pointermove', 830, 540, { ctrlKey: true })
    const marquee = (harness.overlays.at(-1) as any).marquee
    expect(marquee).toEqual({ x1: 800, y1: 500, x2: 830, y2: 540 })

    harness.replaceScene({ ...interactionScene(), nodes: [] })
    expect(harness.overlays.at(-1)).toEqual(expect.objectContaining({ marquee }))
    expect(harness.overlays.at(-1)).not.toHaveProperty('hoveredNode')

    harness.fire('pointermove', 850, 560, { ctrlKey: true })
    expect(harness.overlays.at(-1)).toMatchObject({
      marquee: { x1: 800, y1: 500, x2: 850, y2: 560 },
    })
  })
})

describe('context menus', () => {
  it('selects an unselected group before resolving its context menu', () => {
    const menu = vi.fn()
    const scene = interactionScene() as any
    scene.groups = [{ id: 'group', title: 'Group', x: 320, y: 10, width: 120, height: 100 }]
    const harness = interactionHarness(scene, { onContextMenu: menu })
    harness.controller.setSelection(['n1'])
    harness.fire('contextmenu', 350, 20)
    expect(harness.controller.getSelection()).toEqual(new Set())
    expect(harness.controller.getGroupSelection()).toEqual(new Set(['group']))
    expect(menu.mock.calls[0]![0]).toMatchObject({ kind: 'group-header', group: { id: 'group' } })
  })

  it('FR4 context menu re-resolves the hit when selection notification replaces the scene', () => {
    const menu = vi.fn()
    let harness: ReturnType<typeof interactionHarness>
    const next = { ...interactionScene(), nodes: [] }
    harness = interactionHarness(interactionScene(), {
      onSelectionChange: () => harness.renderer.setScene(next),
      onContextMenu: menu,
    })
    harness.fire('contextmenu', 50, 15)
    expect(menu).toHaveBeenCalledWith({ kind: 'empty' }, 50, 15, 50, 15)
  })

  it('FR4 a graph switch never targets a same-id entity in the new graph', () => {
    const menu = vi.fn()
    let harness: ReturnType<typeof interactionHarness>
    // Same node ids at the same positions, but a DIFFERENT graph: an id
    // collision across graphs is an unrelated entity, so no menu target
    // survives - not the re-hit, not the clicked node's body.
    const next = { ...interactionScene(), graphId: 'g1' }
    harness = interactionHarness(interactionScene(), {
      onSelectionChange: () => harness.renderer.setScene(next),
      onContextMenu: menu,
    })
    harness.fire('contextmenu', 50, 15)
    expect(menu).toHaveBeenCalledWith({ kind: 'empty' }, 50, 15, 50, 15)
  })

  it('FR4 a different pin on the same node degrades to the node body', () => {
    const menu = vi.fn()
    const pin = (port: string, y: number) => ({
      portId: port, address: { port }, direction: 'in', x: 0, y,
      type: { kind: 'concrete', name: 'FLOAT' },
    })
    const initial = interactionScene() as any
    initial.nodes[0].layout.pins = [pin('a', 12), pin('b', 30)]
    let harness: ReturnType<typeof interactionHarness>
    let current: Scene
    harness = interactionHarness(initial, {
      onSelectionChange: () => {
        current = structuredClone(initial)
        harness.renderer.setScene(current)
        // The recomputed world point now lands on pin 'b' - same kind, same
        // node, but a DIFFERENT menu target (menus are built per address).
        harness.setViewportOffset(0, 18)
      },
      onContextMenu: menu,
    })
    harness.fire('contextmenu', 10, 22)
    const hit = menu.mock.calls[0]![0]
    expect(hit).toMatchObject({ kind: 'body', node: { id: 'n1' } })
    expect(hit.node).toBe(current!.nodes[0])
  })

  it('FR4 recomputes world coordinates when the callback moves the viewport', () => {
    const menu = vi.fn()
    let harness: ReturnType<typeof interactionHarness>
    harness = interactionHarness(interactionScene(), {
      onSelectionChange: () => {
        harness.renderer.setScene(structuredClone(interactionScene()))
        harness.setViewportOffset(100, 200)
      },
      onContextMenu: menu,
    })
    harness.fire('contextmenu', 50, 15)
    expect(menu).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'body', node: expect.objectContaining({ id: 'n1' }) }),
      150, 215, 50, 15,
    )
  })
})

describe('occurrence region index pins', () => {
  it('connects a list and selects each-item when it enters an exposed Repeat Slot wall', () => {
    const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
    const video: TypeExpr = { kind: 'concrete', name: 'VIDEO' }
    const resolve = (type: string): NodeSchema | undefined => type.startsWith('#') ? undefined : {
      type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
      body: type === 'List' ? [{ kind: 'output', id: 'result', type: { kind: 'list', element: image } }]
        : [{ kind: 'typeChoice', id: 'media', required: true, rows: [], variants: [
          { key: 'video', type: video, rows: [] },
          { key: 'image', type: image, rows: [{ kind: 'input', id: 'fps',
            type: { kind: 'concrete', name: 'FLOAT' }, optional: true }] },
        ] }],
    }
    for (const open of [false, true]) {
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-slot-wall', root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
            loop: { id: 'loop', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
            source: { id: 'source', type: 'List', values: {} },
          } },
          body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
            nodes: { save: { id: 'save', type: 'Save', values: {} } },
            boundary: { body: [{ kind: 'input', id: 'feed', binds: { kind: 'port', node: 'save', port: 'media' } }] } },
        }, view: { graphs: {
          root: { nodes: { source: { position: { x: -400, y: 100 } },
            loop: { position: { x: 0, y: 0 }, frame: { open } } } },
          body: { nodes: { save: { position: { x: 150, y: 150 } } } },
        } } }).document!
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
      const sceneOf = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
        tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
      const scene = sceneOf()
      const harness = interactionHarness(scene, { dispatch: (invocation) => {
        const result = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
        expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
        return result
      } })
      const source = scene.nodes.find((node) => node.id === 'source')!
      const output = source.layout.pins.find((pin) => pin.direction === 'out')!
      const loop = scene.nodes.find((node) => node.id === 'loop')!
      const input = loop.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'feed')!
      harness.fire('pointerdown', source.x + (output.x ?? source.layout.width), source.y + output.y)
      harness.fire('pointermove', loop.x + (input.x ?? 0), loop.y + input.y)
      harness.fire('pointerup', loop.x + (input.x ?? 0), loop.y + input.y)
      expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
        { from: { node: 'source', port: 'result' }, to: { node: 'loop', port: 'feed' } },
      ])
      expect(store.doc.graphs.root!.nodes.loop!.region?.elementPorts).toEqual(['feed'])
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.root!.nodes).toEqual(document.graphs.root!.nodes)
      expect(store.doc.graphs.root!.links).toEqual({})
      expect(store.doc.graphs.body).toEqual(document.graphs.body)
      expect(store.doc.view).toEqual(document.view)
      expect(store.undo()).toBe(false)
      harness.controller.dispose()
    }
  })

  it('connects lists through Repeat edges without implicitly repeating ordinary nodes', () => {
    const int: TypeExpr = { kind: 'concrete', name: 'INT' }
    const list: TypeExpr = { kind: 'list', element: int }
    const resolve = (type: string): NodeSchema | undefined => type.startsWith('#') ? undefined : {
      type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
      body: type === 'ClosedList' ? [{ kind: 'section', id: 'box', collapsedByDefault: true,
        rows: [{ kind: 'output', id: 'result', type: list }] }] : [
        { kind: 'input', id: 'value', type: type === 'List' ? list : type === 'Tap' ? { kind: 'variable', templateId: 'T' } : int, optional: false },
        { kind: 'output', id: 'result', type: type === 'List' ? list : int },
        ...(type === 'Tap' ? [{ kind: 'input' as const, id: 'number', type: int, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 3 } }] : []),
      ],
    }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-list-crossing', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
        loop: { id: 'loop', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
        source: { id: 'source', type: 'List', values: {} }, sink: { id: 'sink', type: 'List', values: {} },
        plain: { id: 'plain', type: 'Scalar', values: {} },
        closed: { id: 'closed', type: 'ClosedList', values: {} },
      }, links: {}, nets: {}, reroutes: {} },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { work: { id: 'work', type: 'Tap', values: { number: 3 } } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
    }, view: { graphs: {
      root: { nodes: { source: { position: { x: -400, y: 100 } }, loop: { position: { x: 0, y: 0 }, frame: { open: true } },
        sink: { position: { x: 1000, y: 100 } }, plain: { position: { x: -400, y: 500 } },
        closed: { position: { x: -400, y: 800 } } } },
      body: { nodes: { work: { position: { x: 100, y: 150 } } } },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const harness = interactionHarness(sceneOf(), { dispatch: (invocation) => {
      const result = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      return result
    } })
    const drag = (fromId: string, toId: string, reverse = false, mode: 'pin' | 'tap' | 'rewire' | 'fanout' = 'pin') => {
      const scene = sceneOf()
      harness.replaceScene(scene)
      const point = (id: string, direction: 'in' | 'out') => {
        const node = scene.nodes.find((n) => n.id === id || n.source?.nodeId === id)!
        const pin = node.layout.pins.find((p) => p.direction === direction &&
          (id !== 'loop' || p.portId === 'value') &&
          (p.widgetTap === true) === (direction === 'out' && mode === 'tap'))
        if (pin === undefined) {
          const row = node.layout.rows.find((row) => row.kind === 'section' && row.collapsed)!
          return { x: node.x + node.layout.width / 2, y: node.y + row.y + row.height / 2 }
        }
        return { x: node.x + (pin.x ?? (direction === 'out' ? node.layout.width : 0)), y: node.y + pin.y }
      }
      const a = point(fromId, 'out'), b = point(toId, 'in')
      const [start, end] = mode === 'rewire' || mode === 'fanout' ? [point('sink', 'in'), b] : reverse ? [b, a] : [a, b]
      const extra = { altKey: mode === 'fanout', shiftKey: reverse && toId === 'loop' }
      harness.fire('pointermove', start.x, start.y)
      harness.fire('pointermove', start.x, start.y)
      harness.fire('pointerdown', start.x, start.y, extra)
      harness.fire('pointermove', end.x, end.y, extra)
      harness.fire('pointerup', end.x, end.y, extra)
    }
    drag('source', 'plain')
    expect(store.doc).toEqual(document)
    const expectUndone = () => {
      expect(store.doc.graphs.root!.nodes).toEqual(document.graphs.root!.nodes)
      expect(store.doc.graphs.root!.links).toEqual({})
      expect(store.doc.graphs.body).toEqual(document.graphs.body)
      expect(store.doc.view).toEqual(document.view)
    }
    for (const reverse of [false, true]) {
      drag('source', 'work', reverse)
      expect(store.doc.graphs.root!.nodes.loop!.region).toEqual({ kind: 'repeat', elementPorts: ['value'] })
      expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
        { from: { node: 'source', port: 'result' }, to: { node: 'loop', port: 'value' } },
      ])
      expect(store.undo()).toBe(true)
      expectUndone()
      drag('work', 'sink', reverse)
      expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs')).toEqual([
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'work', port: 'result' } },
      ])
      expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toEqual([
        { from: { node: 'loop', port: 'result' }, to: { node: 'sink', port: 'value' } },
      ])
      expect(store.undo()).toBe(true)
      expectUndone()
    }
    for (const mode of ['rewire', 'fanout'] as const) {
      drag('source', 'sink')
      const connected = store.doc
      drag('source', 'work', false, mode)
      expect(store.doc.graphs.root!.nodes.loop!.region).toEqual({ kind: 'repeat', elementPorts: ['value'] })
      expect(Object.values(store.doc.graphs.root!.links).some((link) => 'node' in link.to && link.to.node === 'sink')).toBe(mode === 'fanout')
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.root!.links).toEqual(connected.graphs.root!.links)
      expect(store.doc.graphs.body).toEqual(connected.graphs.body)
      expect(store.undo()).toBe(true)
      expectUndone()
    }
    drag('closed', 'work', true)
    expect(store.doc.graphs.root!.nodes.loop!.region).toEqual({ kind: 'repeat', elementPorts: ['value'] })
    expect(store.undo()).toBe(true)
    expectUndone()
    for (const role of ['gather', 'last'] as const) {
      expect(store.dispatch({ command: 'boundary.addItem', params: {
        graphId: 'body', side: 'outputs', node: 'work', tap: 'number', itemId: 'tapped',
      } }).ok).toBe(true)
      expect(store.dispatch({ command: 'region.setOutputRole', params: {
        graphId: 'root', nodeId: 'loop', outputId: 'tapped', role,
      } }).ok).toBe(true)
      for (const reverse of [false, true]) {
        drag('work', role === 'last' ? 'plain' : 'sink', reverse, 'tap')
        expect(Object.values(store.doc.graphs.root!.links).map(({ from }) => from)).toEqual([{ node: 'loop', port: 'tapped' }])
        expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs')).toHaveLength(1)
        expect(store.undo()).toBe(true)
      }
      expect(store.undo()).toBe(true)
      expect(store.undo()).toBe(true)
      expectUndone()
    }
    drag('source', 'work')
    expect(store.dispatch({ command: 'region.setPortRole', params: {
      graphId: 'root', nodeId: 'loop', side: 'input', portId: 'value', role: 'broadcast',
    } }).ok).toBe(true)
    const broadcast = store.doc
    drag('source', 'work')
    expect(store.doc.graphs.root!.nodes.loop!.region).toEqual({ kind: 'repeat', elementPorts: ['value'] })
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.nodes).toEqual(broadcast.graphs.root!.nodes)
    expect(store.doc.graphs.root!.links).toEqual(broadcast.graphs.root!.links)
    drag('plain', 'work')
    expect(store.doc.graphs.root!.nodes.loop!.region).toEqual({ kind: 'repeat', countPort: '$times' })
    expect(Object.values(store.doc.graphs.root!.links).map(({ from }) => from)).toEqual([{ node: 'plain', port: 'result' }])
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.nodes).toEqual(broadcast.graphs.root!.nodes)
    expect(store.doc.graphs.root!.links).toEqual(broadcast.graphs.root!.links)
    for (const open of [false, true]) {
      expect(store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'loop', open } }).ok).toBe(true)
      for (const reverse of [false, true]) {
        drag('source', 'loop', reverse)
        expect(store.doc.graphs.root!.nodes.loop!.region, JSON.stringify({ open, reverse })).toEqual({ kind: 'repeat', elementPorts: ['value'] })
        const linkId = Object.values(store.doc.graphs.root!.links)[0]!.id
        const unplugged = store.dispatch({ command: 'link.disconnect', params: { graphId: 'root', linkId } })
        expect(unplugged.ok, JSON.stringify(unplugged.diagnostics)).toBe(true)
        expect(store.doc.graphs.root!.links).toEqual({})
        expect(store.doc.graphs.root!.nodes.loop!.region).toEqual({ kind: 'repeat', elementPorts: ['value'] })
        expect(store.undo()).toBe(true)
        expect(store.undo()).toBe(true)
        expect(store.doc.graphs.root!.nodes).toEqual(broadcast.graphs.root!.nodes)
        expect(store.doc.graphs.root!.links).toEqual(broadcast.graphs.root!.links)
      }
    }
    drag('work', 'sink')
    expect(store.dispatch({ command: 'region.setOutputRole', params: {
      graphId: 'root', nodeId: 'loop', outputId: 'result', role: 'last',
    } }).ok).toBe(true)
    const last = store.doc
    drag('work', 'sink')
    expect(store.doc).toEqual(last)
    drag('work', 'plain', true)
    expect(store.doc.graphs.root!.nodes.loop!.region?.outputRoles).toEqual({ result: { kind: 'last' } })
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs')).toHaveLength(1)
    expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to }))).toContainEqual({
      from: { node: 'loop', port: 'result' }, to: { node: 'plain', port: 'value' },
    })
    harness.controller.dispose()
  })

  it('edits a Repeat crossing from either inner socket with the boundary commands and one-step undo', () => {
    const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', source: 'v3', category: 'test', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', optional: false, type: { kind: 'concrete', name: 'FLOAT' } },
        { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'FLOAT' } },
      ] }
    const resolve = (type: string) => type === 'Pass' ? schema : undefined
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'inner-sockets', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
        loop: { id: 'loop', type: '#body', values: { feed: [2, 7] }, region: { kind: 'repeat', elementPorts: ['feed'] } },
      }, links: {}, nets: {}, reroutes: {} },
      body: { id: 'body', name: 'Body', nextOrdinal: 2, nodes: {
        first: { id: 'first', type: 'Pass', values: {} }, second: { id: 'second', type: 'Pass', values: {} },
      }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
        { kind: 'input', id: 'feed', binds: { kind: 'port', node: 'first', port: 'value' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'first', port: 'result' } },
      ] } },
    }, view: { graphs: {
      root: { nodes: { loop: { position: { x: 20, y: 30 }, frame: { open: true } } } },
      body: { nodes: { first: { position: { x: 0, y: 50 } }, second: { position: { x: 400, y: 200 } } } },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers(),
    })
    const harness = interactionHarness(sceneOf(), { dispatch: (invocation) => {
      const result = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      return result
    } })
    for (const side of ['inputs', 'outputs'] as const) for (const reverse of [false, true]) {
      harness.replaceScene(sceneOf())
      const scene = sceneOf()
      const frame = scene.nodes.find((node) => node.id === 'loop')!
      const inner = frame.layout.pins.find((pin) => pin.portId === (side === 'inputs' ? 'feed' : 'result'))!
      const body = scene.nodes.find((node) => node.source?.nodeId === 'second')!
      const pin = body.layout.pins.find((pin) => pin.direction === (side === 'inputs' ? 'in' : 'out'))!
      const a = { x: frame.x + inner.innerX!, y: frame.y + inner.y }
      const b = { x: body.x + (pin.x ?? (pin.direction === 'in' ? 0 : body.layout.width)), y: body.y + pin.y }
      const [from, to] = reverse ? [b, a] : [a, b]
      harness.fire('pointerdown', from.x, from.y)
      harness.fire('pointermove', to.x, to.y)
      harness.fire('pointerup', to.x, to.y)
      const item = boundaryItems(store.doc.graphs.body!.boundary, side)[0]!
      if (side === 'inputs') expect(item.alsoBinds).toEqual([{ kind: 'port', node: 'second', port: 'value' }])
      else expect(item.binds).toEqual({ kind: 'port', node: 'second', port: 'result' })
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.body).toEqual(document.graphs.body)
    }
    harness.replaceScene(sceneOf())
    const inputPoint = (id: string) => {
      const node = sceneOf().nodes.find((node) => node.source?.nodeId === id)!
      return { x: node.x, y: node.y + node.layout.pins.find((pin) => pin.direction === 'in')!.y }
    }
    const first = inputPoint('first')
    const second = inputPoint('second')
    harness.fire('pointerdown', first.x, first.y)
    harness.fire('pointermove', second.x, second.y)
    harness.fire('pointerup', second.x, second.y)
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'second', port: 'value' })
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.body).toEqual(document.graphs.body)
    harness.replaceScene(sceneOf())
    const frame = sceneOf().nodes.find((node) => node.id === 'loop')!
    const output = frame.layout.pins.find((pin) => pin.portId === 'result')!
    harness.fire('pointerdown', frame.x + output.innerX!, frame.y + output.y)
    harness.fire('pointermove', 1400, 1000)
    harness.fire('pointerup', 1400, 1000)
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs')).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.body).toEqual(document.graphs.body)
    harness.controller.dispose()
  })

  it.each(['outer', 'inner', 'entered', 'nested-entered'])('carries and unplugs a body output without removing its Repeat pair (%s)', (mode) => {
    const entered = mode.endsWith('entered')
    const parentGraph = mode === 'nested-entered' ? 'container' : 'root'
    const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', source: 'v3', category: 'test', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', optional: false, type: { kind: 'concrete', name: 'FLOAT' } },
        { kind: 'output', id: 'result', displayName: 'Updated value', type: { kind: 'concrete', name: 'FLOAT' } },
      ] }
    const resolve = (type: string) => type === 'Pass' ? schema : undefined
    const base = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'carry-drag', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
        loop: { id: 'loop', type: '#body', values: { feed: 2 }, region: { kind: 'repeat', countPort: '$times' } },
        sibling: { id: 'sibling', type: '#body', values: { feed: 7 }, region: { kind: 'repeat', countPort: '$times' } },
      }, links: {}, nets: {}, reroutes: {} },
      body: { id: 'body', name: 'Body', keepUnusedPins: true, nextOrdinal: 1, nodes: { work: { id: 'work', type: 'Pass', values: {} } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'input', id: 'feed', displayName: 'Starting value', binds: { kind: 'port', node: 'work', port: 'value' } },
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'work', port: 'result' } },
        ] } },
    }, view: { graphs: { root: { nodes: { loop: { position: { x: 20, y: 30 }, frame: { open: true } },
      sibling: { position: { x: 900, y: 30 } } } }, body: { nodes: { work: { position: { x: 0, y: 50 } } } } } } }).document!
    const document = mode !== 'nested-entered' ? base : loadDocument({ ...base, graphs: {
      ...base.graphs, container: { ...base.graphs.root!, id: 'container', boundary: { body: [] } },
      root: { ...base.graphs.root!, nodes: { outer: { id: 'outer', type: '#container', values: {} } } },
    } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: entered ? 'body' : 'root', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers(),
      ...(entered ? { occurrence: { owner: { instancePath: parentGraph === 'root' ? [] : [asNodeId('outer')],
        node: asNodeId('loop') }, plannerAvailable: true } } : {}),
    })
    const search = vi.fn()
    const harness = interactionHarness(sceneOf(), { onLinkDropOnEmpty: search, dispatch: (invocation) => {
      const outcome = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
      expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
      return outcome
    } })
    const scene = sceneOf()
    const frame = entered ? scene.boundaryNodes.find((node) => node.side === 'inputs')!
      : scene.nodes.find((node) => node.id === 'loop')!
    const entry = frame.layout.pins.find((pin) => pin.portId === 'feed')!
    const work = scene.nodes.find((node) => entered ? node.id === 'work' : node.source?.nodeId === 'work')!
    const result = work.layout.pins.find((pin) => pin.direction === 'out')!
    const from = { x: work.x + (result.x ?? work.layout.width), y: work.y + result.y }
    const to = { x: frame.x + (entered ? frame.layout.width : mode === 'inner' ? entry.innerX! : entry.x ?? 0), y: frame.y + entry.y }
    harness.fire('pointerdown', from.x, from.y)
    harness.fire('pointermove', to.x, to.y)
    harness.fire('pointerup', to.x, to.y)
    expect(store.doc.graphs[parentGraph]!.nodes.loop!.region).toEqual({ kind: 'repeat', countPort: '$times',
      statePorts: ['feed'], outputRoles: { result: { kind: 'state', statePort: 'feed' } } })
    expect(store.doc.graphs[parentGraph]!.nodes.sibling).toEqual(document.graphs[parentGraph]!.nodes.sibling)
    expect(store.doc.graphs.body).toEqual(document.graphs.body)
    const paired = store.doc
    const pairedScene = sceneOf()
    const outputs = entered ? pairedScene.boundaryNodes.find((node) => node.side === 'outputs')!
      : pairedScene.nodes.find((node) => node.id === 'loop')!
    const output = outputs.layout.pins.find((pin) => pin.portId === 'result')!
    harness.replaceScene(pairedScene)
    const x = outputs.x + (entered ? 0 : output.innerX!)
    const y = outputs.y + output.y
    harness.fire('pointerdown', x, y)
    harness.fire('pointermove', -500, 800)
    harness.fire('pointerup', -500, 800)
    expect(search).not.toHaveBeenCalled()
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs')).toEqual([
      { kind: 'output', id: 'result', displayName: 'Updated value', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'FLOAT' } } },
    ])
    expect(store.doc.graphs[parentGraph]).toEqual(paired.graphs[parentGraph])
    expect(sceneOf().links.some((link) => link.boundary && link.to.kind === 'boundary' && link.to.item === 'result')).toBe(false)
    const run = compile({ document: store.doc, revision: store.revision, resolve, scope: { kind: 'full' },
      connection: 'test' as never, schemaHash: 'test', graphFeatures: ['regions'] })
    expect(run.ok).toBe(false)
    expect(!run.ok && run.diagnostics).toContainEqual(expect.objectContaining({ code: 'compile.input.missing', blocksExecution: true,
      anchor: expect.objectContaining({ port: { node: 'loop', port: 'result' } }) }))
    expect(!run.ok && run.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['compile.input.missing'])
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(paired)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(document)
    harness.controller.dispose()
  })

  it.each([false, true])('authors and disconnects occurrence-local Until with real commands (entered=%s)', (entered) => {
    const schema: NodeSchema = { type: 'Check', displayName: 'Check size', source: 'v3', category: 'test', isOutputNode: false,
      body: [{ kind: 'output', id: 'done', type: { kind: 'concrete', name: 'BOOLEAN' } }] }
    const resolve = (type: string) => type === 'Check' ? schema : undefined
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'until', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 2, nodes: {
        loop: { id: 'loop', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
        other: { id: 'other', type: '#body', values: {} },
      }, links: {}, nets: {}, reroutes: {} },
      body: { id: 'body', name: 'Body', nextOrdinal: 2, nodes: { check: { id: 'check', type: 'Check', values: {} } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'check', port: 'done' } },
        ] } },
    }, view: { graphs: {
      root: { nodes: { loop: { position: { x: 20, y: 30 }, frame: { open: true } } } },
      body: { nodes: { check: { position: { x: 0, y: 50 } } } },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: entered ? 'body' : 'root',
      resolve: documentResolver(store.doc, resolve), tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers(),
      ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('loop') }, plannerAvailable: true } } : {}),
    })
    const harness = interactionHarness(sceneOf(), { dispatchOccurrenceMutation: (intention) => {
      const plan = planOccurrenceLinkCommand(store.doc, resolve, { ...intention, command: `occurrence.link.${intention.kind}` })
      expect(plan).toBeDefined()
      const outcome = store.dispatch(plan!.invocation)
      expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
      return outcome
    } })
    const source = sceneOf().nodes.find((node) => entered ? node.id === 'check' : node.source?.nodeId === 'check')!
    const geometry = () => sceneOf().nodes.map((node) => ({
      id: node.id, x: node.x, y: node.y, width: node.layout.width, height: node.layout.height,
      controls: node.layout.pins.filter((pin) => pin.repeatControl !== undefined).map((pin) => ({
        id: pin.portId, x: pin.x, y: pin.y,
      })),
    }))
    const originalGeometry = geometry()
    const untilPoint = () => {
      const scene = sceneOf()
      const node = entered ? scene.boundaryNodes.find((node) => node.side === 'outputs')! : scene.nodes.find((node) => node.id === 'loop')!
      const pin = node.layout.pins.find((pin) => entered ? pin.regionUntil : pin.repeatControl === 'until')!
      return { x: node.x + (entered ? 0 : pin.x!), y: node.y + pin.y }
    }
    for (const reverse of [false, true]) {
      const a = { x: source.x + source.layout.width, y: source.y + source.layout.pins[0]!.y }
      const b = untilPoint()
      const [from, to] = reverse ? [b, a] : [a, b]
      harness.replaceScene(sceneOf())
      harness.fire('pointerdown', from.x, from.y)
      harness.fire('pointermove', to.x, to.y)
      harness.fire('pointerup', to.x, to.y)
      expect(Object.values(store.doc.occurrenceTopologies ?? {}).flatMap((topology) => Object.values(topology.links))).toMatchObject([
        { from: { kind: 'body', endpoint: { node: 'check', port: 'done' } }, to: { kind: 'body', endpoint: { node: '$region', port: 'until' } } },
      ])
      expect(store.doc.graphs.body).toEqual(document.graphs.body)
      expect(store.doc.graphs.root!.nodes.other).toEqual(document.graphs.root!.nodes.other)
      expect(geometry()).toEqual(originalGeometry)
      const wired = store.doc
      const wire = sceneOf().links.find((link) => link.effectiveIdentity?.kind === 'occurrence')!
      const point = { x: source.x + 60, y: source.y + 15 }
      expect(store.dispatch(commandForScene(sceneOf(), { command: 'reroute.insert', params: {
        graphId: sceneOf().graphId, linkId: wire.id, position: point,
      } }, store.doc)).ok).toBe(true)
      const bent = store.doc
      const dot = sceneOf().reroutes[0]!
      expect(dot).toMatchObject({ x: point.x, y: point.y, typeName: 'BOOLEAN' })
      expect(sceneOf().links.filter((link) => link.effectiveIdentity?.kind === 'occurrence')).toHaveLength(2)
      expect(store.dispatch(commandForScene(sceneOf(), { command: 'reroute.move', params: {
        graphId: sceneOf().graphId, positions: { [dot.id]: { x: point.x + 7, y: point.y + 9 } },
      } }, store.doc)).ok).toBe(true)
      expect(sceneOf().reroutes[0]).toMatchObject({ x: point.x + 7, y: point.y + 9, typeName: 'BOOLEAN' })
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(bent)
      expect(store.dispatch(commandForScene(sceneOf(), { command: 'reroute.remove', params: {
        graphId: sceneOf().graphId, rerouteIds: [dot.id],
      } }, store.doc)).ok).toBe(true)
      expect(sceneOf().reroutes).toHaveLength(0)
      expect(sceneOf().links.filter((link) => link.effectiveIdentity?.kind === 'occurrence')).toHaveLength(1)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(bent)
      expect(store.undo()).toBe(true)
      expect(Object.values(store.doc.occurrenceTopologies!)[0]!.links)
        .toEqual(Object.values(wired.occurrenceTopologies!)[0]!.links)
      expect(sceneOf().reroutes).toHaveLength(0)
      harness.replaceScene(sceneOf())
      const end = untilPoint()
      harness.fire('pointerdown', end.x, end.y)
      harness.fire('pointermove', 1000, 1000)
      harness.fire('pointermove', end.x, end.y)
      harness.fire('pointerup', end.x, end.y)
      expect(Object.values(store.doc.occurrenceTopologies ?? {}).flatMap((topology) => Object.values(topology.links))).toHaveLength(1)
      harness.replaceScene(sceneOf())
      harness.fire('pointerdown', end.x, end.y)
      harness.fire('pointermove', 1000, 1000)
      harness.fire('pointerup', 1000, 1000)
      expect(Object.values(store.doc.occurrenceTopologies ?? {}).flatMap((topology) => Object.values(topology.links))).toEqual([])
      expect(geometry()).toEqual(originalGeometry)
      expect(store.undo()).toBe(true)
      expect(Object.values(store.doc.occurrenceTopologies ?? {}).flatMap((topology) => Object.values(topology.links))).toHaveLength(1)
      expect(geometry()).toEqual(originalGeometry)
      expect(store.undo()).toBe(true)
    }
    harness.controller.dispose()
  })

  it('connects the derived region index through the occurrence planner in either drag direction', () => {
    const regionScene = (): Scene => {
      const scene = interactionScene() as any
      scene.occurrence = { owner: { instancePath: [], node: 'region' }, bodyGraph: 'g0' }
      scene.nodes[0].layout.pins = [{
        portId: 'count', address: { port: 'count' }, direction: 'in', y: 22,
        type: { kind: 'concrete', name: 'INT' },
      }]
      scene.nodes.slice(1).forEach((node: any) => { node.layout.pins = [] })
      scene.reroutes = []
      scene.boundaryNodes = [{
        side: 'inputs', x: -200, y: 10,
        layout: {
          width: 100, height: 44, minWidth: 80, minHeight: 40, headerHeight: 20, title: 'Inputs',
          rows: [{
            kind: 'ports', y: 20, height: 24,
            output: {
              portId: '@region:index', label: 'Index', address: { port: '@region:index' }, index: 0,
              type: { kind: 'concrete', name: 'INT' }, regionIndex: true,
            },
          }],
          pins: [{
            portId: '@region:index', address: { port: '@region:index' }, direction: 'out', y: 32,
            type: { kind: 'concrete', name: 'INT' }, regionIndex: true,
          }],
        },
      }]
      return scene
    }
    const expected = {
      kind: 'connect', owner: { instancePath: [], node: 'region' }, bodyGraph: 'g0',
      from: { kind: 'body', endpoint: { node: '$region', port: 'index' } },
      to: { kind: 'body', endpoint: { node: 'n1', port: 'count' } },
    }
    for (const reverse of [false, true]) {
      const intentions: unknown[] = []
      const harness = interactionHarness(regionScene(), {
        dispatchOccurrenceMutation: (intention) => { intentions.push(intention); return { ok: true } },
      })
      const [fromX, toX] = reverse ? [10, -100] : [-100, 10]
      const [fromY, toY] = reverse ? [32, 42] : [42, 32]
      if (!reverse) expect(hitTestBoundaryPin(regionScene(), fromX, 42)).toMatchObject({ regionIndex: true })
      harness.fire('pointerdown', fromX, fromY)
      harness.fire('pointermove', toX, toY)
      harness.fire('pointerup', toX, toY)
      expect(intentions, `reverse=${reverse}`).toEqual([expected])
      expect(harness.dispatched).toEqual([])
      harness.controller.dispose()
    }

    const rename = vi.fn()
    const readonly = interactionHarness(regionScene(), { onBoundaryRenameRequest: rename })
    readonly.fire('dblclick', -100, 42)
    expect(rename).not.toHaveBeenCalled()
    readonly.controller.dispose()
  })
})

describe('node-body link drops', () => {
  const typedScene = (): Scene => {
    const scene = interactionScene() as any
    const type = (name: string) => ({ kind: 'concrete', name })
    scene.reroutes = []
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: type('FLOAT') },
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 38, type: type('FLOAT') },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'first', address: { port: 'first' }, direction: 'in', y: 24, type: type('FLOAT') },
      { portId: 'second', address: { port: 'second' }, direction: 'in', y: 38, type: type('FLOAT') },
      { portId: 'firstOut', address: { port: 'firstOut' }, direction: 'out', y: 24, type: type('FLOAT') },
      { portId: 'secondOut', address: { port: 'secondOut' }, direction: 'out', y: 38, type: type('FLOAT') },
    ]
    return scene
  }

  it.each([
    ['left/input', { x: 110, y: 32 }, { x: 200 + PIN_HIT_RADIUS, y: 41 }],
    ['right/output', { x: 10, y: 48 }, { x: 300 - PIN_HIT_RADIUS, y: 41 }],
  ] as const)('excludes the %s between-socket lane from body autosnap preview and commit', (_side, from, lane) => {
    const harness = interactionHarness(typedScene())
    harness.fire('pointerdown', from.x, from.y)
    harness.fire('pointermove', lane.x, lane.y)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.bodyDropNode).toBeUndefined()
    expect(overlay.ghostLink).toMatchObject({
      ...(from.x > 100 ? { x2: lane.x, y2: lane.y } : { x1: lane.x, y1: lane.y }),
    })
    harness.fire('pointerup', lane.x, lane.y)
    expect(harness.dispatched).toEqual([])
  })

  it('keeps true-body preview and commit aligned through a non-identity viewport transform', () => {
    const harness = interactionHarness(typedScene())
    harness.setViewportTransform(20, -10, 2)
    const screen = (world: { x: number; y: number }) => ({ x: (world.x - 20) * 2, y: (world.y + 10) * 2 })
    const from = screen({ x: 110, y: 32 })
    const body = screen({ x: 250, y: 35 })
    harness.fire('pointerdown', from.x, from.y)
    harness.fire('pointermove', body.x, body.y)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.bodyDropNode).toBe('n2')
    expect(overlay.ghostLink).toMatchObject({ x2: 200, y2: 34 })
    expect([...overlay.dropTargets]).toEqual(['n2:first:in'])
    harness.fire('pointerup', body.x, body.y)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port: 'first' } },
    })
  })

  it.each([
    ['inside edge', 200, 20],
    ['proxy overhang', 197, 20],
    ['compact body', 250, 45],
  ] as const)('keeps the expanded compatible body-drop targets at the minimized %s', (_surface, x, y) => {
    const scene = typedScene() as any
    scene.nodes[1].layout.pins.unshift({
      ...scene.nodes[1].layout.pins[0], portId: 'old', address: { port: 'old' }, inactive: true, kept: 'Inactive branch',
    })
    scene.nodes[1].layout = {
      ...scene.nodes[1].layout,
      height: 60,
      rows: [],
      minimized: true,
      pins: scene.nodes[1].layout.pins.map((pin: any) => ({
        ...pin,
        y: scene.nodes[1].layout.headerHeight / 2,
        minimized: true,
      })),
    }
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', x, y)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.bodyDropNode).toBe('n2')
    expect([...overlay.dropTargets]).toEqual(['n2:first:in'])
    harness.fire('pointerup', x, y)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port: 'first' } },
    })
  })

  it('reveals hovered field pins before deriving the fresh wire drop lane', () => {
    const scene = typedScene() as any
    scene.nodes[1].layout.height = 100
    scene.nodes[1].layout.pins = [
      { portId: 'first', address: { port: 'first' }, direction: 'in', y: 24, type: { kind: 'concrete', name: 'FLOAT' } },
      {
        portId: 'hiddenWidget', address: { port: 'hiddenWidget' }, direction: 'in', y: 70,
        type: { kind: 'concrete', name: 'IMAGE' }, widgetBacked: true,
      },
    ]
    const laneDepthPoint = { x: 200 + PIN_HIT_RADIUS, y: 75 }

    const unconnected = interactionHarness(structuredClone(scene))
    unconnected.fire('pointerdown', 110, 32)
    unconnected.fire('pointermove', laneDepthPoint.x, laneDepthPoint.y)
    expect((unconnected.overlays.at(-1) as any).bodyDropNode).toBeUndefined()
    unconnected.fire('pointerup', laneDepthPoint.x, laneDepthPoint.y)
    expect(unconnected.dispatched).toEqual([])

    // A wire into the field keeps its pin shown.
    const revealed = interactionHarness({
      ...scene,
      links: [{ id: 'l1', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'hiddenWidget' }, x1: 0, y1: 0, x2: 0, y2: 0 }],
    })
    revealed.fire('pointerdown', 110, 32)
    revealed.fire('pointermove', laneDepthPoint.x, laneDepthPoint.y)
    expect((revealed.overlays.at(-1) as any).bodyDropNode).toBeUndefined()
  })

  it('recomputes lane geometry and the ranked candidate after a same-id layout replacement', () => {
    const harness = interactionHarness(typedScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 250, 35)
    expect((harness.overlays.at(-1) as any).ghostLink).toMatchObject({ x2: 200, y2: 34 })

    const replacement = structuredClone(typedScene()) as any
    replacement.nodes[1].layout.height = 100
    replacement.nodes[1].layout.pins = replacement.nodes[1].layout.pins.map((pin: any) => ({ ...pin, y: pin.y + 36 }))
    harness.swapScene(replacement)

    // This point occupied the old between-socket lane, but is ordinary body
    // under the replacement layout. Both eligibility and the cached ranking
    // must follow the replacement SceneNode rather than its surviving id.
    harness.fire('pointermove', 200 + PIN_HIT_RADIUS, 41)
    expect((harness.overlays.at(-1) as any)).toMatchObject({
      bodyDropNode: 'n2',
      ghostLink: { x2: 200, y2: 70 },
    })

    harness.fire('pointermove', 200 + PIN_HIT_RADIUS, 77)
    expect((harness.overlays.at(-1) as any).bodyDropNode).toBeUndefined()
    harness.fire('pointerup', 200 + PIN_HIT_RADIUS, 77)
    expect(harness.dispatched).toEqual([])
  })

  it('uses declared order among free slots, but ranks a free slot before an occupied one', () => {
    const scene = typedScene() as any
    scene.links = [{
      id: 'old', from: { kind: 'port', node: 'other', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'first' }, x1: 0, y1: 0, x2: 0, y2: 0,
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 250, 35)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.ghostLink).toMatchObject({ x2: 200, y2: 48 })
    expect([...overlay.dropTargets]).toEqual(['n2:second:in'])
    harness.fire('pointerup', 250, 35)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port: 'second' } },
    })
  })

  it('iterates past an early structurally incompatible slot', () => {
    const scene = typedScene() as any
    scene.nodes[1].layout.pins[0].type = { kind: 'concrete', name: 'IMAGE' }
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 250, 35)
    harness.fire('pointerup', 250, 35)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port: 'second' } },
    })
  })

  describe('on a closed box', () => {
    const FLOAT = { kind: 'concrete', name: 'FLOAT' }
    const closedScene = (fits: boolean): Scene => {
      const scene = typedScene() as any
      const port = (portId: string, type: unknown) => ({ portId, label: `${portId} field`, address: { port: portId }, direction: 'in', type })
      scene.nodes[1].layout.rows = [{
        kind: 'section', y: 20, height: 24, top: 21, inset: 4, sectionId: 'sampling', box: 'section',
        label: 'Sampling', collapsed: true, count: 3,
        hiddenPorts: [
          port('image', { kind: 'concrete', name: 'IMAGE' }),
          port('busy', fits ? FLOAT : { kind: 'concrete', name: 'MASK' }),
          port('free', fits ? FLOAT : { kind: 'concrete', name: 'MASK' }),
        ],
      }]
      scene.links = [{
        id: 'busy-link', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'busy' },
        x1: 110, y1: 32, x2: 200, y2: 42,
      }]
      return scene
    }

    it('resolves a rapid second press against the refreshed box, never its replacement', () => {
      const harness = interactionHarness(closedScene(true))
      const refreshed = closedScene(true)
      Object.assign(refreshed.nodes[1]!.layout.rows[0]!, { collapsed: false })
      harness.fire('pointerdown', 250, 35)
      harness.replaceScene(refreshed)
      harness.fire('pointerup', 250, 35)
      const replaced = closedScene(true)
      Object.assign(replaced.nodes[1]!.layout.rows[0]!, { sectionId: 'another' })
      harness.fire('pointerdown', 250, 35)
      harness.replaceScene(replaced)
      harness.fire('pointerup', 250, 35)
      expect(harness.dispatched).toEqual([{
        command: 'view.setSectionCollapsed',
        params: { graphId: refreshed.graphId, nodeId: 'n2', sectionId: 'sampling', collapsed: true },
      }])
    })

    it.each(['click', 'drag'])('wires the first free field inside that fits and names it on the row (%s)', (mode) => {
      const harness = interactionHarness(closedScene(true))
      if (mode === 'click') harness.clickSocket(110, 32)
      else harness.fire('pointerdown', 110, 32)
      harness.fire('pointermove', 250, 35)
      const overlay = harness.overlays.at(-1) as any
      expect(overlay.hoveredBox).toEqual({ nodeId: 'n2', boxId: 'sampling', target: 'free field' })
      expect(overlay.ghostLink).toMatchObject({ x2: 200, y2: 10 + (21 + 44) / 2 })
      if (mode === 'click') harness.clickSocket(250, 35)
      else harness.fire('pointerup', 250, 35)
      expect(harness.dispatched.at(-1)).toMatchObject({
        command: 'link.connect', params: { to: { node: 'n2', port: 'free' } },
      })
    })

    it('falls back to an ordinary body drop when nothing inside fits', () => {
      const harness = interactionHarness(closedScene(false))
      harness.fire('pointerdown', 110, 32)
      harness.fire('pointermove', 250, 35)
      expect((harness.overlays.at(-1) as any).hoveredBox?.target).toBeUndefined()
      harness.fire('pointerup', 250, 35)
      expect(harness.dispatched.at(-1)).toMatchObject({
        command: 'link.connect', params: { to: { node: 'n2', port: 'first' } },
      })
    })
  })

  it('gives an explicitly hovered pin priority over the body-ranked slot', () => {
    const harness = interactionHarness(typedScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 200, 48)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.ghostLink).toMatchObject({ x2: 200, y2: 48 })
    expect([...overlay.dropTargets]).toEqual(['n2:second:in'])
  })

  it('leaves the ghost at the pointer and cancels when the body has no candidate', () => {
    const scene = typedScene() as any
    scene.nodes[1].layout.pins.forEach((pin: any) => { pin.type = { kind: 'concrete', name: 'IMAGE' } })
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 250, 35)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.ghostLink).toMatchObject({ x2: 250, y2: 35 })
    expect(overlay.bodyDropNode).toBeUndefined()
    harness.fire('pointerup', 250, 35)
    expect(harness.dispatched).toEqual([])
  })
})

describe('link drops on a field row', () => {
  const FLOAT = { kind: 'concrete', name: 'FLOAT' } as const
  const INT = { kind: 'concrete', name: 'INT' } as const
  const BOOLEAN = { kind: 'concrete', name: 'BOOLEAN' } as const
  const row = (inputId: string, type: object, y: number, inset = 9.5, width?: number) => ({
    kind: 'widget', inputId, valueKey: inputId, label: inputId, type, y, height: 24, inset,
    ...(width !== undefined ? { width } : {}),
    spec: { widgetType: (type as any).name, options: {}, default: 0 },
  })
  const pin = (portId: string, direction: 'in' | 'out', y: number, type: object, extra: object = {}) =>
    ({ portId, address: { port: portId }, direction, y, type, ...extra })
  // n2 (x 200..300, y 10..130): a plain FLOAT input declared first, then
  // rows steps, cfg (FLOAT), and one line holding seed beside
  // denoise (FLOAT). n1 offers a FLOAT output at (110, 32) and a FLOAT
  // input at (10, 48).
  const fieldScene = (fieldType: typeof INT | typeof BOOLEAN = INT): Scene => {
    const scene = interactionScene() as any
    scene.reroutes = []
    scene.nodes[0].layout.pins = [pin('out', 'out', 22, FLOAT), pin('in', 'in', 38, FLOAT)]
    scene.nodes[1].node.values = { steps: 20, cfg: 7, seed: 1, denoise: 1 }
    scene.nodes[1].layout = {
      ...scene.nodes[1].layout,
      height: 120,
      rows: [
        row('steps', fieldType, 20),
        row('cfg', FLOAT, 44),
        row('seed', fieldType, 68, 9.5, 31),
        row('denoise', FLOAT, 68, 59.5, 31),
      ],
      pins: [
        pin('first', 'in', 24, FLOAT),
        pin('steps', 'in', 32, fieldType, { widgetBacked: true }),
        pin('cfg', 'in', 56, FLOAT, { widgetBacked: true }),
        pin('seed', 'in', 74, fieldType, { widgetBacked: true }),
        pin('denoise', 'in', 86, FLOAT, { widgetBacked: true }),
        pin('steps', 'out', 32, fieldType, { widgetTap: true }),
        pin('cfg', 'out', 56, FLOAT, { widgetTap: true }),
        pin('result', 'out', 110, FLOAT),
      ],
    }
    return scene
  }
  const CFG_ROW = { x: 250, y: 66 }

  it('opens the folded list, starts the named field wire, unfolds and dismisses without changing the fold during wiring', () => {
    const scene = fieldScene()
    const node = scene.nodes[1]!
    const schema: NodeSchema = { type: 'Fields', displayName: 'Fields', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'row', rows: [{ id: 'seed', type: INT }, { id: 'denoise', type: FLOAT }].map(({ id, type }) => ({
        kind: 'input', id, type, optional: false, widget: { widgetType: type.name, options: {} },
      })) }],
    }
    const layout = layoutNode(schema, node.node, defaultTokens, (text) => text.length * 6, measureNumbers(), {
      connectedPorts: new Set(['tap:seed']),
    })
    const harness = interactionHarness({ ...scene, nodes: [scene.nodes[0]!, { ...node, layout }] })
    const row = layout.rows[0] as Extract<LayoutRow, { kind: 'widget' }>
    const rowY = node.y + layout.rows[0]!.y + layout.rows[0]!.height / 2
    const startX = node.x + row.inset + row.width! / 2
    const hover = () => harness.fire('pointermove', startX, rowY)
    hover()
    expect(harness.renderer.getOverlay().hoveredLine).toMatchObject({ nodeId: 'n2', key: 'seed' })
    const list = harness.renderer.getLineListLayout()!
    const x = list.x + 20
    const second = list.y + canvasPaintTokens.node.line.list.padY + canvasPaintTokens.node.line.list.rowHeight * 1.5
    for (let step = 1; step <= 12; step++) {
      const progress = step / 12
      harness.fire('pointermove', startX + (x - startX) * progress, rowY + (second - rowY) * progress)
      expect(harness.renderer.getOverlay().hoveredLine?.key).toBe('seed')
    }
    harness.fire('pointermove', x, second)
    harness.fire('pointerdown', x, second)
    harness.fire('pointermove', 10, 48)
    expect(harness.renderer.getOverlay().hoveredLine).toBeUndefined()
    expect(harness.renderer.getOverlay().ghostLink).toMatchObject({
      x1: node.x + layout.width, y1: rowY + canvasPaintTokens.node.box.clusterPitch.two / 2,
      x2: 10, y2: 48,
    })
    harness.fire('pointerup', 10, 48)
    expect(harness.renderer.getOverlay().ghostLink).toBeUndefined()
    expect(harness.dispatched).toEqual([{ command: 'link.connect', params: {
      graphId: 'g0', from: { node: 'n2', tap: 'denoise' }, to: { node: 'n1', port: 'in' },
    } }])
    hover()
    const action = list.y + canvasPaintTokens.node.line.list.padY + canvasPaintTokens.node.line.list.rowHeight * 2.5 + 1
    harness.fire('pointerdown', x, action)
    harness.fire('pointerup', x, action)
    expect(harness.dispatched.at(-1)).toEqual({ command: 'view.setLineFolded', params: {
      graphId: 'g0', nodeId: 'n2', lineKey: 'seed', folded: false,
    } })
    hover()
    harness.fireWindow('keydown', { code: 'Escape' })
    expect(harness.renderer.getOverlay().hoveredLine).toBeUndefined()
    hover()
    harness.fire('pointermove', 500, 500)
    expect(harness.renderer.getOverlay().hoveredLine).toBeUndefined()
    harness.controller.dispose()
  })

  it.each([['cfg', 66], ['steps', 42]] as const)('wires a Float to %s under the pointer and outlines that row, not the node', (port, y) => {
    const harness = interactionHarness(fieldScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 250, y)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.dropRow).toEqual({ nodeId: 'n2', valueKey: port })
    expect(overlay.bodyDropNode).toBeUndefined()
    expect([...overlay.dropTargets]).toEqual([`n2:${port}:in`])
    expect(overlay.ghostLink).toMatchObject({ x2: 200, y2: y })
    harness.fire('pointerup', 250, y)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port } },
    })
  })

  it('replaces the wire of a field that already has one, though a free input fits', () => {
    const scene = fieldScene() as any
    scene.links = [{
      id: 'old', from: { kind: 'port', node: 'other', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'cfg' }, x1: 0, y1: 0, x2: 0, y2: 0,
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', CFG_ROW.x, CFG_ROW.y)
    expect((harness.overlays.at(-1) as any).dropRow).toEqual({ nodeId: 'n2', valueKey: 'cfg' })
    harness.fire('pointerup', CFG_ROW.x, CFG_ROW.y)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port: 'cfg' } },
    })
  })

  it('sends a drop on a field that does not fit to the next free input that fits', () => {
    const harness = interactionHarness(fieldScene(BOOLEAN))
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 250, 42)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.dropRow).toBeUndefined()
    expect(overlay.bodyDropNode).toBe('n2')
    expect([...overlay.dropTargets]).toEqual(['n2:first:in'])
    harness.fire('pointerup', 250, 42)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port: 'first' } },
    })
  })

  it('refuses a field of a declared line that does not fit instead of wiring its compatible sibling', () => {
    const scene = fieldScene(BOOLEAN)
    const node = scene.nodes[1]!
    const harness = interactionHarness({ ...scene, nodes: [scene.nodes[0]!, { ...node, layout: { ...node.layout,
      lines: [{ key: 'seed', folded: true, first: 2, last: 3, fields: [
        { portId: 'seed', label: 'Seed', type: BOOLEAN }, { portId: 'denoise', label: 'Denoise', type: FLOAT },
      ] }],
    } }] })
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 225, 90)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.dropRow).toBeUndefined()
    expect(overlay.bodyDropNode).toBeUndefined()
    harness.fire('pointerup', 225, 90)
    expect(harness.dispatched).toEqual([])
  })

  it('keeps the declared order for a drop on the title', () => {
    const harness = interactionHarness(fieldScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 250, 20)
    expect((harness.overlays.at(-1) as any).dropRow).toBeUndefined()
    harness.fire('pointerup', 250, 20)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { to: { node: 'n2', port: 'first' } },
    })
  })

  it("gives a wire dragged back from an input the field's own value, not the node's first output", () => {
    const harness = interactionHarness(fieldScene())
    harness.fire('pointerdown', 10, 48)
    harness.fire('pointermove', CFG_ROW.x, CFG_ROW.y)
    const overlay = harness.overlays.at(-1) as any
    expect(overlay.dropRow).toEqual({ nodeId: 'n2', valueKey: 'cfg' })
    expect([...overlay.dropTargets]).toEqual(['n2:cfg:out:tap'])
    harness.fire('pointerup', CFG_ROW.x, CFG_ROW.y)
    expect(harness.dispatched.at(-1)).toMatchObject({
      command: 'link.connect', params: { from: { node: 'n2', tap: 'cfg' }, to: { node: 'n1', port: 'in' } },
    })
  })
})

describe('small flow node wire gestures', () => {
  const wires = JSON.parse(readFileSync(new URL('../../core/test/fixtures/flow_schemas.json', import.meta.url), 'utf8')) as Record<string, DinksterWireSchema>
  const flowSchemas = new Map(Object.entries(wires).map(([type, wire]) => [type, parseDinksterSchema(type, wire).schema!]))
  const resolve = (type: string) => flowSchemas.get(type) ?? historicalSchemas.get(type)

  it('projects internal output constraints without sharing unconstrained occurrence types', () => {
    const sink = (name: string): NodeSchema => ({
      type: `${name}Sink`, displayName: name, category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name }, optional: false }],
    })
    const schemas = new Map(['IMAGE', 'INT'].map((name) => [sink(name).type, sink(name)]))
    const base = (type: string) => schemas.get(type) ?? resolve(type)
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'bound-output-types', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 10, nodes: {
          fixed: { id: 'fixed', type: '#fixed', values: {} },
          nested: { id: 'nested', type: '#nested', values: {} },
          image: { id: 'image', type: 'EmptyImage', values: {} },
          int: { id: 'int', type: 'PrimitiveInt', values: {} },
          freeImage: { id: 'freeImage', type: '#free', values: {} },
          freeInt: { id: 'freeInt', type: '#free', values: {} },
          imageSink: { id: 'imageSink', type: 'IMAGESink', values: {} },
          intSink: { id: 'intSink', type: 'INTSink', values: {} },
        }, links: {
          imageLink: { id: 'imageLink', from: { node: 'image', port: 'out0' }, to: { node: 'freeImage', port: 'value' } },
          intLink: { id: 'intLink', from: { node: 'int', port: 'out0' }, to: { node: 'freeInt', port: 'value' } },
        }, nets: {}, reroutes: {} },
        fixed: { id: 'fixed', name: 'Fixed', nextOrdinal: 3, nodes: {
          image: { id: 'image', type: 'EmptyImage', values: {} },
          only: { id: 'only', type: 'dinkster.utilities.only_if', values: {} },
        }, links: {
          imageLink: { id: 'imageLink', from: { node: 'image', port: 'out0' }, to: { node: 'only', port: 'value' } },
        }, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'only', port: 'value' } },
        ] } },
        nested: { id: 'nested', name: 'Nested', nextOrdinal: 2,
          nodes: { fixed: { id: 'fixed', type: '#fixed', values: {} } }, links: {}, nets: {}, reroutes: {},
          boundary: { body: [{ kind: 'output', id: 'result', binds: { kind: 'port', node: 'fixed', port: 'result' } }] } },
        free: { id: 'free', name: 'Free', nextOrdinal: 2,
          nodes: { only: { id: 'only', type: 'dinkster.utilities.only_if', values: {} } }, links: {}, nets: {}, reroutes: {},
          boundary: { body: [
            { kind: 'input', id: 'value', binds: { kind: 'port', node: 'only', port: 'value' } },
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'only', port: 'value' } },
          ] } },
      },
      view: { graphs: { root: { nodes: {
        fixed: { position: { x: 0, y: 0 } },
        nested: { position: { x: 0, y: 1200 } },
        image: { position: { x: 0, y: 600 } }, int: { position: { x: 0, y: 900 } },
        freeImage: { position: { x: 800, y: 600 } }, freeInt: { position: { x: 800, y: 900 } },
        imageSink: { position: { x: 400, y: 0 } }, intSink: { position: { x: 400, y: 300 } },
      } } } },
    })
    expect(loaded.diagnostics).toEqual([])
    const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => base }))
    const before = structuredClone(store.doc)
    const resolved = documentResolver(store.doc, base)
    const scene = buildScene({ document: store.doc, graphId: 'root', resolve: resolved, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    const outputOf = (id: string) => scene.nodes.find((node) => node.id === id)!.layout.pins
      .find((pin) => pin.direction === 'out' && pin.portId === 'result')!
    expect(['fixed', 'nested', 'freeImage', 'freeInt'].map((id) => outputOf(id).type)).toEqual([
      { kind: 'concrete', name: 'IMAGE' }, { kind: 'concrete', name: 'IMAGE' },
      { kind: 'concrete', name: 'IMAGE' }, { kind: 'concrete', name: 'INT' },
    ])
    expect(store.doc).toEqual(before)
    const source = scene.nodes.find((node) => node.id === 'fixed')!
    const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(invocation) })
    harness.fire('pointerdown', source.x + source.layout.width, source.y + outputOf('fixed').y)
    harness.fire('pointermove', source.x + source.layout.width + 30, source.y + outputOf('fixed').y)
    const targets = (harness.overlays.at(-1) as { dropTargets: Set<string> }).dropTargets
    expect(targets.has('imageSink:value:in')).toBe(true)
    expect(targets.has('intSink:value:in')).toBe(false)
    const wrong = scene.nodes.find((node) => node.id === 'intSink')!
    const input = wrong.layout.pins.find((pin) => pin.direction === 'in')!
    harness.fire('pointermove', wrong.x, wrong.y + input.y)
    harness.fire('pointerup', wrong.x, wrong.y + input.y)
    expect(store.doc).toEqual(before)
    const accepted = scene.nodes.find((node) => node.id === 'imageSink')!
    const acceptedInput = accepted.layout.pins.find((pin) => pin.direction === 'in')!
    harness.fire('pointerdown', source.x + source.layout.width, source.y + outputOf('fixed').y)
    harness.fire('pointermove', accepted.x, accepted.y + acceptedInput.y)
    harness.fire('pointerup', accepted.x, accepted.y + acceptedInput.y)
    expect(Object.values(store.doc.graphs.root!.links).some((link) =>
      'port' in link.from && link.from.node === 'fixed' && link.from.port === 'result' &&
      'port' in link.to && link.to.node === 'imageSink' && link.to.port === 'value')).toBe(true)
    harness.controller.dispose()
  })

  it.each([
    ['native.value', 'native.value', true, false],
    ['registered.value', 'native.value', true, false],
    ['native.value', 'registered.value', false, false],
    ['unaccepted.value', 'native.value', false, false],
    ['asset<native.value>', 'native.value', false, false],
    ['list<registered.value>', 'list<native.value>', false, false],
    ['list<native.value>', 'native.value', true, true],
  ] as const)('uses catalog admission for a fresh %s -> %s replacement in either drag direction', (sourceType, targetType, accepted, acceptsList) => {
    const schemas = new Map(['source', 'old', 'sink'].map((id) => {
      const parsed = parseDinksterSchema(id, {
        schemaVersion: 2, nodeType: id, version: 1, displayName: id,
        interface: [], body: [{
          kind: id === 'sink' ? 'input' : 'output', id: 'value',
          type: { kind: 'concrete', types: [id === 'source' ? sourceType : targetType] },
          ...(id === 'sink' && acceptsList ? { acceptsList: true } : {}),
        }],
      } as DinksterWireSchema)
      return [id, parsed.schema!]
    }))
    const resolver = Object.assign((type: string) => schemas.get(type), {
      typeAcceptance: () => ({ atoms: { 'native.value': ['native.value', 'registered.value'] }, assetDecoders: [], batchMerges: [] }),
    })
    for (const reverse of [false, true]) {
      const loaded = loadDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'catalog-drag', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Admission', nextOrdinal: 4, nodes: {
          source: { id: 'source', type: 'source', values: {} },
          old: { id: 'old', type: 'old', values: {} },
          sink: { id: 'sink', type: 'sink', values: {} },
        }, links: { original: { id: 'original', from: { node: 'old', port: 'value' }, to: { node: 'sink', port: 'value' } } }, nets: {}, reroutes: {} } },
        view: { graphs: { g0: { nodes: {
          source: { position: { x: 0, y: 200 } }, old: { position: { x: 0, y: 0 } }, sink: { position: { x: 400, y: 100 } },
        } } } },
      })
      const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolver }))
      const before = store.doc
      const scene = buildScene({ document: before, graphId: 'g0', resolve: resolver, tokens: defaultTokens,
        measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
      const source = scene.nodes.find((node) => node.id === 'source')!
      const sink = scene.nodes.find((node) => node.id === 'sink')!
      const output = source.layout.pins.find((pin) => pin.direction === 'out')!
      const input = sink.layout.pins.find((pin) => pin.direction === 'in')!
      const from = { x: source.x + source.layout.width, y: source.y + output.y }
      const to = { x: sink.x, y: sink.y + input.y }
      const start = reverse ? to : from
      const end = reverse ? from : to
      let refusal: Parameters<NonNullable<InteractionHost['onLinkTypeRefused']>>[0] | undefined
      const harness = interactionHarness(scene, {
        dispatch: (invocation) => store.dispatch(invocation),
        onLinkTypeRefused: (context) => { refusal = context },
      })
      harness.fire('pointerdown', start.x, start.y, { shiftKey: reverse })
      harness.fire('pointermove', end.x, end.y)
      harness.fire('pointerup', end.x, end.y)
      if (accepted) {
        expect(Object.values(store.doc.graphs.g0!.links).map((link) => [link.from, link.to]), `reverse=${reverse}`).toEqual([
          [{ node: 'source', port: 'value' }, { node: 'sink', port: 'value' }],
        ])
        store.undo()
        expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
        expect(store.doc.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
      } else {
        expect(store.doc).toEqual(before)
        expect(refusal?.from).toEqual({ node: 'source', port: 'value' })
        expect(refusal?.to).toEqual({ node: 'sink', port: 'value' })
        expect(refusal?.input).toEqual({ x: sink.x, y: sink.y + input.y, nodeTop: sink.y, nodeBottom: sink.y + sink.layout.height,
          nodeId: 'sink', sourceName: 'source', receiverName: 'sink', inputName: 'value',
          receiver: { graphId: 'g0', nodeId: 'sink', portId: 'value', direction: 'input' } })
      }
      harness.controller.dispose()
    }
  })

  it('keeps a moved wire on refused pins but disconnects when released away from a pin', () => {
    const schemas = new Map(['source', 'sink', 'other'].map((id) => [id, parseDinksterSchema(id, {
      schemaVersion: 2, nodeType: id, version: 1, displayName: id, interface: [],
      body: [{ kind: id === 'source' ? 'output' : 'input', id: 'value',
        type: { kind: 'concrete', types: [id === 'other' ? 'native.other' : 'native.value'] } }],
    } as DinksterWireSchema).schema!]))
    const resolve = (type: string) => schemas.get(type)
    for (const target of ['wrong-type', 'wrong-direction', 'body', 'empty'] as const) {
      const loaded = loadDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'moved-pin-refusal', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Refusal', nextOrdinal: 4, nodes: {
          source: { id: 'source', type: 'source', values: {} },
          sink: { id: 'sink', type: 'sink', values: {} },
          other: { id: 'other', type: 'other', values: {} },
        }, links: { original: { id: 'original', from: { node: 'source', port: 'value' }, to: { node: 'sink', port: 'value' } } }, nets: {}, reroutes: {} } },
        view: { graphs: { g0: { nodes: {
          source: { position: { x: 20, y: 20 } }, sink: { position: { x: 400, y: 20 } },
          other: { position: { x: 400, y: 200 } },
        } } } },
      })
      const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
      const before = store.doc
      const scene = buildScene({ document: before, graphId: 'g0', resolve, tokens: defaultTokens,
        measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
      const source = scene.nodes.find((node) => node.id === 'source')!
      const sink = scene.nodes.find((node) => node.id === 'sink')!
      const other = scene.nodes.find((node) => node.id === 'other')!
      const input = sink.layout.pins.find((pin) => pin.direction === 'in')!
      const output = source.layout.pins.find((pin) => pin.direction === 'out')!
      const otherInput = other.layout.pins.find((pin) => pin.direction === 'in')!
      const end = target === 'wrong-type' ? { x: other.x, y: other.y + otherInput.y }
        : target === 'wrong-direction' ? { x: source.x + source.layout.width, y: source.y + output.y }
        : target === 'body' ? { x: other.x + other.layout.width / 2, y: other.y + other.layout.headerHeight / 2 }
        : { x: 800, y: 500 }
      let reason: string | undefined
      const harness = interactionHarness(scene, {
        dispatch: (invocation) => store.dispatch(invocation),
        onLinkDropRefused: (code) => { reason = code },
      })
      harness.fire('pointerdown', sink.x, sink.y + input.y)
      harness.fire('pointermove', end.x, end.y)
      harness.fire('pointerup', end.x, end.y)
      if (target === 'wrong-type' || target === 'wrong-direction') {
        expect(store.doc, target).toEqual(before)
        expect(reason).toBe(target === 'wrong-type' ? 'wire.typeRefused' : 'wire.direction')
      } else {
        expect(store.doc.graphs.g0!.links, target).toEqual({})
        expect(reason).toBeUndefined()
        store.undo()
        expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
      }
      harness.controller.dispose()
    }
  })

  it.each(['inputs', 'outputs'])('names the %s boundary when a projected moved delivery is refused', (side) => {
    const schemas = new Map(['Source', 'Sink', 'Other'].map((type) => [type, parseDinksterSchema(type, {
      schemaVersion: 2, nodeType: type, version: 1, displayName: type, interface: [],
      body: [{ kind: type === 'Source' ? 'output' : 'input', id: 'value',
        type: { kind: 'concrete', types: [type === 'Other' ? 'FLOAT' : 'IMAGE'] } },
        ...(type === 'Other' ? [{ kind: 'output', id: 'result', type: { kind: 'concrete', types: ['FLOAT'] } }] : [])],
    } as DinksterWireSchema).schema!]))
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'entered-refusal-name', root: 'root', graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
          source: { id: 'source', type: 'Source', values: {} }, box: { id: 'box', type: '#sub', values: {} },
        }, links: { feed: { id: 'feed', from: { node: 'source', port: 'value' }, to: { node: 'box', port: 'image' } } }, nets: {}, reroutes: {} },
        sub: { id: 'sub', name: 'Tools', nextOrdinal: 1, nodes: {
          sink: { id: 'sink', type: 'Sink', values: {} }, other: { id: 'other', type: 'Other', values: {} },
          producer: { id: 'producer', type: 'Source', values: {} },
        }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'input', id: 'image', binds: { kind: 'port', node: 'sink', port: 'value' } },
          { kind: 'output', id: 'result', displayName: 'processed image', binds: { kind: 'port', node: 'producer', port: 'value' } },
        ] } },
      }, view: { graphs: { sub: { nodes: {
        sink: { position: { x: 400, y: 100 } }, other: { position: { x: 800, y: 100 } },
      } } } },
    }).document!
    const resolve = documentResolver(document, (type) => schemas.get(type))
    const scene = buildScene({ document, graphId: 'sub', resolve, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }),
      occurrence: { owner: { instancePath: [], node: asNodeId('box') }, plannerAvailable: true } })
    const sink = scene.nodes.find((node) => node.id === 'sink')!
    const other = scene.nodes.find((node) => node.id === 'other')!
    let pin: Parameters<NonNullable<InteractionHost['onLinkDropRefused']>>[1] | undefined
    const harness = interactionHarness(scene, { onLinkDropRefused: (_code, refusedPin) => { pin = refusedPin } })
    const outputs = scene.boundaryNodes.find((node) => node.side === 'outputs')!
    const from = side === 'inputs' ? sink : outputs
    const direction = side === 'inputs' ? 'in' : 'out'
    const fromY = from.y + from.layout.pins.find((pin) => pin.direction === 'in')!.y
    const toY = other.y + other.layout.pins.find((pin) => pin.direction === direction)!.y
    const toX = other.x + (side === 'inputs' ? 0 : other.layout.width)
    harness.fire('pointerdown', from.x, fromY)
    harness.fire('pointermove', toX, toY)
    harness.fire('pointerup', toX, toY)
    expect(pin).toMatchObject(side === 'inputs'
      ? { sourceName: 'Inputs', receiverName: 'Other', inputName: 'value' }
      : { sourceName: 'Other', receiverName: 'Outputs', inputName: 'processed image' })
    harness.controller.dispose()
  })

  it.each([
    ['dinkster.utilities.or_else', 'values.2', 'PrimitiveInt', false],
    ['dinkster.utilities.or_else', 'values.2', 'EmptyImage', true],
    ['dinkster.utilities.only_if', 'condition', 'PrimitiveInt', false],
    ['dinkster.utilities.only_if', 'condition', 'PrimitiveBoolean', true],
    ['dinkster.utilities.or_else', 'values.1', 'PrimitiveInt', true],
    ['dinkster.utilities.or_else', 'values.1', 'PrimitiveInt', false, true],
  ] as const)('only offers and connects a compatible %s %s wire from %s', (type, target, producer, accepted, sibling?: boolean) => {
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'flow-wire', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Flow', nextOrdinal: 4, nodes: {
        image: { id: 'image', type: 'EmptyImage', values: {} },
        candidate: { id: 'candidate', type: producer, values: {} },
        flow: { id: 'flow', type, values: {}, dynamic: { values: { members: ['1', '2'], seq: 2 } } },
      }, links: {
        first: { id: 'first', from: { node: 'image', port: 'out0' }, to: { node: 'flow', port: type.endsWith('or_else') ? 'values.1' : 'value' } },
        ...(sibling ? { second: { id: 'second', from: { node: 'image', port: 'out0' }, to: { node: 'flow', port: 'values.2' } } } : {}),
      }, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: {
        image: { position: { x: 0, y: 0 } }, candidate: { position: { x: 0, y: 300 } }, flow: { position: { x: 400, y: 100 } },
      } } } },
    })
    const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const before = store.doc
    const scene = buildScene({ document: before, graphId: 'g0', resolve, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    const source = scene.nodes.find((node) => node.id === 'candidate')!
    const sink = scene.nodes.find((node) => node.id === 'flow')!
    const output = source.layout.pins.find((pin) => pin.direction === 'out' && !pin.widgetTap)!
    const input = sink.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === target)!
    const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(invocation) })
    harness.fire('pointerdown', source.x + source.layout.width, source.y + output.y)
    harness.fire('pointermove', source.x + source.layout.width + 30, source.y + output.y)
    const targets = (harness.overlays.at(-1) as { dropTargets: Set<string> }).dropTargets
    expect(targets.has(`flow:${target}:in`)).toBe(accepted)
    harness.fire('pointermove', sink.x, sink.y + input.y)
    harness.fire('pointerup', sink.x, sink.y + input.y)
    if (accepted) {
      expect(Object.values(store.doc.graphs.g0!.links).map((link) => [link.from, link.to])).toContainEqual([
        { node: 'candidate', port: 'out0' }, { node: 'flow', port: target },
      ])
      if (target === 'values.1') {
        const swapped = store.doc.graphs.g0!.links
        expect(Object.keys(swapped)).toHaveLength(1)
        expect(store.undo()).toBe(true)
        expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
        expect(store.redo()).toBe(true)
        expect(store.doc.graphs.g0!.links).toEqual(swapped)
      } else expect(store.doc.graphs.g0!.links.first).toEqual(before.graphs.g0!.links.first)
    } else {
      expect(store.doc).toEqual(before)
    }
    harness.controller.dispose()
  })
})

it('replaces an entered Inputs binding in one undo while keeping other targets and refusing wrong kinds', () => {
  const schema: NodeSchema = { type: 'Receiver', displayName: 'Receiver', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: true },
      { kind: 'input', id: 'number', type: { kind: 'concrete', name: 'INT' }, optional: true }] }
  const resolve = (type: string) => type === schema.type ? schema : undefined
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'entered-input-swap', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { box: { id: 'box', type: '#sub', values: {} } }, links: {}, nets: {}, reroutes: {} },
    sub: { id: 'sub', name: 'Tools', nextOrdinal: 1, nodes: {
      first: { id: 'first', type: 'Receiver', values: {} }, second: { id: 'second', type: 'Receiver', values: {} },
    }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
      { kind: 'input', id: 'old', binds: { kind: 'port', node: 'first', port: 'image' },
        alsoBinds: [{ kind: 'port', node: 'second', port: 'image' }] },
      { kind: 'input', id: 'new', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' } } },
      { kind: 'input', id: 'wrong', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'INT' } } },
    ] } },
  }, view: { graphs: { sub: { nodes: { first: { position: { x: 400, y: 100 } }, second: { position: { x: 400, y: 300 } } } } } } }).document!
  const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
    () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const sceneOf = () => buildScene({ document: store.doc, graphId: 'sub', resolve: documentResolver(store.doc, resolve),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }),
    occurrence: { owner: { instancePath: [], node: asNodeId('box') }, plannerAvailable: true } })
  const refusals: string[] = []
  const harness = interactionHarness(sceneOf(), {
    dispatch: (invocation) => {
      const result = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      return result
    },
    onLinkDropRefused: (code) => { refusals.push(code) },
  })
  const drag = (item: string, node: string) => {
    const scene = sceneOf()
    harness.replaceScene(scene)
    const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    const from = panel.layout.pins.find((pin) => pin.portId === item)!
    const target = scene.nodes.find((candidate) => candidate.id === node)!
    const to = target.layout.pins.find((pin) => pin.portId === 'image' && pin.direction === 'in')!
    harness.fire('pointerdown', panel.x + panel.layout.width, panel.y + from.y)
    harness.fire('pointermove', target.x, target.y + to.y)
    harness.fire('pointerup', target.x, target.y + to.y)
  }
  drag('wrong', 'first')
  expect(refusals).toEqual(['wire.typeRefused'])
  expect(store.doc).toEqual(document)
  for (const target of ['first', 'second']) {
    drag('new', target)
    const items = boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')
    expect(items.find((item) => item.id === 'new')!.binds).toEqual({ kind: 'port', node: target, port: 'image' })
    expect(items.find((item) => item.id === 'old')!.binds).toEqual({ kind: 'port', node: target === 'first' ? 'second' : 'first', port: 'image' })
    expect(items.find((item) => item.id === 'old')!.alsoBinds).toBeUndefined()
    const replaced = store.doc
    drag('new', target)
    expect(store.doc).toEqual(replaced)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(document)
    expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(replaced)
    expect(store.undo()).toBe(true)
  }
  harness.controller.dispose()
})

it('reuses routed wall bindings for pin gestures and restores them with one undo', () => {
  const image = { kind: 'concrete', name: 'IMAGE' } as const
  const latent = { kind: 'concrete', name: 'LATENT' } as const
  const variable = { kind: 'variable', templateId: 'T' } as const
  const schemas: Record<string, NodeSchema> = {
    Source: { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: image }, { kind: 'output', id: 'latent', type: latent }] },
    Gate: { type: 'Gate', displayName: 'Gate', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: variable, optional: false }, { kind: 'output', id: 'value', type: variable }] },
  }
  const resolve = (type: string) => schemas[type]
  for (const repeat of [false, true]) for (const entered of [false, true]) {
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'wall-bend-swap', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
        sink: { id: 'sink', type: 'Gate', values: {} },
        source: { id: 'source', type: 'Source', values: {} }, box: { id: 'box', type: '#sub', values: { $times: 2 },
          ...(repeat ? { region: { kind: 'repeat', countPort: '$times' } } : {}) },
      }, links: { feed: { id: 'feed', from: { node: 'source', port: 'image' }, to: { node: 'box', port: 'value' } } }, nets: {}, reroutes: {} },
      sub: { id: 'sub', name: 'Tools', nextOrdinal: 1, nodes: {
        gate: { id: 'gate', type: 'Gate', values: {} }, local: { id: 'local', type: 'Source', values: {} },
      }, links: {
        tail: { id: 'tail', from: { reroute: 'bend' }, to: { node: 'gate', port: 'value' } },
        lead: { id: 'lead', from: { node: 'gate', port: 'value' }, to: { reroute: 'outputBend' } },
      },
      nets: {}, reroutes: { bend: { id: 'bend' }, outputBend: { id: 'outputBend' } }, boundary: { body: [
        { kind: 'input', id: 'value', binds: { kind: 'port', node: 'gate', port: 'value', viaReroute: 'bend' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'gate', port: 'value', viaReroute: 'outputBend' } },
      ] } },
    }, view: { graphs: {
      root: { nodes: { sink: { position: { x: 1400, y: 100 } }, source: { position: { x: 0, y: 0 } },
        box: { position: { x: 400, y: 0 }, frame: { open: true } } } },
      sub: { nodes: { gate: { position: { x: 400, y: 100 } }, local: { position: { x: 0, y: 300 } } },
        reroutes: { bend: { position: { x: 300, y: 180 } }, outputBend: { position: { x: 650, y: 180 } } } },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: entered ? 'sub' : 'root', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }),
      ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('box') }, plannerAvailable: true } } : {}) })
    const scene = sceneOf()
    const harness = interactionHarness(scene, {
      dispatch: (invocation) => store.dispatch(commandForScene(sceneOf(), invocation, store.doc)),
    })
    const source = scene.nodes.find((node) => node.id === (entered ? 'local' : 'source'))!
    const target = scene.nodes.find((node) => entered ? node.id === 'gate' : node.source?.nodeId === 'gate')!
    const from = source.layout.pins.find((pin) => pin.portId === 'latent')!
    const to = target.layout.pins.find((pin) => pin.portId === 'value' && pin.direction === 'in')!
    if (entered) {
      const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
      const add = panel.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
      harness.fire('pointerdown', panel.x + panel.layout.width, panel.y + add.y)
      harness.fire('pointermove', target.x, target.y + to.y)
      harness.fire('pointerup', target.x, target.y + to.y)
      expect(store.doc).toEqual(document)
      const input = panel.layout.pins.find((pin) => pin.portId === 'value')!
      harness.fire('pointerdown', panel.x + panel.layout.width, panel.y + input.y, { shiftKey: true })
      harness.fire('pointermove', 1100, 700, { shiftKey: true })
      harness.fire('pointerup', 1100, 700, { shiftKey: true })
      expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([])
      expect(store.doc.graphs.sub!.reroutes).toEqual({ outputBend: document.graphs.sub!.reroutes!.outputBend })
      expect(store.doc.graphs.root!.links).toEqual({})
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(document)
    }
    harness.fire('pointerdown', source.x + source.layout.width, source.y + from.y)
    harness.fire('pointermove', target.x, target.y + to.y)
    harness.fire('pointerup', target.x, target.y + to.y)
    const after = sceneOf().nodes.find((node) => node.id === target.id)!
    expect(after.layout.pins.filter((pin) => pin.portId === 'value').map((pin) => pin.type)).toEqual([latent, latent])
    if (!entered) {
      expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual(boundaryItems(document.graphs.sub!.boundary, 'inputs'))
      expect(store.doc.graphs.sub!.reroutes).toEqual(document.graphs.sub!.reroutes)
      expect(Object.values(store.doc.graphs.root!.links).map((link) => link.from)).toEqual([{ node: 'source', port: 'latent' }])
    }
    expect(store.undo()).toBe(true)
    for (const id of ['root', 'sub']) {
      expect(store.doc.graphs[id]!.links).toEqual(document.graphs[id]!.links)
      expect(store.doc.graphs[id]!.boundary).toEqual(document.graphs[id]!.boundary)
      expect(store.doc.graphs[id]!.reroutes).toEqual(document.graphs[id]!.reroutes)
    }
    expect(store.doc.view).toEqual(document.view)
    if (!entered) {
      const beforeOutput = store.doc
      const sink = scene.nodes.find((node) => node.id === 'sink')!
      const input = sink.layout.pins.find((pin) => pin.portId === 'value' && pin.direction === 'in')!
      const output = target.layout.pins.find((pin) => pin.portId === 'value' && pin.direction === 'out')!
      harness.fire('pointerdown', target.x + target.layout.width, target.y + output.y)
      harness.fire('pointermove', sink.x, sink.y + input.y)
      harness.fire('pointerup', sink.x, sink.y + input.y)
      expect(store.doc.graphs.sub!.boundary).toEqual(document.graphs.sub!.boundary)
      expect(store.doc.graphs.sub!.links).toEqual(document.graphs.sub!.links)
      expect(store.doc.graphs.sub!.reroutes).toEqual(document.graphs.sub!.reroutes)
      expect(Object.values(store.doc.graphs.root!.links).find((link) => 'node' in link.to && link.to.node === 'sink')?.from)
        .toEqual({ node: 'box', port: 'result' })
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.root!.links).toEqual(beforeOutput.graphs.root!.links)
      expect(store.doc.graphs.root!.nodes).toEqual(beforeOutput.graphs.root!.nodes)
      expect(store.doc.graphs.sub).toEqual(beforeOutput.graphs.sub)
      expect(store.doc.view).toEqual(beforeOutput.view)
    }
    harness.controller.dispose()
  }
})

it('retypes a boundary-driven input through a bend in the frame and entered views with one undo', () => {
  const image = { kind: 'concrete', name: 'IMAGE' } as const
  const latent = { kind: 'concrete', name: 'LATENT' } as const
  const variable = { kind: 'variable', templateId: 'T' } as const
  const schemas: Record<string, NodeSchema> = {
    Source: { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: image }, { kind: 'output', id: 'latent', type: latent }] },
    Gate: { type: 'Gate', displayName: 'Gate', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: variable, optional: false },
        { kind: 'input', id: 'condition', type: { kind: 'concrete', name: 'BOOLEAN' }, optional: true },
        { kind: 'output', id: 'value', type: variable }] },
  }
  const resolve = (type: string) => schemas[type]
  for (const keepUnusedPins of [false, true]) {
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'typed-input-swap', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
        source: { id: 'source', type: 'Source', values: {} }, box: { id: 'box', type: '#sub', values: {} },
      }, links: {
        image: { id: 'image', from: { node: 'source', port: 'image' }, to: { node: 'box', port: 'image' } },
        latent: { id: 'latent', from: { node: 'source', port: 'latent' }, to: { node: 'box', port: 'latent' } },
      }, nets: {}, reroutes: {} },
      sub: { id: 'sub', name: 'Tools', nextOrdinal: 1, keepUnusedPins, nodes: {
        first: { id: 'first', type: 'Gate', values: {} }, second: { id: 'second', type: 'Gate', values: {} },
      }, links: {
        lead: { id: 'lead', from: { node: 'first', port: 'value' }, to: { reroute: 'bend' } },
        tail: { id: 'tail', from: { reroute: 'bend' }, to: { node: 'second', port: 'value' } },
      }, nets: {}, reroutes: { bend: { id: 'bend' } }, boundary: { body: [
        { kind: 'input', id: 'image', binds: { kind: 'port', node: 'first', port: 'value' } },
        { kind: 'input', id: 'latent', binds: { kind: 'unbound', type: latent } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'second', port: 'value' } },
      ] } },
    }, view: { graphs: { root: { nodes: { box: { position: { x: 400, y: 0 }, frame: { open: true } },
      source: { position: { x: 0, y: 0 } } } }, sub: { nodes: { first: { position: { x: 400, y: 100 } }, second: { position: { x: 900, y: 100 } } },
      reroutes: { bend: { position: { x: 800, y: 150 } } } } } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: 'sub', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }),
      occurrence: { owner: { instancePath: [], node: asNodeId('box') }, plannerAvailable: true } })
    const scene = sceneOf()
    const refusals: string[] = []
    const harness = interactionHarness(scene, {
      dispatch: (invocation) => store.dispatch(commandForScene(sceneOf(), invocation, store.doc)),
      onLinkDropRefused: (code) => { refusals.push(code) },
    })
    const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    const from = panel.layout.pins.find((pin) => pin.portId === 'latent')!
    const target = scene.nodes.find((node) => node.id === 'first')!
    const drag = (port: string) => {
      const to = target.layout.pins.find((pin) => pin.portId === port && pin.direction === 'in')!
      harness.fire('pointerdown', panel.x + panel.layout.width, panel.y + from.y)
      harness.fire('pointermove', target.x, target.y + to.y)
      harness.fire('pointerup', target.x, target.y + to.y)
    }
    drag('condition')
    expect(refusals).toEqual(['wire.typeRefused'])
    expect(store.doc).toEqual(document)
    drag('value')
    const items = boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')
    expect(items.find((item) => item.id === 'latent')!.binds).toEqual({ kind: 'port', node: 'first', port: 'value' })
    expect(items.some((item) => item.id === 'image')).toBe(keepUnusedPins)
    expect(store.doc.graphs.root!.links.image !== undefined).toBe(keepUnusedPins)
    const after = sceneOf()
    for (const node of after.nodes) for (const pin of node.layout.pins.filter((pin) => pin.portId === 'value')) expect(pin.type).toEqual(latent)
    expect(after.reroutes[0]!.typeName).toBe('LATENT')
    expect(after.boundaryNodes.find((node) => node.side === 'outputs')!.layout.pins.find((pin) => pin.portId === 'result')!.type).toEqual(latent)
    expect(refusals).toEqual(['wire.typeRefused'])
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(document)
    expect(store.undo()).toBe(false)
    harness.controller.dispose()

    const frameScene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    const frameDrag = interactionHarness(frameScene, { dispatch: (op) => store.dispatch(commandForScene(frameScene, op, store.doc)) })
    const source = frameScene.nodes.find((node) => node.id === 'source')!
    const receiver = frameScene.nodes.find((node) => node.source?.nodeId === 'first')!
    const y = receiver.y + receiver.layout.pins.find((pin) => pin.portId === 'value' && pin.direction === 'in')!.y
    frameDrag.fire('pointerdown', source.x + source.layout.width, source.y + source.layout.pins.find((pin) => pin.portId === 'latent')!.y)
    frameDrag.fire('pointermove', receiver.x, y)
    frameDrag.fire('pointerup', receiver.x, y)
    expect(Object.values(store.doc.graphs.root!.links).find(({ to }) => 'port' in to && to.port === 'image')?.from)
      .toEqual({ node: 'source', port: 'latent' })
    expect(sceneOf().reroutes[0]!.typeName).toBe('LATENT')
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.links).toEqual(document.graphs.root!.links)
    expect(sceneOf().reroutes[0]!.typeName).toBe('IMAGE')
    frameDrag.controller.dispose()
  }
})

describe('COMBO link gesture regressions', () => {
  const STRING = { kind: 'concrete', name: 'STRING' }
  const COMBO = { kind: 'concrete', name: 'COMBO' }
  const comboScene = (): Scene => {
    const scene = interactionScene() as any
    scene.reroutes = []
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: STRING },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'mode', address: { port: 'mode' }, direction: 'in', y: 24, type: COMBO },
      { portId: 'text', address: { port: 'text' }, direction: 'in', y: 38, type: STRING },
    ]
    return scene
  }
  const lastTargets = (harness: ReturnType<typeof interactionHarness>): string[] =>
    [...(((harness.overlays.at(-1) as any).dropTargets ?? new Set()) as Set<string>)].sort()

  it('string output drag excludes combo inputs from dropTargets', () => {
    const harness = interactionHarness(comboScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 150, 40)
    expect(lastTargets(harness)).toEqual(['n2:text:in'])
  })

  it('string output pointer-up over combo input does not connect', () => {
    const harness = interactionHarness(comboScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 200, 34)
    harness.fire('pointerup', 200, 34)
    expect(harness.dispatched).toEqual([])
  })

  it('combo output drag excludes string inputs and pointer-up does not connect', () => {
    const scene = comboScene() as any
    scene.nodes[0].layout.pins[0].type = COMBO
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 150, 40)
    expect(lastTargets(harness)).toEqual(['n2:mode:in'])
    harness.fire('pointermove', 200, 48)
    harness.fire('pointerup', 200, 48)
    expect(harness.dispatched).toEqual([])
  })

  it('combo-to-combo with differing choice lists connects', () => {
    const scene = comboScene() as any
    scene.nodes[0].layout.pins[0].type = COMBO
    scene.nodes[0].layout.rows = [{ kind: 'widget', spec: { widgetType: 'COMBO', options: { options: ['red'] } } }]
    scene.nodes[1].layout.rows = [{ kind: 'widget', spec: { widgetType: 'COMBO', options: { options: ['blue'] } } }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 200, 34)
    harness.fire('pointerup', 200, 34)
    expect(harness.dispatched).toContainEqual(expect.objectContaining({ command: 'link.connect' }))
  })
})

it('keeps a subgraph output on its fed reroute through compilation, reopen, and undo', () => {
  const number = { kind: 'concrete', name: 'FLOAT' } as const
  const schemas: Record<string, NodeSchema> = {
    Producer: { type: 'Producer', displayName: 'Producer', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'amount', displayName: 'Amount', type: number }] },
    Consumer: { type: 'Consumer', displayName: 'Consumer', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'value', type: number, optional: false }] },
  }
  const resolve = (type: string) => schemas[type]
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'reroute-output', root: 'root',
    graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 3, nodes: {
        use: { id: 'use', type: '#body', values: {} }, sink: { id: 'sink', type: 'Consumer', values: {} },
      }, links: {}, nets: {}, reroutes: {} },
      body: { id: 'body', name: 'Body', nextOrdinal: 8, nodes: {
        source: { id: 'source', type: 'Producer', values: {} }, target: { id: 'target', type: 'Consumer', values: {} },
      },
        boundary: { body: [] }, nets: {}, reroutes: { first: { id: 'first' }, last: { id: 'last' }, empty: { id: 'empty' } },
        links: {
          feed: { id: 'feed', from: { node: 'source', port: 'amount' }, to: { reroute: 'first' } },
          bend: { id: 'bend', from: { reroute: 'first' }, to: { reroute: 'last' } },
          consume: { id: 'consume', from: { reroute: 'last' }, to: { node: 'target', port: 'value' } },
        } },
    }, view: { graphs: { body: { nodes: { source: { position: { x: 20, y: 100 } } },
      reroutes: { first: { position: { x: 300, y: 150 } }, last: { position: { x: 440, y: 240 } }, empty: { position: { x: 440, y: 360 } } },
      boundary: { inputs: { position: { x: 280, y: 120 } }, outputs: { position: { x: 400, y: 200 } } },
    } } },
  })
  expect(loaded.diagnostics).toEqual([])
  const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined,
    () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const before = store.doc
  const scene = (document = store.doc) => buildScene({ document, graphId: 'body', resolve: documentResolver(document, resolve),
    tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
  const directStore = new DocumentStore(before, coreCommandRegistry(), 200, undefined,
    () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  expect(directStore.dispatch({ command: 'boundary.addItem', params: {
    graphId: 'body', side: 'outputs', node: 'source', port: 'amount',
  } }).ok).toBe(true)
  const initial = scene()
  const outputs = initial.boundaryNodes.find((node) => node.side === 'outputs')!
  const initialInputs = initial.boundaryNodes.find((node) => node.side === 'inputs')!
  expect(initialInputs.x + initialInputs.layout.width).toBeLessThan(300)
  expect(outputs.x).toBeGreaterThan(440)
  expect(initial.reroutes.find((point) => point.id === 'first')).toMatchObject({ x: 300, y: 150 })
  expect(initial.reroutes.find((point) => point.id === 'last')).toMatchObject({ x: 440, y: 240 })
  const slot = outputs.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
  const harness = interactionHarness(initial, { dispatch: (invocation) => store.dispatch(invocation) })
  harness.fire('pointermove', 440, 240)
  harness.fire('pointerdown', 440 + REROUTE_SOCKET_OFFSET, 240)
  harness.fire('pointermove', outputs.x, outputs.y + slot.y)
  harness.fire('pointerup', outputs.x, outputs.y + slot.y)
  const item = boundaryItems(store.doc.graphs.body!.boundary, 'outputs')[0]
  expect(item?.binds).toEqual({ kind: 'port', node: 'source', port: 'amount', viaReroute: 'last' })
  const directItem = boundaryItems(directStore.doc.graphs.body!.boundary, 'outputs')[0]!
  expect({ ...item, binds: { ...item!.binds, viaReroute: undefined } }).toEqual(directItem)
  const outputPin = (document: WorkflowDocument) => scene(document).boundaryNodes.find((node) => node.side === 'outputs')!
    .layout.pins.find((pin) => pin.portId === item!.id)!
  expect(outputPin(store.doc).type).toEqual(number)
  expect(outputPin(store.doc).label).toEqual(outputPin(directStore.doc).label)
  expect(scene().links.find((link) => link.boundary)?.from).toEqual({ kind: 'reroute', reroute: 'last' })
  expect(store.doc.graphs.body!.links).toEqual(before.graphs.body!.links)
  const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc)))
  expect(reopened.diagnostics).toEqual([])
  expect(scene(reopened.document!).links.find((link) => link.boundary)?.from).toEqual({ kind: 'reroute', reroute: 'last' })
  const wired = (document: WorkflowDocument) => ({ ...document, graphs: { ...document.graphs, root: { ...document.graphs.root!,
    links: { result: { id: 'result' as never, from: { node: asNodeId('use'), port: asPortId(item!.id) },
      to: { node: asNodeId('sink'), port: asPortId('value') } } },
  } } })
  const direct = { ...store.doc, graphs: { ...store.doc.graphs, body: { ...store.doc.graphs.body!,
    boundary: boundaryOf([], [{ ...item!, binds: { kind: 'port' as const, node: asNodeId('source'), port: asPortId('amount') } }]),
  } } }
  const run = (document: WorkflowDocument) => compile({ document: wired(document), revision: 1, resolve,
    scope: { kind: 'full' }, connection: 'test' as never, schemaHash: 'test' })
  const result = run(reopened.document!)
  const baseline = run(direct)
  expect(result.ok).toBe(true)
  expect(baseline.ok).toBe(true)
  if (result.ok && baseline.ok) expect(result.artifact.prompt).toEqual(baseline.artifact.prompt)
  const exposed = store.doc
  const exposedScene = scene()
  const exposedOutputs = exposedScene.boundaryNodes.find((node) => node.side === 'outputs')!
  const exposedPin = exposedOutputs.layout.pins.find((pin) => pin.portId === item!.id)!
  const search = vi.fn()
  const disconnect = interactionHarness(exposedScene, { onLinkDropOnEmpty: search, dispatch: (invocation) => store.dispatch(invocation) })
  disconnect.fire('pointerdown', exposedOutputs.x, exposedOutputs.y + exposedPin.y)
  disconnect.fire('pointermove', 950, 500)
  disconnect.fire('pointerup', 950, 500)
  expect(search).not.toHaveBeenCalled()
  expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs')).toEqual([])
  expect(store.doc.graphs.body!.links).toEqual(before.graphs.body!.links)
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(exposed)
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(before)
  const inputs = initial.boundaryNodes.find((node) => node.side === 'inputs')!
  const inputSlot = inputs.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
  const reverse = interactionHarness(initial, { dispatch: (invocation) => store.dispatch(invocation) })
  reverse.fire('pointerdown', inputs.x + inputs.layout.width, inputs.y + inputSlot.y)
  reverse.fire('pointermove', 300, 150)
  reverse.fire('pointerup', 300, 150)
  expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')[0]?.binds).toEqual({
    kind: 'port', node: 'target', port: 'value', viaReroute: 'first',
  })
  expect(store.doc.graphs.body!.links.feed).toBeUndefined()
  expect(store.doc.graphs.body!.links.bend).toEqual(before.graphs.body!.links.bend)
  expect(store.doc.graphs.body!.links.consume).toEqual(before.graphs.body!.links.consume)
  expect(scene().links.find((link) => link.boundary)?.to).toEqual({ kind: 'reroute', reroute: 'first' })
  expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).diagnostics).toEqual([])
  expect(store.undo()).toBe(true)
  expect(store.doc).toEqual(before)
  const branched: WorkflowDocument = { ...before, graphs: { ...before.graphs, body: { ...before.graphs.body!,
    nodes: { ...before.graphs.body!.nodes, other: { id: asNodeId('other'), type: 'Consumer', values: {} } },
    boundary: boundaryOf([{ id: 'old', binds: { kind: 'port', node: asNodeId('target'), port: asPortId('value'), viaReroute: 'first' as never } }], []),
    links: { bend: before.graphs.body!.links.bend!, consume: before.graphs.body!.links.consume!,
      branch: { id: 'branch' as never, from: { reroute: 'first' as never }, to: { node: asNodeId('other'), port: asPortId('value') } },
    },
  } } }
  const branchStore = new DocumentStore(branched, coreCommandRegistry(), 200, undefined,
    () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const branchScene = scene(branchStore.doc)
  const branchInputs = branchScene.boundaryNodes.find((node) => node.side === 'inputs')!
  const branchSlot = branchInputs.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
  const replace = interactionHarness(branchScene, { dispatch: (invocation) => branchStore.dispatch(invocation) })
  replace.fire('pointerdown', branchInputs.x + branchInputs.layout.width, branchInputs.y + branchSlot.y)
  replace.fire('pointermove', 300, 150)
  replace.fire('pointerup', 300, 150)
  const replaced = boundaryItems(branchStore.doc.graphs.body!.boundary, 'inputs')
  expect(replaced).toHaveLength(1)
  expect(replaced[0]!.id).not.toBe('old')
  expect(replaced[0]!.binds).toEqual({ kind: 'port', node: 'other', port: 'value', viaReroute: 'first' })
  expect(branchStore.doc.graphs.body!.links).toEqual(branched.graphs.body!.links)
  expect(branchStore.undo()).toBe(true)
  expect(branchStore.doc).toEqual(branched)
  replace.controller.dispose()
  schemas.TextConsumer = { ...schemas.Consumer!, type: 'TextConsumer',
    body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'STRING' }, optional: false }] }
  const mixed: WorkflowDocument = { ...branched, graphs: { ...branched.graphs, body: { ...branched.graphs.body!,
    boundary: boundaryOf([], []), nodes: { ...branched.graphs.body!.nodes,
      other: { ...branched.graphs.body!.nodes.other!, type: 'TextConsumer' },
    },
  } } }
  const mixedStore = new DocumentStore(mixed, coreCommandRegistry(), 200, undefined,
    () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
  const mixedScene = scene(mixedStore.doc)
  const mixedInputs = mixedScene.boundaryNodes.find((node) => node.side === 'inputs')!
  const mixedSlot = mixedInputs.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
  const incompatible = interactionHarness(mixedScene, { dispatch: (invocation) => mixedStore.dispatch(invocation) })
  incompatible.fire('pointerdown', mixedInputs.x + mixedInputs.layout.width, mixedInputs.y + mixedSlot.y)
  incompatible.fire('pointermove', 300, 150)
  incompatible.fire('pointerup', 300, 150)
  expect(mixedStore.doc).toEqual(mixed)
  expect(mixedStore.canUndo).toBe(false)
  incompatible.controller.dispose()
  const refusals: string[] = []
  const unfed = interactionHarness(initial, {
    dispatch: (invocation) => store.dispatch(invocation),
    onLinkDropRefused: (code) => refusals.push(code),
  })
  unfed.fire('pointermove', 440, 360)
  unfed.fire('pointerdown', 440 + REROUTE_SOCKET_OFFSET, 360)
  unfed.fire('pointermove', outputs.x, outputs.y + slot.y)
  unfed.fire('pointerup', outputs.x, outputs.y + slot.y)
  expect(refusals).toEqual(['wire.rerouteUnfed'])
  expect(store.doc).toEqual(before)
  expect(store.canUndo).toBe(false)
  unfed.controller.dispose()
  reverse.controller.dispose()
  disconnect.controller.dispose()
  harness.controller.dispose()
})

describe('modifier parity across link endpoint kinds', () => {
  const FLOAT = { kind: 'concrete', name: 'FLOAT' } as const

  const tapBoundaryScene = (connected: boolean): Scene => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'amount', address: { port: 'amount' }, direction: 'out', y: 22, type: FLOAT, widgetTap: true },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.boundaryNodes = [{
      side: 'outputs', x: 300, y: 10,
      layout: {
        width: 140, height: 80, headerHeight: 20, rows: [], title: 'Outputs',
        pins: [
          { portId: 'result', address: { port: 'result' }, direction: 'in', y: 22, type: FLOAT },
          { portId: BOUNDARY_ADD_SLOT, address: { port: BOUNDARY_ADD_SLOT }, direction: 'in', y: 45, type: FLOAT },
        ],
      },
    }]
    scene.links = connected ? [{
      id: 'tap-link', from: { kind: 'widgetTap', node: 'n1', input: 'amount' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
    }] : []
    return scene
  }

  it.each([false, true])('clicks between a widget tap and subgraph output (reverse: %s)', (reverse) => {
    const h = interactionHarness(tapBoundaryScene(false))
    h.fire('pointermove', 50, 30)
    h.clickSocket(reverse ? 300 : 110, 32)
    expect(h.dispatched).toEqual([])
    h.clickSocket(reverse ? 110 : 300, 32)
    expect(h.dispatched).toEqual([{
      command: 'boundary.setBinding', params: { graphId: 'g0', side: 'outputs', itemId: 'result', node: 'n1', tap: 'amount' },
    }])
  })

  const tapBoundaryExposureCases = [
    { name: 'fresh tap drag', connected: false, startX: 110, altKey: false },
    { name: 'Alt fan-out from a tap link', connected: true, startX: 200, altKey: true },
  ].flatMap((gesture) => [
    { ...gesture, surface: 'existing pin', dropX: 300, dropY: 32, itemId: 'result' },
    { ...gesture, surface: 'add pin', dropX: 300, dropY: 55, itemId: undefined },
    { ...gesture, surface: 'panel body', dropX: 350, dropY: 75, itemId: 'result' },
    { ...gesture, surface: 'panel header', dropX: 350, dropY: 15, itemId: 'result' },
  ])

  it.each([
    { kind: 'reroute' as const, id: 'r1', start: { x: 400 + REROUTE_SOCKET_OFFSET, y: 100 }, hover: { x: 400, y: 100 } },
  ])('refuses an unfed $kind at the boundary output slot', ({ start, hover }) => {
    const scene: Scene = {
      ...interactionScene(),
      boundaryNodes: [{
        side: 'outputs', x: 800, y: 100,
        layout: {
          width: 140, height: 80, minWidth: 80, minHeight: 40, headerHeight: 20, rows: [], title: 'Outputs',
          pins: [{ portId: BOUNDARY_ADD_SLOT, address: { port: BOUNDARY_ADD_SLOT }, direction: 'in', y: 45, type: FLOAT }],
        },
      }],
    }
    const refused = vi.fn()
    const harness = interactionHarness(scene, { onLinkDropRefused: refused })
    if (hover) harness.fire('pointermove', hover.x, hover.y)
    harness.fire('pointerdown', start.x, start.y)
    harness.fire('pointermove', 800, 145)
    harness.fire('pointerup', 800, 145)

    expect(harness.dispatched).toEqual([])
    expect(refused).toHaveBeenCalledWith(
      'wire.rerouteUnfed',
      { x: 800, y: 145, nodeTop: 100, nodeBottom: 180, receiverName: 'Outputs' },
    )
  })

  it.each(tapBoundaryExposureCases)('$name exposes the exact widget tap on the $surface', ({
    connected, startX, altKey, dropX, dropY, itemId,
  }) => {
    const refused = vi.fn()
    const harness = interactionHarness(tapBoundaryScene(connected), { onLinkDropRefused: refused })
    harness.fire('pointermove', 50, 30)
    harness.fire('pointerdown', startX, 32, { altKey })
    harness.fire('pointermove', dropX, dropY, { altKey })
    harness.fire('pointerup', dropX, dropY, { altKey })

    expect(harness.dispatched).toEqual([{
      command: itemId === undefined ? 'boundary.addItem' : 'boundary.setBinding',
      params: {
        graphId: 'g0', side: 'outputs',
        ...(itemId === undefined ? {} : { itemId }),
        node: 'n1', tap: 'amount',
      },
    }])
    expect(refused).not.toHaveBeenCalled()
  })

  it('Shift-grabbing a connected widget tap re-sources its whole fan-out', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'amount', address: { port: 'amount' }, direction: 'out', y: 22, type: FLOAT, widgetTap: true },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.nodes.push({
      id: 'n3', x: 390, y: 10, node: { id: 'n3', type: 'Numeric', values: {} },
      layout: {
        width: 100, height: 44, headerHeight: 20, rows: [], title: 'n3',
        pins: [{ portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT }],
      },
    })
    scene.links = [{
      id: 'tap-link', from: { kind: 'widgetTap', node: 'n1', input: 'amount' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointermove', 50, 30)
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 490, 32, { shiftKey: true })
    harness.fire('pointerup', 490, 32, { shiftKey: true })
    expect(harness.dispatched).toEqual([{
      command: 'link.rewireSource',
      params: { graphId: 'g0', linkIds: ['tap-link'], from: { node: 'n3', port: 'out' } },
    }])
  })

  it('Shift-moving a connected widget tap onto empty canvas disconnects it', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'amount', address: { port: 'amount' }, direction: 'out', y: 22, type: FLOAT, widgetTap: true },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.links = [{
      id: 'tap-link', from: { kind: 'widgetTap', node: 'n1', input: 'amount' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointermove', 50, 30)
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 700, 300, { shiftKey: true })
    harness.fire('pointerup', 700, 300, { shiftKey: true })
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'tap-link' } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
      ] },
    }])
  })

  it('Shift-moving an output fan-out onto empty canvas disconnects every link in one batch', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.nodes.push({
      id: 'n3', x: 390, y: 10, node: { id: 'n3', type: 'Numeric', values: {} },
      layout: {
        width: 100, height: 44, headerHeight: 20, rows: [], title: 'n3',
        pins: [{ portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT }],
      },
    })
    scene.links = [{
      id: 'first', from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
    }, {
      id: 'second', from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n3', port: 'in' }, x1: 110, y1: 32, x2: 390, y2: 32,
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 700, 300, { shiftKey: true })
    harness.fire('pointerup', 700, 300, { shiftKey: true })
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'first' } },
        { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'second' } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n3' } },
      ] },
    }])
  })

  it('Shift-moving an all-definition fan-out stays on definition commands while drilled', () => {
    const scene = interactionScene() as any
    scene.occurrence = { owner: { instancePath: [], node: 'instance' }, bodyGraph: 'g0' }
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.links = [{
      id: 'first', from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
    }]
    const intentions: unknown[] = []
    const harness = interactionHarness(scene, {
      dispatchOccurrenceMutation: (intention: unknown) => { intentions.push(intention); return { ok: true } },
    })
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 700, 300, { shiftKey: true })
    harness.fire('pointerup', 700, 300, { shiftKey: true })
    expect(intentions).toEqual([])
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'first' } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
      ] },
    }])
  })

  it('Shift-moving a fan-out mixing definition and occurrence links refuses while drilled', () => {
    const scene = interactionScene() as any
    scene.occurrence = { owner: { instancePath: [], node: 'instance' }, bodyGraph: 'g0' }
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.links = [{
      id: 'first', from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
    }, {
      id: '@effective:{"kind":"occurrence"}', from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
      effectiveIdentity: { kind: 'occurrence', owner: { instancePath: [], node: 'instance' }, linkId: 'local' },
    }]
    const intentions: unknown[] = []
    const harness = interactionHarness(scene, {
      dispatchOccurrenceMutation: (intention: unknown) => { intentions.push(intention); return { ok: true } },
    })
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 700, 300, { shiftKey: true })
    harness.fire('pointerup', 700, 300, { shiftKey: true })
    expect(intentions).toEqual([])
    expect(harness.dispatched).toEqual([])
  })

  for (const terminalEvent of ['pointercancel', 'lostpointercapture'] as const) {
    it(`${terminalEvent} during a Shift move-source gesture preserves the grabbed link`, () => {
      const scene = interactionScene() as any
      scene.nodes[0].layout.pins = [
        { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
      ]
      scene.nodes[1].layout.pins = [
        { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
      ]
      scene.links = [{
        id: 'moved', from: { kind: 'port', node: 'n1', port: 'out' },
        to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
      }]
      const harness = interactionHarness(scene)
      harness.fire('pointerdown', 110, 32, { shiftKey: true })
      harness.fire('pointermove', 700, 300, { shiftKey: true })
      harness.fire(terminalEvent, 0, 0, { pointerId: 1, pointerType: 'mouse' })
      expect(harness.dispatched).toEqual([])
      expect(harness.overlays.at(-1)).not.toHaveProperty('ghostLink')
    })
  }

  it('Shift-grabbing a reroute output socket re-sources its whole fan-out', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.links = [{
      id: 'reroute-link', from: { kind: 'reroute', reroute: 'r1' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 400, y1: 100, x2: 200, y2: 32,
    }]
    const socketX = 400 + REROUTE_SOCKET_OFFSET
    const harness = interactionHarness(scene)
    harness.fire('pointermove', socketX, 100)
    harness.fire('pointerdown', socketX, 100, { shiftKey: true })
    harness.fire('pointermove', 110, 32, { shiftKey: true })
    harness.fire('pointerup', 110, 32, { shiftKey: true })
    expect(harness.dispatched).toEqual([{
      command: 'link.rewireSource',
      params: { graphId: 'g0', linkIds: ['reroute-link'], from: { node: 'n1', port: 'out' } },
    }])
  })

  it('Shift-grabbing a driven reroute input preserves its driver on an empty drop', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.links = [{
      id: 'driver', from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'reroute', reroute: 'r1' }, x1: 110, y1: 32, x2: 400, y2: 100,
    }]
    const palette = vi.fn()
    const socketX = 400 - REROUTE_SOCKET_OFFSET
    const harness = interactionHarness(scene, { onLinkDropOnEmpty: palette })
    harness.fire('pointermove', socketX, 100)
    harness.fire('pointerdown', socketX, 100, { shiftKey: true })
    harness.fire('pointermove', 700, 300, { shiftKey: true })
    harness.fire('pointerup', 700, 300, { shiftKey: true })
    expect(harness.dispatched).toEqual([])
    expect(palette).not.toHaveBeenCalled()
  })

  it('Shift replaces a boundary-driven real input atomically and preserves it on cancellation', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.links = [{
      id: 'boundary:inputs:value', boundary: true,
      from: { kind: 'boundary', side: 'inputs', item: 'value' },
      to: { kind: 'port', node: 'n2', port: 'in' },
      x1: 0, y1: 32, x2: 200, y2: 32,
    }]

    const cancelled = interactionHarness(scene)
    cancelled.fire('pointerdown', 200, 32, { shiftKey: true })
    cancelled.fire('pointermove', 700, 300, { shiftKey: true })
    cancelled.fire('pointerup', 700, 300, { shiftKey: true })
    expect(cancelled.dispatched).toEqual([])

    const replaced = interactionHarness(scene)
    replaced.fire('pointerdown', 200, 32, { shiftKey: true })
    replaced.fire('pointermove', 110, 32, { shiftKey: true })
    replaced.fire('pointerup', 110, 32, { shiftKey: true })
    expect(replaced.dispatched).toEqual([{
      command: 'batch',
      params: {
        invocations: [
          {
            command: 'boundary.unbind',
            params: { graphId: 'g0', side: 'inputs', itemId: 'value', node: 'n2', port: 'in', keepItem: true, pinHeight: 32 },
          },
          {
            command: 'link.connect',
            params: { graphId: 'g0', from: { node: 'n1', port: 'out' }, to: { node: 'n2', port: 'in' } },
          },
        ],
      },
    }])
  })

  it('obeys Keep unused pins for inner replacement and output Shift-disconnect with shared feeds and one Undo', () => {
    const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'typeChoice', id: 'in', required: false, rows: [], default: 'number', variants: [
        { key: 'number', type: FLOAT, rows: [] }, { key: 'text', type: { kind: 'concrete', name: 'STRING' }, rows: [] },
      ] }, { kind: 'output', id: 'out', type: FLOAT }] }
    for (const keep of [false, true]) for (const route of ['local', 'boundary', 'fresh', 'fanout', 'output', 'rewire', 'entered-local', 'entered-boundary', 'entered-fresh', 'entered-unplug', 'entered-rewire']) {
      const entered = route.startsWith('entered-')
      const mode = route.replace('entered-', '')
      const side = mode === 'output' ? 'outputs' : 'inputs'
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'retained-gestures', root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
            use: { id: 'use', type: '#body', values: {} }, peer: { id: 'peer', type: '#body', values: {} },
            producer: { id: 'producer', type: 'Pass', values: {} }, sink: { id: 'sink', type: 'Pass', values: {} },
          }, links: {
            feed: { id: 'feed', from: { node: 'producer', port: 'out' }, to: { node: 'use', port: 'feed' } },
            peerFeed: { id: 'peerFeed', from: { node: 'producer', port: 'out' }, to: { node: 'peer', port: 'feed' } },
            result: { id: 'result', from: { node: 'use', port: 'result' }, to: { node: 'sink', port: 'in' } },
          } },
          body: { id: 'body', name: 'Body', nextOrdinal: 10, keepUnusedPins: keep, nets: {}, reroutes: {}, links: {}, nodes: {
            work: { id: 'work', type: 'Pass', values: {} }, local: { id: 'local', type: 'Pass', values: {} },
          }, boundary: { body: [
            { kind: 'input', id: 'feed', displayName: 'Original value', binds: { kind: 'port', node: 'work', port: 'in' } },
            { kind: 'input', id: 'replacement', binds: { kind: 'port', node: 'local', port: 'in' } },
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'work', port: 'out' } },
          ] } },
        }, view: { graphs: { body: { nodes: {
          work: { position: { x: 400, y: 100 } }, local: { position: { x: 0, y: 300 } },
        } } } },
      }).document!
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => () => schema }))
      const sceneOf = () => buildScene({ document: store.doc, graphId: 'body', resolve: documentResolver(store.doc, () => schema),
        ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true } } : {}),
        tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
      const harness = interactionHarness(sceneOf(), { dispatch: (invocation) => {
        const outcome = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
        expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
        return outcome
      }, dispatchOccurrenceMutation: (intent) => {
        const planned = planOccurrenceLinkCommand(store.doc, () => schema, { ...intent, command: `occurrence.link.${intent.kind}` })
        expect(planned).toBeDefined()
        if (planned === undefined) return { ok: false }
        return store.dispatch(planned.invocation)
      } })
      const scene = sceneOf(), work = scene.nodes.find((node) => node.id === 'work')!
      const pin = work.layout.pins.find((pin) => pin.direction === (side === 'inputs' ? 'in' : 'out'))!
      const local = scene.nodes.find((node) => node.id === 'local')!
      const output = local.layout.pins.find((pin) => pin.direction === 'out')!
      const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
      const boundaryPoint = (id: string) => ({ x: panel.x + panel.layout.width,
        y: panel.y + panel.layout.pins.find((pin) => pin.portId === id)!.y })
      const workPoint = { x: work.x + (pin.x ?? (pin.direction === 'in' ? 0 : work.layout.width)), y: work.y + pin.y }
      const from = mode === 'fresh' ? boundaryPoint('replacement') : mode === 'fanout' || mode === 'unplug' ? boundaryPoint('feed') : workPoint
      const target = mode === 'fresh' ? workPoint : mode === 'boundary' ? boundaryPoint('replacement')
        : side === 'inputs' && mode !== 'unplug' && mode !== 'rewire' ? { x: local.x + local.layout.width, y: local.y + output.y } : { x: 1200, y: 800 }
      const shiftKey = mode !== 'fresh' && mode !== 'rewire'
      harness.fire('pointerdown', from.x, from.y, { shiftKey })
      harness.fire('pointermove', target.x, target.y, { shiftKey })
      harness.fire('pointerup', target.x, target.y, { shiftKey })
      expect(boundaryItems(store.doc.graphs.body!.boundary, side).filter((item) => item.id !== 'replacement').map((item) => item.binds))
        .toEqual(keep ? [{ kind: 'unbound', type: FLOAT }] : [])
      expect(Object.keys(store.doc.graphs.root!.links).sort())
        .toEqual(keep ? ['feed', 'peerFeed', 'result'] : side === 'inputs' ? ['result'] : ['feed', 'peerFeed'])
      if (mode === 'local' || mode === 'fanout') expect(Object.values(store.doc.graphs.body!.links).map(({ from, to }) => ({ from, to })))
        .toEqual([{ from: { node: 'local', port: 'out' }, to: { node: 'work', port: 'in' } }])
      const changed = store.doc
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.body!.boundary).toEqual(document.graphs.body!.boundary)
      expect(store.doc.graphs.body!.links).toEqual(document.graphs.body!.links)
      expect(store.doc.graphs.root!.links).toEqual(document.graphs.root!.links)
      expect(store.redo()).toBe(true)
      expect(store.doc).toEqual(changed)
      harness.controller.dispose()
    }
  })

  it('keeps an unplugged occurrence input concrete when the remaining chain changes type', () => {
    const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
    const latent: TypeExpr = { kind: 'concrete', name: 'LATENT' }
    const variable: TypeExpr = { kind: 'variable', templateId: 'T' }
    const schema = (type: string): NodeSchema => ({ type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
      body: type === 'Pass' ? [{ kind: 'input', id: 'value', type: variable, optional: false },
        { kind: 'output', id: 'result', type: variable }] : [{ kind: 'output', id: 'result', type: type === 'Image' ? image : latent }] })
    const resolve = (type: string) => ['Pass', 'Image', 'Latent'].includes(type) ? schema(type) : undefined
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'retained-occurrence', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
        image: { id: 'image', type: 'Image', values: {} }, latent: { id: 'latent', type: 'Latent', values: {} },
        use: { id: 'use', type: '#body', values: {} },
      }, links: {
        imageFeed: { id: 'imageFeed', from: { node: 'image', port: 'result' }, to: { node: 'use', port: 'original' } },
        latentFeed: { id: 'latentFeed', from: { node: 'latent', port: 'result' }, to: { node: 'use', port: 'replacement' } },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 10, keepUnusedPins: true, nets: {}, reroutes: {}, nodes: {
        first: { id: 'first', type: 'Pass', values: {} }, second: { id: 'second', type: 'Pass', values: {} },
      }, links: { chain: { id: 'chain', from: { node: 'first', port: 'result' }, to: { node: 'second', port: 'value' } } },
      boundary: { body: [
        { kind: 'input', id: 'original', binds: { kind: 'port', node: 'first', port: 'value' } },
        { kind: 'input', id: 'replacement', binds: { kind: 'unbound', type: latent } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'second', port: 'result' } },
      ] } },
    }, view: { graphs: { body: { nodes: {
      first: { position: { x: 400, y: 100 } }, second: { position: { x: 800, y: 100 } },
    } } } } })
    expect(loaded.diagnostics).toEqual([])
    const document = loaded.document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = (entered = true) => buildScene({ document: store.doc, graphId: entered ? 'body' : 'root',
      resolve: documentResolver(store.doc, resolve), tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers(),
      ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true } } : {}) })
    const harness = interactionHarness(sceneOf(), { dispatch: (invocation) => {
      const outcome = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
      expect(outcome.ok, JSON.stringify(outcome.diagnostics)).toBe(true)
      return outcome
    } })
    const inputs = sceneOf().boundaryNodes.find((node) => node.side === 'inputs')!
    const original = inputs.layout.pins.find((pin) => pin.portId === 'original')!
    expect(original.type).toEqual(image)
    harness.fire('pointerdown', inputs.x + inputs.layout.width, inputs.y + original.y, { shiftKey: true })
    harness.fire('pointermove', 1200, 800, { shiftKey: true })
    harness.fire('pointerup', 1200, 800, { shiftKey: true })
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'unbound', type: image })
    const unplugged = store.doc
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(document)
    expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(unplugged)
    harness.replaceScene(sceneOf())
    const replacement = inputs.layout.pins.find((pin) => pin.portId === 'replacement')!
    const first = sceneOf().nodes.find((node) => node.id === 'first')!
    const target = first.layout.pins.find((pin) => pin.direction === 'in')!
    harness.fire('pointerdown', inputs.x + inputs.layout.width, inputs.y + replacement.y)
    harness.fire('pointermove', first.x, first.y + target.y)
    harness.fire('pointerup', first.x, first.y + target.y)
    const outside = sceneOf(false)
    expect(outside.nodes.find((node) => node.id === 'use')!.layout.pins.filter((pin) =>
      ['original', 'replacement', 'result'].includes(pin.portId)).map((pin) => pin.type)).toEqual([image, latent, latent])
    expect(outside.links.every((link) => !link.mismatch)).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(unplugged)
    harness.controller.dispose()
  })

})

it('retains downstream constraints when replacing a generic input through a Repeat wall', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const latent: TypeExpr = { kind: 'concrete', name: 'LATENT' }
  const variable: TypeExpr = { kind: 'variable', templateId: 'T' }
  const schemas: NodeSchema[] = [
    { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: variable, optional: true }, { kind: 'output', id: 'value', type: variable }] },
    { type: 'Sink', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'image', type: image, optional: false }] },
    ...[image, latent].map((type): NodeSchema => ({ type: type.name, displayName: type.name, category: 'test', source: 'v3',
      isOutputNode: false, body: [{ kind: 'output', id: 'out', type }] })),
  ]
  const resolve = (type: string) => schemas.find((schema) => schema.type === type)
  for (const repeat of [false, true]) for (const bent of [false, true]) for (const constrained of [true, false]) {
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'replacement-constraints', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
        image: { id: 'image', type: 'IMAGE', values: {} }, latent: { id: 'latent', type: 'LATENT', values: {} },
        use: { id: 'use', type: '#body', values: {}, ...(repeat ? { region: { kind: 'repeat', countPort: '$times' } } : {}) },
      }, links: { feed: { id: 'feed', from: { node: 'image', port: 'out' }, to: { node: 'use', port: 'value' } } } },
      body: { id: 'body', name: 'Body', nextOrdinal: 10, nets: {}, nodes: {
        pass: { id: 'pass', type: 'Pass', values: {} }, sink: { id: 'sink', type: 'Sink', values: {} },
      }, reroutes: bent ? { bend: { id: 'bend' } } : {}, links: {
        ...(bent ? { bentFeed: { id: 'bentFeed', from: { reroute: 'bend' }, to: { node: 'pass', port: 'value' } } } : {}),
        ...(constrained ? { consume: { id: 'consume', from: { node: 'pass', port: 'value' }, to: { node: 'sink', port: 'image' } } } : {}),
      }, boundary: { body: [{ kind: 'input', id: 'value', binds: { kind: 'port', node: 'pass', port: 'value',
        ...(bent ? { viaReroute: 'bend' } : {}) } }] } },
    }, view: { graphs: {
      root: { nodes: { image: { position: { x: 0, y: 0 } }, latent: { position: { x: 0, y: 400 } },
        use: { position: { x: 400, y: 100 }, frame: { open: true } } } },
      body: { nodes: { pass: { position: { x: 40, y: 100 } }, sink: { position: { x: 350, y: 100 } } },
        ...(bent ? { reroutes: { bend: { position: { x: 10, y: 200 } } } } : {}) },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const scene = sceneOf()
    const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(commandForScene(sceneOf(), invocation, store.doc)) })
    const source = scene.nodes.find((node) => node.id === 'latent')!
    const target = scene.nodes.find((node) => node.source?.nodeId === 'pass')!
    const output = source.layout.pins.find((pin) => pin.direction === 'out')!
    const input = target.layout.pins.find((pin) => pin.direction === 'in')!
    harness.fire('pointerdown', source.x + source.layout.width, source.y + output.y)
    harness.fire('pointermove', target.x, target.y + input.y)
    harness.fire('pointerup', target.x, target.y + input.y)
    if (constrained) expect(store.doc).toEqual(document)
    else {
      expect(Object.values(store.doc.graphs.root!.links).map(({ from, to }) => ({ from, to })))
        .toEqual([{ from: { node: 'latent', port: 'out' }, to: { node: 'use', port: 'value' } }])
      expect(store.doc.graphs.body).toEqual(document.graphs.body)
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.root!.links).toEqual(document.graphs.root!.links)
      expect(store.doc.graphs.body).toEqual(document.graphs.body)
      expect(store.doc.view).toEqual(document.view)
    }
    harness.controller.dispose()
  }
})

describe('heterogeneous selection movement', () => {
  it.each(['none', 'stationary', 'moving'])('moves node ownership with a selected boundary panel and wire tag (%s)', (tagOwner) => {
    const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'in', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
    const resolve = () => schema
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'mixed-owner-drop', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 10, nodes: {
        moving: { id: 'moving', type: 'Pass', values: {} }, box: { id: 'box', type: '#body', values: {} },
        copy: { id: 'copy', type: '#body', values: {} },
        source: { id: 'source', type: 'Pass', values: {} }, sink: { id: 'sink', type: 'Pass', values: {} },
      }, links: {}, nets: { wire: { id: 'wire', name: 'Number', source: { node: tagOwner === 'moving' ? 'moving' : 'source', port: 'out' }, sinks: [{ node: 'sink', port: 'in' }] } },
      reroutes: {}, boundary: { body: [
        { kind: 'input', id: 'amount', binds: { kind: 'port', node: 'moving', port: 'in' } },
      ] } },
      body: { id: 'body', name: 'Body', nextOrdinal: 0, nodes: {}, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
    }, view: { graphs: { root: { nodes: {
      moving: { position: { x: 250, y: 100 } }, box: { position: { x: 600, y: 100 }, frame: { open: true, width: 500, height: 400 } },
      copy: { position: { x: 1600, y: 100 }, frame: { open: true, width: 500, height: 400 } },
      source: { position: { x: 0, y: 600 } }, sink: { position: { x: 300, y: 600 } },
    } } } } }).document!
    const registry = coreCommandRegistry(), store = new DocumentStore(document, registry)
    const sceneOf = (document: WorkflowDocument) => buildScene({ document, graphId: 'root', resolve: documentResolver(document, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const before = store.doc, scene = sceneOf(before)
    const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    const tag = scene.netStubs.find((stub) => stub.role === (tagOwner === 'moving' ? 'source' : 'sink'))!
    const harness = interactionHarness(scene, { dispatch: (invocation) => {
      const current = store.doc, currentScene = sceneOf(current)
      if (invocation.command !== 'node.drop') return store.dispatch(commandForScene(currentScene, invocation, current))
      const params = invocation.params as { positions: Record<string, { x: number; y: number }>; point: { x: number; y: number };
        boundary?: Partial<Record<'inputs' | 'outputs', { x: number; y: number }>>; netViews?: JsonObject[] }
      const planned = planNodeDrop(currentScene, current, params.positions, params.point, (candidate, document) => {
        const tx = createTransactionBuilder(document)
        const diagnostics = executeCommand(registry.get(candidate.command)!, document, candidate.params, tx, { kind: 'initial' })
        expect(diagnostics.filter((item) => item.severity === 'error')).toEqual([])
        return { document: tx.current, scene: sceneOf(tx.current) }
      }, undefined, params, resolve)
      expect(planned).toBeDefined()
      return store.dispatch(planned!.invocation)
    } })
    harness.controller.setSelection(['moving', '@boundary:inputs', ...(tagOwner === 'moving' ? ['sink'] : [])], [], [], [], tagOwner === 'none' ? [] : [tag.id])
    harness.fire('pointerdown', 280, 110)
    harness.fire('pointermove', 730, 210)
    harness.fire('pointerup', 730, 210)
    expect(store.doc.graphs.root!.nodes.moving).toBeUndefined()
    expect(Object.values(store.doc.graphs.body!.nodes).map((node) => node.type)).toEqual(tagOwner === 'moving' ? ['Pass', 'Pass'] : ['Pass'])
    expect(sceneOf(store.doc).boundaryNodes.find((node) => node.side === 'inputs')).toMatchObject({ x: panel.x + 450, y: panel.y + 100 })
    const movedOwner = sceneOf(store.doc).nodes.find((node) => node.source?.graphId === 'body')!
    expect({ x: movedOwner.x, y: movedOwner.y }).toEqual({ x: 700, y: 200 })
    expect(sceneOf(store.doc).netStubs.find((stub) => stub.name === tag.name && stub.role === tag.role)).toMatchObject({
      x: tagOwner === 'moving' ? movedOwner.x + tag.x - 250 : tag.x + (tagOwner === 'stationary' ? 450 : 0),
      y: tagOwner === 'moving' ? movedOwner.y + tag.y - 100 : tag.y + (tagOwner === 'stationary' ? 100 : 0),
    })
    expect(store.doc.graphs.root!.nets).toEqual(tagOwner === 'moving' ? {} : before.graphs.root!.nets)
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.nodes).toEqual(before.graphs.root!.nodes)
    expect(store.doc.graphs.root!.boundary).toEqual(before.graphs.root!.boundary)
    expect(store.doc.view.graphs.root).toEqual(before.view.graphs.root)
    expect(store.doc.ext).toEqual(before.ext)
    if (tagOwner === 'moving') {
      expect(store.redo()).toBe(true)
      const inside = store.doc, innerScene = sceneOf(inside)
      const innerNodes = innerScene.nodes.filter((node) => node.source?.frameId === 'copy')
      const innerTags = innerScene.netStubs.filter((stub) => innerNodes.some((node) => node.id === stub.nodeId))
      const outwardOwner = innerNodes[0]!
      harness.replaceScene(innerScene)
      harness.controller.setSelection(innerNodes.map((node) => node.id), [], [], [], innerTags.map((stub) => stub.id))
      harness.fire('pointerdown', outwardOwner.x + 30, outwardOwner.y + 10)
      harness.fire('pointermove', 230, 310)
      harness.fire('pointerup', 230, 310)
      expect(Object.keys(store.doc.graphs.body!.nodes)).toEqual([])
      expect(sceneOf(store.doc).nodes.filter((node) => node.source?.graphId === 'body')).toEqual([])
      expect(Object.values(store.doc.graphs.root!.nets).map((net) => net.name)).toEqual(['Number'])
      const outwardTags = sceneOf(store.doc).netStubs
      for (const original of innerTags) expect(outwardTags.find((stub) => stub.role === original.role)).toMatchObject({
        x: original.x + 200 - outwardOwner.x, y: original.y + 300 - outwardOwner.y,
      })
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.body).toEqual(inside.graphs.body)
      expect(store.doc.graphs.root!.nets).toEqual(inside.graphs.root!.nets)
      expect(store.doc.ext).toEqual(inside.ext)
    }
  })

  it('moves selected nodes and reroutes in one selection.move command', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.setSelection(['n1', 'n2'], [], ['r1'])
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 40, 25)
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([{
      command: 'selection.move',
      params: {
        graphId: 'g0',
        nodes: { n1: { x: 20, y: 20 }, n2: { x: 210, y: 20 } },
        reroutes: { r1: { x: 410, y: 110 } },
      },
    }])
  })

  it('dragging an unselected node moves only that node', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.setSelection(['n2'], [], ['r1'])
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 40, 25)
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([{
      command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 20, y: 20 } } },
    }])
  })

  it('keeps overview node interiors draggable instead of activating omitted rows or resize handles', () => {
    const harness = interactionHarness(interactionScene())
    harness.setViewportTransform(0, 0, 0.1)
    harness.fire('pointerdown', 6, 4.2)
    harness.fire('pointermove', 16, 14.2)
    harness.fire('pointerup', 16, 14.2)
    expect(harness.dispatched).toEqual([{
      command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 110, y: 110 } } },
    }])
  })

  it('moves selected groups and their explicitly selected contents once', () => {
    const scene = interactionScene() as any
    scene.groups = [{ id: 'grp0', title: 'mixed', x: 0, y: 0, width: 350, height: 80 }]
    const harness = interactionHarness(scene)
    harness.controller.setSelection(['n1', 'n2'], [], [], ['grp0'])

    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 40, 25)
    harness.fire('pointerup', 40, 25)

    expect(harness.dispatched).toEqual([{
      command: 'selection.move',
      params: {
        graphId: 'g0',
        nodes: { n1: { x: 20, y: 20 }, n2: { x: 210, y: 20 } },
        groups: { grp0: { x: 10, y: 10 } },
      },
    }])
  })

  it('moves a groups-only multi-selection through selection.move', () => {
    const scene = interactionScene() as any
    scene.groups = [
      { id: 'grp0', title: 'one', x: 0, y: 300, width: 200, height: 100 },
      { id: 'grp1', title: 'two', x: 300, y: 300, width: 200, height: 100 },
    ]
    const harness = interactionHarness(scene)
    harness.controller.setSelection([], [], [], ['grp0', 'grp1'])

    harness.fire('pointerdown', 50, 310)
    harness.fire('pointermove', 60, 320)
    harness.fire('pointerup', 60, 320)

    expect(harness.dispatched).toEqual([{
      command: 'selection.move',
      params: {
        graphId: 'g0',
        nodes: {},
        groups: { grp0: { x: 10, y: 310 }, grp1: { x: 310, y: 310 } },
      },
    }])
  })

  it('drags a Select All selection from a reroute as one heterogeneous move', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.selectAll()

    harness.fire('pointerdown', 400, 100)
    harness.fire('pointermove', 410, 110)
    harness.fire('pointerup', 410, 110)

    expect(harness.dispatched).toEqual([{
      command: 'selection.move',
      params: {
        graphId: 'g0',
        nodes: { n1: { x: 20, y: 20 }, n2: { x: 210, y: 20 } },
        reroutes: { r1: { x: 410, y: 110 } },
      },
    }])
  })

  it('cancels an active gesture when selection ownership changes between tabs', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.setSelectionOwner('tab-a:g0')
    harness.controller.setSelection(['n1'])
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 40, 25)

    harness.controller.setSelectionOwner('tab-b:g0')
    harness.fire('pointerup', 40, 25)

    expect(harness.dispatched).toEqual([])
    expect(harness.controller.getSelection()).toEqual(new Set())
  })

  it('moves a boundary pseudo-node alone with view.moveBoundaryNode', () => {
    const scene = interactionScene() as any
    scene.boundaryNodes = [{
      side: 'inputs', x: 300, y: 20,
      layout: { width: 100, height: 100, headerHeight: 24, pins: [], rows: [], title: 'Inputs' },
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 320, 30)
    harness.fire('pointermove', 330, 40)
    harness.fire('pointerup', 330, 40)
    expect(harness.dispatched).toEqual([{
      command: 'view.moveBoundaryNode',
      params: { graphId: 'g0', side: 'inputs', position: { x: 310, y: 30 } },
    }])
  })
})

describe('gesture ownership and cancellation', () => {
  const beginNodeDrag = (harness: ReturnType<typeof interactionHarness>) => {
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 40, 25)
  }

  const linkDropScene = (): Scene => {
    const scene = interactionScene() as any
    const type = { kind: 'concrete', name: 'FLOAT' }
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 24, type },
    ]
    return scene
  }

  const connectedLinkScene = (): Scene => {
    const scene = linkDropScene() as any
    scene.links = [{
      id: 'l1',
      from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'in' },
      x1: 110, y1: 32, x2: 200, y2: 34,
    }]
    return scene
  }

  it('publishes every SE resize preview without dispatching, then commits one rounded command', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 110, 54)
    harness.fire('pointermove', 120.2, 64.3)
    harness.fire('pointermove', 130.4, 74.6)

    const previews = harness.overlays
      .map((overlay: any) => overlay.resizePreview)
      .filter((preview) => preview !== undefined)
    expect(previews).toEqual([
      { nodeId: 'n1', x: 10, y: 10, width: 110.2, height: 54.3 },
      { nodeId: 'n1', x: 10, y: 10, width: 120.4, height: 64.6 },
    ])
    expect(harness.dispatched).toEqual([])

    harness.fire('pointerup', 130.4, 74.6)
    expect(harness.dispatched).toEqual([{
      command: 'view.setNodeSize',
      params: {
        graphId: 'g0', nodeId: 'n1',
        size: { width: 120, height: 65 },
        position: { x: 10, y: 10 },
      },
    }])
    expect(harness.overlays.at(-1)).not.toHaveProperty('resizePreview')
  })

  it('removes transient preview expansion from a committed node height', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.resizeHeightOffset = 20
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 54)
    harness.fire('pointermove', 120, 64)
    harness.fire('pointerup', 120, 64)
    expect(harness.dispatched).toEqual([{
      command: 'view.setNodeSize',
      params: {
        graphId: 'g0', nodeId: 'n1',
        size: { width: 110, height: 34 },
        position: { x: 10, y: 10 },
      },
    }])
  })

  it('preserves the visible north edge when compact layout maps to an expanded height', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.resizeHeightOffset = -20
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 10, 10)
    harness.fire('pointermove', 0, 0)
    harness.fire('pointerup', 0, 0)
    expect(harness.dispatched).toEqual([{
      command: 'view.setNodeSize',
      params: {
        graphId: 'g0', nodeId: 'n1',
        size: { width: 110, height: 74 },
        position: { x: 0, y: 0 },
      },
    }])
  })

  it('commits one anchored rounded NW resize and cancel dispatches nothing', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 10, 10)
    harness.fire('pointermove', -5.6, -6.4)
    expect(harness.dispatched).toEqual([])
    harness.fire('pointerup', -5.6, -6.4)
    expect(harness.dispatched).toEqual([{
      command: 'view.setNodeSize',
      params: {
        graphId: 'g0', nodeId: 'n1',
        size: { width: 116, height: 60 },
        position: { x: -6, y: -6 },
      },
    }])

    const cancelled = interactionHarness(interactionScene())
    cancelled.fire('pointerdown', 110, 54)
    cancelled.fire('pointermove', 125, 69)
    cancelled.fire('pointercancel', 125, 69, { pointerType: 'touch' })
    expect(cancelled.dispatched).toEqual([])
    expect(cancelled.overlays.at(-1)).not.toHaveProperty('resizePreview')
  })

  const boundOutputScene = (): Scene => {
    const scene = linkDropScene() as any
    scene.boundaryNodes = [{
      side: 'outputs', x: 300, y: 100,
      layout: {
        width: 140, height: 60, headerHeight: 20, rows: [], title: 'Outputs',
        pins: [{ portId: 'result', address: { port: 'result' }, direction: 'in', y: 30, type: { kind: 'concrete', name: 'FLOAT' } }],
      },
    }]
    scene.links = [{
      id: 'boundary:outputs:result', boundary: true,
      from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'boundary', side: 'outputs', item: 'result' },
      x1: 110, y1: 32, x2: 300, y2: 130,
    }]
    return scene
  }

  const differentGraph = (): Scene => ({ ...interactionScene(), graphId: 'g1' })

  it('keeps a click below the drag threshold through invalid targets, but never latches a drag or touch', () => {
    const h = interactionHarness(linkDropScene())
    const mouse = { pointerType: 'mouse' }
    h.fire('pointerdown', 110, 32, mouse)
    h.fire('pointermove', 113, 32, mouse)
    h.fire('pointerup', 113, 32, mouse)
    h.clickSocket(150, 120)
    h.clickSocket(250, 36)
    h.fire('pointermove', 200, 34, { ...mouse, buttons: 0 })
    expect(h.renderer.getOverlay().ghostLink).toMatchObject({ x1: 110, x2: 200 })
    expect(h.dispatched).toEqual([])
    h.clickSocket(200, 34)
    expect(h.dispatched).toEqual([{ command: 'link.connect', params: {
      graphId: 'g0', from: { node: 'n1', port: 'out' }, to: { node: 'n2', port: 'in' },
    } }])
    h.fire('pointerdown', 110, 32, mouse)
    h.fire('pointermove', 114, 32, mouse)
    h.fire('pointerup', 110, 32, mouse)
    expect(h.renderer.getOverlay().ghostLink).toBeUndefined()
    h.fire('pointerdown', 110, 32, { pointerType: 'touch' })
    h.fire('pointerup', 110, 32, { pointerType: 'touch' })
    h.fire('pointermove', 200, 34, mouse)
    expect(h.renderer.getOverlay().ghostLink).toBeUndefined()
    expect(h.dispatched).toHaveLength(1)
  })

  it.each(['escape', 'blur', 'graph', 'tab'])('cancels a pending rewire without disconnecting on %s', (reason) => {
    const h = interactionHarness(connectedLinkScene())
    h.controller.setSelectionOwner('first')
    h.clickSocket(200, 34)
    h.clickSocket(110, 32)
    h.fire('pointermove', 150, 80, { buttons: 0 })
    expect(h.renderer.getOverlay().ghostLink).toBeDefined()
    if (reason === 'escape') h.fireWindow('keydown', { code: 'Escape' })
    if (reason === 'blur') h.fireWindow('blur')
    if (reason === 'graph') h.replaceScene(differentGraph())
    if (reason === 'tab') h.controller.setSelectionOwner('second')
    h.fire('pointermove', 400, 100, { buttons: 0 })
    expect(h.renderer.getOverlay().ghostLink).toBeUndefined()
    expect(h.renderer.getOverlay().hiddenLinkIds).toBeUndefined()
    expect(h.dispatched).toEqual([])
  })

  it('can start at a reroute or Shift-click a wired input to replace its driver with that reroute', () => {
    for (const reverse of [false, true]) {
      const h = interactionHarness(reverse ? connectedLinkScene() : linkDropScene())
      if (reverse) h.clickSocket(200, 34, { shiftKey: true })
      else h.clickSocket(400 + REROUTE_SOCKET_OFFSET, 100)
      expect(h.dispatched).toEqual([])
      if (reverse) h.clickSocket(400, 100)
      else h.clickSocket(200, 34)
      expect(h.dispatched).toEqual([{ command: 'link.connect', params: {
        graphId: 'g0', from: { reroute: 'r1' }, to: { node: 'n2', port: 'in' },
      } }])
    }
  })

  it('rewires away and compacts the old destination in one batch', () => {
    const scene = connectedLinkScene() as any
    const type = { kind: 'concrete', name: 'FLOAT' }
    scene.nodes.push({
      id: 'n3', x: 400, y: 10, node: { id: 'n3', type: 'Numeric', values: {} },
      layout: {
        width: 100, height: 44, headerHeight: 20, rows: [], title: 'n3',
        pins: [{ portId: 'in', address: { port: 'in' }, direction: 'in', y: 24, type }],
      },
    })
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 200, 34)
    harness.fire('pointermove', 400, 34)
    harness.fire('pointerup', 400, 34)
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'link.rewire', params: { graphId: 'g0', linkId: 'l1', to: { node: 'n3', port: 'in' } } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
      ] },
    }])
  })

  it.each([
    ['inside edge', 400],
    ['proxy overhang', 397],
  ] as const)('rewires onto a minimized input at the %s without disconnecting', (_surface, x) => {
    const scene = connectedLinkScene() as any
    const type = { kind: 'concrete', name: 'FLOAT' }
    scene.nodes.push({
      id: 'n3', x: 400, y: 10, node: { id: 'n3', type: 'Numeric', values: {} },
      layout: {
        width: 100, height: 44, minWidth: 80, minHeight: 44, headerHeight: 20,
        rows: [], title: 'n3', minimized: true,
        pins: [{
          portId: 'in', address: { port: 'in' }, direction: 'in', y: 10, type, minimized: true,
        }],
      },
    })
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 200, 34)
    harness.fire('pointermove', x, 20)
    harness.fire('pointerup', x, 20)
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'link.rewire', params: { graphId: 'g0', linkId: 'l1', to: { node: 'n3', port: 'in' } } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
      ] },
    }])
  })

  it('keeps a node drag owned by its first pointer', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { pointerId: 1 })
    harness.fire('pointerdown', 210, 15, { pointerId: 2 })
    harness.fire('pointermove', 80, 65, { pointerId: 2 })
    harness.fire('pointerup', 80, 65, { pointerId: 2 })
    expect(harness.dispatched).toEqual([])
    expect(harness.setPointerCapture).toHaveBeenCalledTimes(1)
    harness.fire('pointermove', 40, 25, { pointerId: 1 })
    harness.fire('pointerup', 40, 25, { pointerId: 1 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 20, y: 20 } } } },
    ])
  })

  it('cancels a node drag on Escape and clears its overlay', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.fireWindow('keydown', { code: 'Escape' })
    expect(harness.overlays.at(-1)).not.toHaveProperty('dragOffsets')
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([])
  })

  it('cancels a node drag on window blur and clears its overlay', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.fireWindow('blur')
    expect(harness.overlays.at(-1)).not.toHaveProperty('dragOffsets')
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([])
  })

  it('cancels only when pointercancel belongs to the owning pointer', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.fire('pointercancel', 40, 25, { pointerId: 2 })
    harness.fire('pointerup', 40, 25, { pointerId: 1 })
    expect(harness.dispatched).toHaveLength(1)

    const cancelled = interactionHarness(interactionScene())
    beginNodeDrag(cancelled)
    cancelled.fire('pointercancel', 40, 25, { pointerId: 1, pointerType: 'touch' })
    cancelled.fire('pointerup', 40, 25, { pointerId: 1 })
    expect(cancelled.dispatched).toEqual([])
  })

  it('a moved node drag whose capture is lost commits from the last pointer position (RG-1)', () => {
    // macOS trackpads can revoke pointer capture at release without ever
    // delivering the pointerup: the drag must complete where the user last
    // saw it, not snap back. The event carries no useful coordinates - the
    // commit position is the last TRACKED move.
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.fire('lostpointercapture', 0, 0, { pointerId: 1 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 20, y: 20 } } } },
    ])
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toHaveLength(1)
  })

  it('capture loss after a viewport change commits the last RENDERED position, not a reprojection (RG-1)', () => {
    // The viewport can move between the last pointermove and the capture
    // loss (wheel zoom, camera animation). The drag ghost stayed at the
    // world position of the last move, so completion must use that world
    // point - reprojecting the stale screen point through the NEW viewport
    // would commit somewhere the ghost never was.
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness) // last move at screen (40,25) -> world (40,25)
    harness.setViewportOffset(100, 100)
    harness.fire('lostpointercapture', 0, 0, { pointerId: 1 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 20, y: 20 } } } },
    ])
  })

  it('a moved resize whose capture is lost commits from the last pointer position (RG-1)', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 110, 54) // n1 SE corner handle
    harness.fire('pointermove', 120, 64)
    harness.fire('lostpointercapture', 0, 0, { pointerId: 1 })
    expect(harness.dispatched).toEqual([
      expect.objectContaining({
        command: 'view.setNodeSize',
        params: expect.objectContaining({ graphId: 'g0', nodeId: 'n1' }),
      }),
    ])
  })

  it('commits a link over its valid last position on capture loss exactly once', () => {
    const harness = interactionHarness(linkDropScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 200, 34)
    harness.fire('lostpointercapture', 0, 0, { pointerId: 1 })
    expect(harness.dispatched).toEqual([{
      command: 'link.connect',
      params: { graphId: 'g0', from: { node: 'n1', port: 'out' }, to: { node: 'n2', port: 'in' } },
    }])
    harness.fire('pointerup', 200, 34)
    expect(harness.dispatched).toHaveLength(1)
  })

  it('cancels a link on capture loss when its last position is not a valid target', () => {
    const onLinkDropOnEmpty = vi.fn()
    const harness = interactionHarness(linkDropScene(), { onLinkDropOnEmpty })
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 700, 300)
    harness.fire('lostpointercapture', 0, 0, { pointerId: 1 })
    expect(harness.dispatched).toEqual([])
    expect(onLinkDropOnEmpty).not.toHaveBeenCalled()
  })

  it('touch pointercancel commits a link over its valid last position', () => {
    const harness = interactionHarness(linkDropScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 200, 34)
    harness.fire('pointercancel', 0, 0, { pointerId: 1, pointerType: 'touch' })
    expect(harness.dispatched).toHaveLength(1)
    expect(harness.dispatched[0]).toMatchObject({ command: 'link.connect' })
  })

  it('touch pointercancel cleanly cancels a link away from a valid target', () => {
    const onLinkDropOnEmpty = vi.fn()
    const harness = interactionHarness(linkDropScene(), { onLinkDropOnEmpty })
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 700, 300)
    harness.fire('pointercancel', 0, 0, { pointerId: 1, pointerType: 'touch' })
    expect(harness.dispatched).toEqual([])
    expect(onLinkDropOnEmpty).not.toHaveBeenCalled()
    expect(harness.overlays.at(-1)).not.toHaveProperty('ghostLink')
  })

  for (const terminalEvent of ['pointercancel', 'lostpointercapture'] as const) {
    it(`${terminalEvent} away from a target does not disconnect an ordinary rewire`, () => {
      const control = interactionHarness(connectedLinkScene())
      control.fire('pointerdown', 200, 34)
      control.fire('pointermove', 700, 300)
      control.fire('pointerup', 700, 300)
      expect(control.dispatched).toEqual([{
        command: 'batch',
        params: { invocations: [
          { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'l1' } },
          { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
        ] },
      }])

      const harness = interactionHarness(connectedLinkScene())
      harness.fire('pointerdown', 200, 34)
      harness.fire('pointermove', 700, 300)
      harness.fire(terminalEvent, 0, 0, { pointerType: 'touch' })
      expect(harness.dispatched).toEqual([])
    })

    it(`${terminalEvent} away from a target does not unbind an exposed output`, () => {
      const search = vi.fn()
      const control = interactionHarness(boundOutputScene(), { onLinkDropOnEmpty: search })
      control.fire('pointerdown', 300, 130)
      control.fire('pointermove', 700, 300)
      control.fire('pointerup', 700, 300)
      expect(control.dispatched).toEqual([expect.objectContaining({ command: 'boundary.unbind' })])
      expect(search).not.toHaveBeenCalled()

      search.mockClear()
      const harness = interactionHarness(boundOutputScene(), { onLinkDropOnEmpty: search })
      harness.fire('pointerdown', 300, 130)
      harness.fire('pointermove', 700, 300)
      harness.fire(terminalEvent, 0, 0, { pointerType: 'touch' })
      expect(harness.dispatched).toEqual([])
      expect(search).not.toHaveBeenCalled()
    })
  }

  it('continues a link drag through window events when pointer capture throws', () => {
    const harness = interactionHarness(linkDropScene())
    harness.setPointerCapture.mockImplementationOnce(() => { throw new Error('capture rejected') })
    expect(() => harness.fire('pointerdown', 110, 32)).not.toThrow()
    harness.fireWindow('pointermove', { clientX: 200, clientY: 34, buttons: 0 })
    harness.fireWindow('pointerup', { clientX: 200, clientY: 34, button: 2 })
    expect(harness.dispatched).toHaveLength(1)
    expect(harness.dispatched[0]).toMatchObject({ command: 'link.connect' })
  })

  it('a pointermove reporting buttons zero commits the link like a release at that position', () => {
    const harness = interactionHarness(linkDropScene())
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 200, 34, { buttons: 0 })
    expect(harness.dispatched).toHaveLength(1)
    harness.fire('pointerup', 200, 34, { buttons: 0 })
    harness.fire('pointercancel', 0, 0, { pointerType: 'mouse' })
    harness.fire('lostpointercapture', 0, 0)
    expect(harness.dispatched).toHaveLength(1)
    expect(harness.dispatched[0]).toMatchObject({ command: 'link.connect' })
  })

  it('a buttons-zero move commits a moved node drag at that position', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 50, 35, { buttons: 0 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('a buttons-zero Space-pan preserves selection below the drag threshold', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.setSelection(['n1'])
    harness.fireWindow('keydown', { code: 'Space' })
    harness.fire('pointerdown', 30, 15, { buttons: 1 })
    harness.fire('pointermove', 32, 16, { buttons: 0 })
    harness.fire('pointerup', 32, 16, { buttons: 0 })
    expect(harness.controller.getSelection()).toEqual(new Set(['n1']))
    expect(harness.renderer.setViewport).toHaveBeenCalledTimes(1)
    expect(harness.dispatched).toEqual([])
  })

  it('mouse pointercancel on a moved node drag commits at the last tracked position', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.fire('pointercancel', 0, 0, { pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 20, y: 20 } } } },
    ])
  })

  it('mouse pointercancel on a moved fresh link over empty opens the palette', () => {
    const onLinkDropOnEmpty = vi.fn()
    const harness = interactionHarness(linkDropScene(), { onLinkDropOnEmpty })
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointermove', 700, 300)
    harness.fire('pointercancel', 0, 0, { pointerType: 'mouse' })
    expect(onLinkDropOnEmpty).toHaveBeenCalledTimes(1)
    expect(onLinkDropOnEmpty).toHaveBeenCalledWith(expect.any(Object), 700, 300)
  })

  it('mouse pointercancel on a moved rewire over empty disconnects', () => {
    const harness = interactionHarness(connectedLinkScene())
    harness.fire('pointerdown', 200, 34)
    harness.fire('pointermove', 700, 300)
    harness.fire('pointercancel', 0, 0, { pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'l1' } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
      ] },
    }])
  })

  it('a re-press after a dropped release commits the stale drag and starts fresh', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.enablePointerTrace()
    harness.fire('pointerdown', 60, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 80, 35, { buttons: 1, pointerType: 'mouse' })
    // The release was dropped while the pointer was stationary; the next
    // press of the same button arrives over empty canvas.
    harness.fire('pointerdown', 150, 15, { buttons: 1, pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
    const gestures = harness.controller.dumpPointerTrace().filter((entry) => 'gestureKind' in entry)
    expect(gestures[0]).toMatchObject({ gestureKind: 'node', event: 'start', reason: 'pointerdown' })
    expect(gestures[1]).toMatchObject({ gestureKind: 'node', event: 'commit', reason: 'pointerdown-repress' })
    expect(gestures[2]).toMatchObject({ event: 'start', reason: 'pointerdown' })
    // The press owns a fresh gesture: its motionless release adds nothing.
    harness.fire('pointerup', 150, 15, { pointerType: 'mouse' })
    expect(harness.dispatched).toHaveLength(1)
  })

  it('a re-press on a stuck motionless press cancels the stale gesture', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.enablePointerTrace()
    harness.fire('pointerdown', 60, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointerdown', 60, 15, { buttons: 1, pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([])
    expect(harness.controller.dumpPointerTrace()).toEqual(expect.arrayContaining([
      expect.objectContaining({ gestureKind: 'node', event: 'cancel', reason: 'pointerdown-repress' }),
    ]))
  })

  it('another-button press whose snapshot lacks the held button recovers', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse' })
    // A right-button press whose buttons snapshot no longer contains the
    // left button proves the left release was dropped.
    harness.fire('pointerdown', 50, 35, { button: 2, buttons: 2, pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('a genuine chorded second-button press does not steal the drag', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse' })
    // Left is still held in the snapshot (buttons 3): not a missed release.
    harness.fire('pointerdown', 50, 35, { button: 2, buttons: 3, pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([])
    harness.fire('pointerup', 60, 45, { pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 40, y: 40 } } } },
    ])
  })

  it('a wheel with no buttons held recovers a stuck mouse drag before zooming', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse' })
    harness.fire('wheel', 50, 35, { deltaY: -100, buttons: 0 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
    expect(harness.renderer.setViewport).toHaveBeenCalled()
  })

  it('a wheel while the drag button is still held leaves the drag active', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse' })
    harness.fire('wheel', 50, 35, { deltaY: -100, buttons: 1 })
    expect(harness.dispatched).toEqual([])
    harness.fire('pointerup', 50, 35, { pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('a wheel does not recover a stuck touch gesture', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'touch' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'touch' })
    harness.fire('wheel', 50, 35, { deltaY: -100, buttons: 0 })
    expect(harness.dispatched).toEqual([])
  })

  it('a window mouseup for the held button commits the drag at its position', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.enablePointerTrace()
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 40, 25, { buttons: 1, pointerType: 'mouse' })
    harness.fireWindow('mouseup', { clientX: 50, clientY: 35 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
    expect(harness.controller.dumpPointerTrace()).toEqual(expect.arrayContaining([
      expect.objectContaining({ gestureKind: 'node', event: 'commit', reason: 'mouseup-fallback' }),
    ]))
  })

  it('a window mouseup for a different button leaves the drag active', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse' })
    harness.fireWindow('mouseup', { button: 2, clientX: 50, clientY: 35 })
    expect(harness.dispatched).toEqual([])
    harness.fire('pointerup', 50, 35, { pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('a window mouseup never touches a touch-typed gesture', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'touch' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'touch' })
    harness.fireWindow('mouseup', { clientX: 50, clientY: 35 })
    expect(harness.dispatched).toEqual([])
  })

  it('the compatibility mouseup after a normal pointerup is a no-op', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointerup', 50, 35, { pointerType: 'mouse' })
    harness.fireWindow('mouseup', { clientX: 50, clientY: 35 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('foreign mouse events never end a pen drag; a re-press recovers it', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'pen' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'pen' })
    // A physical mouse's mouseup or wheel is indistinguishable from pen
    // compatibility events and must not commit the held pen drag.
    harness.fireWindow('mouseup', { clientX: 50, clientY: 35 })
    harness.fire('wheel', 50, 35, { deltaY: -100, buttons: 0 })
    expect(harness.dispatched).toEqual([])
    // The pen's own re-press proves its release was dropped.
    harness.fire('pointerdown', 50, 35, { buttons: 1, pointerType: 'pen' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('a captured press that starts no gesture releases ownership immediately', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [{
      portId: 'in', address: { port: 'in' }, direction: 'in', y: 22,
      type: { kind: 'concrete', name: 'FLOAT' },
    }]
    scene.links = [{
      id: 'projected', from: { kind: 'port', node: 'n2', port: 'out' }, to: { kind: 'port', node: 'n1', port: 'in' },
      typeName: 'FLOAT', effectiveIdentities: [{ id: 'a' }, { id: 'b' }],
    }]
    const refused = vi.fn()
    const harness = interactionHarness(scene, { onOccurrenceMutationRefused: refused })
    // Press on an input fed by a projected fan-out: the grab is refused, so
    // the pointer is captured but no gesture starts, and the release is then
    // dropped.
    harness.fire('pointerdown', 10, 32, { buttons: 1, pointerType: 'mouse' })
    expect(refused).toHaveBeenCalledWith('occurrence.link.multipleDeliveriesUnsupported', expect.any(String))
    // The next press must start a fresh gesture instead of being swallowed
    // by stale ownership.
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse' })
    harness.fire('pointerup', 50, 35, { pointerType: 'mouse' })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('cancels a Ctrl-left press when macOS synthesizes contextmenu before release', () => {
    const onContextMenu = vi.fn()
    const harness = interactionHarness(linkDropScene(), { onContextMenu })
    harness.fire('pointerdown', 110, 32, { ctrlKey: true })
    harness.fire('contextmenu', 110, 32, { ctrlKey: true, button: 2 })
    harness.fire('pointerup', 200, 34, { ctrlKey: true, button: 2 })
    expect(harness.dispatched).toEqual([])
    expect(onContextMenu).toHaveBeenCalledTimes(1)
  })

  it('capture loss on a non-owning pointer neither completes nor cancels (RG-1)', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.fire('lostpointercapture', 0, 0, { pointerId: 2 })
    expect(harness.dispatched).toEqual([])
    harness.fire('pointermove', 50, 35, { pointerId: 1 })
    harness.fire('pointerup', 50, 35, { pointerId: 1 })
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('a genuine platform cancel still cancels: pointercancel precedes the capture loss (RG-1)', () => {
    // Spec order for an abnormal end is pointercancel THEN lostpointercapture:
    // the cancel clears ownership first, so the capture loss can never turn
    // an OS-revoked drag into a commit.
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.fire('pointercancel', 40, 25, { pointerId: 1 })
    harness.fire('lostpointercapture', 0, 0, { pointerId: 1 })
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([])
  })

  it('completes once despite synchronous capture-loss reentrancy and cancellation is idempotent', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    expect(() => harness.fire('pointerup', 40, 25)).not.toThrow()
    expect(harness.dispatched.filter((d: any) => d.command === 'node.move')).toHaveLength(1)
    expect(() => {
      harness.controller.cancelGesture()
      harness.controller.cancelGesture()
    }).not.toThrow()
  })

  it('cancels a node drag when replacement changes graphId', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.replaceScene(differentGraph())
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([])
  })

  it('a node drag survives a same-graph scene replacement and commits against the new scene', () => {
    // Background document mutations (an execution tick, a post-run seed
    // advancement, a collaboration patch) rebuild the scene mid-drag. The
    // drag carries only ids + press geometry and commits against the
    // commit-time scene, so a same-graph rebuild must not eat it - even one
    // that moved the dragged node underneath the gesture.
    const dragEvents: unknown[] = []
    const harness = interactionHarness(interactionScene(), {
      onDragOffsets: (offsets) => dragEvents.push(offsets),
    })
    beginNodeDrag(harness)
    expect(dragEvents).toHaveLength(1)
    expect((harness.renderer.getOverlay() as { dragOffsets?: ReadonlyMap<string, unknown> }).dragOffsets?.has('n1')).toBe(true)
    const rebuilt = interactionScene() as any
    rebuilt.nodes[0].x = 50 // a background mutation moved n1
    harness.replaceScene(rebuilt)
    harness.controller.pruneSelection()
    expect((harness.renderer.getOverlay() as { dragOffsets?: ReadonlyMap<string, unknown> }).dragOffsets?.has('n1')).toBe(true)
    expect(dragEvents).toHaveLength(1)
    harness.fire('pointerup', 40, 25)
    expect(dragEvents).toHaveLength(2)
    expect(dragEvents[1]).toBeUndefined()
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 60, y: 20 } } } },
    ])
  })

  it('a node drag whose every capture vanished mid-drag dispatches nothing', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    const rebuilt = interactionScene() as any
    rebuilt.nodes = rebuilt.nodes.filter((n: any) => n.id !== 'n1')
    harness.replaceScene(rebuilt)
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([])
  })

  it.each([false, true])('a node resize preserves its outer bounds through remeasurement (preview: %s)', (preview) => {
    const initial = interactionScene()
    const harness = interactionHarness({ ...initial, nodes: initial.nodes.map((node) => node.id === 'n1' && preview
      ? { ...node, layout: { ...node.layout, preview: { x: 0, y: 20, width: 100, height: 20 } } } : node) })
    harness.fire('pointerdown', 110, 54) // n1 SE corner handle
    harness.fire('pointermove', 120, 64)
    const remeasured = interactionScene()
    // An editor readout unwraps while the pointer is held, changing natural height.
    harness.replaceScene({ ...remeasured, nodes: remeasured.nodes.map((node) => node.id === 'n1'
      ? { ...node, layout: { ...node.layout, height: 40, minHeight: 40,
        ...(preview ? { preview: { x: 0, y: 16, width: 100, height: 20 } } : {}) } } : node) })
    expect(harness.overlays.at(-1)).toHaveProperty('resizePreview', {
      nodeId: 'n1', x: 10, y: 10, width: 110, height: 54,
    })
    harness.fire('pointerup', 140, 84)
    expect(harness.dispatched).toEqual([
      expect.objectContaining({
        command: 'view.setNodeSize',
        params: { graphId: 'g0', nodeId: 'n1', size: { width: 130, height: 74 }, position: { x: 10, y: 10 },
          ...(preview ? { previewHeight: 54 } : {}) },
      }),
    ])

    const vanished = interactionHarness(interactionScene())
    vanished.fire('pointerdown', 110, 54)
    vanished.fire('pointermove', 120, 64)
    const rebuilt = interactionScene() as any
    rebuilt.nodes = rebuilt.nodes.filter((n: any) => n.id !== 'n1')
    vanished.replaceScene(rebuilt)
    expect(vanished.overlays.at(-1)).not.toHaveProperty('resizePreview')
    vanished.fire('pointerup', 140, 84)
    expect(vanished.dispatched).toEqual([])
  })

  it.each(['row', 'pin'] as const)('keeps a Choice %s fan-out through rebuilds only while its same-graph source exists', (surface) => {
    const schema: NodeSchema = { type: 'Mode', displayName: 'Mode', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'choice', id: 'mode', required: true, default: 'image', shared: [], options: [
        { key: 'image', rows: [] }, { key: 'text', rows: [] },
      ] }] }
    const doc = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'choice-rebuild', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Choices', nodes: {
        first: { id: 'first', type: 'Mode', values: {} }, second: { id: 'second', type: 'Mode', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
      boundary: { body: [{ kind: 'input', id: 'look', binds: { kind: 'construct', node: 'first', port: 'mode' } }] } } },
      view: { graphs: { g0: { nodes: { second: { position: { x: 600, y: 200 } } } } } },
    }).document!
    const sceneOf = () => buildScene({ document: doc, graphId: 'g0',
      resolve: documentResolver(doc, (type) => type === 'Mode' ? schema : undefined), tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.combo', rows: 1 }), { representations: builtInWidgetLooks }),
    })
    for (const change of ['rebuild', 'remove', 'graph'] as const) {
      const scene = sceneOf()
      const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
      const source = panel.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'look')!
      const store = new DocumentStore(doc, coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial',
        schemaResolverFor: (current) => documentResolver(current, (type) => type === 'Mode' ? schema : undefined),
      }))
      const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(invocation as CommandInvocation) })
      const x = panel.x + panel.layout.width * (surface === 'pin' ? 1 : 0.5)
      const y = panel.y + source.y + source.height / 2
      harness.fire('pointerdown', x, y)
      harness.fire('pointermove', x + 40, y + 40)
      const rebuilt = sceneOf()
      const replacement = { ...rebuilt,
        graphId: change === 'graph' ? 'other' : rebuilt.graphId,
        boundaryNodes: change === 'remove' ? [] : rebuilt.boundaryNodes,
        nodes: rebuilt.nodes.map((node) => node.id === 'second' ? { ...node, x: node.x + 100 } : node),
      }
      harness.replaceScene(replacement)
      const target = replacement.nodes.find((node) => node.id === 'second')!
      const row = target.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'mode')!
      harness.fire('pointermove', target.x + target.layout.width / 2, target.y + row.y + row.height / 2)
      harness.fire('pointerup', target.x + target.layout.width / 2, target.y + row.y + row.height / 2)
      expect(boundaryItems(store.doc.graphs.g0!.boundary!, 'inputs')[0]!.alsoBinds).toEqual(change === 'rebuild'
        ? [{ kind: 'construct', node: 'second', port: 'mode' }] : undefined)
      if (change !== 'rebuild') expect(store.doc).toEqual(doc)
    }
  })

  it('a link drag still cancels on a same-graph scene replacement', () => {
    // Link gestures capture scene objects (pin layouts, drop-target sets),
    // not just ids: a rebuild invalidates those captures, so the ghost
    // noodle drops rather than committing against stale geometry.
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [{
      direction: 'out', x: 100, y: 30, address: { port: 'out' },
      type: 'FLOAT', typeName: 'FLOAT', label: 'out',
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 40) // n1 output pin (pins overhang)
    harness.fire('pointermove', 150, 60)
    harness.replaceScene({ ...interactionScene() })
    harness.fire('pointerup', 210, 15) // over n2: would connect if alive
    expect(harness.dispatched).toEqual([])
  })

  it('lets a marquee survive a same-graph scene replacement but cancels cross-graph', () => {
    // Marquees select by world rectangle against the CURRENT scene at
    // release, so a same-graph rebuild (execution tick, preview arrival)
    // must not eat an in-flight sweep; a different graph must.
    const selections: string[][] = []
    const harness = interactionHarness(interactionScene(), {
      onSelectionChange: (nodes) => selections.push([...nodes].sort()),
    })
    harness.fire('pointerdown', 150, 80, { ctrlKey: true })
    harness.fire('pointermove', 320, 5, { ctrlKey: true })
    harness.replaceScene({ ...interactionScene() })
    harness.fire('pointerup', 320, 5, { ctrlKey: true })
    expect(selections.at(-1)).toEqual(['n2'])

    const crossGraph = interactionHarness(interactionScene(), {
      onSelectionChange: (nodes) => selections.push([...nodes].sort()),
    })
    selections.length = 0
    crossGraph.fire('pointerdown', 150, 80, { ctrlKey: true })
    crossGraph.fire('pointermove', 320, 5, { ctrlKey: true })
    crossGraph.replaceScene(differentGraph())
    crossGraph.fire('pointerup', 320, 5, { ctrlKey: true })
    expect(selections.flat()).toEqual([])
  })

  it('refuses a cross-graph commit when replacement notification is missed', () => {
    const harness = interactionHarness(interactionScene())
    beginNodeDrag(harness)
    harness.swapScene(differentGraph())
    harness.fire('pointerup', 40, 25)
    expect(harness.dispatched).toEqual([])
  })

})

describe('presence egress callbacks (onDragOffsets / onNodeHover / onLinkDragPresence)', () => {
  const widgetTapScene = (connected: boolean): Scene => {
    const scene = interactionScene() as any
    const FLOAT = { kind: 'concrete', name: 'FLOAT' }
    scene.nodes[0].layout.pins = [
      { portId: 'amount', address: { port: 'amount' }, direction: 'out', y: 22, type: FLOAT, widgetTap: true },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    scene.links = connected ? [{
      id: 'tap-link', from: { kind: 'widgetTap', node: 'n1', input: 'amount' },
      to: { kind: 'port', node: 'n2', port: 'in' }, x1: 110, y1: 32, x2: 200, y2: 32,
    }] : []
    return scene
  }

  it('ordinary port and reroute drag presence origins remain unchanged and clear each on end', () => {
    const scene = interactionScene() as any
    const FLOAT = { kind: 'concrete', name: 'FLOAT' }
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 22, type: FLOAT },
    ]
    const origins: unknown[] = []
    const harness = interactionHarness(scene, { onLinkDragPresence: (origin) => origins.push(origin) })

    harness.fire('pointerdown', 110, 32)
    harness.fire('pointerup', 150, 60)
    harness.fire('pointerdown', 200, 32)
    harness.fireWindow('keydown', { code: 'Escape' })
    harness.fire('pointermove', 400 + REROUTE_SOCKET_OFFSET, 100)
    harness.fire('pointerdown', 400 + REROUTE_SOCKET_OFFSET, 100)
    harness.fire('pointerup', 450, 140)
    harness.fire('pointermove', 400 - REROUTE_SOCKET_OFFSET, 100)
    harness.fire('pointerdown', 400 - REROUTE_SOCKET_OFFSET, 100)
    harness.fireWindow('keydown', { code: 'Escape' })

    expect(origins).toEqual([
      { kind: 'port', node: 'n1', port: 'out', side: 'out' },
      undefined,
      { kind: 'port', node: 'n2', port: 'in', side: 'in' },
      undefined,
      { kind: 'reroute', reroute: 'r1', side: 'out' },
      undefined,
      { kind: 'reroute', reroute: 'r1', side: 'in' },
      undefined,
    ])
  })

  it('fresh widget tap drag publishes its widget input presence origin', () => {
    const origins: unknown[] = []
    const harness = interactionHarness(widgetTapScene(false), {
      onLinkDragPresence: (origin) => origins.push(origin),
    })
    harness.fire('pointermove', 50, 30)
    harness.fire('pointerdown', 110, 32)
    harness.fire('pointerup', 150, 60)

    expect(origins).toEqual([
      { kind: 'widgetTap', node: 'n1', input: 'amount' },
      undefined,
    ])
  })

  it('widget tap source rewire publishes the same widget input presence origin', () => {
    const origins: unknown[] = []
    const harness = interactionHarness(widgetTapScene(true), {
      onLinkDragPresence: (origin) => origins.push(origin),
    })
    harness.fire('pointerdown', 200, 32)
    harness.fireWindow('keydown', { code: 'Escape' })

    expect(origins).toEqual([
      { kind: 'widgetTap', node: 'n1', input: 'amount' },
      undefined,
    ])
  })

  it('a node drag emits live offset maps per move and exactly one undefined on commit', () => {
    const calls: (ReadonlyMap<string, { dx: number; dy: number }> | undefined)[] = []
    const harness = interactionHarness(interactionScene(), {
      onDragOffsets: (offsets) => calls.push(offsets as ReadonlyMap<string, { dx: number; dy: number }> | undefined),
    })
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 40, 25)
    harness.fire('pointermove', 50, 35)
    expect(calls).toHaveLength(2)
    expect(calls[0]!.get('n1')).toEqual({ dx: 10, dy: 10 })
    expect(calls[1]!.get('n1')).toEqual({ dx: 20, dy: 20 })
    harness.fire('pointerup', 50, 35)
    expect(calls).toHaveLength(3)
    expect(calls[2]).toBeUndefined()
    // Idle pointer traffic after the drag must not re-emit the clear.
    harness.fire('pointermove', 900, 400)
    expect(calls).toHaveLength(3)
  })

  it('coalesces high-rate pointermove bursts to at most one onDragOffsets update per animation frame', () => {
    const prevRaf = globalThis.requestAnimationFrame
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { void cb; return 1 })
    try {
      const calls: (ReadonlyMap<string, { dx: number; dy: number }> | undefined)[] = []
      const beforePaint = new Set<() => void>()
      const harness = interactionHarness(interactionScene(), {
        onDragOffsets: (offsets) => calls.push(offsets as ReadonlyMap<string, { dx: number; dy: number }> | undefined),
      })
      ;(harness.renderer as unknown as { scheduleBeforePaint: (cb: () => void) => void }).scheduleBeforePaint = (cb) => {
        beforePaint.add(cb)
      }
      ;(harness.renderer as unknown as { cancelBeforePaint: (cb: () => void) => void }).cancelBeforePaint = (cb) => {
        beforePaint.delete(cb)
      }
      harness.fire('pointerdown', 30, 15)
      harness.fire('pointermove', 40, 25)
      harness.fire('pointermove', 55, 35)
      harness.fire('pointermove', 70, 50)
      expect(calls).toHaveLength(0)
      for (const cb of [...beforePaint]) {
        beforePaint.delete(cb)
        cb()
      }
      expect(calls).toHaveLength(1)
      expect(calls[0]!.get('n1')).toEqual({ dx: 40, dy: 35 })
      harness.fire('pointerup', 70, 50)
      expect(calls).toHaveLength(2)
      expect(calls[1]).toBeUndefined()
    } finally {
      vi.stubGlobal('requestAnimationFrame', prevRaf)
    }
  })

  it('cancelling a drag (Escape) also clears the offsets exactly once', () => {
    const calls: unknown[] = []
    const harness = interactionHarness(interactionScene(), {
      onDragOffsets: (offsets) => calls.push(offsets),
    })
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 40, 25)
    harness.fireWindow('keydown', { code: 'Escape' })
    expect(calls).toEqual([expect.any(Map), undefined])
    expect(harness.dispatched).toEqual([])
  })

  it('reports the node under the idle pointer and hover-off, each once', () => {
    const hovers: (string | undefined)[] = []
    const harness = interactionHarness(interactionScene(), {
      onNodeHover: (nodeId) => hovers.push(nodeId),
    })
    harness.fire('pointermove', 30, 15) // over n1
    harness.fire('pointermove', 35, 18) // still n1: no re-emit
    harness.fire('pointermove', 900, 400) // empty canvas
    expect(hovers).toEqual(['n1', undefined])
  })

  it('clears the hover when the hovered node leaves the scene', () => {
    const hovers: (string | undefined)[] = []
    const harness = interactionHarness(interactionScene(), {
      onNodeHover: (nodeId) => hovers.push(nodeId),
    })
    harness.fire('pointermove', 30, 15)
    expect(hovers).toEqual(['n1'])
    const scene = interactionScene()
    harness.replaceScene({ ...scene, nodes: scene.nodes.filter((n) => n.id !== 'n1') } as Scene)
    expect(hovers).toEqual(['n1', undefined])
  })
})

describe('group movement', () => {
  it('shows only the receiving group during a node drag and clears it on exit, drop or cancellation', () => {
    const scene: Scene = { ...interactionScene(), groups: [
      { id: 'outer', title: 'Outer', x: 400, y: 0, width: 500, height: 250 },
      { id: 'inner', title: 'Inner', x: 500, y: 20, width: 180, height: 150 },
    ] }
    const harness = interactionHarness(scene)
    const receiving = () => harness.renderer.getOverlay().receivingGroups
    harness.fire('pointerdown', 30, 15)
    expect(receiving()).toBeUndefined()
    harness.fire('pointermove', 530, 45)
    expect(receiving()).toEqual(new Set(['inner']))
    harness.fire('pointermove', 630, 45)
    expect(receiving()).toEqual(new Set(['outer']))
    harness.fire('pointermove', 880, 45)
    expect(receiving()).toEqual(new Set())
    harness.fire('pointermove', 530, 45)
    expect(receiving()).toEqual(new Set(['inner']))
    harness.fire('pointerup', 530, 45)
    expect(receiving()).toBeUndefined()
    harness.fire('pointerdown', 30, 15)
    harness.fire('pointermove', 530, 45)
    expect(receiving()).toEqual(new Set(['inner']))
    harness.fireWindow('keydown', { code: 'Escape' })
    expect(receiving()).toBeUndefined()
    harness.fire('pointerdown', 850, 13)
    harness.fire('pointermove', 860, 23)
    expect(receiving()).toBeUndefined()
    harness.fire('pointerup', 860, 23)
    harness.controller.dispose()
  })

  it('keeps membership through covering, resizing, drops, reopen and undo', () => {
    const schema: NodeSchema = { type: 'Example', displayName: 'Example', category: 'test', source: 'v3', isOutputNode: false, body: [] }
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'members', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Groups', nextOrdinal: 3, nodes: {
        a: { id: 'a', type: 'Example', values: {} }, b: { id: 'b', type: 'Example', values: {} },
      }, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { a: { position: { x: 40, y: 60 } }, b: { position: { x: 640, y: 150 } } },
        groups: { grp0: { id: 'grp0', title: 'Group', bounds: { x: 0, y: 0, width: 300, height: 300 } } },
      } } },
    })
    const build = (document: WorkflowDocument) => buildScene({ document, graphId: 'g0', resolve: () => schema,
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => undefined, { representations: builtInWidgetLooks }) })
    const store = new DocumentStore(loaded.document!, coreCommandRegistry(), 200, undefined, undefined, undefined, undefined, undefined,
      (document) => groupItemGeometry(build(document)))
    const scene = () => build(store.doc)
    const members = () => nodesInGroup(scene(), scene().groups[0]!)
    const harness = interactionHarness(scene(), { dispatch: (invocation) => {
      const outcome = store.dispatch(invocation)
      expect(outcome.ok).toBe(true)
      harness.replaceScene(scene())
      return outcome
    } })
    const drag = (x: number, to: number) => {
      harness.fire('pointerdown', x, 13)
      harness.fire('pointermove', to, 13)
      harness.fire('pointerup', to, 13)
    }
    drag(280, 880)
    expect(store.doc.view.graphs.g0!.nodes.a!.position!.x).toBe(640)
    expect(members()).toEqual(['a'])
    drag(880, 980)
    expect(store.doc.view.graphs.g0!.nodes.a!.position!.x).toBe(740)
    expect(store.doc.view.graphs.g0!.nodes.b!.position!.x).toBe(640)
    expect(members()).toEqual(['a'])
    expect(store.undo()).toBe(true)
    expect(store.doc.view.graphs.g0!.nodes.a!.position!.x).toBe(640)
    expect(members()).toEqual(['a'])
    expect(store.redo()).toBe(true)
    expect(store.dispatch({ command: 'view.setGroupBounds', params: { graphId: 'g0', groupId: 'grp0',
      bounds: { x: 0, y: 0, width: 1200, height: 500 } } }).ok).toBe(true)
    expect(members()).toEqual(['a'])
    expect(store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { b: { x: 640, y: 160 } } } }).ok).toBe(true)
    expect(members()).toEqual(['a', 'b'])
    expect(store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { b: { x: 1190, y: 160 } } } }).ok).toBe(true)
    expect(members()).toEqual(['a'])
    const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
    expect(nodesInGroup(build(reopened), build(reopened).groups[0]!)).toEqual(['a'])
    expect(store.dispatch({ command: 'view.removeGroup', params: { graphId: 'g0', groupId: 'grp0' } }).ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.a).toBeDefined()
    expect(store.doc.view.graphs.g0!.groupMembership!.nodes).toEqual({})
    expect(store.undo()).toBe(true)
    expect(members()).toEqual(['a'])
    expect(store.dispatch({ command: 'view.createGroup', params: { graphId: 'g0', title: 'Outer',
      bounds: { x: -20, y: -20, width: 1300, height: 600 } } }).ok).toBe(true)
    const outerId = Object.keys(store.doc.view.graphs.g0!.groups!).find((id) => id !== 'grp0')!
    expect(store.doc.view.graphs.g0!.groupMembership!.groups).toEqual({ grp0: outerId })
    expect(store.doc.view.graphs.g0!.groupMembership!.nodes).toEqual({ a: 'grp0' })
    harness.replaceScene(scene())
    harness.fire('pointerdown', 1260, -7)
    harness.fire('pointermove', 1280, 13)
    harness.fire('pointerup', 1280, 13)
    expect(store.doc.view.graphs.g0!.groups!.grp0!.bounds.x).toBe(20)
    expect(store.doc.view.graphs.g0!.nodes.a!.position!.x).toBe(760)
    expect(store.doc.view.graphs.g0!.nodes.b!.position!.x).toBe(1190)
    expect(store.dispatch({ command: 'view.removeGroup', params: { graphId: 'g0', groupId: outerId } }).ok).toBe(true)
    expect(store.doc.view.graphs.g0!.groupMembership!.groups).toEqual({})
    expect(store.doc.view.graphs.g0!.groupMembership!.nodes).toEqual({ a: 'grp0' })
    expect(store.undo()).toBe(true)
    expect(store.doc.view.graphs.g0!.groupMembership!.groups).toEqual({ grp0: outerId })
    expect(store.dispatch({ command: 'view.createGroup', params: { graphId: 'g0', title: 'Inner',
      bounds: { x: 740, y: 60, width: 240, height: 160 } } }).ok).toBe(true)
    const innerId = Object.keys(store.doc.view.graphs.g0!.groups!).find((id) => id !== 'grp0' && id !== outerId)!
    expect(store.doc.view.graphs.g0!.groupMembership!.nodes).toEqual({ a: innerId })
    expect(store.doc.view.graphs.g0!.groupMembership!.groups).toEqual({ grp0: outerId, [innerId]: outerId })
    harness.replaceScene(scene())
    harness.controller.setSelection(['a'], [], [], [outerId, 'grp0'])
    harness.fire('pointerdown', 1250, 13)
    harness.fire('pointermove', 1270, 33)
    harness.fire('pointerup', 1270, 33)
    expect(store.doc.view.graphs.g0!.nodes.a!.position).toEqual({ x: 780, y: 100 })
    expect(store.doc.view.graphs.g0!.nodes.b!.position!.x).toBe(1190)
    expect(store.doc.view.graphs.g0!.groups!.grp0!.bounds.x).toBe(40)
    expect(store.doc.view.graphs.g0!.groups![innerId]!.bounds.x).toBe(760)
    expect(store.doc.view.graphs.g0!.groupMembership!.nodes).toEqual({ a: innerId })
    harness.controller.setSelection([])
    const outer = store.doc.view.graphs.g0!.groups![outerId]!.bounds
    const header = { x: outer.x + outer.width - 20, y: outer.y + 13 }
    harness.fire('pointerdown', header.x, header.y)
    harness.fire('pointermove', header.x + 20, header.y + 10)
    const dropped = { x: outer.x + 30, y: outer.y + 60 }
    expect(store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { b: dropped } } }).ok).toBe(true)
    const beforeRegionMove = store.doc
    harness.replaceScene(scene())
    expect(harness.renderer.getOverlay().dragOffsets?.get('b')).toEqual({ dx: 20, dy: 10 })
    harness.fire('pointerup', header.x + 20, header.y + 10)
    expect(store.doc.view.graphs.g0!.nodes.b!.position).toEqual({ x: dropped.x + 20, y: dropped.y + 10 })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(beforeRegionMove)
    expect(store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { b: { x: 2000, y: 600 } } } }).ok).toBe(true)
    harness.replaceScene(scene())
    harness.controller.setSelection(['a'], [], [], [outerId])
    harness.fire('pointerdown', header.x, header.y)
    harness.fire('pointermove', header.x + 30, header.y + 15)
    expect(store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { b: dropped } } }).ok).toBe(true)
    const beforeSelectionMove = store.doc
    harness.replaceScene(scene())
    expect(harness.renderer.getOverlay().dragOffsets?.get('b')).toEqual({ dx: 30, dy: 15 })
    harness.fire('pointerup', header.x + 30, header.y + 15)
    expect(store.doc.view.graphs.g0!.nodes.b!.position).toEqual({ x: dropped.x + 30, y: dropped.y + 15 })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(beforeSelectionMove)
    harness.controller.dispose()
  })

  it('carries contained nodes, reroutes, and boundary pseudo-nodes in one command', () => {
    const scene = interactionScene() as any
    scene.groups = [{ id: 'g', title: 'Group', x: 0, y: 0, width: 500, height: 300 }]
    scene.boundaryNodes = [{
      side: 'inputs', x: 300, y: 20,
      layout: { width: 100, height: 100, headerHeight: 24, pins: [], rows: [] },
    }]
    const harness = interactionHarness(scene)

    harness.fire('pointerdown', 480, 13)
    harness.fire('pointermove', 490, 23)
    harness.fire('pointerup', 490, 23)

    expect(harness.dispatched).toEqual([{
      command: 'view.moveGroup',
      params: {
        graphId: 'g0',
        groupId: 'g',
        bounds: { x: 10, y: 10 },
        positions: { n1: { x: 20, y: 20 }, n2: { x: 210, y: 20 } },
        reroutes: { r1: { x: 410, y: 110 } },
        boundary: { inputs: { x: 310, y: 30 } },
      },
    }])
  })
})

describe('group resizing', () => {
  it('resizes NW from the captured opposite corner, clamps at 60, and never moves members', () => {
    const scene = interactionScene() as any
    scene.groups = [{ id: 'g', title: 'Group', x: -20, y: -20, width: 500, height: 300 }]
    const harness = interactionHarness(scene)

    harness.fire('pointerdown', -21, -21)
    harness.fire('pointermove', -37.5, -21.25)
    harness.fire('pointermove', 1000, 1000)
    harness.fire('pointerup', 1000, 1000)

    expect(harness.dispatched).toEqual([{
      command: 'view.setGroupBounds',
      params: {
        graphId: 'g0', groupId: 'g',
        bounds: { x: 420, y: 220, width: 60, height: 60 },
      },
    }])
    const bounds = (harness.dispatched[0] as any).params.bounds
    expect(bounds.x + bounds.width).toBe(480)
    expect(bounds.y + bounds.height).toBe(280)
    expect((harness.dispatched[0] as any).params.positions).toBeUndefined()
  })

  it('grows from SE while keeping NW fixed', () => {
    const scene = interactionScene() as any
    scene.groups = [{ id: 'g', title: 'Group', x: 0, y: 0, width: 500, height: 300 }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 500, 300)
    harness.fire('pointermove', 580, 350)
    harness.fire('pointerup', 580, 350)
    expect(harness.dispatched).toEqual([{
      command: 'view.setGroupBounds',
      params: { graphId: 'g0', groupId: 'g', bounds: { x: 0, y: 0, width: 580, height: 350 } },
    }])
  })
})

describe('dragging a number row', () => {
  const inRowHarness = (scene: Scene, overrides: Partial<InteractionHost> = {}) => {
    const harness = interactionHarness(scene, overrides)
    const rowDrags: unknown[] = []
    Object.assign(harness.renderer, {
      getDesignTokens: () => ({ ...defaultTokens, widgetEditing: 'in-row' }),
      setRowDrag: (drag: unknown) => rowDrags.push(drag),
    })
    return { ...harness, rowDrags }
  }
  const stepsScene = () => {
    const scene = interactionScene() as any
    scene.nodes[0].node.values.amount = 20
    scene.nodes[0].layout.rows[0].spec = { widgetType: 'INT', options: { min: 1, max: 10000 }, default: 20 }
    scene.nodes[0].layout.rows[0].viewId = 'core.number'
    return scene as Scene
  }

  it.each(['readOnly', 'disabled'] as const)('drops an unfinished drag when the rebuilt row becomes %s', (flag) => {
    const harness = inRowHarness(stepsScene())
    harness.fire('pointerdown', 60, 35)
    harness.fire('pointermove', 100, 35)
    expect(harness.rowDrags.at(-1)).toEqual({ nodeId: 'n1', valueKey: 'amount', value: 30 })
    const next = stepsScene() as any
    next.nodes[0].layout.rows[0][flag] = true
    harness.replaceScene(next)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([])
    expect(next.nodes[0].node.values.amount).toBe(20)
    expect(harness.rowDrags.at(-1)).toBeUndefined()
  })

  it('moves one step per 4 pixels, stores once on release, and opens nothing', () => {
    const activate = vi.fn()
    const harness = inRowHarness(stepsScene(), { onWidgetActivate: activate })
    harness.fire('pointerdown', 60, 35)
    harness.fire('pointermove', 80, 35)
    harness.fire('pointermove', 100, 35)
    expect(harness.rowDrags.at(-1)).toEqual({ nodeId: 'n1', valueKey: 'amount', value: 30 })
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 30 } },
    ])
    expect(harness.rowDrags.at(-1)).toBeUndefined()
    expect(activate).not.toHaveBeenCalled()
  })

  it('stores nothing when the pointer returns to the press point, and a short press still opens the field', () => {
    const activate = vi.fn()
    const harness = inRowHarness(stepsScene(), { onWidgetActivate: activate })
    harness.fire('pointerdown', 60, 35)
    harness.fire('pointermove', 140, 35)
    harness.fire('pointermove', 60, 35)
    harness.fire('pointerup', 60, 35)
    harness.fire('pointerdown', 60, 35)
    harness.fire('pointermove', 63, 35)
    harness.fire('pointerup', 63, 35)
    expect(harness.dispatched).toEqual([])
    expect(activate).toHaveBeenCalledOnce()
  })

  it('puts a slider value under the pointer', () => {
    const scene = interactionScene() as any
    scene.nodes[0].node.values.amount = 0.2
    scene.nodes[0].layout.rows[0].spec = { widgetType: 'FLOAT', options: { min: 0, max: 1, step: 0.01, display: 'slider' }, default: 0.5 }
    scene.nodes[0].layout.rows[0].width = 81
    scene.nodes[0].layout.rows[0].viewId = 'core.slider'
    const harness = inRowHarness(scene)
    // The row starts at world x 19.5 (node x 10 + inset 9.5) and is 81 wide.
    harness.fire('pointerdown', 30, 35)
    harness.fire('pointermove', 80, 35)
    harness.fire('pointerup', 80, 35)
    expect(harness.dispatched).toEqual([
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 0.75 } },
    ])
  })

  it('keeps the minimum precision when dragging a slider onto its step grid', () => {
    for (const [min, max, pointer, expected, precision] of [
      [0.013, 1, 73, 0.663, undefined],
      [0.01, 1, 73, 0.66, undefined],
      [0.013, 0.9997, 101, 0.9997, undefined],
      [0.013, 1, 73, 0.66, 2],
    ] as const) {
      const scene = interactionScene() as any
      scene.nodes[0].node.values.amount = 0.405
      scene.nodes[0].layout.rows[0].spec = { widgetType: 'FLOAT', options: { min, max, step: 0.05, display: 'slider', precision }, default: 0.5 }
      scene.nodes[0].layout.rows[0].width = 81
      scene.nodes[0].layout.rows[0].viewId = 'core.slider'
      const harness = inRowHarness(scene)
      harness.fire('pointerdown', 30, 35)
      harness.fire('pointermove', pointer, 35)
      harness.fire('pointerup', pointer, 35)
      expect(harness.dispatched).toEqual([
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: expected } },
      ])
    }
  })

  it('leaves a drag inert under card editing and on touch', () => {
    const card = cardHarness(stepsScene())
    card.fire('pointerdown', 60, 35)
    card.fire('pointermove', 100, 35)
    card.fire('pointerup', 100, 35)
    const touch = inRowHarness(stepsScene())
    touch.fire('pointerdown', 60, 35, { pointerType: 'touch' })
    touch.fire('pointermove', 100, 35, { pointerType: 'touch' })
    touch.fire('pointerup', 100, 35, { pointerType: 'touch' })
    expect([...card.dispatched, ...touch.dispatched]).toEqual([])
  })
})

describe('numeric widget steppers', () => {
  it('steps the refreshed value only when the same control is still under the press', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 100, 35)
    const refreshed = interactionScene() as any
    refreshed.nodes[0].node.values.amount = 0.1
    harness.replaceScene(refreshed)
    harness.fire('pointerup', 100, 35)
    harness.fire('pointerdown', 20, 35)
    const moved = interactionScene() as any
    moved.nodes[0].x += 100
    harness.replaceScene(moved)
    harness.fire('pointerup', 20, 35)
    expect(harness.dispatched).toEqual([
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 0.2 } },
    ])
  })

  it.each(['readOnly', 'disabled', 'inert'] as const)('preserves a %s number without stepping or dragging its stored value', (flag) => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.rows[0][flag] = true
    scene.nodes[0].layout.rows[0].viewId = 'core.number'
    const activate = vi.fn()
    const hover = vi.fn()
    const harness = interactionHarness(scene, { onWidgetActivate: activate, onHoverTarget: hover })
    Object.assign(harness.renderer, { setRowDrag: () => undefined })
    harness.fire('pointermove', 60, 35)
    expect(hover.mock.calls.at(-1)?.[0]?.kind).toBe(flag === 'inert' ? undefined : 'widget')
    for (const x of [20, 60, 100]) {
      harness.fire('pointerdown', x, 35)
      harness.fire('pointerup', x, 35)
    }
    harness.fire('pointerdown', 60, 35)
    harness.fire('pointermove', 90, 35)
    harness.fire('pointerup', 90, 35)
    expect(harness.dispatched).toEqual([])
    if (flag === 'inert') expect(activate).not.toHaveBeenCalled()
    else expect(activate).toHaveBeenCalled()
  })

  it('routes a forwarded suffix member value to its occurrence owner', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.rows[0].valueKey = 'weights.w.rebased'
    scene.nodes[0].layout.rows[0].familyOwner = {
      graphId: 'g0', nodeId: 'instance', construct: 'forwarded', valueKey: 'forwarded.w.member',
    }
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([{
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'instance', inputId: 'forwarded.w.member', value: 0.3 },
    }])
  })

  it('steps at both edges with float rounding and min/max clamping while the center activates the editor', () => {
    const activate = vi.fn()
    const harness = interactionHarness(interactionScene(), { onWidgetActivate: activate })
    harness.fire('pointerdown', 20, 35)
    harness.fire('pointerup', 20, 35)
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    harness.fire('pointerdown', 60, 35)
    harness.fire('pointerup', 60, 35)
    expect(harness.dispatched).toEqual([
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 0.1 } },
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 0.3 } },
    ])
    expect(activate).toHaveBeenCalledOnce()
  })

  it.each([false, true])('applies every rapid INT edge activation once with deferred scene=%s', (deferred) => {
    const scene = interactionScene() as any
    const start = Number.MAX_SAFE_INTEGER - 30
    const count = 20
    scene.nodes[0].node.values.amount = start
    scene.nodes[0].layout.rows[0].spec = {
      widgetType: 'INT',
      options: { min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 },
      default: 0,
    }
    scene.nodes[0].layout.rows[0].controllerMode = 'increment'
    const values: number[] = []
    let accepted = start
    const harness = interactionHarness(scene, {
      ...(deferred ? { storedWidgetValue: () => ({ value: accepted }) } : {}),
      dispatch: (invocation) => {
        const value = (invocation.params as any).value as number
        values.push(value)
        accepted = value
        if (!deferred) scene.nodes[0].node.values.amount = value
        return { ok: true }
      },
    })
    for (let i = 0; i < count; i++) {
      harness.fire('pointerdown', 100, 35)
      harness.fire('pointerup', 100, 35)
    }
    expect(values).toHaveLength(count)
    expect(values).toEqual(Array.from({ length: count }, (_, index) => start + index + 1))
    expect(values.every(Number.isSafeInteger)).toBe(true)
  })

  it('steps an unsafe INT edge exactly and clamps at uint64 max', () => {
    const scene = interactionScene() as any
    scene.nodes[0].node.values.amount = '18446744073709551614'
    scene.nodes[0].layout.rows[0].spec = {
      widgetType: 'INT',
      options: { min: 0, max: '18446744073709551615', step: 1 },
      default: 0,
    }
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([{
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: '18446744073709551615' },
    }])
  })

  it('steps from the same intrinsic default the compact renderer paints and never opens the editor from an edge', () => {
    const scene = interactionScene() as any
    delete scene.nodes[0].node.values.amount
    delete scene.nodes[0].layout.rows[0].spec.default
    scene.nodes[0].layout.rows[0].spec.options = { min: 2, max: 4, step: 1 }
    const activate = vi.fn()
    const harness = interactionHarness(scene, {
      resolveWidgetDefault: (spec) => spec.options['min'] as number,
      onWidgetActivate: activate,
    })
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([{
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 3 },
    }])
    expect(activate).not.toHaveBeenCalled()
  })

  it('steps an automatic field from its worked-out value, not its default, and stores the result', () => {
    const scene = interactionScene() as any
    delete scene.nodes[0].node.values.amount
    scene.nodes[0].layout.rows[0].spec = { widgetType: 'INT', options: { min: 1, max: 120, step: 1 }, default: 24 }
    scene.nodes[0].layout.rows[0].automatic = { value: 30, state: 'worked-out' }
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 20, 35)
    harness.fire('pointerup', 20, 35)
    expect(harness.dispatched).toEqual([{
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 29 },
    }])
  })

  it('keeps an unresolved numeric edge inert instead of falling through to body activation', () => {
    const scene = interactionScene() as any
    delete scene.nodes[0].node.values.amount
    delete scene.nodes[0].layout.rows[0].spec.default
    const activate = vi.fn()
    const harness = interactionHarness(scene, { onWidgetActivate: activate })
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([])
    expect(activate).not.toHaveBeenCalled()
  })

  it('routes an unmaterialized ghost edge through normal editor activation instead of writing a hidden value', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.rows[0].ghost = true
    delete scene.nodes[0].node.values.amount
    delete scene.nodes[0].layout.rows[0].spec.default
    const activate = vi.fn()
    const harness = interactionHarness(scene, {
      resolveWidgetDefault: () => 2,
      onWidgetActivate: activate,
    })
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([])
    expect(activate).toHaveBeenCalledOnce()
  })

  it('does nothing in a stepper zone when a real link drives the row', () => {
    const scene = interactionScene()
    const connected = { ...scene, links: [{ id: 'l1', from: { kind: 'port', node: 'n2', port: 'out' }, to: { kind: 'port', node: 'n1', port: 'amount' }, x1: 0, y1: 0, x2: 0, y2: 0 }] } as unknown as Scene
    const activate = vi.fn()
    const harness = interactionHarness(connected, { onWidgetActivate: activate })
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([])
    expect(activate).not.toHaveBeenCalled()
  })

  it.each(['core.audioRecord', 'core.webcam', 'core.load3d', 'core.imageCompare', 'core.cameraAngle', 'core.curve'])(
    'keeps the fold action reachable on a wired %s row without writing a value', (viewId) => {
      const scene = interactionScene() as any
      scene.nodes[0].layout.rows[0].viewId = viewId
      scene.links = [{ id: 'l1', from: { kind: 'port', node: 'n2', port: 'out' }, to: { kind: 'port', node: 'n1', port: 'amount' }, x1: 0, y1: 0, x2: 0, y2: 0 }]
      const opened: string[] = []
      const harness = interactionHarness(scene, { onWidgetActivate: (hit) => opened.push(hit.row.valueKey) })
      harness.fire('pointerdown', 55, 35)
      harness.fire('pointerup', 55, 35)
      expect(opened).toEqual(['amount'])
      expect(harness.dispatched).toEqual([])
    },
  )

  it('allows a selector row stepper when its only incoming link is a boundary binding', () => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.rows[0].selector = 'occurrence-selector'
    scene.links = [{ id: 'boundary:inputs:x', boundary: true, from: { kind: 'boundary', side: 'inputs', item: 'x' }, to: { kind: 'port', node: 'n1', port: 'amount' }, x1: 0, y1: 0, x2: 0, y2: 0 }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 0.3 } },
    ])
  })
})

describe('after-generate controller chip', () => {
  it('opens the field, not the menu, from the chip\'s place on a number row edited in place', () => {
    const activated: unknown[] = []
    const opened: unknown[] = []
    const harness = interactionHarness(controllerScene('increment'), {
      onControllerActivate: (hit) => activated.push(hit),
      onWidgetActivate: (hit) => opened.push(hit),
    })
    harness.fire('pointerdown', 65, 35)
    harness.fire('pointerup', 65, 35)
    expect(activated).toEqual([])
    expect(opened).toHaveLength(1)
    expect(harness.dispatched).toEqual([])
  })

  it('reports the chip as its own tooltip target', () => {
    const targets: unknown[] = []
    const harness = cardHarness(controllerScene('fixed'), { onHoverTarget: (target) => targets.push(target) })
    harness.fire('pointermove', 65, 35)
    expect(targets.at(-1)).toMatchObject({ kind: 'controller' })
  })

  it.each(['fixed', 'increment', 'decrement', 'randomize'] as const)('opens the detail menu from the %s chip', (current) => {
    const activated: unknown[] = []
    const harness = cardHarness(controllerScene(current), { onControllerActivate: (hit) => activated.push(hit) })
    harness.fire('pointerdown', 65, 35)
    harness.fire('pointerup', 65, 35)
    expect(activated).toHaveLength(1)
    expect(harness.dispatched).toEqual([])
  })

  it('keeps a link-driven controller chip inert because advancement skips linked values', () => {
    const harness = cardHarness(controllerScene('increment', true))
    harness.fire('pointerdown', 65, 35)
    harness.fire('pointerup', 65, 35)
    expect(harness.dispatched).toEqual([])
  })

  it('keeps the right edge stepper distinct from the controller chip', () => {
    const harness = cardHarness(controllerScene('increment'))
    harness.fire('pointerdown', 100, 35)
    harness.fire('pointerup', 100, 35)
    expect(harness.dispatched).toEqual([{
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'amount', value: 0.3 },
    }])
  })
})

describe('subgraph wall pin creation and search', () => {
  it('selects the held wall wire by the live pointer side, preserving other uses and one Undo', () => {
    const schema: NodeSchema = { type: 'Value', displayName: 'Value', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' } }] }
    const resolve = () => schema
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'live-wall', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
        source: { id: 'source', type: 'Value', values: {} }, sink: { id: 'sink', type: 'Value', values: {} },
        use: { id: 'use', type: '#body', values: {} }, peer: { id: 'peer', type: '#body', values: {} },
      }, links: {
        feed: { id: 'feed', from: { node: 'source', port: 'result' }, to: { node: 'use', port: 'entry' } },
        peerFeed: { id: 'peerFeed', from: { node: 'source', port: 'result' }, to: { node: 'peer', port: 'entry' } },
        outgoing: { id: 'outgoing', from: { node: 'use', port: 'exit' }, to: { node: 'sink', port: 'value' } },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        first: { id: 'first', type: 'Value', values: {} }, second: { id: 'second', type: 'Value', values: {} },
      }, boundary: { body: [
        { kind: 'input', id: 'entry', binds: { kind: 'port', node: 'first', port: 'value' } },
        { kind: 'output', id: 'exit', binds: { kind: 'port', node: 'first', port: 'result' } },
      ] } },
    }, view: { graphs: {
      root: { nodes: { source: { position: { x: 0, y: 100 } }, sink: { position: { x: 1100, y: 600 } },
        use: { position: { x: 300, y: 100 }, frame: { open: true, width: 650, height: 700 } },
        peer: { position: { x: 1400, y: 100 } } } },
      body: { nodes: { first: { position: { x: 100, y: 100 } }, second: { position: { x: 300, y: 350 } } } },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const scene = sceneOf()
    const search = vi.fn()
    const harness = interactionHarness(scene, { onLinkDropOnEmpty: search, dispatch: (invocation) => {
      const result = store.dispatch(commandForScene(scene, invocation, store.doc))
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      return result
    } })
    const frame = scene.nodes.find((node) => node.id === 'use')!
    const second = scene.nodes.find((node) => node.source?.frameId === 'use' && node.source.nodeId === 'second')!
    const target = { x: second.x, y: second.y + second.layout.pins.find((pin) => pin.direction === 'in')!.y }
    const drag = (side: 'in' | 'out', inside: boolean, end: { x: number; y: number }) => {
      const pin = frame.layout.pins.find((pin) => pin.direction === side)!
      const x = frame.x + (side === 'in' ? 0 : frame.layout.width)
      const y = frame.y + pin.y
      harness.fire('pointerdown', x, y)
      // Start on the opposite side, then cross the same wall twice before releasing.
      const dx = (side === 'in' ? 1 : -1) * (inside ? -40 : 40)
      harness.fire('pointermove', x + dx, y)
      harness.fire('pointermove', x - dx, y)
      harness.fire('pointermove', x + dx, y)
      harness.fire('pointermove', end.x, end.y)
      harness.fire('pointerup', end.x, end.y)
    }
    const undo = () => {
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.root).toEqual(document.graphs.root)
      const { nextOrdinal: _ordinal, ...body } = store.doc.graphs.body!
      const { nextOrdinal: _initialOrdinal, ...initialBody } = document.graphs.body!
      expect(body).toEqual(initialBody)
      expect(store.doc.view).toEqual(document.view)
      expect(store.undo()).toBe(false)
      harness.replaceScene(scene)
    }
    drag('in', false, { x: 250, y: 850 })
    expect(store.doc.graphs.root!.links.feed).toBeUndefined()
    expect(store.doc.graphs.root!.links.peerFeed).toEqual(document.graphs.root!.links.peerFeed)
    expect(store.doc.graphs.body).toEqual(document.graphs.body)
    undo()
    drag('in', true, target)
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')[0]!.alsoBinds).toEqual([
      { kind: 'port', node: 'second', port: 'value' },
    ])
    expect(store.doc.graphs.root).toEqual(document.graphs.root)
    undo()
    drag('in', true, { x: frame.x + 40, y: frame.y + frame.layout.height - 40 })
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ seeking: 'in',
      boundarySource: { side: 'inputs', item: 'entry' }, destination: { graphId: 'body', frameId: 'use' },
    }), frame.x + 40, frame.y + frame.layout.height - 40)
    expect(store.doc).toEqual(document)
    drag('out', true, target)
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'outputs')).toEqual([])
    expect(Object.values(store.doc.graphs.body!.links)).toMatchObject([
      { from: { node: 'first', port: 'result' }, to: { node: 'second', port: 'value' } },
    ])
    expect(store.doc.graphs.root!.links.outgoing).toBeUndefined()
    undo()
    harness.controller.dispose()
  })

  it('moves a shared input binding in open and entered views whether fed or unfed, with one Undo', () => {
    const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' } }] }
    for (const entered of [false, true]) for (const fed of [false, true]) for (const secondary of [false, true]) {
      const first = { kind: 'port', node: 'first', port: 'amount' }
      const kept = { kind: 'port', node: 'kept', port: 'amount' }
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'binding-move', root: 'root', graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
          use: { id: 'use', type: '#body', values: {} }, sibling: { id: 'sibling', type: '#body', values: {} },
          source: { id: 'source', type: 'Amount', values: {} }, other: { id: 'other', type: 'Amount', values: {} },
        }, links: {
          ...(fed ? { feed: { id: 'feed', from: { node: 'source', port: 'result' }, to: { node: 'use', port: 'value' } } } : {}),
          siblingFeed: { id: 'siblingFeed', from: { node: 'other', port: 'result' }, to: { node: 'sibling', port: 'value' } },
        } },
        body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
          first: { id: 'first', type: 'Amount', values: {} }, second: { id: 'second', type: 'Amount', values: {} },
          kept: { id: 'kept', type: 'Amount', values: {} },
        }, boundary: { body: [{ kind: 'input', id: 'value', binds: secondary ? kept : first, alsoBinds: [secondary ? first : kept] }] } },
      }, view: { graphs: {
        root: { nodes: { use: { position: { x: 300, y: 100 }, frame: { open: true } },
          sibling: { position: { x: 1500, y: 100 } } } },
        body: { nodes: { first: { position: { x: 100, y: 100 } }, second: { position: { x: 500, y: 350 } },
          kept: { position: { x: 100, y: 500 } } } },
      } } }).document!
      const resolve = () => schema
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
      const scene = () => buildScene({ document: store.doc, graphId: entered ? 'body' : 'root',
        resolve: documentResolver(store.doc, resolve), tokens: defaultTokens, measure: (text) => text.length * 6,
        widgetMeasure: measureNumbers(),
        ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true } } : {}),
      })
      const current = scene()
      const wire = current.links.find((link) => link.boundary && link.boundaryBinding?.kind === 'port' &&
        link.boundaryBinding.node === 'first')!
      const target = current.nodes.find((node) => node.id === 'second' || node.source?.nodeId === 'second')!
      const pin = target.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'amount')!
      const harness = interactionHarness(current, {
        dispatch: (invocation) => store.dispatch(commandForScene(scene(), invocation, store.doc)),
        dispatchOccurrenceMutation: (intent) => {
          const plan = planOccurrenceLinkCommand(store.doc, resolve, { ...intent, command: `occurrence.link.${intent.kind}` })
          return plan === undefined ? { ok: false } : store.dispatch(plan.invocation)
        },
      })
      harness.fire('pointerdown', wire.x2, wire.y2)
      harness.fire('pointermove', target.x, target.y + pin.y)
      harness.fire('pointerup', target.x, target.y + pin.y)
      const moved = { kind: 'port', node: 'second', port: 'amount' }
      expect(store.doc.graphs.body!.boundary?.body).toEqual([
        { kind: 'input', id: 'value', binds: secondary ? kept : moved, alsoBinds: [secondary ? moved : kept] },
      ])
      expect(store.doc.graphs.root).toEqual(document.graphs.root)
      expect(store.doc.occurrenceTopologies).toBeUndefined()
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(document)
      expect(store.undo()).toBe(false)
      harness.controller.dispose()
    }
  })

  it.each(['in', 'out'] as const)('exposes an inner %s pin dropped on the bare wall in one undo step', (direction) => {
    const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' } }] }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'bare-wall', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
        nodes: { use: { id: 'use', type: '#body', values: {} }, sink: { id: 'sink', type: 'Amount', values: {} } } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
        nodes: { inner: { id: 'inner', type: 'Amount', values: {} } } },
    }, view: { graphs: {
      root: { nodes: { use: { position: { x: 300, y: 100 }, frame: { open: true } }, sink: { position: { x: 20, y: 400 } } } },
      body: { nodes: { inner: { position: { x: 100, y: 80 } } } },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry())
    const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const search = vi.fn()
    const harness = interactionHarness(scene(), { onLinkDropOnEmpty: search,
      dispatch: (invocation) => store.dispatch(commandForScene(scene(), invocation, store.doc)) })
    const frame = scene().nodes.find((node) => node.frame !== undefined)!
    const inner = scene().nodes.find((node) => node.source !== undefined)!
    const pin = inner.layout.pins.find((pin) => pin.direction === direction)!
    const x = inner.x + (direction === 'in' ? 0 : inner.layout.width)
    const y = inner.y + pin.y
    const wall = frame.x + (direction === 'in' ? 0 : frame.layout.width)
    harness.fire('pointerdown', x, y)
    harness.fire('pointermove', wall, y + 15)
    harness.fire('pointerup', wall, y + 15)
    expect(search).not.toHaveBeenCalled()
    expect(store.doc.graphs.body!.boundary?.body).toEqual([{
      kind: direction === 'in' ? 'input' : 'output', id: direction === 'in' ? 'amount' : 'result',
      binds: { kind: 'port', node: 'inner', port: direction === 'in' ? 'amount' : 'result' },
    }])
    expect(scene().links.filter((link) => link.boundary)).toHaveLength(1)
    if (direction === 'out') {
      const connected = scene()
      harness.swapScene(connected)
      const binding = connected.links.find((link) => link.boundary)!
      const sink = connected.nodes.find((node) => node.id === 'sink')!
      const inputY = sink.y + sink.layout.pins.find((pin) => pin.direction === 'in')!.y
      harness.fire('pointerdown', binding.x2, binding.y2)
      harness.fire('pointermove', binding.x2 - 16, binding.y2)
      harness.fire('pointermove', sink.x, inputY)
      harness.fire('pointerup', sink.x, inputY)
      expect(Object.values(store.doc.graphs.root!.links)).toMatchObject([
        { from: { node: 'use', port: 'result' }, to: { node: 'sink', port: 'amount' } },
      ])
      expect(store.undo()).toBe(true)
    }
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.body!.boundary).toBeUndefined()
  })

  it('refuses an incompatible drop on an existing wall input as it does on the closed node', () => {
    const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
    const mask: TypeExpr = { kind: 'concrete', name: 'MASK' }
    const schema: NodeSchema = { type: 'Images', displayName: 'Images', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type: image, optional: false }, { kind: 'output', id: 'mask', type: mask }] }
    for (const open of [false, true]) {
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'wall-pin-refusal', root: 'root', graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
          source: { id: 'source', type: 'Images', values: {} }, use: { id: 'use', type: '#body', values: {} },
        } },
        body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
          nodes: { inner: { id: 'inner', type: 'Images', values: {} } }, boundary: { body: [
            { kind: 'input', id: 'image', binds: { kind: 'port', node: 'inner', port: 'image' } },
          ] } },
      }, view: { graphs: { root: { nodes: { source: { position: { x: 0, y: 350 } },
        use: { position: { x: 300, y: 100 }, frame: { open: open, width: 500, height: 400 } },
      } }, body: { nodes: { inner: { position: { x: 100, y: 100 } } } } } } }).document!
      const store = new DocumentStore(document, coreCommandRegistry())
      const before = store.doc
      const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
        tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
      const harness = interactionHarness(scene(), {
        dispatch: (invocation) => store.dispatch(commandForScene(scene(), invocation, store.doc)) })
      const source = scene().nodes.find((node) => node.id === 'source')!
      const output = source.layout.pins.find((pin) => pin.direction === 'out')!
      const use = scene().nodes.find((node) => node.id === 'use')!
      const input = use.layout.pins.find((pin) => pin.direction === 'in')!
      harness.fire('pointerdown', source.x + source.layout.width, source.y + output.y)
      harness.fire('pointermove', use.x, use.y + input.y)
      harness.fire('pointerup', use.x, use.y + input.y)
      expect(store.doc).toBe(before)
      expect(store.undo()).toBe(false)
      harness.controller.dispose()
    }
  })

  it.each([false, true])('creates and connects a bare-wall input for one linked use, then undoes binding and creation with Repeat %s', (repeat) => {
    const type: TypeExpr = { kind: 'concrete', name: 'INT' }
    const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'amount', type, optional: false }, { kind: 'output', id: 'result', type }] }
    const graph = (id: string, nodes: JsonObject, boundary?: JsonObject) => ({ id, name: id, nodes, boundary,
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 })
    const inner = { first: { id: 'first', type: 'Amount', values: {} }, second: { id: 'second', type: 'Amount', values: {} } }
    const boundary = { body: [{ kind: 'input', id: 'result', binds: { kind: 'port', node: 'first', port: 'amount' } }] }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'outside-wall', root: 'root', graphs: {
      root: graph('root', { source: { id: 'source', type: 'Amount', values: {} },
        one: { id: 'one', type: '#body', values: {}, ...(repeat ? { region: { kind: 'repeat', countPort: '$times' } } : {}) },
        two: { id: 'two', type: '#body', values: {} },
        unique: { id: 'unique', type: '#unique', values: {} } }),
      body: graph('body', inner, boundary), unique: graph('unique', inner, boundary),
    }, view: { graphs: { root: { nodes: { source: { position: { x: 0, y: 450 } },
      one: { position: { x: 300, y: 100 }, frame: { open: true, width: 500 } },
      two: { position: { x: 900, y: 100 }, frame: { open: true, width: 500 } },
      unique: { position: { x: 1500, y: 100 } } } }, body: { nodes: {
      first: { position: { x: 100, y: 100 } }, second: { position: { x: 100, y: 230 } },
    } } } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => () => schema }))
    const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const search = vi.fn()
    const harness = interactionHarness(scene(), { onLinkDropOnEmpty: search,
      dispatch: (invocation) => store.dispatch(commandForScene(scene(), invocation, store.doc)) })
    const frame = scene().nodes.find((node) => node.id === 'one')!
    const source = scene().nodes.find((node) => node.id === 'source')!
    const output = source.layout.pins.find((pin) => pin.direction === 'out')!
    harness.fire('pointerdown', source.x + source.layout.width, source.y + output.y)
    const dropY = frame.y + frame.layout.headerHeight + frame.frame!.stripHeight + 20
    harness.fire('pointermove', frame.x, dropY)
    harness.fire('pointerup', frame.x, dropY)
    expect(search).not.toHaveBeenCalled()
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')).toEqual([
      { kind: 'input', id: 'result', binds: { kind: 'port', node: 'first', port: 'amount' } },
      { kind: 'input', id: 'result_2', displayName: 'result 2', binds: { kind: 'unbound', type } },
    ])
    expect(Object.values(store.doc.graphs.root!.links).map((link) => [link.from, link.to])).toEqual([
      [{ node: 'source', port: 'result' }, { node: 'one', port: 'result_2' }],
    ])
    for (const id of ['one', 'two']) expect(scene().nodes.find((node) => node.id === id)!.layout.pins
      .some((pin) => pin.portId === 'result_2')).toBe(true)
    expect(store.doc.graphs.unique).toEqual(document.graphs.unique)
    const created = store.doc
    const bindingScene = scene()
    const bindingHarness = interactionHarness(bindingScene, {
      dispatch: (invocation) => store.dispatch(commandForScene(bindingScene, invocation, store.doc)),
    })
    const wall = bindingScene.nodes.find((node) => node.id === 'one')!
    const wallPin = wall.layout.pins.find((pin) => pin.portId === 'result_2')!
    const target = bindingScene.nodes.find((node) => node.source?.frameId === 'one' && node.source.nodeId === 'second')!
    const input = target.layout.pins.find((pin) => pin.direction === 'in')!
    bindingHarness.fire('pointerdown', wall.x, wall.y + wallPin.y)
    bindingHarness.fire('pointermove', target.x, target.y + input.y)
    bindingHarness.fire('pointerup', target.x, target.y + input.y)
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')).toHaveLength(2)
    expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')[1]!.binds).toEqual({ kind: 'port', node: 'second', port: 'amount' })
    expect(deriveBoundarySchema(store.doc.graphs.body!, () => schema).schema!.body
      .find((row) => row.kind === 'input' && row.id === 'result_2')).toMatchObject({ optional: false })
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(created)
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.body).toEqual(document.graphs.body)
    expect(store.doc.graphs.unique).toEqual(document.graphs.unique)
    expect(store.doc.graphs.root!.links).toEqual(document.graphs.root!.links)
    expect(store.doc.graphs.root!.nodes).toEqual(document.graphs.root!.nodes)
    expect(store.doc.view).toEqual(document.view)
  })

  it('adds shared wall-input bindings and Shift-disconnects them only on vacant owning-frame space with one Undo', () => {
    const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
    const mask: TypeExpr = { kind: 'concrete', name: 'MASK' }
    const schema = (type: string, input: TypeExpr): NodeSchema => ({ type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: input, optional: false }, { kind: 'output', id: 'result', type: input }] })
    const resolve = (type: string) => schema(type, type === 'Mask' ? mask : image)
    for (const keep of [false, true]) for (const fed of [false, true]) for (const mode of ['wall', 'reverse', 'alt']) {
      const graph = (id: string, nodes: JsonObject, boundary?: JsonObject) => ({ id, name: id, nodes, boundary,
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 })
      const inner = { first: { id: 'first', type: 'Image', values: {} }, second: { id: 'second', type: 'Image', values: {} },
        wrong: { id: 'wrong', type: 'Mask', values: {} } }
      const boundary = { body: [{ kind: 'input', id: 'shared', binds: { kind: 'port', node: 'first', port: 'value' } }] }
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shared-wall-binding', root: 'root', graphs: {
        root: { ...graph('root', { source: { id: 'source', type: 'Image', values: {} }, one: { id: 'one', type: '#body', values: {} },
          two: { id: 'two', type: '#body', values: {} }, unique: { id: 'unique', type: '#unique', values: {} } }),
          links: fed ? { incoming: { id: 'incoming', from: { node: 'source', port: 'result' }, to: { node: 'one', port: 'shared' } } } : {} },
        body: { ...graph('body', inner, boundary), keepUnusedPins: keep }, unique: graph('unique', inner, boundary),
      }, view: { graphs: { root: { nodes: { source: { position: { x: 0, y: 450 } },
        one: { position: { x: 300, y: 100 }, frame: { open: true, width: 650, height: 700 } },
        two: { position: { x: 1200, y: 100 }, frame: { open: true, width: 650, height: 700 } },
      } }, body: { nodes: { first: { position: { x: 100, y: 100 } }, second: { position: { x: 300, y: 260 } },
        wrong: { position: { x: 100, y: 420 } } } } } } }).document!
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
      const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
        tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
      const start = scene()
      const harness = interactionHarness(start, { dispatch: (invocation) => store.dispatch(commandForScene(start, invocation, store.doc)) })
      const frame = start.nodes.find((node) => node.id === 'one')!
      const wallPin = frame.layout.pins.find((pin) => pin.portId === 'shared')!
      const wall = { x: frame.x, y: frame.y + wallPin.y }
      const point = (id: string) => {
        const node = start.nodes.find((node) => node.source?.frameId === 'one' && node.source.nodeId === id)!
        const pin = node.layout.pins.find((pin) => pin.direction === 'in')!
        return { x: node.x, y: node.y + pin.y }
      }
      const from = mode === 'reverse' ? point('second') : mode === 'alt' ? point('first') : wall
      const to = mode === 'reverse' ? wall : point('second')
      harness.fire('pointerdown', from.x, from.y, { altKey: mode === 'alt' })
      harness.fire('pointermove', to.x, to.y)
      harness.fire('pointerup', to.x, to.y)
      expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')).toEqual([{
        kind: 'input', id: 'shared', binds: { kind: 'port', node: 'first', port: 'value' },
        alsoBinds: [{ kind: 'port', node: 'second', port: 'value' }],
      }])
      expect(store.doc.graphs.root).toEqual(document.graphs.root)
      expect(store.doc.graphs.unique).toEqual(document.graphs.unique)
      for (const id of ['one', 'two']) expect(scene().links.filter((link) => link.boundary && link.from.kind === 'port' &&
        link.from.node === id && link.from.port === 'shared')).toHaveLength(2)
      const bound = store.doc
      const disconnectScene = scene()
      const disconnectHarness = interactionHarness(disconnectScene, {
        dispatch: (invocation) => store.dispatch(commandForScene(disconnectScene, invocation, store.doc)),
      })
      const bodyTarget = disconnectScene.nodes.find((node) => node.source?.frameId === 'one' && node.source.nodeId === 'wrong')!
      const drag = (x: number, y: number) => {
        disconnectHarness.fire('pointerdown', wall.x, wall.y, { shiftKey: true })
        disconnectHarness.fire('pointermove', x, y, { shiftKey: true })
        disconnectHarness.fire('pointerup', x, y, { shiftKey: true })
      }
      drag(bodyTarget.x + 50, bodyTarget.y + bodyTarget.layout.headerHeight + 10)
      expect(store.doc).toEqual(bound)
      drag(frame.x + frame.layout.width - 40, frame.y + frame.layout.height - 40)
      expect(boundaryItems(store.doc.graphs.body!.boundary, 'inputs')).toEqual(keep ? [
        { kind: 'input', id: 'shared', displayName: 'value', binds: { kind: 'unbound', type: image } },
      ] : [])
      expect(store.doc.graphs.root!.links).toEqual(keep ? bound.graphs.root!.links : {})
      expect(store.doc.graphs.unique).toEqual(document.graphs.unique)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(bound)
      disconnectHarness.controller.dispose()
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(document)
      expect(store.undo()).toBe(false)
      const wrong = point('wrong')
      harness.fire('pointerdown', wrong.x, wrong.y)
      harness.fire('pointermove', wall.x, wall.y)
      harness.fire('pointerup', wall.x, wall.y)
      expect(store.doc).toEqual(document)
      expect(store.undo()).toBe(false)
      harness.controller.dispose()
    }
  })

  it('opens source search from an individually exposed type-choice pin without moving the subgraph', () => {
    const schema: NodeSchema = { type: 'Crop', displayName: 'Crop', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'typeChoice', id: 'value', required: false, rows: [], variants: [
        { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
        { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [] },
      ] }] }
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'type-choice-wall', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
          nodes: { use: { id: 'use', type: '#body', values: {} } } },
        body: { id: 'body', name: 'Limited', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
          nodes: { crop: { id: 'crop', type: 'Crop', values: {} } },
          boundary: { body: [{ kind: 'input', id: 'value', binds: { kind: 'port', node: 'crop', port: 'value' } }] } },
      },
      view: { graphs: { root: { nodes: { use: { position: { x: 200, y: 200 } } } } } },
    })
    const scene = buildScene({ document: loaded.document!, graphId: 'root',
      resolve: documentResolver(loaded.document!, (type) => type === 'Crop' ? schema : undefined), tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    const search = vi.fn()
    const harness = interactionHarness(scene, { onLinkDropOnEmpty: search })
    const node = scene.nodes[0]!
    const pin = node.layout.pins.find((pin) => pin.direction === 'in')!
    harness.fire('pointerdown', node.x, node.y + pin.y)
    harness.fire('pointermove', 100, 450)
    harness.fire('pointerup', 100, 450)
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ seeking: 'out', fixedInto: { node: 'use', port: 'value' } }), 100, 450)
    expect(harness.dispatched).toEqual([])
  })
})

describe('boundary row rename interaction', () => {
  const boundaryScene = () => {
    const scene = interactionScene() as any
    scene.boundaryNodes = [{
      side: 'inputs', x: 10, y: 100,
      layout: {
        width: 140, height: 50, headerHeight: 20, pins: [], title: 'Inputs',
        rows: [{ kind: 'ports', y: 20, height: 24, input: { portId: 'exposed', type: { kind: 'wildcard' } } }],
      },
    }]
    return scene
  }

  it('a click on a boundary row name selects that item, and a drag moves the panel instead', () => {
    const select = vi.fn()
    const harness = interactionHarness(boundaryScene(), { onBoundaryRowSelect: select })
    harness.fire('pointerdown', 70, 132)
    harness.fire('pointerup', 70, 132)
    expect(select).toHaveBeenCalledWith('inputs', 'exposed')
    expect(harness.dispatched).toEqual([])

    select.mockClear()
    harness.fire('pointerdown', 70, 132)
    harness.fire('pointermove', 110, 160)
    harness.fire('pointerup', 110, 160)
    expect(select).not.toHaveBeenCalled()
    expect(harness.dispatched).toMatchObject([{ command: 'view.moveBoundaryNode' }])
  })

  it('double-clicking a boundary slot label requests a rename', () => {
    const scene = boundaryScene()
    const rename = vi.fn()
    const harness = interactionHarness(scene, { onBoundaryRenameRequest: rename })
    harness.fire('dblclick', 70, 132)
    expect(rename).toHaveBeenCalledWith('inputs', 'exposed', 70, 132)
  })
})

describe('node title double-click minimization', () => {
  it('reverses accepted selection minimization before redraw', () => {
    const scene = interactionScene()
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'title-toggle', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Title', nextOrdinal: 3,
        nodes: Object.fromEntries(scene.nodes.map((node) => [node.id, node.node])), links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: {
        n1: { position: { x: 10, y: 10 }, collapsed: true },
        n2: { position: { x: 220, y: 10 } },
      } } } },
    })
    expect(loaded.diagnostics).toEqual([])
    const store = new DocumentStore(loaded.document!, coreCommandRegistry())
    const harness = interactionHarness(scene, {
      dispatch: (invocation) => store.dispatch(invocation),
      nodeView: (node) => store.doc.view.graphs.g0?.nodes[node.id],
    })
    harness.controller.setSelection(['n1', 'n2'])
    for (const collapsed of [true, false, true]) {
      harness.fire('dblclick', 50, 15)
      expect(store.doc.view.graphs.g0!.nodes.n1!.collapsed === true).toBe(collapsed)
      expect(store.doc.view.graphs.g0!.nodes.n2!.collapsed === true).toBe(collapsed)
    }
    harness.controller.dispose()
  })

  it('minimizes or restores the selected nodes with one view command', () => {
    const scene = interactionScene()
    const harness = interactionHarness(scene)
    harness.controller.setSelection(['n1', 'n2'])
    harness.fire('dblclick', 50, 15)
    expect(harness.dispatched).toEqual([{
      command: 'view.setNodeCollapsed',
      params: { graphId: 'g0', nodeIds: ['n1', 'n2'], collapsed: true },
    }])

    const minimized = {
      ...scene,
      nodes: scene.nodes.map((node) => ({
        ...node,
        layout: { ...node.layout, minimized: true as const },
      })),
    }
    harness.swapScene(minimized)
    harness.fire('dblclick', 50, 15)
    expect(harness.dispatched.at(-1)).toEqual({
      command: 'view.setNodeCollapsed',
      params: { graphId: 'g0', nodeIds: ['n1', 'n2'], collapsed: false },
    })
  })

  it('minimizes a subgraph node from its title and enters it only from its mark', () => {
    const scene = interactionScene()
    const subgraph = { ...scene.nodes[0]!, isSubgraph: true }
    const open = vi.fn()
    const badgeClick = vi.fn()
    const harness = interactionHarness(
      { ...scene, nodes: [subgraph, ...scene.nodes.slice(1)] },
      { onOpenSubgraph: open, onBadgeClick: badgeClick },
      { n1: [SUBGRAPH_BADGE] },
    )
    harness.fire('dblclick', 50, 15)
    expect(open).not.toHaveBeenCalled()
    expect(harness.dispatched).toEqual([{
      command: 'view.setNodeCollapsed',
      params: { graphId: 'g0', nodeIds: ['n1'], collapsed: true },
    }])
    harness.fire('dblclick', 50, 40)
    expect(open).not.toHaveBeenCalled()

    // The mark fills this 20 px bar, so it sits 0 px from the right edge too: x 90..110; its target is the same 20 px.
    harness.fire('pointerdown', 91, 20)
    expect(badgeClick).not.toHaveBeenCalled()
    harness.fire('pointerup', 91, 20)
    expect(badgeClick).toHaveBeenCalledWith(subgraph, SUBGRAPH_BADGE, { x: 90, y: 10, width: 20, height: 20 })
    harness.fire('dblclick', 102, 20)
    expect(open).toHaveBeenCalledWith(subgraph)
    expect(harness.dispatched).toHaveLength(1)
  })

  it('drags a node from its subgraph mark without opening the panel', () => {
    const badgeClick = vi.fn()
    const harness = interactionHarness(interactionScene(), { onBadgeClick: badgeClick }, { n1: [SUBGRAPH_BADGE] })
    harness.fire('pointerdown', 92, 20, { buttons: 1 })
    harness.fire('pointermove', 112, 40, { buttons: 1 })
    harness.fire('pointerup', 112, 40)
    expect(badgeClick).not.toHaveBeenCalled()
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('toggles from the title-bar arrow for the selection, or for an unselected node alone', () => {
    const scene = interactionScene()
    const harness = interactionHarness(scene)
    const clickArrow = () => {
      harness.fire('pointerdown', 24, 20, { buttons: 1 })
      harness.fire('pointerup', 24, 20)
    }
    harness.controller.setSelection(['n2'])
    clickArrow()
    expect(harness.dispatched.at(-1)).toEqual({
      command: 'view.setNodeCollapsed',
      params: { graphId: 'g0', nodeIds: ['n1'], collapsed: true },
    })
    expect([...harness.controller.getSelection()]).toEqual(['n2'])

    // Any open node in the selection minimizes all of them.
    harness.swapScene({ ...scene, nodes: [{ ...scene.nodes[0]!, layout: { ...scene.nodes[0]!.layout, minimized: true as const } }, scene.nodes[1]!] })
    harness.controller.setSelection(['n1', 'n2'])
    clickArrow()
    expect(harness.dispatched.at(-1)).toEqual({
      command: 'view.setNodeCollapsed',
      params: { graphId: 'g0', nodeIds: ['n1', 'n2'], collapsed: true },
    })
    expect([...harness.controller.getSelection()]).toEqual(['n1', 'n2'])

    // Each click of a double-click already toggled; the double-click adds nothing.
    harness.fire('dblclick', 24, 20)
    expect(harness.dispatched).toHaveLength(2)
  })

  it('moves the node when the press on the arrow drags', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 24, 20, { buttons: 1 })
    harness.fire('pointermove', 44, 40, { buttons: 1 })
    harness.fire('pointerup', 44, 40)
    expect(harness.dispatched).toEqual([
      { command: 'node.move', params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } } },
    ])
  })

  it('takes no arrow click at the overview zoom', () => {
    const harness = interactionHarness(interactionScene())
    harness.setViewportTransform(0, 0, 0.25)
    // World (24, 20), the arrow's middle, at a quarter scale.
    harness.fire('pointerdown', 6, 5, { buttons: 1 })
    harness.fire('pointerup', 6, 5)
    expect(harness.dispatched).toEqual([])
  })

  it('does not minimize from a body double-click', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('dblclick', 50, 40)
    expect(harness.dispatched).toEqual([])
  })
})

describe('link double-click interaction', () => {
  const linkScene = (): Scene => {
    const scene = interactionScene() as any
    scene.links = [{
      id: 'l1', from: { kind: 'port', node: 'n1', port: 'out' }, to: { kind: 'port', node: 'n2', port: 'in' },
      x1: 100, y1: 100, x2: 200, y2: 100,
      fromType: { kind: 'concrete', name: 'IMAGE' }, toType: { kind: 'concrete', name: 'IMAGE' },
    }]
    return scene
  }

  it.each([false, true].flatMap((repeat) => [true, false].flatMap((entered) =>
    (['inputs', 'outputs'] as const).map((side) => ({ repeat, entered, side })),
  )))('wall wires offer the same bend gesture (repeat: $repeat, entered: $entered, side: $side)', ({ repeat, entered, side }) => {
      const sample = boundarySample(1)
      const detail = sample.graphs.detail!
      const document = { ...sample, graphs: { ...sample.graphs, root: { ...sample.graphs.root!,
        nodes: { ...sample.graphs.root!.nodes, first: { ...sample.graphs.root!.nodes.first!,
          ...(repeat ? { region: { kind: 'repeat' as const, countPort: '$times' } } : {}) } },
      }, detail: { ...detail,
        nodes: { ...detail.nodes, other: { ...detail.nodes.sample!, id: asNodeId('other') } },
      } }, view: { graphs: {
        root: { nodes: { first: { position: { x: 100, y: 100 }, frame: { open: true } },
          second: { position: { x: 1600, y: 800 } }, imageA: { position: { x: -800, y: 0 } },
          maskB: { position: { x: -800, y: 800 } }, sink: { position: { x: 1600, y: 100 } } } },
        detail: { nodes: { sample: { position: { x: 300, y: 100 } }, other: { position: { x: 700, y: 450 } } } },
      } } }
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: () => resolveBoundarySample }))
      const scene = () => buildScene({ document: store.doc, graphId: entered ? 'detail' : 'root',
        resolve: documentResolver(store.doc, resolveBoundarySample), tokens: defaultTokens,
        ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true } } : {}),
        measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
      const before = scene()
      const link = before.links.find((link) => link.boundaryBinding?.kind === 'port' &&
        link.boundaryBinding.port === (side === 'inputs' ? 'image' : 'result') &&
        (entered || link.source?.frameId === 'first'))!
      const x = (link.x1 + link.x2) / 2
      const y = (link.y1 + link.y2) / 2
      const harness = interactionHarness(before, { dispatch: (invocation) => {
        const result = store.dispatch(commandForScene(scene(), invocation, store.doc))
        expect(result.ok, JSON.stringify(result)).toBe(true)
        return result
      }, onLinkDoubleClick: (context) => {
        const outcome = store.dispatch(commandForScene(before, { command: 'reroute.insert', params: {
          graphId: before.graphId, linkId: context.linkId, position: context.position,
        } }, store.doc))
        expect(outcome.ok).toBe(true)
      } })
      harness.fire('pointerdown', x, y)
      harness.fire('pointerup', x, y)
      const body = store.doc.graphs.detail!
      const id = Object.keys(body.reroutes)[0]!
      expect(id).toBeDefined()
      const dot = scene().reroutes.find((dot) => (dot.source?.id ?? dot.id) === id)!
      expect(dot.typeName).toBe(side === 'inputs' ? 'IMAGE' : 'FLOAT')
      const originalPosition = store.doc.view.graphs.detail!.reroutes![id]!.position
      const built = scene()
      const panel = built.boundaryNodes.find((panel) => panel.side === side)
      const frame = built.nodes.find((node) => node.id === 'first')
      const wall = entered ? { x: panel!.x + panel!.layout.width / 2, y: panel!.y + panel!.layout.height / 2 }
        : { x: frame!.x + (side === 'inputs' ? 0 : frame!.layout.width), y: dot.y }
      expect(store.dispatch(commandForScene(built, { command: 'reroute.move', params: {
        graphId: built.graphId, positions: { [dot.id]: wall },
      } }, store.doc)).ok).toBe(true)
      const moved = scene().reroutes.find((entry) => (entry.source?.id ?? entry.id) === id)!
      if (entered) expect(side === 'inputs' ? moved.x > panel!.x + panel!.layout.width : moved.x < panel!.x).toBe(true)
      else expect(moved.x > frame!.x && moved.x < frame!.x + frame!.layout.width).toBe(true)
      expect(store.undo()).toBe(true)
      expect(store.doc.view.graphs.detail!.reroutes![id]!.position).toEqual(originalPosition)
      const copied = serializeSelection(store.doc, 'detail', { nodes: ['sample'], reroutes: [id] })!
      const paste = planClipboardPaste(store.doc, 'detail', copied, { x: 950, y: 650 })!
      expect(store.dispatch(paste.invocation).ok).toBe(true)
      expect(store.doc.graphs.detail!.reroutes[paste.rerouteIds[0]!]).toBeDefined()
      expect(Object.values(store.doc.graphs.detail!.links).some((link) => side === 'inputs'
        ? 'reroute' in link.from && link.from.reroute === paste.rerouteIds[0] && 'node' in link.to && link.to.node === paste.nodeIds[0]
        : 'node' in link.from && link.from.node === paste.nodeIds[0] && 'reroute' in link.to && link.to.reroute === paste.rerouteIds[0])).toBe(true)
      expect(store.undo()).toBe(true)
      const closed = store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'first', open: false } })
      expect(closed.ok).toBe(true)
      expect(buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolveBoundarySample),
        tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() }).reroutes).toHaveLength(0)
      expect(store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'first', open: true } }).ok).toBe(true)
      expect(store.dispatch({ command: 'view.setNodeSize', params: { graphId: 'root', nodeId: 'first', size: { width: 1200, height: 1000 } } }).ok).toBe(true)
      expect(store.doc.view.graphs.detail!.reroutes![id]!.position).toEqual(originalPosition)
      expect(scene().reroutes.find((entry) => (entry.source?.id ?? entry.id) === id)).toBeDefined()
      expect(store.undo()).toBe(true)
      expect(store.doc.view.graphs.root!.nodes.first!.frame?.open).toBe(true)
      expect(boundaryItems(body.boundary, side).find((item) => item.id === (side === 'inputs' ? 'image' : 'result'))?.binds)
        .toEqual({ ...link.boundaryBinding, viaReroute: id })
      expect(Object.values(body.links).map(({ from, to }) => ({ from, to }))).toEqual([
        side === 'inputs'
          ? { from: { reroute: id }, to: { node: 'sample', port: 'image' } }
          : { from: { node: 'sample', port: 'result' }, to: { reroute: id } },
      ])
      harness.swapScene(scene())
      const other = scene().nodes.find((node) => (node.source?.nodeId ?? node.id) === 'other')!
      const target = other.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === (side === 'inputs' ? 'image' : 'strength'))!
      const inputCount = boundaryItems(body.boundary, 'inputs').length
      harness.fire('pointermove', dot.x, dot.y)
      harness.fire('pointerdown', dot.x + REROUTE_SOCKET_OFFSET, dot.y)
      harness.fire('pointermove', other.x, other.y + target.y, { buttons: 1 })
      harness.fire('pointerup', other.x, other.y + target.y)
      expect(Object.values(store.doc.graphs.detail!.links).some((link) =>
        'reroute' in link.from && link.from.reroute === id && 'node' in link.to && link.to.node === 'other')).toBe(true)
      expect(boundaryItems(store.doc.graphs.detail!.boundary, 'inputs')).toHaveLength(inputCount)
      if (side === 'inputs') {
        expect(store.dispatch({ command: 'node.remove', params: { graphId: 'detail', nodeIds: ['sample'] } }).ok).toBe(true)
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'inputs').find((item) => item.id === 'image')?.binds)
          .toEqual({ kind: 'port', node: 'other', port: 'image', viaReroute: id })
        expect(scene().reroutes.find((dot) => (dot.source?.id ?? dot.id) === id)?.typeName).toBe('IMAGE')
        expect(store.undo()).toBe(true)
      }
      expect(store.undo()).toBe(true)
      if (!entered) {
        const count = boundaryItems(store.doc.graphs.detail!.boundary, 'outputs').length
        const built = scene()
        const frame = built.nodes.find((node) => node.id === 'first')!
        harness.swapScene(built)
        harness.fire('pointermove', dot.x, dot.y)
        harness.fire('pointerdown', dot.x + REROUTE_SOCKET_OFFSET, dot.y)
        harness.fire('pointermove', frame.x + frame.layout.width, frame.y + frame.layout.height - 30, { buttons: 1 })
        harness.fire('pointerup', frame.x + frame.layout.width, frame.y + frame.layout.height - 30)
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs')).toHaveLength(count + 1)
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs').at(-1)!.binds.viaReroute).toBe(id)
        expect(store.undo()).toBe(true)
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs')).toHaveLength(count)
      }
      if (side === 'inputs' && entered && !repeat) {
        const outputCount = boundaryItems(store.doc.graphs.detail!.boundary, 'outputs').length
        harness.swapScene(scene())
        const outputs = scene().boundaryNodes.find((panel) => panel.side === 'outputs')!
        const add = outputs.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
        harness.fire('pointermove', dot.x, dot.y)
        harness.fire('pointerdown', dot.x + REROUTE_SOCKET_OFFSET, dot.y)
        harness.fire('pointermove', outputs.x, outputs.y + add.y, { buttons: 1 })
        harness.fire('pointerup', outputs.x, outputs.y + add.y)
        const created = boundaryItems(store.doc.graphs.detail!.boundary, 'outputs').at(-1)!
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs')).toHaveLength(outputCount + 1)
        expect(created.binds.viaReroute).toBe(id)
        const outputWire = scene().links.find((link) => link.to.kind === 'boundary' && link.to.item === created.id)!
        expect(store.dispatch(commandForScene(scene(), { command: 'reroute.insert', params: {
          graphId: scene().graphId, linkId: outputWire.id, position: { x: 600, y: 350 },
        } }, store.doc)).ok).toBe(true)
        expect(deriveBoundarySchema(store.doc.graphs.detail!, resolveBoundarySample).diagnostics).toEqual([])
        expect(store.undo()).toBe(true)
        expect(store.dispatch({ command: 'reroute.remove', params: { graphId: 'detail', rerouteIds: [id] } }).ok).toBe(true)
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs').at(-1)!.binds)
          .toEqual({ kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' }, fromInput: 'image' })
        expect(scene().links.find((link) => link.to.kind === 'boundary' && link.to.item === created.id)?.from)
          .toEqual({ kind: 'boundary', side: 'inputs', item: 'image' })
        const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
        const wired = { ...reopened, graphs: { ...reopened.graphs, root: { ...reopened.graphs.root!, links: {
          feed: { id: 'feed', from: { node: 'imageA', port: 'image' }, to: { node: 'first', port: 'image' } },
          consume: { id: 'consume', from: { node: 'first', port: created.id }, to: { node: 'second', port: 'image' } },
        } } } } as unknown as WorkflowDocument
        const run = compile({ document: wired, revision: 1, resolve: resolveBoundarySample,
          scope: { kind: 'full' }, connection: 'bend' as never, schemaHash: 'sample' })
        expect(run.ok, JSON.stringify(run)).toBe(true)
        if (run.ok) expect(run.artifact.prompt['second.sample']!.inputs.image).toEqual(['imageA', 0])
        const direct = scene().links.find((link) => link.to.kind === 'boundary' && link.to.item === created.id)!
        const rebend = store.dispatch(commandForScene(scene(), { command: 'reroute.insert', params: {
          graphId: scene().graphId, linkId: direct.id, position: { x: 600, y: 350 },
        } }, store.doc))
        expect(rebend.ok, JSON.stringify(rebend)).toBe(true)
        const nextId = Object.keys(store.doc.graphs.detail!.reroutes)[0]!
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs').at(-1)!.binds.viaReroute).toBe(nextId)
        for (const flattenDoc of [wired, { ...wired, graphs: { ...wired.graphs, detail: store.doc.graphs.detail! } }]) {
          const body = flattenDoc.graphs.detail!
          const parent = flattenDoc.graphs.root!
          const plan = planFlattenBoundaryRoutes(body, documentResolver(flattenDoc, resolveBoundarySample), parent.nodes.first!, parent)
          const flattened = new DocumentStore(flattenDoc, coreCommandRegistry(), 200, undefined,
            () => ({ kind: 'initial', schemaResolverFor: () => resolveBoundarySample }))
          const result = flattened.dispatch({ command: 'subgraph.flatten', params: {
            graphId: 'root', instancePath: [], nodeId: 'first', placementCenter: { x: 200, y: 200 },
            resolvedGeometry: {
              occurrence: { id: 'first', kind: 'node', x: 100, y: 100, width: 200, height: 200 },
              body: [
                ...Object.keys(body.nodes).map((id, index) => ({ id, kind: 'node', x: index * 250, y: 100, width: 200, height: 500 })),
                ...Object.keys(body.reroutes).map((id) => ({ id, kind: 'reroute', x: -150, y: 130, width: 0, height: 0 })),
              ],
            }, ...plan,
            selectionFingerprint: lifecycleFlattenFingerprint(flattenDoc, 'root', 'first', {
              boundaryPlan: plan.boundaryPlan, statePlan: plan.statePlan, schemaPlanDigest: plan.schemaPlanDigest,
            }),
          } as unknown as Json })
          expect(result.ok, JSON.stringify(result)).toBe(true)
          const prompt = compile({ document: flattened.doc, revision: 1, resolve: resolveBoundarySample,
            scope: { kind: 'full' }, connection: 'bend' as never, schemaHash: 'sample' })
          expect(prompt.ok, JSON.stringify(prompt)).toBe(true)
          if (prompt.ok) expect(prompt.artifact.prompt['second.sample']!.inputs.image).toEqual(['imageA', 0])
          expect(Object.keys(flattened.doc.graphs.root!.reroutes)).toHaveLength(Object.keys(body.reroutes).length)
          expect(flattened.undo()).toBe(true)
          expect(flattened.doc.graphs.root!.links).toEqual(parent.links)
        }
        expect(store.dispatch({ command: 'reroute.remove', params: { graphId: 'detail', rerouteIds: [nextId] } }).ok).toBe(true)
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs').at(-1)!.binds)
          .toEqual({ kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' }, fromInput: 'image' })
        const genericResolve = (type: string): NodeSchema | undefined => {
          const schema = resolveBoundarySample(type)
          return type !== 'Boundary sample' || schema === undefined ? schema : { ...schema, body: schema.body.map((row) =>
            row.kind === 'input' && row.id === 'image' ? { ...row, type: { kind: 'variable', templateId: 'T' } } : row) }
        }
        const typed = { ...wired, graphs: { ...wired.graphs, detail: store.doc.graphs.detail!, root: {
          ...wired.graphs.root!, links: { ...wired.graphs.root!.links,
            feed: { ...wired.graphs.root!.links.feed!, from: { node: asNodeId('maskB'), port: asPortId('mask') } },
          },
        } } }
        for (const graphId of ['root', 'detail']) {
          const built = buildScene({ document: typed, graphId, resolve: documentResolver(typed, genericResolve),
            tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
            ...(graphId === 'detail' ? { occurrence: { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true } } : {}),
          })
          expect(built.links.find((link) => link.boundaryBinding?.kind === 'unbound' &&
            link.boundaryBinding.fromInput === 'image')?.typeName).toBe('MASK')
        }
        const detached = scene().links.find((link) => link.to.kind === 'boundary' && link.to.item === created.id)!
        expect(store.dispatch(commandForScene(scene(), { command: 'link.disconnect', params: {
          graphId: scene().graphId, linkId: detached.id,
        } }, store.doc)).ok).toBe(true)
        expect(boundaryItems(store.doc.graphs.detail!.boundary, 'outputs')).toHaveLength(outputCount)
        expect(store.undo()).toBe(true)
        expect(store.undo()).toBe(true)
        expect(store.undo()).toBe(true)
        expect(store.undo()).toBe(true)
        expect(store.undo()).toBe(true)
      }
      expect(store.dispatch({ command: 'reroute.remove', params: { graphId: 'detail', rerouteIds: [id] } }).ok).toBe(true)
      expect(store.doc.graphs.detail!.boundary).toEqual(document.graphs.detail!.boundary)
      expect(store.doc.graphs.detail!.links).toEqual({})
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.detail!.reroutes[id]).toBeDefined()
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.detail!.boundary).toEqual(document.graphs.detail!.boundary)
      expect(store.doc.graphs.detail!.reroutes).toEqual({})
      expect(store.redo()).toBe(true)
      for (const deletion of [
        { command: 'graph.deleteItems', params: { graphId: 'detail', rerouteIds: [id] } },
        { command: 'link.disconnect', params: { graphId: 'detail', linkId: Object.keys(body.links)[0]! } },
        { command: 'boundary.unbind', params: { graphId: 'detail', side,
          itemId: side === 'inputs' ? 'image' : 'result', ...link.boundaryBinding, viaReroute: id } },
      ] as CommandInvocation[]) {
        expect(store.dispatch(deletion).ok).toBe(true)
        expect(store.doc.graphs.detail!.reroutes).toEqual({})
        expect(store.doc.graphs.detail!.links).toEqual({})
        expect(scene().reroutes).toHaveLength(0)
        expect(store.undo()).toBe(true)
        expect(store.doc.graphs.detail!.reroutes[id]).toBeDefined()
        expect(scene().reroutes.find((dot) => (dot.source?.id ?? dot.id) === id)?.typeName)
          .toBe(side === 'inputs' ? 'IMAGE' : 'FLOAT')
      }
      harness.controller.dispose()
  })

  it('linked wall bends keep the type supplied to each use', () => {
    const wires = JSON.parse(readFileSync(new URL('../../core/test/fixtures/flow_schemas.json', import.meta.url), 'utf8')) as Record<string, DinksterWireSchema>
    const onlyIf = parseDinksterSchema('dinkster.utilities.only_if', wires['dinkster.utilities.only_if']!).schema!
    const sample = boundarySample(1)
    const body = { ...sample.graphs.detail!,
      nodes: { sample: { id: asNodeId('sample'), type: onlyIf.type, values: { condition: true } } },
      reroutes: { bend: { id: 'bend' as never } },
      links: { inner: { id: 'inner' as never, from: { reroute: 'bend' as never }, to: { node: asNodeId('sample'), port: asPortId('value') } } },
      boundary: boundaryOf([{ id: 'value', binds: { kind: 'port', node: asNodeId('sample'), port: asPortId('value'), viaReroute: 'bend' as never } }], [
        { id: 'result', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' }, viaReroute: 'bend' as never } },
      ]),
    }
    const document = { ...sample, graphs: { ...sample.graphs, detail: body, root: { ...sample.graphs.root!, links: {
      image: { id: 'image' as never, from: { node: asNodeId('imageA'), port: asPortId('image') }, to: { node: asNodeId('first'), port: asPortId('value') } },
      mask: { id: 'mask' as never, from: { node: asNodeId('maskB'), port: asPortId('mask') }, to: { node: asNodeId('second'), port: asPortId('value') } },
    } } } }
    const resolver = documentResolver(document, (type) => type === onlyIf.type ? onlyIf : resolveBoundarySample(type))
    const solved = buildScene({ document, graphId: 'root', resolve: resolver, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
    for (const [id, name] of [['first', 'IMAGE'], ['second', 'MASK']]) {
      expect(solved.nodes.find((node) => node.id === id)!.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'result')!.type)
        .toEqual({ kind: 'concrete', name })
    }
  })

  it('a midpoint click opens the link menu with the double-click payload', () => {
    const onLinkDoubleClick = vi.fn()
    const harness = interactionHarness(linkScene(), { onLinkDoubleClick })
    harness.fire('pointerdown', 150, 100)
    harness.fire('pointerup', 150, 100)
    expect(onLinkDoubleClick).toHaveBeenCalledWith(expect.objectContaining({
      linkId: 'l1', position: { x: 150, y: 100 },
      fixedFrom: { node: 'n1', port: 'out' }, fixedInto: { node: 'n2', port: 'in' },
    }), 150, 100)
  })

  it('a non-midpoint link click selects and describes the link', () => {
    const onLinkDoubleClick = vi.fn()
    const onLinkClick = vi.fn()
    const harness = interactionHarness(linkScene(), { onLinkDoubleClick, onLinkClick })
    harness.fire('pointerdown', 120, 100)
    harness.fire('pointerup', 120, 100)
    expect(harness.controller.getLinkSelection()).toEqual(new Set(['l1']))
    expect(onLinkClick).toHaveBeenCalledWith(expect.objectContaining({ id: 'l1' }), 120, 100)
    expect(onLinkDoubleClick).not.toHaveBeenCalled()
  })

  it('Ctrl, Meta, Shift, and Alt midpoint clicks keep selection-only semantics', () => {
    for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey'] as const) {
      const onLinkDoubleClick = vi.fn()
      const harness = interactionHarness(linkScene(), { onLinkDoubleClick })
      harness.fire('pointerdown', 150, 100, { [modifier]: true })
      harness.fire('pointerup', 150, 100, { [modifier]: true })
      expect(onLinkDoubleClick, modifier).not.toHaveBeenCalled()
    }
  })

  it('a midpoint press exceeding the drag threshold does not open the menu', () => {
    const onLinkDoubleClick = vi.fn()
    const harness = interactionHarness(linkScene(), { onLinkDoubleClick })
    harness.fire('pointerdown', 150, 100)
    harness.fire('pointermove', 155, 100)
    harness.fire('pointerup', 155, 100)
    expect(onLinkDoubleClick).not.toHaveBeenCalled()
  })

  it('a midpoint click resolves the current link and release position after scene churn', () => {
    const onLinkDoubleClick = vi.fn()
    const harness = interactionHarness(linkScene(), { onLinkDoubleClick })
    harness.fire('pointerdown', 150, 100)
    const rebuilt = linkScene() as any
    rebuilt.links[0].from = { kind: 'reroute', reroute: 'r1' }
    harness.replaceScene(rebuilt)
    harness.fire('pointermove', 152, 101)
    harness.fire('pointerup', 152, 101)
    expect(onLinkDoubleClick).toHaveBeenCalledWith(expect.objectContaining({
      position: { x: 152, y: 101 },
      fixedFrom: { reroute: 'r1' },
    }), 152, 101)
  })

  it('net delivery noodles open no splice menu on midpoint click or double-click', () => {
    const scene = linkScene() as any
    scene.links[0] = { ...scene.links[0], id: 'net100:0', netId: 'net100', netName: 'latents' }
    const onLinkDoubleClick = vi.fn()
    const harness = interactionHarness(scene, { onLinkDoubleClick })
    // A midpoint click still selects the noodle, like any curve click.
    harness.fire('pointerdown', 150, 100)
    harness.fire('pointerup', 150, 100)
    expect(harness.controller.getLinkSelection()).toEqual(new Set(['net100:0']))
    expect(onLinkDoubleClick).not.toHaveBeenCalled()
    harness.fire('dblclick', 150, 100)
    expect(onLinkDoubleClick).not.toHaveBeenCalled()
  })

  it('a midpoint click whose link vanished during scene churn opens nothing', () => {
    const onLinkDoubleClick = vi.fn()
    const harness = interactionHarness(linkScene(), { onLinkDoubleClick })
    harness.fire('pointerdown', 150, 100)
    const rebuilt = linkScene() as any
    rebuilt.links = []
    harness.replaceScene(rebuilt)
    harness.fire('pointerup', 150, 100)
    expect(onLinkDoubleClick).not.toHaveBeenCalled()
  })

  it('double-clicking anywhere on a link still emits splice context', () => {
    const onLinkDoubleClick = vi.fn()
    const harness = interactionHarness(linkScene(), { onLinkDoubleClick })
    harness.fire('dblclick', 120, 100)
    expect(harness.dispatched).toEqual([])
    expect(onLinkDoubleClick).toHaveBeenCalledWith(expect.objectContaining({
      linkId: 'l1', position: { x: 120, y: 100 },
      fixedFrom: { node: 'n1', port: 'out' }, fixedInto: { node: 'n2', port: 'in' },
    }), 120, 100)
  })
})

describe('selection toolbox double-click isolation', () => {
  it('swallows separator clicks without invoking an action or canvas gesture', () => {
    const action = vi.fn()
    const preventDefault = vi.fn()
    const toolbox: ToolboxLayout = {
      x: 300,
      y: 200,
      width: 80,
      height: 40,
      rows: [{
        x: 305,
        y: 206,
        width: 70,
        height: 28,
        panel: { x: 300, y: 200, width: 80, height: 40 },
        entries: [{ kind: 'separator', x: 339, y: 212, width: 1, height: 16.8 }],
      }],
      buttons: [],
    }
    const harness = interactionHarness(interactionScene(), { onToolboxAction: action }, {}, toolbox)
    harness.fire('pointerdown', 339.5, 220, { preventDefault })
    expect(action).not.toHaveBeenCalled()
    expect(harness.dispatched).toEqual([])
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(harness.setPointerCapture).not.toHaveBeenCalled()
  })

  it('swallows disabled button clicks without invoking the host action', () => {
    const action = vi.fn()
    const toolbox: ToolboxLayout = {
      x: 300,
      y: 200,
      width: 80,
      height: 32,
      rows: [],
      buttons: [{
        button: { id: 'core.queueBetween', label: 'Execute between', disabled: true },
        x: 305,
        y: 205,
        size: 22,
      }],
    }
    const harness = interactionHarness(interactionScene(), { onToolboxAction: action }, {}, toolbox)
    harness.fire('pointerdown', 310, 210)
    expect(action).not.toHaveBeenCalled()
    expect(harness.dispatched).toEqual([])
  })

  it('never leaks a toolbox double-click after its first action removes the toolbox', () => {
    const palette = vi.fn()
    const preventDefault = vi.fn()
    let toolbox: ToolboxLayout | undefined = {
      x: 300,
      y: 200,
      width: 80,
      height: 32,
      rows: [],
      buttons: [{
        button: { id: 'core.mode.bypassed', label: 'Bypass' },
        x: 305,
        y: 205,
        size: 22,
      }],
    }
    const harness = interactionHarness(
      interactionScene(),
      {
        onOpenPalette: palette,
        onToolboxAction: () => { toolbox = undefined },
      },
      {},
      () => toolbox,
    )
    harness.fire('pointerdown', 310, 210, { timeStamp: 100 })
    expect(toolbox).toBeUndefined()
    harness.fire('dblclick', 310, 210, { preventDefault, timeStamp: 300 })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(palette).not.toHaveBeenCalled()
  })
})

describe('authorable net views', () => {
  const netViewScene = (): Scene => ({
    ...interactionScene(),
    netStubs: [{
      id: '["netView","net1","sink","n2","in0",[]]',
      netId: 'net1',
      name: 'latents',
      role: 'sink',
      nodeId: 'n2',
      portId: 'in0',
      pinX: 620,
      pinY: 200,
      x: 500,
      y: 420,
      width: 80,
      height: 18,
      authored: true,
    }],
  })

  it('selects and moves a Get view through one selection.move command', () => {
    const harness = interactionHarness(netViewScene())
    harness.fire('pointerdown', 540, 429)
    expect([...harness.controller.getNetViewSelection()]).toEqual(['["netView","net1","sink","n2","in0",[]]'])
    harness.fire('pointermove', 570, 459)
    harness.fire('pointerup', 570, 459)
    expect(harness.dispatched).toEqual([{
      command: 'selection.move',
      params: {
        graphId: 'g0',
        nodes: {},
        netViews: [{
          netId: 'net1',
          role: 'sink',
          to: { node: 'n2', port: 'in0' },
          position: { x: 530, y: 450 },
        }],
      },
    }])
  })

  it('includes net views in marquee and select-all selection', () => {
    const harness = interactionHarness(netViewScene())
    harness.fire('pointerdown', 490, 410, { ctrlKey: true })
    harness.fire('pointermove', 590, 450, { ctrlKey: true })
    harness.fire('pointerup', 590, 450, { ctrlKey: true })
    expect(harness.controller.getNetViewSelection().size).toBe(1)
    harness.controller.setSelection([])
    harness.controller.selectAll()
    expect(harness.controller.getNetViewSelection().size).toBe(1)
  })

  it('preserves a selected net view while panning empty canvas', () => {
    const harness = interactionHarness(netViewScene())
    harness.fire('pointerdown', 540, 429)
    harness.fire('pointerup', 540, 429)
    harness.fire('pointerdown', 900, 700)
    harness.fire('pointermove', 920, 720)
    harness.fire('pointerup', 920, 720)
    expect(harness.controller.getNetViewSelection().size).toBe(1)
  })

  it('clears a selected net view when context-click replaces selection', () => {
    const harness = interactionHarness(netViewScene())
    harness.fire('pointerdown', 540, 429)
    harness.fire('pointerup', 540, 429)
    harness.fire('contextmenu', 50, 15, { button: 2 })
    expect(harness.controller.getSelection()).toEqual(new Set(['n1']))
    expect(harness.controller.getNetViewSelection()).toEqual(new Set())
  })
})

describe('net delivery gestures', () => {
  const FLOAT = { kind: 'concrete', name: 'FLOAT' }

  // n1.out feeds net netA into n2.in. n3 offers both pin directions so it
  // can serve as the drop target for sink moves (in) and source moves (out).
  const netScene = (hidden = false): Scene => {
    const scene = interactionScene() as any
    scene.nodes[0].layout.pins = [
      { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
    ]
    scene.nodes[1].layout.pins = [
      { portId: 'in', address: { port: 'in' }, direction: 'in', y: 24, type: FLOAT },
    ]
    scene.nodes.push({
      id: 'n3', x: 390, y: 10, node: { id: 'n3', type: 'Numeric', values: {} },
      layout: {
        width: 100, height: 44, headerHeight: 20, rows: [], title: 'n3',
        pins: [
          { portId: 'in', address: { port: 'in' }, direction: 'in', y: 24, type: FLOAT },
          { portId: 'out', address: { port: 'out' }, direction: 'out', y: 22, type: FLOAT },
        ],
      },
    })
    scene.links = [{
      id: 'netA:0', netId: 'netA', netName: 'feed',
      from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n2', port: 'in' },
      x1: 110, y1: 32, x2: 200, y2: 34, typeName: 'FLOAT',
      ...(hidden ? { hidden: true } : {}),
    }]
    return scene
  }

  it.each([{ state: 'expanded', hidden: false }, { state: 'collapsed', hidden: true }])(
    'dragging a $state net sink onto another input moves the membership in one batch',
    ({ hidden }) => {
      const harness = interactionHarness(netScene(hidden))
      harness.fire('pointerdown', 200, 34)
      harness.fire('pointermove', 390, 34)
      harness.fire('pointerup', 390, 34)
      expect(harness.dispatched).toEqual([{
        command: 'batch',
        params: { invocations: [
          { command: 'net.connectInput', params: { graphId: 'g0', netId: 'netA', to: { node: 'n3', port: 'in' } } },
          { command: 'net.disconnectInput', params: { graphId: 'g0', to: { node: 'n2', port: 'in' } } },
          { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
        ] },
      }])
    },
  )

  it('dropping a net sink on moved empty canvas detaches that sink only', () => {
    const harness = interactionHarness(netScene())
    harness.fire('pointerdown', 200, 34)
    harness.fire('pointermove', 700, 300)
    harness.fire('pointerup', 700, 300)
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'net.disconnectInput', params: { graphId: 'g0', to: { node: 'n2', port: 'in' } } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
      ] },
    }])
  })

  it('dropping a net sink on a reroute detaches the sink and connects an ordinary link from the net source', () => {
    const harness = interactionHarness(netScene())
    harness.fire('pointerdown', 200, 34)
    harness.fire('pointermove', 400, 100)
    harness.fire('pointerup', 400, 100)
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'net.disconnectInput', params: { graphId: 'g0', to: { node: 'n2', port: 'in' } } },
        { command: 'link.connect', params: { graphId: 'g0', from: { node: 'n1', port: 'out' }, to: { reroute: 'r1' } } },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2' } },
      ] },
    }])
  })

  it('releasing a net sink back on its own pin dispatches nothing', () => {
    const harness = interactionHarness(netScene())
    harness.fire('pointerdown', 200, 34)
    harness.fire('pointermove', 210, 40)
    harness.fire('pointermove', 200, 34)
    harness.fire('pointerup', 200, 34)
    expect(harness.dispatched).toEqual([])
  })

  it('Shift-grabbing a net source re-points the net via net.setSource', () => {
    const harness = interactionHarness(netScene())
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 490, 32, { shiftKey: true })
    harness.fire('pointerup', 490, 32, { shiftKey: true })
    expect(harness.dispatched).toEqual([{
      command: 'net.setSource',
      params: { graphId: 'g0', netId: 'netA', source: { node: 'n3', port: 'out' } },
    }])
  })

  it('Shift-moving a mixed doc-link and net fan-out re-sources both in one batch', () => {
    const scene = netScene() as any
    scene.nodes.push({
      id: 'n4', x: 200, y: 200, node: { id: 'n4', type: 'Numeric', values: {} },
      layout: {
        width: 100, height: 44, headerHeight: 20, rows: [], title: 'n4',
        pins: [{ portId: 'in', address: { port: 'in' }, direction: 'in', y: 24, type: FLOAT }],
      },
    })
    scene.links = [...scene.links, {
      id: 'l1',
      from: { kind: 'port', node: 'n1', port: 'out' },
      to: { kind: 'port', node: 'n4', port: 'in' },
      x1: 110, y1: 32, x2: 200, y2: 224, typeName: 'FLOAT',
    }]
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 490, 32, { shiftKey: true })
    harness.fire('pointerup', 490, 32, { shiftKey: true })
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: { invocations: [
        { command: 'link.rewireSource', params: { graphId: 'g0', linkIds: ['l1'], from: { node: 'n3', port: 'out' } } },
        { command: 'net.setSource', params: { graphId: 'g0', netId: 'netA', source: { node: 'n3', port: 'out' } } },
      ] },
    }])
  })

  it('Shift-moving an all-net fan-out onto empty canvas dispatches nothing: a net always keeps a source', () => {
    const harness = interactionHarness(netScene())
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 700, 300, { shiftKey: true })
    harness.fire('pointerup', 700, 300, { shiftKey: true })
    expect(harness.dispatched).toEqual([])
  })

  it('a fan-out carrying net membership refuses a reroute as its new source', () => {
    const harness = interactionHarness(netScene())
    harness.fire('pointerdown', 110, 32, { shiftKey: true })
    harness.fire('pointermove', 400, 100, { shiftKey: true })
    harness.fire('pointerup', 400, 100, { shiftKey: true })
    expect(harness.dispatched).toEqual([])
  })

  it('pruneSelection drops a delivery selected before its net collapsed', () => {
    const harness = interactionHarness(netScene())
    harness.controller.setSelection([], ['netA:0'])
    expect([...harness.controller.getLinkSelection()]).toEqual(['netA:0'])
    // Collapsing keeps the delivery in the scene but flags it hidden; the
    // stale selection must not survive, or Delete would disconnect an
    // invisible link.
    harness.replaceScene(netScene(true))
    harness.controller.pruneSelection()
    expect([...harness.controller.getLinkSelection()]).toEqual([])
  })
})

describe('two-finger touch navigation', () => {
  const touch = { pointerType: 'touch', buttons: 1 }
  const setViewportMock = (harness: ReturnType<typeof interactionHarness>) =>
    harness.renderer.setViewport as unknown as ReturnType<typeof vi.fn>

  it('pinching apart zooms about the finger midpoint', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fire('pointermove', 300, 100, { ...touch, pointerId: 2 })
    expect(setViewportMock(harness).mock.calls).toEqual([[{ x: -100, y: -100, scale: 2 }]])
    expect(harness.dispatched).toEqual([])
  })

  it('a second finger cancels a one-finger touch drag instead of committing it', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.enablePointerTrace()
    harness.fire('pointerdown', 60, 15, { ...touch, pointerId: 1 })
    harness.fire('pointermove', 80, 35, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 300, 300, { ...touch, pointerId: 2 })
    harness.fire('pointermove', 320, 300, { ...touch, pointerId: 2 })
    expect(setViewportMock(harness)).toHaveBeenCalledTimes(1)
    harness.fire('pointerup', 80, 35, { pointerType: 'touch', pointerId: 1 })
    harness.fire('pointerup', 320, 300, { pointerType: 'touch', pointerId: 2 })
    // The interrupted node drag never dispatches: cancelled, not committed.
    expect(harness.dispatched).toEqual([])
    const gestures = harness.controller.dumpPointerTrace().filter((entry) => 'gestureKind' in entry)
    expect(gestures[0]).toMatchObject({ gestureKind: 'node', event: 'start' })
    expect(gestures[1]).toMatchObject({ gestureKind: 'node', event: 'cancel', reason: 'touch-nav-takeover' })
    expect(gestures[2]).toMatchObject({ gestureKind: 'touch-nav', event: 'start', reason: 'pointerdown' })
    expect(gestures[3]).toMatchObject({ gestureKind: 'touch-nav', event: 'commit', reason: 'pointerup' })
  })

  it('lifting a participant ends navigation; a new second touch re-pairs', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fire('pointerup', 200, 100, { pointerType: 'touch', pointerId: 2 })
    // The remaining finger is inert until a new second touch re-pairs.
    harness.fire('pointermove', 150, 150, { ...touch, pointerId: 1 })
    expect(setViewportMock(harness)).not.toHaveBeenCalled()
    harness.fire('pointerdown', 250, 150, { ...touch, pointerId: 3 })
    harness.fire('pointermove', 350, 150, { ...touch, pointerId: 3 })
    expect(setViewportMock(harness)).toHaveBeenCalledTimes(1)
    expect(harness.dispatched).toEqual([])
  })

  it('touches never interrupt a mouse-owned gesture', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse', pointerId: 1 })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse', pointerId: 1 })
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 2 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 3 })
    harness.fire('pointermove', 300, 100, { ...touch, pointerId: 3 })
    expect(setViewportMock(harness)).not.toHaveBeenCalled()
    harness.fire('pointerup', 50, 35, { pointerType: 'mouse', pointerId: 1 })
    expect(harness.dispatched).toEqual([{
      command: 'node.move',
      params: { graphId: 'g0', positions: { n1: { x: 30, y: 30 } } },
    }])
  })

  it('extra fingers during navigation are inert', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fire('pointerdown', 50, 50, { ...touch, pointerId: 3 })
    harness.fire('pointermove', 60, 60, { ...touch, pointerId: 3 })
    expect(setViewportMock(harness)).not.toHaveBeenCalled()
    harness.fire('pointerup', 60, 60, { pointerType: 'touch', pointerId: 3 })
    // Navigation survives the extra finger's lift.
    harness.fire('pointermove', 300, 100, { ...touch, pointerId: 2 })
    expect(setViewportMock(harness).mock.calls).toEqual([[{ x: -100, y: -100, scale: 2 }]])
    expect(harness.dispatched).toEqual([])
  })

  it('a mouse press during navigation is swallowed', () => {
    const harness = interactionHarness(interactionScene())
    const preventDefault = vi.fn()
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fire('pointerdown', 30, 15, { buttons: 1, pointerType: 'mouse', pointerId: 4, preventDefault })
    harness.fire('pointermove', 50, 35, { buttons: 1, pointerType: 'mouse', pointerId: 4 })
    harness.fire('pointerup', 50, 35, { pointerType: 'mouse', pointerId: 4 })
    expect(harness.dispatched).toEqual([])
    expect(preventDefault).toHaveBeenCalled()
    // Navigation is still live afterwards.
    harness.fire('pointermove', 300, 100, { ...touch, pointerId: 2 })
    expect(setViewportMock(harness)).toHaveBeenCalledTimes(1)
  })

  it('context menu and double click are inert during navigation', () => {
    const menu = vi.fn()
    const palette = vi.fn()
    const harness = interactionHarness(interactionScene(), { onContextMenu: menu, onOpenPalette: palette })
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fire('contextmenu', 30, 15, { button: 2 })
    harness.fire('dblclick', 300, 300)
    expect(menu).not.toHaveBeenCalled()
    expect(palette).not.toHaveBeenCalled()
    // Navigation is still live afterwards.
    harness.fire('pointermove', 300, 100, { ...touch, pointerId: 2 })
    expect(setViewportMock(harness)).toHaveBeenCalledTimes(1)
  })

  it('unexpected capture loss of a participant cancels navigation; the survivor re-pairs', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.enablePointerTrace()
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fire('lostpointercapture', 0, 0, { pointerId: 2 })
    harness.fire('pointermove', 150, 150, { ...touch, pointerId: 1 })
    expect(setViewportMock(harness)).not.toHaveBeenCalled()
    expect(harness.controller.dumpPointerTrace()).toEqual(expect.arrayContaining([
      expect.objectContaining({ gestureKind: 'touch-nav', event: 'cancel', reason: 'lostpointercapture-cancel' }),
    ]))
    // The lost finger's entry is gone; the survivor re-pairs with a new touch.
    harness.fire('pointerdown', 250, 150, { ...touch, pointerId: 3 })
    harness.fire('pointermove', 350, 150, { ...touch, pointerId: 3 })
    expect(setViewportMock(harness)).toHaveBeenCalledTimes(1)
  })

  it('a participant pointercancel ends navigation without committing', () => {
    const harness = interactionHarness(interactionScene())
    harness.controller.enablePointerTrace()
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fire('pointercancel', 200, 100, { pointerType: 'touch', pointerId: 2 })
    harness.fire('pointermove', 150, 150, { ...touch, pointerId: 1 })
    expect(setViewportMock(harness)).not.toHaveBeenCalled()
    expect(harness.controller.dumpPointerTrace()).toEqual(expect.arrayContaining([
      expect.objectContaining({ gestureKind: 'touch-nav', event: 'cancel', reason: 'pointercancel-cancel' }),
    ]))
  })

  it('window blur drops all touch tracking; a fresh pair navigates cleanly', () => {
    const harness = interactionHarness(interactionScene())
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 1 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 2 })
    harness.fireWindow('blur')
    harness.fire('pointermove', 150, 150, { ...touch, pointerId: 1 })
    expect(setViewportMock(harness)).not.toHaveBeenCalled()
    // Stale entries were cleared: exactly two fresh touches pair again.
    harness.fire('pointerdown', 100, 100, { ...touch, pointerId: 5 })
    harness.fire('pointerdown', 200, 100, { ...touch, pointerId: 6 })
    harness.fire('pointermove', 300, 100, { ...touch, pointerId: 6 })
    expect(setViewportMock(harness)).toHaveBeenCalledTimes(1)
  })
})

describe('a wire dragged from the Inputs panel to a field', () => {
  const int = { kind: 'concrete', name: 'INT' } as const
  const image = { kind: 'concrete', name: 'IMAGE' } as const
  const blur: NodeSchema = {
    type: 'Blur', displayName: 'Blur', category: 'test', source: 'v3', isOutputNode: true,
    body: [
      { kind: 'input', id: 'image', type: image, optional: false },
      { kind: 'input', id: 'radius', type: int, optional: false, widget: { widgetType: 'INT', options: {}, default: 4 } },
      { kind: 'output', id: 'IMAGE', type: image },
    ],
  }
  const document = (): WorkflowDocument => ({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'inputs-panel-field', root: 'g0',
    graphs: {
      g0: { id: 'g0', name: 'Root', nextOrdinal: 5, nodes: { s: { id: 's', type: '#sub', values: {} } }, links: {}, nets: {}, reroutes: {} },
      sub: {
        id: 'sub', name: 'Soften', nextOrdinal: 5, links: {}, nets: {}, reroutes: {},
        nodes: { blur: { id: 'blur', type: 'Blur', values: { radius: 6 } } },
        boundary: boundaryOf([], []),
      },
    },
    view: { graphs: { sub: { nodes: { blur: { position: { x: 300, y: 100 } } } } } },
  } as unknown as WorkflowDocument)
  const resolve = (type: string) => (type === 'Blur' ? blur : undefined)
  const sceneOf = (doc: WorkflowDocument) => buildScene({
    document: doc, graphId: 'sub', resolve: documentResolver(doc, resolve), tokens: defaultTokens,
    measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
  })

  it('gives the subgraph node a field, with the wire drawn', () => {
    const store = new DocumentStore(document(), coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const scene = sceneOf(store.doc)
    const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    const slot = panel.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
    const node = scene.nodes.find((candidate) => candidate.id === 'blur')!
    const field = node.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'radius')!
    const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(invocation) })
    harness.fire('pointerdown', panel.x + panel.layout.width, panel.y + slot.y)
    harness.fire('pointermove', node.x + 40, node.y + field.y)
    harness.fire('pointermove', node.x, node.y + field.y)
    harness.fire('pointerup', node.x, node.y + field.y)

    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([{ kind: 'input', id: 'radius', binds: { kind: 'port', node: 'blur', port: 'radius' }, promoted: true }])
    const derived = deriveBoundarySchema(store.doc.graphs.sub!, documentResolver(store.doc, resolve)).schema
    expect(derived?.body.find((item) => item.kind === 'input' && item.id === 'radius')).toMatchObject({ widget: { widgetType: 'INT', default: 6 } })
    expect(sceneOf(store.doc).links.filter((link) => link.boundary === true).map((link) => link.to))
      .toEqual([{ kind: 'port', node: 'blur', port: 'radius' }])
  })

  it('draws a field shown without its wire with no wire or pin and the subgraph mark, until a wire is dragged to it', () => {
    const store = new DocumentStore(document(), coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    expect(store.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'blur', port: 'radius' } }).ok).toBe(true)
    const hidden = sceneOf(store.doc)
    const panel = hidden.boundaryNodes.find((node) => node.side === 'inputs')!
    const markOf = (rows: readonly LayoutRow[]) => {
      const row = rows.find((candidate) => candidate.kind === 'widget' && candidate.address.port === 'radius')
      return row?.kind === 'widget' ? row.subgraphMark : undefined
    }
    const blurNode = (scene: Scene) => scene.nodes.find((candidate) => candidate.id === 'blur')!
    expect(hidden.links.filter((link) => link.boundary === true).map((link) => [link.to, link.hidden]))
      .toEqual([[{ kind: 'port', node: 'blur', port: 'radius' }, true]])
    expect(panel.layout.pins.map((pin) => pin.portId)).toEqual([BOUNDARY_ADD_SLOT])
    expect(markOf(panel.layout.rows)).toEqual({ item: 'radius', label: 'radius' })
    expect(markOf(blurNode(hidden).layout.rows)).toEqual({ item: 'radius', label: 'radius' })

    const slot = panel.layout.pins.find((pin) => pin.portId === BOUNDARY_ADD_SLOT)!
    const node = blurNode(hidden)
    const field = node.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'radius')!
    const harness = interactionHarness(hidden, { dispatch: (invocation) => store.dispatch(invocation) })
    harness.fire('pointerdown', panel.x + panel.layout.width, panel.y + slot.y)
    harness.fire('pointermove', node.x + 40, node.y + field.y)
    harness.fire('pointermove', node.x, node.y + field.y)
    harness.fire('pointerup', node.x, node.y + field.y)

    expect(boundaryItems(store.doc.graphs.sub!.boundary, 'inputs')).toEqual([{ kind: 'input', id: 'radius', binds: { kind: 'port', node: 'blur', port: 'radius' }, promoted: true }])
    const wired = sceneOf(store.doc)
    expect(wired.links.filter((link) => link.boundary === true).map((link) => [link.to, link.hidden]))
      .toEqual([[{ kind: 'port', node: 'blur', port: 'radius' }, undefined]])
    expect(markOf(blurNode(wired).layout.rows)).toBeUndefined()
  })

  it('names the row when the mark is hovered and selects it when the mark is clicked', () => {
    const store = new DocumentStore(document(), coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    store.dispatch({ command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub', node: 'blur', port: 'radius' } })
    const scene = sceneOf(store.doc)
    const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    const row = panel.layout.rows.find((candidate) => candidate.kind === 'widget')! as Extract<LayoutRow, { kind: 'widget' }>
    const width = row.width ?? panel.layout.width - row.inset * 2
    const mark = subgraphMarkRect(row, width, defaultTokens.rowHeight, defaultTokens, false, true)
    const markX = panel.x + row.inset + mark.x + mark.size / 2
    const rowY = panel.y + row.y + mark.y + mark.size / 2
    const hovers: CanvasHoverTarget[] = []
    const activated: string[] = []
    const harness = interactionHarness(scene, {
      onHoverTarget: (target) => { if (target !== undefined) hovers.push(target) },
      onSubgraphMarkActivate: (item) => activated.push(item),
    })

    harness.fire('pointermove', markX, rowY)
    expect(hovers.at(-1)?.kind).toBe('subgraphMark')
    harness.fire('pointerdown', markX, rowY)
    harness.fire('pointerup', markX, rowY)
    expect(activated).toEqual(['radius'])
    expect(harness.dispatched).toEqual([])

    // The rest of the row stays the field: hovering its name is not the mark.
    harness.fire('pointermove', markX + mark.size * 2, rowY)
    expect(hovers.at(-1)?.kind).toBe('widget')
  })
})

describe('Inputs panel fields', () => {
  it('edits nested-group, type-choice and described fields on the entered occurrence through both depths', () => {
    for (const depth of [1, 2] as const) {
      const source = boundarySample(depth)
      for (const [id, nested, gain, amount] of [['first', 0.25, 0.4, 0.6], ['second', 0.75, 0.9, 0.1]] as const) {
        const node = source.graphs.root!.nodes[id]!
        Object.assign(node, { values: { ...node.values, 'nested.n0.weights.w0': nested, 'source.gain': gain,
          description: '{"entries":[{"id":"amount","label":"Amount","kind":"amount"}]}', 'description.amount': amount },
        dynamic: { ...node.dynamic, nested: { members: ['n0'] }, 'nested.n0.weights': { members: ['w0'] }, source: { selected: 'mask' } } })
      }
      for (const id of ['first', 'second']) Object.assign(source.graphs.root!.links, {
        [`mask-${id}`]: { id: `mask-${id}`, from: { node: 'maskB', port: 'mask' }, to: { node: id, port: 'source' } },
      })
      const sample = resolveBoundarySample('Boundary sample')!
      const resolveSample = (type: string) => type !== sample.type ? resolveBoundarySample(type) : {
        ...sample, body: sample.body.map((row) => row.kind !== 'described' ? row : {
          ...row, kinds: [{ kind: 'input' as const, id: 'amount', type: { kind: 'concrete' as const, name: 'FLOAT' }, optional: false,
            widget: { widgetType: 'FLOAT', options: { min: 0, max: 1, step: 0.05 }, default: 0.3 } }],
        }),
      }
      const store = new DocumentStore(source, coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial',
        schemaResolverFor: (doc) => documentResolver(doc, resolveSample),
      }))
      const sceneOf = (document = store.doc) => {
        const resolve = documentResolver(document, resolveSample)
        const path = depth === 2 ? ['first', 'detail'] : ['first']
        return buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens,
          measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
          occurrence: { owner: { instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path.at(-1)!) }, plannerAvailable: false },
          occurrenceView: occurrenceDynamicView(document, resolve, path),
        })
      }
      for (const [key, panelKey, before, after, sibling] of [
        ['nested.n0.weights.w0', 'nested.n2.weights.w0', 0.25, 0.35, 0.75],
        ['source.gain', 'source.gain', 0.4, 0.5, 0.9], ['description.amount', 'description.amount', 0.6, 0.65, 0.1],
      ] as const) {
        const scene = sceneOf()
        const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
        const row = panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === panelKey)
        if (row?.kind !== 'widget') throw new Error(`missing Inputs field ${key} at depth ${depth}`)
        const width = row.width ?? panel.layout.width - row.inset * 2
        const x = panel.x + row.inset + width - defaultTokens.rowGeometry.stepperZone / 2
        const y = panel.y + row.y + row.height / 2
        const clicking = interactionHarness(scene)
        clicking.fire('pointerdown', x, y)
        clicking.fire('pointerup', x, y)
        expect(clicking.dispatched, `depth ${depth} ${key}`).toHaveLength(1)
        const outcome = store.dispatch(clicking.dispatched[0] as CommandInvocation)
        expect(outcome.ok, JSON.stringify({ depth, key, command: clicking.dispatched[0], diagnostics: outcome.diagnostics })).toBe(true)
        expect(store.doc.graphs.root!.nodes.first!.values[key]).toBeCloseTo(after)
        expect(store.doc.graphs.root!.nodes.second!.values[key]).toBe(sibling)
        expect(store.doc.graphs.detail!.nodes.sample!.values[key]).toBeUndefined()
        expect(store.undo()).toBe(true)
        expect(store.doc.graphs.root!.nodes.first!.values[key]).toBe(before)
        expect(store.redo()).toBe(true)
        const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
        expect(reopened.graphs.root!.nodes.first!.values[key]).toBeCloseTo(after)
        expect(reopened.graphs.root!.nodes.second!.values[key]).toBe(sibling)
        const reopenedRow = sceneOf(reopened).boundaryNodes.find((node) => node.side === 'inputs')!.layout.rows
          .find((row) => row.kind === 'widget' && row.valueKey === panelKey)
        expect(reopenedRow?.kind).toBe('widget')
        const run = compile({ document: reopened, revision: 1, resolve: resolveSample,
          scope: { kind: 'full' }, connection: 'inputs' as never, schemaHash: 'boundary-sample' })
        expect(run.ok).toBe(true)
        if (!run.ok) throw new Error(JSON.stringify(run.diagnostics))
        const prefix = depth === 2 ? 'detail.' : ''
        expect(run.artifact.prompt[`first.${prefix}sample`]!.inputs[panelKey]).toBeCloseTo(after)
        expect(run.artifact.prompt[`second.${prefix}sample`]!.inputs[panelKey]).toBe(sibling)
      }
      const root = store.doc.graphs.root!
      const disconnected = { ...store.doc, graphs: { ...store.doc.graphs, root: { ...root,
        links: Object.fromEntries(Object.entries(root.links).filter(([id]) => id !== 'mask-first')),
      } } }
      expect(sceneOf(disconnected).boundaryNodes.find((node) => node.side === 'inputs')!.layout.rows
        .some((row) => row.kind === 'widget' && row.valueKey === 'source.gain')).toBe(true)
    }
  })

  it('materializes the offered record member through an aliased ancestor without changing its definition prefix', () => {
    const sample: NodeSchema = { type: 'Sample', displayName: 'Sample', category: 'test', source: 'v3', isOutputNode: false, body: [
      { kind: 'group', id: 'layers', keys: { kind: 'numbered', prefix: 'layer', start: 0, pad: 0 }, grows: 'filled',
        minMembers: 0, maxMembers: 8, member: [
          { kind: 'input', id: 'strength', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
            widget: { widgetType: 'FLOAT', options: { min: 0, max: 1 }, default: 0.3 } },
        ] },
    ] }
    const graph = (id: string, nodes: unknown, body?: unknown) => ({ id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
      ...(body === undefined ? {} : { boundary: { body } }),
    })
    const detailNode = (id: string) => ({ id, type: '#detail', values: { 'group.layer0.strength': 0.6 },
      dynamic: { group: { members: ['layer0'] } } })
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-alias', root: 'root', graphs: {
      root: graph('root', { first: { id: 'first', type: '#portrait', values: {} }, second: { id: 'second', type: '#portrait', values: {} } }),
      portrait: graph('portrait', { left: detailNode('left'), right: detailNode('right') }, [
        { kind: 'input', id: 'group', binds: { kind: 'construct', node: 'left', port: 'group' },
          alsoBinds: [{ kind: 'construct', node: 'right', port: 'group' }] },
      ]),
      detail: graph('detail', { sample: { id: 'sample', type: 'Sample', values: {} } }, [
        { kind: 'input', id: 'group', binds: { kind: 'construct', node: 'sample', port: 'layers' } },
      ]),
    }, view: { graphs: {} } }).document as WorkflowDocument
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial',
      schemaResolverFor: (doc) => documentResolver(doc, (type) => type === sample.type ? sample : undefined),
    }))
    const resolve = documentResolver(store.doc, (type) => type === sample.type ? sample : undefined)
    const scene = buildScene({ document: store.doc, graphId: 'detail', resolve, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
      occurrence: { owner: { instancePath: [asNodeId('first')], node: asNodeId('right') }, plannerAvailable: false },
      occurrenceView: occurrenceDynamicView(store.doc, resolve, ['first', 'right']),
    })
    const panel = scene.boundaryNodes[0]!
    const row = panel.layout.rows.find((row) => row.kind === 'widget' && row.ghost)
    if (row?.kind !== 'widget') throw new Error('missing offered member')
    const x = panel.x + row.inset + (row.width ?? panel.layout.width - row.inset * 2) - defaultTokens.rowGeometry.stepperZone / 2
    const y = panel.y + row.y + row.height / 2
    const clicking = interactionHarness(scene, { onWidgetActivate: (hit) => {
      const owner = hit.row.familyOwner!
      expect(store.dispatch({ command: 'batch', params: { invocations: [
        { command: 'dynamic.materialize', params: { graphId: owner.graphId, nodeId: owner.nodeId, frames: hit.row.materialize } },
        { command: 'node.setValue', params: { graphId: owner.graphId, nodeId: owner.nodeId, inputId: owner.valueKey, value: 0.4 } },
      ] } } as CommandInvocation).ok).toBe(true)
    } })
    clicking.fire('pointerdown', x, y)
    clicking.fire('pointerup', x, y)
    expect(store.doc.graphs.root!.nodes.first!.dynamic?.group?.members).toEqual(['layer0'])
    expect(store.doc.graphs.root!.nodes.first!.values).toEqual({ 'group.layer0.strength': 0.4 })
    expect(store.doc.graphs.root!.nodes.second!.dynamic).toBeUndefined()
    expect(store.doc.graphs.portrait!.nodes.right!.values).toEqual({ 'group.layer0.strength': 0.6 })
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.root!.nodes.first!.dynamic?.group?.members ?? []).toEqual([])
    expect(store.doc.graphs.root!.nodes.first!.values).toEqual({})
  })

  it.each([1, 2] as const)('keeps every field of an exposed four-field member reachable at its occurrence owner at depth %s', (depth) => {
    const sample: NodeSchema = { type: 'Sample', displayName: 'Sample', category: 'test', source: 'v3', isOutputNode: false, body: [
      { kind: 'group', id: 'layers', keys: { kind: 'numbered', prefix: 'layer', start: 0, pad: 0 }, grows: 'button',
        minMembers: 0, member: [{ kind: 'row', rows: ['first', 'second', 'third', 'fourth'].map((id) => ({
          kind: 'input', id, type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
          widget: { widgetType: 'FLOAT', options: { min: 0, max: 1 }, default: 0.3 },
        })) }] },
    ] }
    const fields = ['first', 'second', 'third', 'fourth']
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-shared', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nodes: Object.fromEntries(['first', 'second'].map((id) => [id, {
        id, type: depth === 1 ? '#detail' : '#portrait',
        values: Object.fromEntries(fields.map((field, index) => [`group.layer0.${field}`, id === 'first' ? (index + 1) / 10 : (8 - index) / 10])),
        dynamic: { group: { members: ['layer0'] } },
      }])), links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
      detail: { id: 'detail', name: 'Detail', nodes: { sample: { id: 'sample', type: 'Sample', values: {},
        dynamic: { layers: { members: [] } } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        boundary: { body: [{ kind: 'input', id: 'group', binds: { kind: 'construct', node: 'sample', port: 'layers' } }] } },
      ...(depth === 2 ? { portrait: { id: 'portrait', name: 'Portrait', nodes: { detail: { id: 'detail', type: '#detail', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        boundary: { body: [{ kind: 'input', id: 'group', binds: { kind: 'construct', node: 'detail', port: 'group' } }] } } } : {}),
    }, view: { graphs: {} } }).document as WorkflowDocument
    const store = new DocumentStore(document, coreCommandRegistry())
    const resolve = documentResolver(store.doc, (type) => type === sample.type ? sample : undefined)
    const path = [asNodeId('first'), ...(depth === 2 ? [asNodeId('detail')] : [])]
    const expected: Record<string, number> = {
      'group.layer0.first': 0.1, 'group.layer0.second': 0.2, 'group.layer0.third': 0.3, 'group.layer0.fourth': 0.4,
    }
    for (const [index, id] of fields.entries()) {
      const scene = buildScene({ document: store.doc, graphId: 'detail', resolve, tokens: defaultTokens,
        measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
        occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
        occurrenceView: occurrenceDynamicView(store.doc, resolve, path),
      })
      const panel = scene.boundaryNodes[0]!
      const row = panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === `group.layer0.${id}`)
      if (row?.kind !== 'widget') throw new Error(`missing ${id}`)
      expect(row.familyOwner).toMatchObject({ graphId: 'root', nodeId: 'first', valueKey: `group.layer0.${id}` })
      expect(row.inset + row.width!).toBeLessThanOrEqual(panel.layout.width)
      const x = panel.x + row.inset + row.width! - defaultTokens.rowGeometry.stepperZone / 2
      const y = panel.y + row.y + row.height / 2
      const clicking = interactionHarness(scene)
      clicking.fire('pointerdown', x, y)
      clicking.fire('pointerup', x, y)
      expect(clicking.dispatched).toHaveLength(1)
      expect(store.dispatch(clicking.dispatched[0] as CommandInvocation).ok).toBe(true)
      expected[`group.layer0.${id}`] = (index + 2) / 10
      expect(store.doc.graphs.root!.nodes.first!.values)
        .toEqual(Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, expect.closeTo(value)])))
      expect(store.doc.graphs.root!.nodes.second).toEqual(document.graphs.root!.nodes.second)
      expect(store.doc.graphs.detail).toEqual(document.graphs.detail)
      expect(store.doc.graphs.portrait).toEqual(document.graphs.portrait)
    }
    const edited = store.doc
    for (const _field of fields) expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(document)
    for (const _field of fields) expect(store.redo()).toBe(true)
    expect(store.doc).toEqual(edited)
    const reopened = loadDocument(JSON.parse(JSON.stringify(edited))).document!
    expect(reopened).toEqual(edited)
    for (const current of [store.doc, reopened]) expect(current.graphs.root!.nodes.first!.values)
      .toEqual(Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, expect.closeTo(value)])))
  })

  it.each([1, 2] as const)('edits whole-construct fields at the entered owner with independent history at depth %s', (depth) => {
    const field = (id: string) => ({ kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'FLOAT' }, optional: false,
      widget: { widgetType: 'FLOAT', options: { min: 0, max: 1 }, default: 0.3 } })
    const sample: NodeSchema = { type: 'Sample', displayName: 'Sample', category: 'test', source: 'v3', isOutputNode: true, body: [
      { kind: 'group', id: 'layers', keys: { kind: 'numbered', prefix: 'layer', start: 0, pad: 0 }, grows: 'button',
        minMembers: 0, maxMembers: 8, reorderable: true, value: field('strength') },
      { kind: 'choice', id: 'mode', required: true, default: 'image', shared: [field('mix')], options: [
        { key: 'image', rows: [{ kind: 'use', id: 'mix' }] }, { key: 'text', rows: [{ kind: 'use', id: 'mix' }] },
      ] },
    ] }
      const graph = (id: string, nodes: unknown, target?: string) => ({ id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
        ...(target === undefined ? {} : { boundary: { body: ['group', 'mode'].map((id) => ({ kind: 'input', id,
          binds: { kind: 'construct', node: target, port: id === 'group' && target === 'sample' ? 'layers' : id } })) } }),
      })
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-construct', root: 'root',
        graphs: {
          root: graph('root', { first: { id: 'first', type: depth === 2 ? '#portrait' : '#detail',
            values: { 'mode.mix': 0.2, 'group.layer0': 0.2, 'group.layer1': 0.7 },
            dynamic: { group: { members: ['layer0', 'layer1'] }, mode: { selected: 'image' } } },
            second: { id: 'second', type: depth === 2 ? '#portrait' : '#detail',
              values: { 'mode.mix': 0.8, 'group.layer0': 0.9 },
              dynamic: { group: { members: ['layer0'] }, mode: { selected: 'text' } } } }),
          portrait: graph('portrait', { detail: { id: 'detail', type: '#detail', values: {} } }, 'detail'),
          detail: graph('detail', { sample: { id: 'sample', type: 'Sample', values: { 'layers.layer0': 0.1, 'layers.layer1': 0.4 },
            dynamic: { layers: { members: ['layer0', 'layer1'] } } } }, 'sample'),
        }, view: { graphs: {} },
      }).document as WorkflowDocument
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial',
        schemaResolverFor: (doc) => documentResolver(doc, (type) => type === sample.type ? sample : undefined),
      }))
      const promptOf = (current: WorkflowDocument) => {
        const result = compile({ document: current, revision: 1, resolve: (type) => type === sample.type ? sample : undefined,
          scope: { kind: 'full' }, connection: 'entered-construct' as never, schemaHash: 'entered-construct' })
        expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
        if (!result.ok) throw new Error('entered construct did not compile')
        return result.artifact.prompt
      }
      const suffix = depth === 1 ? '.sample' : '.detail.sample'
      const original = promptOf(document)
      expect(original[`first${suffix}`]!.inputs).toEqual({
        'layers.layer0': 0.1, 'layers.layer1': 0.4, 'layers.layer2': 0.2, 'layers.layer3': 0.7, 'mode.mix': 0.2,
      })
      expect(original[`second${suffix}`]!.inputs).toEqual({
        'layers.layer0': 0.1, 'layers.layer1': 0.4, 'layers.layer2': 0.9, 'mode.mix': 0.8,
      })
      expect(original[`first${suffix}`]!.slotVariants?.mode).toBe('image')
      expect(original[`second${suffix}`]!.slotVariants?.mode).toBe('text')
      expect(original[`first${suffix}`]!.outputMembers).toEqual({ layers: ['layer0', 'layer1', 'layer2', 'layer3'] })
      expect(original[`second${suffix}`]!.outputMembers).toEqual({ layers: ['layer0', 'layer1', 'layer2'] })
      const checkHistory = (before: WorkflowDocument, expected = original) => {
        const after = store.doc
        expect(promptOf(after)).toEqual(expected)
        expect(store.undo()).toBe(true)
        const seq = after.graphs.root!.nodes.first!.dynamic?.group?.seq
        // Member allocation cursors remain monotonic after an Add is undone.
        expect(store.doc).toEqual(seq === undefined ? before : { ...before, graphs: { ...before.graphs,
          root: { ...before.graphs.root!, nodes: { ...before.graphs.root!.nodes, first: { ...before.graphs.root!.nodes.first!,
            dynamic: { ...before.graphs.root!.nodes.first!.dynamic, group: { ...before.graphs.root!.nodes.first!.dynamic!.group!, seq } },
          } } },
        } })
        expect(store.redo()).toBe(true)
        expect(store.doc).toEqual(after)
        expect(promptOf(store.doc)).toEqual(expected)
        const reopened = loadDocument(JSON.parse(JSON.stringify(after))).document!
        expect(reopened).toEqual(after)
        expect(promptOf(reopened)).toEqual(expected)
      }
      const sceneOf = (entered = true) => {
        const resolve = documentResolver(store.doc, (type) => type === sample.type ? sample : undefined)
        const path = depth === 2 ? ['first', 'detail'] : ['first']
        return buildScene({ document: store.doc, graphId: 'detail', resolve, tokens: defaultTokens,
          measure: (text) => text.length * 6, widgetMeasure: measureNumbers(),
          ...(entered ? { occurrence: { owner: { instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path.at(-1)!) }, plannerAvailable: false },
            occurrenceView: occurrenceDynamicView(store.doc, resolve, path) } : {}),
        })
      }
      for (const entered of [true, false]) {
        const scene = sceneOf(entered)
        const panel = scene.boundaryNodes[0]!
        const row = panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'mode.mix')
        if (row?.kind !== 'widget') throw new Error('missing whole-choice field on Inputs')
        const width = row.width ?? panel.layout.width - row.inset * 2
        const x = panel.x + row.inset + width - defaultTokens.rowGeometry.stepperZone / 2
        const y = panel.y + row.y + row.height / 2
        const harness = interactionHarness(scene)
        harness.fire('pointerdown', x, y)
        harness.fire('pointerup', x, y)
        expect(harness.dispatched).toHaveLength(1)
        const before = store.doc
        expect(store.dispatch(harness.dispatched[0] as CommandInvocation).ok).toBe(true)
        const owner = entered ? store.doc.graphs.root!.nodes.first! : store.doc.graphs.detail!.nodes.sample!
        expect(owner.values['mode.mix']).toBeCloseTo(entered ? 0.3 : 0.4)
        expect(store.doc.graphs.root!.nodes.second!.values['mode.mix']).toBe(0.8)
        if (entered) {
          expect(promptOf(store.doc)[`first${suffix}`]!.inputs['mode.mix']).toBeCloseTo(0.3)
          expect(promptOf(store.doc)[`second${suffix}`]).toEqual(original[`second${suffix}`])
          expect(store.doc.graphs.detail).toEqual(document.graphs.detail)
          expect(store.doc.graphs.portrait).toEqual(document.graphs.portrait)
        }
        checkHistory(before, entered ? { ...original, [`first${suffix}`]: {
          ...original[`first${suffix}`]!, inputs: { ...original[`first${suffix}`]!.inputs, 'mode.mix': expect.closeTo(0.3) },
        } } : original)
        expect(store.undo()).toBe(true)
      }
      const growthScene = sceneOf()
      const growthPanel = growthScene.boundaryNodes[0]!
      const growth = growthPanel.layout.rows.find((row) => row.kind === 'growth')
      if (growth?.kind !== 'growth') throw new Error('missing whole-group Add on Inputs')
      const growing = interactionHarness(growthScene)
      const gx = growthPanel.x + growthPanel.layout.width / 2
      const gy = growthPanel.y + growth.y + growth.height / 2
      growing.fire('pointerdown', gx, gy)
      growing.fire('pointerup', gx, gy)
      expect(growing.dispatched).toHaveLength(1)
      const beforeGrowth = store.doc
      expect(store.dispatch(growing.dispatched[0] as CommandInvocation).ok).toBe(true)
      expect(store.doc.graphs.root!.nodes.first!.dynamic?.group?.members).toEqual(['layer0', 'layer1', 'layer2'])
      expect(store.doc.graphs.detail!.nodes.sample!.dynamic?.layers?.members).toEqual(['layer0', 'layer1'])
      expect(store.doc.graphs.root!.nodes.second).toEqual(document.graphs.root!.nodes.second)
      expect(promptOf(store.doc)[`first${suffix}`]!.inputs).toEqual({
        ...original[`first${suffix}`]!.inputs, 'layers.layer4': 0.3,
      })
      expect(promptOf(store.doc)[`second${suffix}`]).toEqual(original[`second${suffix}`])
      expect(store.doc.graphs.detail).toEqual(document.graphs.detail)
      expect(store.doc.graphs.portrait).toEqual(document.graphs.portrait)
      checkHistory(beforeGrowth, { ...original, [`first${suffix}`]: {
        ...original[`first${suffix}`]!, inputs: { ...original[`first${suffix}`]!.inputs, 'layers.layer4': 0.3 },
        outputMembers: { layers: ['layer0', 'layer1', 'layer2', 'layer3', 'layer4'] },
      } })
      expect(store.undo()).toBe(true)

      const reorderScene = sceneOf()
      const reorderPanel = reorderScene.boundaryNodes[0]!
      const memberRows = reorderPanel.layout.rows.filter((row) => 'reorder' in row && row.reorder !== undefined)
      const from = memberRows.at(-1)!
      const to = memberRows.at(-2)!
      if (!('reorder' in from) || from.reorder === undefined) throw new Error('missing member grip on Inputs')
      const moving = interactionHarness(reorderScene)
      const mx = reorderPanel.x + from.reorder.gripX
      moving.fire('pointerdown', mx, reorderPanel.y + from.y + from.height / 2)
      moving.fire('pointermove', mx, reorderPanel.y + to.y)
      moving.fire('pointerup', mx, reorderPanel.y + to.y)
      expect(moving.dispatched).toHaveLength(1)
      const beforeReorder = store.doc
      expect(store.dispatch(moving.dispatched[0] as CommandInvocation).ok).toBe(true)
      expect(store.doc.graphs.root!.nodes.first!.dynamic?.group?.members).toEqual(['layer1', 'layer0'])
      expect(store.doc.graphs.detail!.nodes.sample!.dynamic?.layers?.members).toEqual(['layer0', 'layer1'])
      expect(promptOf(store.doc)[`first${suffix}`]!.inputs).toEqual(original[`first${suffix}`]!.inputs)
      expect(promptOf(store.doc)[`second${suffix}`]).toEqual(original[`second${suffix}`])
      expect(store.doc.graphs.root!.nodes.second).toEqual(document.graphs.root!.nodes.second)
      expect(store.doc.graphs.detail).toEqual(document.graphs.detail)
      expect(store.doc.graphs.portrait).toEqual(document.graphs.portrait)
      checkHistory(beforeReorder, { ...original, [`first${suffix}`]: {
        ...original[`first${suffix}`]!, outputMembers: { layers: ['layer0', 'layer1', 'layer3', 'layer2'] },
      } })
      expect(store.undo()).toBe(true)

      // Occurrence members cannot be moved in the definition's member stream.
      const inner = sceneOf().nodes[0]!
      const innerMembers = inner.layout.rows.filter((row) => 'reorder' in row && row.reorder !== undefined)
      const occurrenceMember = innerMembers.at(-1)!
      if (!('reorder' in occurrenceMember) || occurrenceMember.reorder === undefined) throw new Error('missing inner grip')
      const innerMoving = interactionHarness(sceneOf())
      const ix = inner.x + occurrenceMember.reorder.gripX
      innerMoving.fire('pointerdown', ix, inner.y + occurrenceMember.y + occurrenceMember.height / 2)
      innerMoving.fire('pointermove', ix, inner.y + innerMembers.at(-2)!.y)
      innerMoving.fire('pointerup', ix, inner.y + innerMembers.at(-2)!.y)
      expect(innerMoving.dispatched).toEqual([])

      const scene = sceneOf()
      const panel = scene.boundaryNodes[0]!
      const header = panel.layout.rows.find((row) => row.kind === 'section' && row.sectionId === 'group:group')
      if (header?.kind !== 'section') throw new Error('missing whole-group box on Inputs')
      const harness = interactionHarness(scene)
      const x = panel.x + header.inset + 30
      const y = panel.y + header.y + header.height / 2
      harness.fire('pointerdown', x, y)
      harness.fire('pointerup', x, y)
      expect(harness.dispatched).toHaveLength(1)
      const beforeFold = store.doc
      expect(store.dispatch(harness.dispatched[0] as CommandInvocation).ok).toBe(true)
      expect(sceneOf().boundaryNodes[0]!.layout.rows.some((row) => row.kind === 'widget' && row.inputId.startsWith('group.'))).toBe(false)
      expect(sceneOf().nodes[0]!.layout.rows.some((row) => row.kind === 'widget' && row.inputId.startsWith('layers.'))).toBe(true)
      expect(loadDocument(JSON.parse(JSON.stringify(store.doc))).diagnostics).toEqual([])
      expect(promptOf(store.doc)).toEqual(original)
      checkHistory(beforeFold)
      expect(store.undo()).toBe(true)
      expect(sceneOf().boundaryNodes[0]!.layout.rows.some((row) => row.kind === 'widget' && row.inputId.startsWith('group.'))).toBe(true)

      for (const itemId of ['group', 'mode']) {
        const beforeHide = store.doc
        expect(store.dispatch({ command: 'boundary.setWireHidden', params: { graphId: 'detail', itemId, hidden: true } }).ok).toBe(true)
        expect(promptOf(store.doc)).toEqual(original)
        checkHistory(beforeHide)
        const hidden = sceneOf()
        expect(hidden.boundaryNodes[0]!.layout.pins.some((pin) => pin.portId === itemId)).toBe(false)
        for (const node of [hidden.boundaryNodes[0]!, hidden.nodes[0]!]) {
          const marked = node.layout.rows.filter((row) => (row.kind === 'widget' || row.kind === 'section') && row.subgraphMark?.item === itemId)
          expect(marked).toHaveLength(1)
          const markRow = marked[0]!
          if (markRow.kind !== 'widget' && markRow.kind !== 'section') throw new Error('missing construct mark')
          const rect = markRow.kind === 'section'
            ? sectionSubgraphMarkRect(markRow, node.layout.width, defaultTokens, (text) => text.length * 6)
            : subgraphMarkRect(markRow, markRow.width ?? node.layout.width - markRow.inset * 2, defaultTokens.rowHeight, defaultTokens, false, false)
          const x = node.x + (markRow.kind === 'widget' ? markRow.inset : 0) + rect.x + rect.size / 2
          const y = node.y + (markRow.kind === 'widget' ? markRow.y : 0) + rect.y + rect.size / 2
          const activate = vi.fn()
          const clicking = interactionHarness(hidden, { onSubgraphMarkActivate: activate })
          clicking.fire('pointerdown', x, y)
          clicking.fire('pointerup', x, y)
          expect(activate).toHaveBeenCalledWith(itemId)
          expect(clicking.dispatched).toEqual([])
        }
        if (itemId === 'group') {
          const panel = hidden.boundaryNodes[0]!
          const member = panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'group.layer3')!
          const add = panel.layout.rows.find((row) => row.kind === 'growth')!
          if (add.kind !== 'growth') throw new Error('missing Add row')
          const right = panel.x + panel.layout.width - add.inset - defaultTokens.rowGeometry.stepperZone / 2
          const y = panel.y + member.y + member.height / 2
          const editing = interactionHarness(hidden)
          editing.fire('pointerdown', right, y)
          editing.fire('pointerup', right, y)
          expect(editing.dispatched).toHaveLength(1)
          const beforeHiddenEdit = store.doc
          expect(store.dispatch(editing.dispatched[0] as CommandInvocation).ok).toBe(true)
          expect(store.doc.graphs.root!.nodes.first!.values['group.layer1']).toBeCloseTo(0.8)
          expect(promptOf(store.doc)[`first${suffix}`]!.inputs['layers.layer3']).toBeCloseTo(0.8)
          expect(promptOf(store.doc)[`second${suffix}`]).toEqual(original[`second${suffix}`])
          expect(store.doc.graphs.root!.nodes.second).toEqual(document.graphs.root!.nodes.second)
          expect(store.doc.graphs.detail).toEqual(beforeHiddenEdit.graphs.detail)
          expect(store.doc.graphs.portrait).toEqual(beforeHiddenEdit.graphs.portrait)
          checkHistory(beforeHiddenEdit, { ...original, [`first${suffix}`]: {
            ...original[`first${suffix}`]!, inputs: { ...original[`first${suffix}`]!.inputs, 'layers.layer3': expect.closeTo(0.8) },
          } })
          expect(store.undo()).toBe(true)
        }
        const inner = hidden.nodes[0]!
        const value = inner.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'mode.mix')
        if (value?.kind !== 'widget') throw new Error('missing inner field')
        const activate = vi.fn()
        const clicking = interactionHarness(hidden, { onWidgetActivate: activate })
        const x = inner.x + value.inset + (value.width ?? inner.layout.width - value.inset * 2) - 8
        const y = inner.y + value.y + value.height / 2
        clicking.fire('pointerdown', x, y)
        clicking.fire('pointerup', x, y)
        expect(activate).not.toHaveBeenCalled()
        expect(clicking.dispatched).toHaveLength(1)
        const beforeInnerEdit = store.doc
        expect(store.dispatch(clicking.dispatched[0] as CommandInvocation).ok).toBe(true)
        expect(store.doc.graphs.root!.nodes.first!.values['mode.mix']).toBeCloseTo(0.3)
        expect(store.doc.graphs.root!.nodes.second).toEqual(document.graphs.root!.nodes.second)
        expect(store.doc.graphs.detail).toEqual(beforeInnerEdit.graphs.detail)
        expect(store.doc.graphs.portrait).toEqual(beforeInnerEdit.graphs.portrait)
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(beforeInnerEdit)
        expect(store.undo()).toBe(true)
      }
  })

  const blur: NodeSchema = {
    type: 'Blur', displayName: 'Blur', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
      { kind: 'input', id: 'radius', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: { min: 0, max: 64 }, default: 4 } },
      { kind: 'output', id: 'IMAGE', type: { kind: 'concrete', name: 'IMAGE' } },
    ],
  }
  const workflow = (): WorkflowDocument => loadDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-fields', root: 'g0',
    graphs: {
      g0: {
        id: 'g0', name: 'Root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {},
        nodes: {
          soft: { id: 'soft', type: '#g1', values: { radius: 6 } },
          strong: { id: 'strong', type: '#g1', values: { radius: 12 } },
        },
      },
      g1: {
        id: 'g1', name: 'Soften', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
        nodes: { inner: { id: 'inner', type: 'Blur', values: {} } },
        boundary: {
          body: [
            { kind: 'input', id: 'image', binds: { kind: 'port', node: 'inner', port: 'image' } },
            { kind: 'input', id: 'radius', binds: { kind: 'port', node: 'inner', port: 'radius' }, promoted: true },
            { kind: 'output', id: 'image_out', binds: { kind: 'port', node: 'inner', port: 'IMAGE' } },
          ],
        },
      },
    },
    view: { graphs: { g0: { nodes: {} }, g1: { nodes: { inner: { position: { x: 400, y: 100 } } } } } },
  }).document as WorkflowDocument

  /** The definition's canvas, entered through `node` or, without it, from no node. */
  const panelScene = (doc: WorkflowDocument, node?: string): Scene => {
    const resolve = documentResolver(doc, (type) => type === 'Blur' ? blur : undefined)
    return buildScene({
      document: doc, graphId: 'g1', resolve, tokens: defaultTokens,
      measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers(),
      ...(node === undefined ? {} : {
        occurrence: { owner: { instancePath: [], node: asNodeId(node) }, plannerAvailable: false },
        occurrenceView: occurrenceDynamicView(doc, resolve, [node]),
      }),
    })
  }

  /** Press the plus stepper of the panel's radius field and commit what it dispatches. */
  const pressPlus = (store: DocumentStore, node?: string): Scene => {
    const scene = panelScene(store.doc, node)
    const panel = scene.boundaryNodes.find((bnode) => bnode.side === 'inputs')!
    const row = panel.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.valueKey === 'radius')
    if (row?.kind !== 'widget') throw new Error('expected a radius field on the Inputs panel')
    const width = row.width ?? panel.layout.width - row.inset * 2
    const x = panel.x + row.inset + width - defaultTokens.rowGeometry.stepperZone / 2
    const y = panel.y + row.y + defaultTokens.rowHeight / 2
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)
    expect(harness.dispatched).toHaveLength(1)
    expect(store.dispatch(harness.dispatched[0] as CommandInvocation).ok).toBe(true)
    return scene
  }
  const radiusOf = (store: DocumentStore, graph: string, node: string) => store.doc.graphs[graph]!.nodes[node]!.values['radius']

  it('edits the entered node\'s value in one undo step', () => {
    const store = new DocumentStore(workflow(), coreCommandRegistry())
    const scene = pressPlus(store, 'soft')
    expect(scene.boundaryNodes[0]!.layout.subtitle).toBe('of Soften')
    expect(radiusOf(store, 'g0', 'soft')).toBe(7)
    expect(radiusOf(store, 'g0', 'strong')).toBe(12)
    expect(radiusOf(store, 'g1', 'inner')).toBeUndefined()
    expect(store.undo()).toBe(true)
    expect(radiusOf(store, 'g0', 'soft')).toBe(6)
  })

  it('keeps each subgraph node of one definition to its own value', () => {
    const store = new DocumentStore(workflow(), coreCommandRegistry())
    pressPlus(store, 'strong')
    expect(radiusOf(store, 'g0', 'strong')).toBe(13)
    expect(radiusOf(store, 'g0', 'soft')).toBe(6)
    const panel = panelScene(store.doc, 'soft').boundaryNodes[0]!
    expect(panel.fields?.node.values['radius']).toBe(6)
  })

  it('refuses inner promoted field steppers in entered and framed views, with or without wires', () => {
    for (const frame of [false, true]) for (const wire of ['hidden', 'visible', 'outside']) {
      const initial = structuredClone(workflow()) as any
      initial.graphs.g1.boundary.body[1].wireHidden = wire !== 'visible'
      if (wire === 'outside') initial.graphs.g0.links = {
        supplied: { id: 'supplied', from: { node: 'strong', tap: 'radius' }, to: { node: 'soft', port: 'radius' } },
      }
      if (frame) initial.view.graphs.g0.nodes.soft = { frame: { open: true } }
      const store = new DocumentStore(initial as WorkflowDocument, coreCommandRegistry())
      const resolve = documentResolver(store.doc, (type) => type === 'Blur' ? blur : undefined)
      const scene = frame ? buildScene({ document: store.doc, graphId: 'g0', resolve, tokens: defaultTokens,
        measure: (text) => text.length * 6, widgetMeasure: measureNumbers() }) : panelScene(store.doc, 'soft')
      if (frame) expect(scene.nodes.find((node) => node.id === 'soft')!.layout.pins
        .some((pin) => pin.direction === 'in' && pin.portId === 'radius')).toBe(wire !== 'hidden')
      const inner = scene.nodes.find((node) => frame ? node.source?.nodeId === 'inner' : node.id === 'inner')!
      const row = inner.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'radius')!
      const harness = interactionHarness(scene, { dispatch: (invocation) => store.dispatch(invocation) })
      const x = inner.x + inner.layout.width - defaultTokens.rowGeometry.stepperZone / 2
      const y = inner.y + row.y + defaultTokens.rowHeight / 2
      harness.fire('pointerdown', x, y)
      harness.fire('pointerup', x, y)
      expect(radiusOf(store, 'g0', 'soft'), `${frame}:${wire}`).toBe(6)
      expect(radiusOf(store, 'g0', 'strong')).toBe(12)
      expect(radiusOf(store, 'g1', 'inner')).toBeUndefined()
      expect(store.undo()).toBe(false)
      expect(radiusOf(store, 'g0', 'soft')).toBe(6)
      harness.controller.dispose()
    }
  })

  it('edits the defaults a new subgraph node starts with when entered from no node', () => {
    const store = new DocumentStore(workflow(), coreCommandRegistry())
    const scene = pressPlus(store)
    expect(scene.boundaryNodes[0]!.layout.subtitle).toBe('of Soften')
    expect(radiusOf(store, 'g1', 'inner')).toBe(5)
    expect(radiusOf(store, 'g0', 'soft')).toBe(6)
    expect(radiusOf(store, 'g0', 'strong')).toBe(12)
  })

  it('shows a promoted primitive\'s value as a field with its worked-out range, edited where it is owned', () => {
    const int = { kind: 'concrete', name: 'INT' } as const
    const primitive: NodeSchema = {
      type: 'Int', displayName: 'Int', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', type: int, optional: false, widget: { widgetType: 'INT', options: { min: -1000, max: 1000 }, default: 0 } },
        { kind: 'output', id: 'INT', type: int, knownValue: { input: 'value' } },
      ],
    }
    const doc = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-primitives', root: 'g0',
      graphs: {
        g0: {
          id: 'g0', name: 'Root', nextOrdinal: 4, links: {}, nets: {}, reroutes: {},
          nodes: {
            set: { id: 'set', type: '#g1', values: { strength: 6 } },
            unset: { id: 'unset', type: '#g1', values: {} },
            outer: { id: 'outer', type: '#g2', values: { amount: 20 } },
          },
        },
        g1: {
          id: 'g1', name: 'Soften', nextOrdinal: 3, nets: {}, reroutes: {},
          nodes: { prim: { id: 'prim', type: 'Int', values: { value: 3 } }, inner: { id: 'inner', type: 'Blur', values: {} } },
          links: { l0: { id: 'l0', from: { node: 'prim', port: 'INT' }, to: { node: 'inner', port: 'radius' } } },
          boundary: { body: [
            { kind: 'input', id: 'strength', promoted: true, wireHidden: true, binds: { kind: 'port', node: 'prim', port: 'value' } },
            { kind: 'output', id: 'image_out', binds: { kind: 'port', node: 'inner', port: 'IMAGE' } },
          ] },
        },
        g2: {
          id: 'g2', name: 'Wrap', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
          nodes: { mid: { id: 'mid', type: '#g1', values: { strength: 9 } } },
          boundary: { body: [{ kind: 'input', id: 'amount', promoted: true, binds: { kind: 'port', node: 'mid', port: 'strength' } }] },
        },
      },
      view: { graphs: { g0: { nodes: {} }, g1: { nodes: { prim: { position: { x: 200, y: 100 } }, inner: { position: { x: 400, y: 100 } } } }, g2: { nodes: {} } } },
    }).document as WorkflowDocument
    const store = new DocumentStore(doc, coreCommandRegistry())
    const base = (type: string) => type === 'Blur' ? blur : type === 'Int' ? primitive : undefined
    /** Entered along `path` (none: from no node): the field's value, its largest value, and the plus press it dispatched. */
    const press = (path: readonly string[]): readonly [unknown, unknown, CommandInvocation] => {
      const resolve = documentResolver(store.doc, base)
      const scene = buildScene({
        document: store.doc, graphId: 'g1', resolve, tokens: defaultTokens,
        measure: (text) => text.length * 6,
        widgetMeasure: measureNumbers(),
        ...(path.length === 0 ? {} : {
          occurrence: { owner: { instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path.at(-1)!) }, plannerAvailable: false },
          occurrenceView: occurrenceDynamicView(store.doc, resolve, path),
        }),
      })
      const panel = scene.boundaryNodes.find((bnode) => bnode.side === 'inputs')!
      const row = panel.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.valueKey === 'strength')
      if (row?.kind !== 'widget') throw new Error('expected a strength field on the Inputs panel')
      // No pin, and the cyan mark before the label.
      expect(row.subgraphMark?.item).toBe('strength')
      const width = row.width ?? panel.layout.width - row.inset * 2
      const harness = interactionHarness(scene)
      harness.fire('pointerdown', panel.x + row.inset + width - defaultTokens.rowGeometry.stepperZone / 2, panel.y + row.y + defaultTokens.rowHeight / 2)
      harness.fire('pointerup', panel.x + row.inset + width - defaultTokens.rowGeometry.stepperZone / 2, panel.y + row.y + defaultTokens.rowHeight / 2)
      expect(harness.dispatched).toHaveLength(1)
      const invocation = harness.dispatched[0] as CommandInvocation
      expect(store.dispatch(invocation).ok).toBe(true)
      return [panel.fields!.node.values['strength'], row.spec.options['max'], invocation]
    }
    const value = (graph: string, node: string, key: string) => store.doc.graphs[graph]!.nodes[node]!.values[key]

    // The row has the range the field the primitive feeds gives it (0 to 64), not the primitive's declared one.
    expect(press(['set'])).toEqual([6, 64, expect.anything()])
    expect(value('g0', 'set', 'strength')).toBe(7)
    // With no value of its own the entered node shows the primitive's value, and an edit makes its own.
    expect(press(['unset'])).toEqual([3, 64, expect.anything()])
    expect(value('g0', 'unset', 'strength')).toBe(4)
    // Two levels deep, the outer node that promotes the input owns its value.
    expect(press(['outer', 'mid'])).toEqual([20, 64, expect.anything()])
    expect(value('g0', 'outer', 'amount')).toBe(21)
    expect(value('g2', 'mid', 'strength')).toBe(9)
    expect(value('g1', 'prim', 'value')).toBe(3)
    // From no node the field is the primitive's own value, the default a new instance starts with.
    const [shown, max, invocation] = press([])
    expect([shown, max]).toEqual([3, 64])
    expect(invocation.params).toMatchObject({ graphId: 'g1', nodeId: 'prim' })
    expect(value('g1', 'prim', 'value')).toBe(4)
    expect(value('g0', 'set', 'strength')).toBe(7)
    expect(store.undo()).toBe(true)
    expect(value('g1', 'prim', 'value')).toBe(3)
  })

  it('rebuilds to an equal scene, so an unrelated document change keeps a drag in progress', () => {
    const doc = workflow()
    expect(scenesEqual(panelScene(doc, 'soft'), panelScene(doc, 'soft'))).toBe(true)
  })

  it('keeps the subgraph mark of a field wired outside the subgraph clickable', () => {
    const doc = structuredClone(workflow()) as any
    doc.graphs.g1.boundary.body[1].wireHidden = true
    doc.graphs.g0.links = { l: { id: 'l', from: { node: 'strong', port: 'image_out' }, to: { node: 'soft', port: 'radius' } } }
    const scene = panelScene(doc as WorkflowDocument, 'soft')
    const panel = scene.boundaryNodes.find((bnode) => bnode.side === 'inputs')!
    expect(Object.hasOwn(panel.fields!.wired, 'radius')).toBe(true)
    const row = panel.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.valueKey === 'radius') as Extract<LayoutRow, { kind: 'widget' }>
    expect(row.subgraphMark?.item).toBe('radius')
    const width = row.width ?? panel.layout.width - row.inset * 2
    const mark = subgraphMarkRect(row, width, defaultTokens.rowHeight, defaultTokens, panel.fields!.wired['radius']!.value !== undefined, true)
    const x = panel.x + row.inset + mark.x + mark.size / 2
    const y = panel.y + row.y + mark.y + mark.size / 2
    const hovers: CanvasHoverTarget[] = []
    const activated: string[] = []
    const inspected: string[] = []
    const harness = interactionHarness(scene, {
      onHoverTarget: (target) => { if (target !== undefined) hovers.push(target) },
      onSubgraphMarkActivate: (item) => activated.push(item),
      onWiredWidgetActivate: (hit) => inspected.push(hit.row.valueKey),
    })
    harness.fire('pointermove', x, y)
    expect(hovers.at(-1)?.kind).toBe('subgraphMark')
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)
    expect(activated).toEqual(['radius'])
    expect(inspected).toEqual([])
    const valueX = panel.x + row.inset + width - defaultTokens.rowGeometry.stepperZone / 2
    harness.fire('pointerdown', valueX, y)
    harness.fire('pointerup', valueX, y)
    expect(inspected).toEqual(['radius'])
    expect(harness.dispatched).toEqual([])
  })

  it('finds a wired multiline panel field\'s promotion mark where its name sits when typed into', () => {
    const doc = structuredClone(workflow()) as any
    doc.graphs.g1.boundary.body[1].wireHidden = true
    const original = panelScene(doc as WorkflowDocument, 'soft')
    const panel = original.boundaryNodes.find((bnode) => bnode.side === 'inputs')!
    const row = panel.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.valueKey === 'radius') as Extract<LayoutRow, { kind: 'widget' }>
    const textRow = { ...row, viewId: 'core.text', spec: { widgetType: 'STRING', options: { multiline: true } } }
    const scene: Scene = { ...original, boundaryNodes: original.boundaryNodes.map((node) => node !== panel ? node : {
      ...panel,
      layout: { ...panel.layout, rows: panel.layout.rows.map((candidate) => candidate === row ? textRow : candidate) },
      fields: { ...panel.fields!, wired: { radius: { value: 'arriving text' } } },
    }) }
    const activated: string[] = []
    const inspected: string[] = []
    const harness = interactionHarness(scene, {
      onSubgraphMarkActivate: (item) => activated.push(item),
      onWiredWidgetActivate: (hit) => inspected.push(hit.row.valueKey),
    })
    // The arriving text sits in the box, so the name and its mark stay on the box's top band.
    const x = panel.x + row.inset + 8
    const y = panel.y + row.y + 8
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)
    expect(activated).toEqual(['radius'])
    expect(inspected).toEqual([])
    harness.fire('pointerdown', x, panel.y + row.y + row.height - 3)
    harness.fire('pointerup', x, panel.y + row.y + row.height - 3)
    expect(inspected).toEqual(['radius'])
    expect(harness.dispatched).toEqual([])
  })

  it('shows a promoted input reached through a reroute as a field of the entered node', () => {
    const base = workflow()
    const sub = base.graphs['g1']!
    const store = new DocumentStore({ ...base, graphs: { ...base.graphs, g1: {
      ...sub,
      reroutes: { r: { id: 'r' } },
      links: { leg: { id: 'leg', from: { reroute: 'r' }, to: { node: 'inner', port: 'radius' } } },
      boundary: { body: sub.boundary!.body.map((entry) => entry.kind === 'input' && entry.id === 'radius'
        ? { ...entry, binds: { kind: 'port', node: 'inner', port: 'radius', viaReroute: 'r' } } : entry) },
    } } } as unknown as WorkflowDocument, coreCommandRegistry())
    pressPlus(store, 'soft')
    expect(radiusOf(store, 'g0', 'soft')).toBe(7)
    expect(radiusOf(store, 'g0', 'strong')).toBe(12)
    expect(radiusOf(store, 'g1', 'inner')).toBeUndefined()
  })
})

describe('text box height', () => {
  const text = (id: string): NodeSchema['body'][number] => ({
    kind: 'input',
    id,
    type: { kind: 'concrete', name: 'STRING' },
    optional: false,
    widget: { widgetType: 'STRING', options: { multiline: true } },
  })
  const schema: NodeSchema = {
    type: 'Prompt', displayName: 'Prompt', category: 'test', source: 'v3', isOutputNode: false,
    body: [text('first'), text('second')],
  }
  const sceneWith = (size?: { width: number; height: number }): Scene => {
    const node = { id: asNodeId('n1'), type: 'Prompt', values: {} }
    const layout = layoutNode(schema, node, defaultTokens, (value) => value.length * 6,
      Object.assign(() => ({ viewId: 'core.text', rows: 2 }), { representations: builtInWidgetLooks }), size === undefined ? {} : { size })
    return {
      graphId: 'g',
      nodes: [{ id: 'n1', x: 0, y: 0, layout, node, isSubgraph: false }],
      links: [], reroutes: [], netStubs: [], groups: [], boundaryNodes: [], diagnostics: [],
    } as unknown as Scene
  }
  const lines = defaultTokens.multilineText.lineHeight

  it('drags one box taller by the pixel while the node keeps its other rows and resize surplus', () => {
    const natural = sceneWith().nodes[0]!.layout
    const scene = sceneWith({ width: natural.width, height: natural.height + 50 })
    const first = scene.nodes[0]!.layout.rows[0]!
    const edgeY = first.y + first.height - 3
    const harness = interactionHarness(scene)

    harness.fire('pointerdown', 60, edgeY)
    // An edit can finish rebuilding the scene while the next drag is underway.
    harness.replaceScene(sceneWith({ width: natural.width, height: natural.height + 50 }))
    harness.fire('pointermove', 60, edgeY + 3 * lines + 4)
    expect(harness.overlays.at(-1)).toMatchObject({
      textBoxLines: { nodeId: 'n1', valueKey: 'first', lines: (5 * lines + 4) / lines },
      textBoxEdge: { nodeId: 'n1', valueKey: 'first' },
    })
    harness.fire('pointerup', 60, edgeY + 3 * lines + 4)
    // One undo step: the box's lines, and the node's stored height moved by
    // the same pixels so the second box keeps its 50 px surplus.
    expect(harness.dispatched).toEqual([{
      command: 'batch',
      params: {
        invocations: [
          { command: 'view.setTextBoxLines', params: { graphId: 'g', nodeId: 'n1', inputId: 'first', lines: (5 * lines + 4) / lines } },
          {
            command: 'view.setNodeSize',
            params: { graphId: 'g', nodeId: 'n1', size: { width: natural.width, height: natural.height + 50 + 3 * lines + 4 } },
          },
        ],
      },
    }])
  })

  it('steps a focused edge one line per arrow key and stops at two lines', () => {
    const scene = sceneWith()
    const second = scene.nodes[0]!.layout.rows[1]!
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', 60, second.y + second.height - 3)
    harness.fire('pointerup', 60, second.y + second.height - 3)
    expect(harness.dispatched).toEqual([])

    harness.fireWindow('keydown', { key: 'ArrowDown', code: 'ArrowDown' })
    expect(harness.dispatched).toEqual([
      { command: 'view.setTextBoxLines', params: { graphId: 'g', nodeId: 'n1', inputId: 'second', lines: 3 } },
    ])
    // Two lines is the floor: stepping up from the declared two changes nothing.
    harness.fireWindow('keydown', { key: 'ArrowUp', code: 'ArrowUp' })
    expect(harness.dispatched).toHaveLength(1)
    harness.fireWindow('keydown', { key: 'Escape', code: 'Escape' })
    harness.fireWindow('keydown', { key: 'ArrowDown', code: 'ArrowDown' })
    expect(harness.dispatched).toHaveLength(1)
  })
})

describe('moving a member by its grip', () => {
  const schema = (minMembers = 1, boxed = false): NodeSchema => ({
    type: 'Stack', displayName: 'Stack', category: 'test', source: 'v3', isOutputNode: false,
    body: [{
      kind: 'group', id: 'loras', displayName: 'LoRAs', reorderable: true,
      member: [
        { kind: 'input', id: 'strength', type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } },
        ...(boxed ? [{ kind: 'input' as const, id: 'weight', type: { kind: 'concrete' as const, name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } }] : []),
      ],
      keys: { kind: 'numbered', prefix: 'lora', start: 0, pad: 0 }, grows: 'button', minMembers, maxMembers: 4, addLabel: 'Add LoRA',
    }],
  })
  const sceneWith = (members: readonly string[], tokens = { ...defaultTokens, memberRemoveCross: true }, boxed = false): Scene => {
    const node = { id: asNodeId('n1'), type: 'Stack', values: {}, dynamic: { loras: { members: [...members] } } }
    const layout = layoutNode(schema(1, boxed), node, tokens, (value) => value.length * 6, measureNumbers())
    return {
      graphId: 'g',
      nodes: [{ id: 'n1', x: 0, y: 0, layout, node, isSubgraph: false }],
      links: [], reroutes: [], netStubs: [], groups: [], boundaryNodes: [], diagnostics: [],
    } as unknown as Scene
  }
  const gripRows = (scene: Scene) => scene.nodes[0]!.layout.rows.filter((row) => row.kind === 'widget' && row.reorder !== undefined) as
    Extract<Scene['nodes'][number]['layout']['rows'][number], { kind: 'widget' }>[]

  it('puts the grip before a member\'s field and the cross after it, each as far from the field as from the outline', () => {
    const scene = sceneWith(['lora0', 'lora1', 'lora2'])
    const layout = scene.nodes[0]!.layout
    const box = canvasPaintTokens.node.box
    const outline = layout.boxes!.find((b) => b.id === 'group:loras')!
    const inner = { left: outline.x + box.stroke, right: outline.x + outline.width - box.stroke }
    const rows = gripRows(scene)
    expect(rows.map((row) => row.reorder!.member)).toEqual(['lora0', 'lora1', 'lora2'])
    for (const row of rows) {
      const gripLeft = row.reorder!.gripX - box.gripWidth / 2
      expect(gripLeft - inner.left).toBe(4)
      expect(row.inset - (gripLeft + box.gripWidth)).toBe(4)
      const crossRight = layout.width - row.crossInset!
      expect(inner.right - crossRight).toBe(4)
      expect(crossRight - box.cross.size - (row.inset + row.width!)).toBe(4)
      expect(row.reorder!.alone).toBeUndefined()
    }
    // Without the cross the field runs to where any field in the group ends.
    const bare = sceneWith(['lora0', 'lora1'], { ...defaultTokens, memberRemoveCross: false })
    for (const row of gripRows(bare)) {
      expect(row.crossInset).toBeUndefined()
      expect(inner.right - (row.inset + row.width!)).toBe(box.fieldGap)
    }
    // A group's only member has a grip that does nothing.
    expect(gripRows(sceneWith(['lora0']))[0]!.reorder).toMatchObject({ member: 'lora0', alone: true })
  })

  it.each([false, true])('removes on a cross click, but not after a drag or at the least count (boxed: %s)', (boxed) => {
    const scene = sceneWith(['lora0', 'lora1'], undefined, boxed)
    const row = scene.nodes[0]!.layout.rows.filter((row) => row.kind === 'widget' || row.kind === 'member').find((row) => row.remove?.member === 'lora1')!
    const x = scene.nodes[0]!.layout.width - row.crossInset! - canvasPaintTokens.node.box.cross.size / 2
    const y = row.y + defaultTokens.rowHeight / 2
    const remove = vi.fn()
    const harness = interactionHarness(scene, { onMemberRemove: remove })
    harness.fire('pointerdown', x, y)
    harness.fire('pointerup', x, y)
    expect(remove).toHaveBeenCalledOnce()
    expect(remove.mock.calls[0]![0]).toMatchObject({ kind: 'memberRemove', remove: { construct: 'loras', member: 'lora1' } })
    harness.fire('pointerdown', x, y)
    harness.fire('pointermove', x + 30, y)
    harness.fire('pointerup', x + 30, y)
    expect(remove).toHaveBeenCalledOnce()
    expect(harness.dispatched).toEqual([])

    const least = sceneWith(['lora0'], undefined, boxed)
    const leastRow = least.nodes[0]!.layout.rows.find((row) => boxed ? row.kind === 'member' : row.kind === 'widget')!
    const disabled = interactionHarness(least, { onMemberRemove: remove })
    const leastX = least.nodes[0]!.layout.width - row.crossInset! - canvasPaintTokens.node.box.cross.size / 2
    const leastY = leastRow.y + defaultTokens.rowHeight / 2
    disabled.fire('pointerdown', leastX, leastY)
    disabled.fire('pointerup', leastX, leastY)
    expect(remove).toHaveBeenCalledOnce()
    expect(disabled.dispatched).toEqual([])
  })

  it('targets the cross after a member button without pressing the button, and respects the minimum', () => {
    const makeScene = (members: string[]): Scene => {
      const scene = sceneWith(members)
      const group = schema().body[0]!
      if (group.kind !== 'group') throw new Error('Expected a group')
      const field = group.member![0]!
      if (field.kind !== 'input') throw new Error('Expected a field')
      const layout = layoutNode({ ...schema(), body: [{ ...group, member: [{
        kind: 'row', rows: [field, { kind: 'button', id: 'reset', label: 'Reset', steps: [] }],
      }] }] }, scene.nodes[0]!.node!, { ...defaultTokens, memberRemoveCross: true },
      (value) => value.length * 6, measureNumbers())
      return { ...scene, nodes: [{ ...scene.nodes[0]!, layout }] }
    }
    const remove = vi.fn()
    const press = vi.fn()
    for (const members of [['lora0', 'lora1'], ['lora0']]) {
      const scene = makeScene(members)
      const row = scene.nodes[0]!.layout.rows.find((row) => row.kind === 'button')!
      if (row.kind !== 'button') throw new Error('Expected a button')
      const harness = interactionHarness(scene, { onMemberRemove: remove, onButtonActivate: press })
      const x = scene.nodes[0]!.layout.width - row.crossInset! - canvasPaintTokens.node.box.cross.size / 2
      const y = row.y + defaultTokens.rowHeight / 2
      harness.fire('pointerdown', x, y)
      harness.fire('pointerup', x, y)
      expect(remove).toHaveBeenCalledTimes(1)
      expect(remove.mock.calls[0]![0]).toMatchObject({ kind: 'memberRemove', remove: { construct: 'loras', member: 'lora0' } })
      expect(press).not.toHaveBeenCalled()
      expect(harness.dispatched).toEqual([])
    }
  })

  it('drops the first member after the last, and the last before the first, as one command each', () => {
    const scene = sceneWith(['lora0', 'lora1', 'lora2'])
    const rows = gripRows(scene)
    const gripY = (index: number) => rows[index]!.y + rows[index]!.height / 2
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', rows[0]!.reorder!.gripX, gripY(0))
    harness.fire('pointermove', rows[0]!.reorder!.gripX, rows[2]!.y + rows[2]!.height - 1)
    expect(harness.overlays.at(-1)).toMatchObject({
      memberDrag: { nodeId: 'n1', construct: 'loras', member: 'lora0', line: { y: rows[2]!.y + rows[2]!.height } },
    })
    harness.fire('pointerup', rows[0]!.reorder!.gripX, rows[2]!.y + rows[2]!.height - 1)
    harness.fire('pointerdown', rows[2]!.reorder!.gripX, gripY(2))
    harness.fire('pointermove', rows[2]!.reorder!.gripX, rows[0]!.y + 1)
    harness.fire('pointerup', rows[2]!.reorder!.gripX, rows[0]!.y + 1)
    expect(harness.dispatched).toEqual([
      { command: 'dynamic.moveMember', params: { graphId: 'g', nodeId: 'n1', construct: 'loras', member: 'lora0', index: 2 } },
      { command: 'dynamic.moveMember', params: { graphId: 'g', nodeId: 'n1', construct: 'loras', member: 'lora2', index: 0 } },
    ])
  })

  it('gives a member drawn as one line of fields one grip, before the line, and one place', () => {
    const field = (id: string) => ({ kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } })
    const lined: NodeSchema = {
      ...schema(),
      body: [{ ...(schema().body[0] as Extract<NodeSchema['body'][number], { kind: 'group' }>), member: [{ kind: 'row', rows: [field('a'), field('b')] }] }],
    }
    const node = { id: asNodeId('n1'), type: 'Stack', values: {}, dynamic: { loras: { members: ['lora0', 'lora1', 'lora2'] } } }
    const layout = layoutNode(lined, node, defaultTokens, (value) => value.length * 6, measureNumbers())
    const grips = layout.rows.filter((row) => row.kind === 'widget' && row.reorder !== undefined) as Extract<LayoutRow, { kind: 'widget' }>[]
    expect(grips.map((row) => [row.inputId, row.reorder!.member])).toEqual([
      ['loras.lora0.a', 'lora0'], ['loras.lora1.a', 'lora1'], ['loras.lora2.a', 'lora2'],
    ])
    // The grip stands 4 px before the line's first field.
    for (const row of grips) expect(row.inset - (row.reorder!.gripX + canvasPaintTokens.node.box.gripWidth / 2)).toBe(4)
    const middle = layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'loras.lora1.b')!
    expect(memberAt(layout, middle.y + 1)).toEqual({ construct: 'loras', member: 'lora1', index: 1, count: 3 })
  })

  it('dims the grip of a group\'s only stored member even while it shows offered ones', () => {
    const atLeastTwo: NodeSchema = { ...schema(2) }
    const node = { id: asNodeId('n1'), type: 'Stack', values: {}, dynamic: { loras: { members: ['lora0'] } } }
    const layout = layoutNode(atLeastTwo, node, defaultTokens, (value) => value.length * 6, measureNumbers())
    const grips = layout.rows.flatMap((row) => row.kind === 'widget' && row.reorder !== undefined ? [row.reorder] : [])
    expect(grips).toEqual([expect.objectContaining({ member: 'lora0', alone: true })])
  })

  it('shows no line beside the member itself, and Escape or a release outside the group changes nothing', () => {
    const scene = sceneWith(['lora0', 'lora1', 'lora2'])
    const rows = gripRows(scene)
    const x = rows[1]!.reorder!.gripX
    const harness = interactionHarness(scene)
    harness.fire('pointerdown', x, rows[1]!.y + rows[1]!.height / 2)
    harness.fire('pointermove', x, rows[1]!.y + rows[1]!.height - 1)
    expect(harness.overlays.at(-1)).toMatchObject({ memberDrag: { member: 'lora1' } })
    expect((harness.overlays.at(-1) as { memberDrag: { line?: unknown } }).memberDrag.line).toBeUndefined()
    harness.fire('pointerup', x, rows[1]!.y + rows[1]!.height - 1)
    harness.fire('pointerdown', x, rows[1]!.y + rows[1]!.height / 2)
    harness.fire('pointermove', x, rows[2]!.y + rows[2]!.height - 1)
    harness.fireWindow('keydown', { key: 'Escape', code: 'Escape' })
    harness.fire('pointerup', x, rows[2]!.y + rows[2]!.height - 1)
    harness.fire('pointerdown', x, rows[1]!.y + rows[1]!.height / 2)
    harness.fire('pointermove', x, -40)
    harness.fire('pointerup', x, -40)
    expect(harness.dispatched).toEqual([])
    expect(harness.overlays.at(-1)).not.toHaveProperty('memberDrag')
  })
})

describe("a group's add row", () => {
  it('lightens under the pointer, sinks while held and adds the member on release', () => {
    const scene = interactionScene() as any
    scene.nodes[1].layout.pins = []
    scene.nodes[1].layout.rows = [{
      kind: 'growth', y: 30, height: 24, inset: 4, construct: 'loras', label: 'Add LoRA',
      frames: [{ construct: 'loras', members: ['lora1'], seq: 2 }],
    }]
    const harness = interactionHarness(scene)
    const button = { nodeId: 'n2', key: 'growth:loras' }
    harness.fire('pointermove', 250, 52)
    expect((harness.overlays.at(-1) as any).hoveredButton).toEqual(button)
    harness.fire('pointerdown', 250, 52)
    expect((harness.overlays.at(-1) as any).pressedButton).toEqual(button)
    harness.fire('pointerup', 250, 52)
    expect((harness.overlays.at(-1) as any).pressedButton).toBeUndefined()
    expect(harness.dispatched.at(-1)).toMatchObject({ command: 'dynamic.materialize', params: { nodeId: 'n2' } })

    // Dragged off before release: no longer pressed, and nothing is added.
    const count = harness.dispatched.length
    harness.fire('pointerdown', 250, 52)
    harness.fire('pointermove', 250, 120)
    expect((harness.overlays.at(-1) as any).pressedButton).toBeUndefined()
    harness.fire('pointerup', 250, 120)
    expect(harness.dispatched).toHaveLength(count)
  })
})

it('asks what an occupied socket could take only when the wire reaches its node, and lands a wire released before the answer', async () => {
  const image = { kind: 'concrete', name: 'IMAGE' } as const
  const latent = { kind: 'concrete', name: 'LATENT' } as const
  const variable = { kind: 'variable', templateId: 'T' } as const
  const schemas: Record<string, NodeSchema> = {
    Source: { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: image }, { kind: 'output', id: 'latent', type: latent }] },
    Gate: { type: 'Gate', displayName: 'Gate', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: variable, optional: false }, { kind: 'output', id: 'value', type: variable }] },
  }
  const resolve = (type: string) => schemas[type]
  const gates = ['near', 'far']
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'asked-sockets', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
      source: { id: 'source', type: 'Source', values: {} },
      ...Object.fromEntries(gates.map((id) => [id, { id, type: 'Gate', values: {} }])),
    }, links: Object.fromEntries(gates.map((id) => [`to-${id}`, { id: `to-${id}`, from: { node: 'source', port: 'image' }, to: { node: id, port: 'value' } }])),
    nets: {}, reroutes: {} },
  }, view: { graphs: { root: { nodes: { source: { position: { x: 0, y: 0 } },
    near: { position: { x: 400, y: 0 } }, far: { position: { x: 400, y: 300 } } } } } } }).document!
  for (const mode of ['wait', 'early', 'click', 'cancel']) {
    const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined, () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const built = buildScene({ document, graphId: 'root', resolve, tokens: defaultTokens,
      measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    // The page holds a copy from the background, which cannot answer by itself.
    const scene = structuredClone(built)
    const asked: string[][] = []
    const answers: (() => void)[] = []
    const harness = interactionHarness(scene, {
      dispatch: (invocation) => store.dispatch(invocation),
      replacementInputTypes: (_scene, sockets) => new Promise((settle) => {
        asked.push(sockets.map((socket) => `${socket.node}.${socket.port}`))
        answers.push(() => settle(sockets.map((socket) =>
          replacementInputType(built.nodes.find((node) => node.id === socket.node)!, socket.port, socket.replaceBinding))))
      }),
    })
    const source = scene.nodes.find((node) => node.id === 'source')!
    const near = scene.nodes.find((node) => node.id === 'near')!
    const far = scene.nodes.find((node) => node.id === 'far')!
    const from = source.layout.pins.find((pin) => pin.portId === 'latent')!
    const to = near.layout.pins.find((pin) => pin.direction === 'in')!
    const targets = () => (harness.overlays.at(-1) as { dropTargets?: ReadonlySet<string> }).dropTargets
    const key = dropTargetKey('near', 'value', 'in')
    const click = mode === 'click' || mode === 'cancel'
    if (click) harness.clickSocket(source.x + source.layout.width, source.y + from.y)
    else harness.fire('pointerdown', source.x + source.layout.width, source.y + from.y)
    harness.fire('pointermove', 250, 500)
    expect(asked).toEqual([])
    // Two nodes are asked about before either answer arrives; both answers count.
    harness.fire('pointermove', far.x, far.y + to.y)
    harness.fire('pointermove', near.x, near.y + to.y)
    expect(asked).toEqual([['far.value'], ['near.value']])
    expect(targets()?.has(key)).toBe(false)
    if (click) harness.clickSocket(near.x, near.y + to.y)
    if (mode === 'cancel') harness.fireWindow('keydown', { code: 'Escape' })
    if (mode === 'early') harness.fire('pointerup', near.x, near.y + to.y)
    expect(store.doc).toEqual(document)
    for (const answer of answers) answer()
    await new Promise((settled) => setTimeout(settled, 0))
    if (mode === 'cancel') {
      expect(store.doc).toEqual(document)
      harness.controller.dispose()
      continue
    }
    if (mode === 'wait') {
      expect(targets()?.has(key)).toBe(true)
      harness.fire('pointermove', 250, 500)
      expect([...targets()!].sort()).toEqual([dropTargetKey('far', 'value', 'in'), key].sort())
      harness.fire('pointermove', near.x, near.y + to.y)
      harness.fire('pointerup', near.x, near.y + to.y)
    }
    expect(asked).toHaveLength(2)
    expect(Object.values(store.doc.graphs.root!.links).find((link) => 'port' in link.to && link.to.node === 'near')?.from).toEqual({ node: 'source', port: 'latent' })
    harness.controller.dispose()
  }
})

it('asks ahead about occupied sockets on screen, nearest the wire first, one question at a time and no more than 24', async () => {
  const variable = { kind: 'variable', templateId: 'T' } as const
  const schemas: Record<string, NodeSchema> = {
    Source: { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }, { kind: 'output', id: 'latent', type: { kind: 'concrete', name: 'LATENT' } }] },
    Gate: { type: 'Gate', displayName: 'Gate', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: variable, optional: false }, { kind: 'output', id: 'value', type: variable }] },
  }
  const resolve = (type: string) => schemas[type]
  const gates = Array.from({ length: 30 }, (_, index) => `gate${index}`)
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'asked-ahead', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 100, nodes: {
      source: { id: 'source', type: 'Source', values: {} },
      ...Object.fromEntries(gates.map((id) => [id, { id, type: 'Gate', values: {} }])),
    }, links: Object.fromEntries(gates.map((id) => [`to-${id}`, { id: `to-${id}`, from: { node: 'source', port: 'image' }, to: { node: id, port: 'value' } }])),
    nets: {}, reroutes: {} },
  }, view: { graphs: { root: { nodes: { source: { position: { x: 0, y: 0 } },
    // The last two gates are off the page.
    ...Object.fromEntries(gates.map((id, index) => [id, { position: { x: index < 28 ? 400 + index * 300 : -5000, y: 0 } }])) } } } } }).document!
  const built = buildScene({ document, graphId: 'root', resolve, tokens: defaultTokens,
    measure: (text) => text.length * 6, widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
  const asked: string[] = []
  let answer = (): void => undefined
  const harness = interactionHarness(structuredClone(built), {
    replacementInputTypes: (_scene, sockets) => new Promise((settle) => {
      asked.push(sockets[0]!.node)
      answer = () => settle(sockets.map((socket) =>
        replacementInputType(built.nodes.find((node) => node.id === socket.node)!, socket.port, socket.replaceBinding)))
    }),
  })
  Object.assign((harness.controller as unknown as { canvas: object }).canvas, { clientWidth: 10_000, clientHeight: 1_000 })
  const source = built.nodes.find((node) => node.id === 'source')!
  harness.fire('pointerdown', source.x + source.layout.width, source.y + source.layout.pins.find((pin) => pin.portId === 'latent')!.y)
  expect(asked).toEqual([])
  harness.fire('pointermove', 1050, 500)
  for (let count = 1; count <= 24; count += 1) {
    expect(asked).toHaveLength(count)
    answer()
    await new Promise((settled) => setTimeout(settled, 0))
  }
  expect(asked).toHaveLength(24)
  expect(asked.slice(0, 3)).toEqual(['gate2', 'gate1', 'gate3'])
  expect(asked).not.toContain('gate28')
  const targets = (harness.overlays.at(-1) as { dropTargets: ReadonlySet<string> }).dropTargets
  expect(asked.every((id) => targets.has(dropTargetKey(id, 'value', 'in')))).toBe(true)
  harness.controller.dispose()
})

it('sets a multitype input to the kind wired in, whether its subgraph is open in place or entered', () => {
  const mask: TypeExpr = { kind: 'concrete', name: 'MASK' }
  const media: NodeSchema = { type: 'Media', displayName: 'Media', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'typeChoice', id: 'input', required: true, default: 'image', rows: [], variants: [
      { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
      { key: 'mask', type: mask, rows: [] },
    ] }] }
  const source: NodeSchema = { ...media, type: 'Source', body: [{ kind: 'output', id: 'mask', type: mask }] }
  const resolve = (type: string) => type === 'Media' ? media : source
  for (const view of ['open', 'entered'] as const) {
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'connect-kind', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
        use: { id: 'use', type: '#body', values: {} }, outside: { id: 'outside', type: 'Source', values: {} },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
        inside: { id: 'inside', type: 'Source', values: {} },
        media: { id: 'media', type: 'Media', values: {}, dynamic: { input: { selected: 'image' } } },
      } },
    }, view: { graphs: {
      root: { nodes: { use: { position: { x: 400, y: 100 }, frame: { open: true } }, outside: { position: { x: 0, y: 100 } } } },
      body: { nodes: { inside: { position: { x: 0, y: 300 } }, media: { position: { x: 350, y: 100 } } } },
    } } }).document!
    const store = new DocumentStore(document, coreCommandRegistry([], resolve), 200, undefined,
      () => ({ kind: 'initial', schemaResolverFor: () => resolve }))
    const sceneOf = () => buildScene({ document: store.doc, graphId: view === 'entered' ? 'body' : 'root',
      resolve: documentResolver(store.doc, resolve), tokens: defaultTokens, measure: (text) => text.length * 6,
      widgetMeasure: measureNumbers(),
      ...(view === 'entered' ? { occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true } } : {}),
    })
    const scene = sceneOf()
    const drawn = (id: string) => scene.nodes.find((node) => node.id === id || node.source?.nodeId === id)!
    const from = drawn(view === 'entered' ? 'inside' : 'outside')
    const to = drawn('media')
    const out = from.layout.pins.find((pin) => pin.direction === 'out')!
    const into = to.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'input')!
    const harness = interactionHarness(scene, { dispatch: (invocation) => {
      const result = store.dispatch(commandForScene(sceneOf(), invocation, store.doc))
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
      return result
    } })
    harness.fire('pointerdown', from.x + (out.x ?? from.layout.width), from.y + out.y)
    harness.fire('pointermove', to.x + (into.x ?? 0), to.y + into.y)
    harness.fire('pointerup', to.x + (into.x ?? 0), to.y + into.y)
    expect(store.doc.graphs.body!.nodes.media!.dynamic?.['input'], view).toEqual({ selected: 'mask' })
    harness.controller.dispose()
  }
})
