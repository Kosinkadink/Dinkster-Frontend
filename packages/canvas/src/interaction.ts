/**
 * Interaction controller. Framework-free: translates pointer gestures
 * over the canvas into document COMMANDS (via the host) plus ephemeral
 * overlay state (selection, drag offsets, ghost link) that never touches the
 * document. Gesture interception is explicit: every pointerdown resolves one
 * hit and claims one gesture; nothing else sees it.
 *
 * Gestures:
 * - empty: drag = pan (Ctrl+drag = marquee select); click = clear selection
 * - header/body: click = select (Ctrl toggles, Shift adds the connected
 *   range); drag = move selection, ONE move command on release
 * - out pin: drag = new link, ghost + compatible input pins highlighted
 * - mouse click on a socket: keep that wire until a compatible click or Escape
 * - in pin (free): drag = new link seeking an output
 * - fresh link drag dropped on EMPTY canvas: host.onLinkDropOnEmpty
 *   (compatible-node search); rewires dropped on empty still disconnect
 * - in pin (connected): drag = grab the existing link; drop on an input =
 *   link.rewire (one undo step), drop on nothing = link.disconnect
 * - Shift+drag on a connected input = fresh replacement candidate; the old
 *   driver remains until a legal output drop atomically replaces it
 * - widget row: click = host.onWidgetActivate (expand/edit lives above)
 * - section header: click = toggle collapse, ONE view.setSectionCollapsed
 * - link body: click = select link (shift toggles); deletion lives above
 * - reroute dot: click = select (shift toggles); drag = move selection, ONE
 *   reroute.move on release; Alt+drag = new link FROM the junction
 * - reroute hover: reveals ghost sockets left (input) and right (output) of
 *   the dot; dragging the right socket pulls a new link FROM the junction
 *   (same as Alt+drag, but discoverable), dragging the left one seeks a
 *   producer INTO it (link.connect replaces any existing driver)
 * - out-pin/reroute drags accept reroute dots as drop targets (set driver /
 *   fan out); in-pin drags accept reroutes as sources
 * - node border: drag any corner/edge = ghost preview, ONE atomic
 *   view.setNodeSize (position + size) on release
 * - double-click on a link: ask the host for reroute vs node-splice menu
 * - title-bar minimize arrow: click toggles minimized state (the whole
 *   selection when the node is selected, else that node alone); a drag from
 *   it moves the node like the rest of the title bar
 * - subgraph mark: click = host.onBadgeClick, double-click =
 *   host.onOpenSubgraph; a drag from it moves the node
 * - double-click on a node's title: toggle minimized state for its selection
 * - double-click on empty canvas: host.onOpenPalette
 * - right-click: select the item under the cursor (preserving an existing
 *   multi-selection that contains it), then host.onContextMenu
 * - wheel: scroll overflowing text, otherwise cursor-anchored zoom or two-axis pan
 */

import {
  reachable,
  asGraphDefId,
  asNodeId,
  admittedInputType,
  asPortId,
  asRerouteId,
  boundaryButtons,
  boundaryItems,
  canonicalTypeIdOf,
  cardinalityOf,
  catalogTypesCompatible,
  belongsToGroup,
  containingGroup,
  initialGroupMembership,
  groupBoxKey,
  dragNumericValue,
  elabInputsOf,
  isIntegerWidgetValue,
  widgetValueOf,
  numericStepConstraints,
  numericStepPrecision,
  portRefKey,
  stepNumericValue,
  withBoundaryItems,
  type IntegerWidgetValue,
  typesCompatible,
  rerouteBoundaryInput,
  rerouteInputTargets,
  rerouteOutputSource,
  type CommandInvocation,
  type BoundaryItem,
  type Json,
  type JsonObject,
  type DiagnosticRef,
  type MaterializeFrame,
  type EffectiveLinkIdentity,
  type LinkEndpoint,
  type ListCountFact,
  type LookupCallSpec,
  type OccurrenceLinkEndpoint,
  type TypeExpr,
  type WidgetSpec,
  type NodeViewState,
  type WorkflowDocument,
} from '@dinkster/core'
import { hitTestBadge, SUBGRAPH_BADGE, type BadgeHit, type BadgeRect, type NodeBadge } from './badges.js'
import { controllerChipContains } from './controller-chip.js'
import { subgraphMarkRect } from './registry-painter.js'
import { hitTestToolbox, insideToolbox, type ToolboxButtonRect } from './toolbox.js'
import { frameWireTarget, hitTest, hitTestRerouteRevealZone, hoveredNodeAt, pinPosition, previewEdgeShown, PIN_HIT_RADIUS, type Hit, type HitOptions, type ResizeHandle } from './hit.js'
import { canvasPaintTokens, IN_NODE_EDITORS, type DesignTokens } from './tokens.js'
import { BOUNDARY_ADD_SLOT, clampTextBoxLines, memberRemovalAt, memberSpans, multilineWidgetHeight, projectPictureHeight, projectTextBoxLines, sectionSubgraphMarkRect, type LayoutRow, type MemberGrip, type PinLayout } from './layout.js'
import { PointerTrace, type PointerTraceEntry, type PointerTraceReason } from './pointer-trace.js'
import { touchNavViewport } from './touch-nav.js'
import { trackControlKey, wheelNavigationViewport, type WheelNavigationMode } from './zoom.js'
import {
  boundaryTargetKey,
  dropTargetKey,
  drawsPassedValueAsEditor,
  rerouteTargetKey,
  type CanvasRenderer,
  type GhostLink,
  type OverlayState,
  type PlacementGhost,
  previewSurfaceAffordanceRect,
} from './renderer.js'
import {
  boundaryFieldNode,
  boundarySceneId,
  boundaryNodesInGroup,
  frameOccludedAt,
  scenePaintOrder,
  nodesInGroup,
  groupsInGroup,
  groupItemGeometry,
  frameBoundsForMoves,
  frameBoundaryGrowthCommands,
  REROUTE_RADIUS,
  reroutesInGroup,
  sceneEndId,
  previewFoldedOf,
  replacementInputType,
  scopedSceneId,
  type Scene,
  type SceneBoundaryNode,
  type SceneLink,
  type SceneLinkEnd,
  type SceneNode,
  type OccurrenceLinkIntention,
  type SceneReroute,
  sceneNodeTarget,
} from './scene.js'
import { autoSpecialization, slotSpecialization } from './dynamic-slot.js'

/** Screen-space distance before a press becomes a drag. */
const DRAG_THRESHOLD = 4

/** Two Chromium pointer-coordinate quanta, expressed in CSS pixels. */
const POINTER_COORDINATE_TOLERANCE_PX = 2 / 65_536

/** Smallest width/height a group can be resized to (world units). */
const GROUP_MIN_SIZE = canvasPaintTokens.group.minSize

/** The `MouseEvent.buttons` bit for a `MouseEvent.button` value. */
const buttonsBit = (button: number): number =>
  button === 0 ? 1 : button === 1 ? 4 : button === 2 ? 2 : button === 3 ? 8 : button === 4 ? 16 : 0

/** Gestures that carry positional work a missed release should complete. */
const isMoveFamilyKind = (kind: Gesture['kind']): boolean =>
  kind === 'node' ||
  kind === 'reroute-move' ||
  kind === 'boundary-move' ||
  kind === 'group' ||
  kind === 'group-resize' ||
  kind === 'resize'

/** The command that stores a widget row's new value where the row's value lives. */
const rowValueCommand = (row: Extract<LayoutRow, { kind: 'widget' }>, graphId: string, nodeId: string, value: Json): CommandInvocation =>
  ({ command: 'node.setValue', params: {
    graphId: row.familyOwner?.graphId ?? graphId,
    nodeId: row.familyOwner?.nodeId ?? nodeId,
    inputId: row.familyOwner?.valueKey ?? row.valueKey,
    value,
  } })

/** Resolve projected scene addresses before commands reach the document store. */
export function commandForScene(
  scene: Scene,
  invocation: CommandInvocation,
  document?: WorkflowDocument,
  addedSources: ReadonlyMap<string, NonNullable<SceneNode['source']>> = new Map(),
  growFrames: typeof frameBoundaryGrowthCommands = frameBoundaryGrowthCommands,
): CommandInvocation {
  const object = (value: Json | undefined): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (object(invocation.params) && invocation.params.graphId === scene.graphId) {
    const params = invocation.params
    if (invocation.command === 'reroute.insert' && object(params.position) &&
        typeof params.position.x === 'number' && typeof params.position.y === 'number') {
      const link = scene.links.find((link) => link.id === params.linkId)
      invocation = { ...invocation, params: { ...params,
        position: innerReroutePosition(scene, params.position as { x: number; y: number }, link?.source?.frameId),
      } }
    }
    const key = invocation.command === 'reroute.move' ? 'positions' : invocation.command === 'selection.move' ? 'reroutes' : undefined
    if (key !== undefined && object(params[key])) {
      invocation = { ...invocation, params: { ...params, [key]: Object.fromEntries(Object.entries(params[key]).map(([id, position]) => [id,
        object(position) && typeof position.x === 'number' && typeof position.y === 'number'
          ? innerReroutePosition(scene, position as { x: number; y: number }, scene.reroutes.find((dot) => dot.id === id)?.source?.frameId)
          : position,
      ])) } }
    }
  }
  const routed = routeCommandForScene(scene, invocation, document, addedSources, growFrames)
  if (document === undefined) return routed
  const params = invocation.params
  if (!object(params) || params.graphId !== scene.graphId) return routed
  const roles: CommandInvocation[] = []
  const choose = (from: Json | undefined, to: Json | undefined) => {
    if (!object(from) || !object(to) || typeof to.node !== 'string' || typeof to.port !== 'string') return
    const target = scene.nodes.find((node) => node.id === to.node)
    const region = target?.node.region
    if (target === undefined || region === undefined || region.statePorts?.includes(to.port) ||
        !boundaryItems(document.graphs[target.node.type.slice(1)]?.boundary, 'inputs').some((item) => item.id === to.port)) return
    const type = sceneEndpointType(scene, from)
    if (type === undefined) return
    const { graphId, nodeId } = sceneNodeTarget(scene, target)
    roles.push({ command: 'region.setPortRole', params: {
      graphId, nodeId,
      side: 'input', portId: to.port, role: type.kind === 'list' ? 'element' : 'broadcast',
    } })
  }
  if (invocation.command === 'link.connect') choose(params.from, params.to)
  if (invocation.command === 'link.rewire') {
    const link = scene.links.find((link) => link.id === params.linkId)
    if (link?.from.kind === 'port') choose(link.from, params.to)
  }
  if (invocation.command === 'link.rewireSource' && Array.isArray(params.linkIds)) {
    const ids = params.linkIds
    for (const link of scene.links.filter((link) => ids.includes(link.id))) {
      if (link.to.kind === 'port') choose(params.from, link.to)
    }
  }
  if (roles.length === 0) return routed
  const invocations = routed.command === 'batch' && object(routed.params) && Array.isArray(routed.params.invocations)
    ? routed.params.invocations : [routed as unknown as Json]
  return { command: 'batch', params: { invocations: [...invocations, ...roles] as unknown as Json[] } }
}

function innerReroutePosition(scene: Scene, point: { x: number; y: number }, frameId?: string): { x: number; y: number } {
  const frame = scene.nodes.find((node) => node.id === frameId)
  const margin = REROUTE_RADIUS * 2
  if (frame?.frame !== undefined) {
    const wall = frame.regionKind !== undefined ? canvasPaintTokens.region.wallWidth : 0
    const left = frame.x + wall + margin
    const right = frame.x + frame.layout.width - wall - margin
    return { x: Math.max(left, Math.min(right, point.x)),
      y: Math.max(frame.y + frame.layout.headerHeight + frame.frame.stripHeight + margin,
        Math.min(frame.y + frame.layout.height - margin, point.y)) }
  }
  let x = point.x
  for (const panel of scene.boundaryNodes) {
    if (point.y < panel.y - margin || point.y > panel.y + panel.layout.height + margin) continue
    if (x < panel.x - margin || x > panel.x + panel.layout.width + margin) continue
    x = panel.side === 'inputs' ? panel.x + panel.layout.width + margin : panel.x - margin
  }
  return { x, y: point.y }
}

function sceneEndpointType(scene: Scene, end: JsonObject, visited = new Set<string>()): TypeExpr | undefined {
  if (typeof end.reroute === 'string') {
    if (visited.has(end.reroute)) return undefined
    visited.add(end.reroute)
    const link = scene.links.find((link) => link.to.kind === 'reroute' && link.to.reroute === end.reroute)
    return link?.from.kind === 'reroute' || link?.from.kind === 'port'
      ? sceneEndpointType(scene, link.from as unknown as JsonObject, visited) : undefined
  }
  return scene.nodes.find((node) => node.id === end.node)?.layout.pins.find((pin) => pin.direction === 'out' &&
    (typeof end.tap === 'string' ? pin.widgetTap === true && pin.address.port === end.tap
      : pin.widgetTap !== true && pin.portId === end.port))?.type
}

function routeCommandForScene(
  scene: Scene,
  invocation: CommandInvocation,
  document?: WorkflowDocument,
  addedSources: ReadonlyMap<string, NonNullable<SceneNode['source']>> = new Map(),
  growFrames: typeof frameBoundaryGrowthCommands = frameBoundaryGrowthCommands,
): CommandInvocation {
  const object = (value: Json | undefined): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value)
  const { command, params } = invocation
  if (!object(params)) return invocation
  if (command === 'node.drop' && object(params.positions) && object(params.point) &&
      typeof params.point.x === 'number' && typeof params.point.y === 'number') {
    const destination = nodeDropDestination(scene, { x: params.point.x, y: params.point.y }, Object.keys(params.positions))
    if (destination === undefined) return invocation
    const ids = Object.keys(params.positions)
    const changesOwner = ids.some((id) => {
      const node = scene.nodes.find((node) => node.id === id)
      let parent = node?.source?.frameId
      while (parent !== undefined) {
        if (ids.includes(parent)) return false
        parent = scene.nodes.find((node) => node.id === parent)?.source?.frameId
      }
      return (node === undefined ? scene.graphId : sceneNodeTarget(scene, node).graphId) !== destination.graphId ||
        node?.source?.frameId !== destination.frameId
    })
    if (!changesOwner && params.reroutes === undefined && params.groups === undefined &&
        params.boundary === undefined && params.netViews === undefined) return commandForScene(scene, { command: 'node.move', params: {
      graphId: scene.graphId, positions: params.positions,
    } }, document, addedSources, growFrames)
    return invocation
  }
  if (command === 'batch' && Array.isArray(params.invocations)) {
    const original = params.invocations
    const invocations = original.flatMap((item) => {
      if (!object(item) || typeof item.command !== 'string') return [item]
      if (item.command === 'dynamic.materialize' && object(item.params) && Array.isArray(item.params.frames)) {
        const materialize = item.params
        const target = scene.nodes.find((node) => materialize.graphId === scene.graphId && node.id === materialize.nodeId ||
          node.source?.graphId === materialize.graphId && node.source?.nodeId === materialize.nodeId)
        const frame = scene.nodes.find((node) => node.id === target?.source?.frameId)
        const child = frame?.frame === undefined ? undefined : document?.graphs[frame.frame.graphId]
        const crossed = original.some((connection) => {
          if (!object(connection) || connection.command !== 'link.connect' || !object(connection.params)) return false
          const { from, to } = connection.params
          if (!object(from) || !object(to)) return false
          const other = from.node === target?.id ? to : to.node === target?.id ? from : undefined
          if (other === undefined || frame === undefined) return false
          let parent = scene.nodes.find((node) => node.id === other.node)?.source?.frameId
          while (parent !== undefined) {
            if (parent === frame.id) return false
            parent = scene.nodes.find((node) => node.id === parent)?.source?.frameId
          }
          return true
        })
        // Keep the occurrence identity until the host can resolve its boundary ownership.
        if (crossed && document === undefined) return [item]
        if (crossed && child !== undefined) {
          const frames = item.params.frames.filter((entry) => !object(entry) ||
            ![...boundaryItems(child.boundary, 'inputs'), ...boundaryItems(child.boundary, 'outputs')].some((boundary) =>
              boundary.binds.kind === 'construct' && boundary.binds.node === target?.source?.nodeId &&
              boundary.binds.port === entry.construct))
          if (frames.length === 0) return []
          item = { ...item, params: { ...item.params, frames } }
        }
      }
      const routed = commandForScene(scene, item as unknown as CommandInvocation, document, addedSources, growFrames)
      return routed.command === 'batch' && object(routed.params) && Array.isArray(routed.params.invocations)
        ? routed.params.invocations : [routed as unknown as Json]
    })
    return { command, params: { ...params, invocations } }
  }
  if (command === 'boundary.unbind' && (params.keepItem === true || params.keepInput === true)) {
    const links = scene.links.filter((link) => link.boundary && !link.hidden &&
      (link.source?.graphId ?? scene.graphId) === params.graphId &&
      (params.side === 'outputs'
        ? (link.to.kind === 'boundary' ? link.to.item : link.to.kind === 'port' ? link.to.port : undefined) === params.itemId
        : (link.from.kind === 'boundary' ? link.from.item : link.from.kind === 'port' ? link.from.port : undefined) === params.itemId))
    // Capture the occurrence's input type before unbinding changes its constraints.
    const type = params.side === 'inputs' ? links[0]?.fromType : undefined
    const panel = params.graphId === scene.graphId ? scene.boundaryNodes.find((node) => node.side === params.side)
      : scene.nodes.find((node) => node.id === links[0]?.source?.frameId)
    const name = panel?.layout.pins.find((pin) => pin.portId === params.itemId)?.label
    if (links.length > 0) return { ...invocation, params: { ...params,
      ...(params.retainType !== undefined || type === undefined ? {} : { retainType: type as unknown as Json,
        ...(params.retainName !== undefined || name === undefined ? {} : { retainName: name }),
      }),
      ...(params.pinHeight === undefined ? { pinHeight: Math.min(...links.map((link) =>
        (params.side === 'outputs' ? link.y1 : link.y2) - (link.source?.offsetY ?? 0))) } : {}),
    } }
  }
  if (params.graphId !== scene.graphId) return invocation
  if (((command === 'reroute.move' || command === 'selection.move') && object(params[command === 'reroute.move' ? 'positions' : 'reroutes'])) ||
      ((command === 'reroute.remove' || command === 'graph.deleteItems') && Array.isArray(params.rerouteIds))) {
    const key = command === 'reroute.move' ? 'positions' : command === 'selection.move' ? 'reroutes' : 'rerouteIds'
    const entries = params[key]
    const ids = Array.isArray(entries) ? entries : Object.keys(entries as JsonObject)
    const local = scene.reroutes.filter((dot) => dot.occurrenceOwner !== undefined && ids.includes(dot.id))
    if (local.length > 0) {
      const owners = new Map<string, SceneReroute[]>()
      for (const dot of local) {
        const owner = JSON.stringify(dot.occurrenceOwner)
        owners.set(owner, [...owners.get(owner) ?? [], dot])
      }
      const invocations: CommandInvocation[] = [...owners.values()].map((dots) => ({
        command: Array.isArray(entries) ? 'occurrence.reroute.remove' : 'occurrence.reroute.move',
        params: { owner: dots[0]!.occurrenceOwner as unknown as Json,
          ...(Array.isArray(entries) ? { rerouteIds: dots.map((dot) => dot.source?.id ?? dot.id),
            reconnect: command === 'graph.deleteItems' ? false : params.reconnect ?? true,
          } : { positions: Object.fromEntries(dots.map((dot) => {
            const point = (entries as JsonObject)[dot.id] as JsonObject
            return [dot.source?.id ?? dot.id, { x: Number(point.x) - (dot.source?.offsetX ?? 0),
              y: Number(point.y) - (dot.source?.offsetY ?? 0) }]
          })) }),
        },
      }))
      const remaining = Array.isArray(entries) ? entries.filter((id) => !local.some((dot) => dot.id === id))
        : Object.fromEntries(Object.entries(entries as JsonObject).filter(([id]) => !local.some((dot) => dot.id === id)))
      if (command === 'selection.move' || command === 'graph.deleteItems' || Object.keys(remaining).length > 0)
        invocations.push(commandForScene(scene, { command, params: { ...params, [key]: remaining } }, document, addedSources, growFrames))
      return invocations.length === 1 ? invocations[0]! : { command: 'batch', params: { invocations: invocations as unknown as Json[] } }
    }
  }
  if (command === 'reroute.insert' && typeof params.linkId === 'string') {
    const link = scene.links.find((link) => link.id === params.linkId)
    if (link?.effectiveIdentity?.kind === 'occurrence') {
      const position = params.position
      return { command: 'occurrence.reroute.insert', params: {
        owner: link.effectiveIdentity.owner as unknown as Json, linkId: link.effectiveIdentity.linkId,
        position: object(position) && typeof position.x === 'number' && typeof position.y === 'number'
          ? { x: position.x - (link.source?.offsetX ?? 0), y: position.y - (link.source?.offsetY ?? 0) } : position ?? null,
      } }
    }
    const binding = link?.boundaryBinding
    const boundary = link?.to.kind === 'boundary' ? link.to : link?.from.kind === 'boundary' ? link.from : undefined
    const frameEnd = link?.to.kind === 'port' && link.to.node === link.source?.frameId ? link.to
      : link?.from.kind === 'port' && link.from.node === link.source?.frameId ? link.from : undefined
    const itemId = link?.boundaryItem ?? boundary?.item ?? frameEnd?.port
    if (link?.boundary && binding !== undefined && itemId !== undefined) {
      const position = params.position
      return { command: 'boundary.insertReroute', params: {
        graphId: link.source?.graphId ?? scene.graphId,
        side: boundary?.side ?? (frameEnd === link.from ? 'inputs' : 'outputs'), itemId,
        binding: binding as unknown as Json,
        position: object(position) && typeof position.x === 'number' && typeof position.y === 'number'
          ? { x: position.x - (link.source?.offsetX ?? 0), y: position.y - (link.source?.offsetY ?? 0) } : position ?? null,
      } }
    }
  }
  if (command === 'link.connect' && object(params.from) && object(params.to) &&
      (params.to.port === BOUNDARY_ADD_SLOT || params.from.port === BOUNDARY_ADD_SLOT)) {
    // Keep scoped ids until the document is available to allocate the new socket.
    if (document === undefined) return invocation
    const { from, to } = params
    const input = to.port === BOUNDARY_ADD_SLOT
    const side = input ? 'inputs' : 'outputs'
    const fixed = input ? from : to
    const frame = scene.nodes.find((node) => node.id === (input ? to : from).node)
    const graph = frame?.frame === undefined ? undefined : document.graphs[frame.frame.graphId]
    const port = String(fixed.port ?? fixed.tap ?? 'value')
    const pin = scene.nodes.find((node) => node.id === fixed.node)?.layout.pins.find((pin) =>
      pin.direction === (input ? 'out' : 'in') && (fixed.tap === undefined ? pin.portId === port : pin.address.port === port && pin.widgetTap))
    const outerType = input ? sceneEndpointType(scene, from) : pin?.type
    const type = frame?.regionKind !== undefined && outerType?.kind === 'list' ? outerType.element : outerType
    if (frame?.frame !== undefined && graph !== undefined && type !== undefined) {
      const items = [...boundaryItems(graph.boundary, 'inputs'), ...boundaryItems(graph.boundary, 'outputs')]
      const taken = [...items, ...boundaryButtons(graph.boundary)]
      let id = port
      for (let suffix = 2; taken.some((item) => item.id === id); suffix++) id = `${port}_${suffix}`
      const label = pin?.label ?? port
      let displayName = label
      for (let suffix = 2; items.some((item) => (item.displayName ?? item.id) === displayName); suffix++) displayName = `${label} ${suffix}`
      const item: BoundaryItem = { id, displayName, binds: { kind: 'unbound', type } }
      const next = { ...document, graphs: { ...document.graphs, [graph.id]: { ...graph,
        boundary: withBoundaryItems(graph.boundary, side, [...boundaryItems(graph.boundary, side), item]),
      } } }
      const connect = commandForScene(scene, { command, params: { ...params,
        ...input ? { to: { ...to, port: id } } : { from: { ...from, port: id } },
      } }, next, addedSources, growFrames)
      return { command: 'batch', params: { invocations: [
        { command: 'boundary.addItem', params: { graphId: graph.id, side, kind: 'unbound',
          itemId: id, displayName, type: type as unknown as Json } },
        ...!input && frame.regionKind !== undefined && outerType?.kind !== 'list' ? [{ command: 'region.setOutputRole',
          params: { ...sceneNodeTarget(scene, frame), outputId: id, role: 'last' } }] : [],
        ...connect.command === 'batch' && object(connect.params) && Array.isArray(connect.params.invocations)
          ? connect.params.invocations : [connect as unknown as Json],
        ...growFrames(scene, next, new Set(scene.nodes.filter((node) =>
          node.frame?.graphId === graph.id).map((node) => node.id))) as unknown as Json[],
      ] } }
    }
  }
  if (command === 'link.disconnect' && typeof params.linkId === 'string') {
    const link = scene.links.find((link) => link.id === params.linkId)
    const binding = link?.boundaryBinding
    const boundary = link?.to.kind === 'boundary' ? link.to : link?.from.kind === 'boundary' ? link.from : undefined
    const frameEnd = link?.to.kind === 'port' && link.to.node === link.source?.frameId ? link.to
      : link?.from.kind === 'port' && link.from.node === link.source?.frameId ? link.from : undefined
    const item = link?.boundaryItem ?? boundary?.item ?? frameEnd?.port
    const graphId = link?.source?.graphId ?? scene.graphId
    if (link?.boundary && (document !== undefined ||
        link.effectiveIdentity === undefined && link.effectiveIdentities === undefined) &&
        binding !== undefined && (binding.kind !== 'unbound' || boundary?.side === 'outputs' || frameEnd === link.to) && item !== undefined)
      return { command: 'boundary.unbind', params: { graphId,
        ...(document?.graphs[graphId]?.keepUnusedPins ? { keepItem: true } : {}),
        side: boundary?.side ?? (frameEnd === link.from ? 'inputs' : 'outputs'), itemId: item, ...binding,
      } }
  }
  if (addedSources.size === 0 && !scene.nodes.some((node) => node.source !== undefined) &&
    !scene.groups.some((item) => item.source !== undefined) &&
    !scene.reroutes.some((item) => item.source !== undefined) && !scene.links.some((item) => item.source !== undefined) &&
    !(command === 'link.connect' && (object(params.from) && params.from.boundary === 'inputs' ||
      object(params.to) && params.to.boundary === 'outputs'))) return invocation
  const sourceOf = (id: string) => addedSources.get(id) ?? scene.nodes.find((node) => node.id === id)?.source
  const targetOf = (id: string) => {
    const source = sourceOf(id)
    return sceneNodeTarget(scene, source === undefined ? { id } : { id, source })
  }
  const endpointSource = (end: JsonObject) => typeof end.node === 'string' ? sourceOf(end.node)
    : typeof end.reroute === 'string' ? scene.reroutes.find((item) => item.id === end.reroute)?.source : undefined
  const localEndpoint = (end: JsonObject): JsonObject => {
    const source = endpointSource(end)
    return source === undefined ? end : 'nodeId' in source ? { ...end, node: source.nodeId } : { ...end, reroute: source.id }
  }
  if (command === 'link.rewire' && typeof params.linkId === 'string' && object(params.to)) {
    const source = scene.links.find((link) => link.id === params.linkId)?.source
    if (source !== undefined && source.frameId === endpointSource(params.to)?.frameId)
      return { command, params: { ...params, graphId: source.graphId, linkId: source.id, to: localEndpoint(params.to) } }
  }
  if (command === 'link.rewireSource' && Array.isArray(params.linkIds) && object(params.from)) {
    const from = endpointSource(params.from)
    const links = params.linkIds.map((id) => scene.links.find((link) => link.id === id)?.source)
    if (from !== undefined && links.length > 0 && links.every((link) => link?.frameId === from.frameId))
      return { command, params: { ...params, graphId: from.graphId, linkIds: links.map((link) => link!.id),
        from: localEndpoint(params.from),
      } }
  }
  if (command === 'link.connect' && object(params.from) && object(params.to)) {
    const from = endpointSource(params.from)
    const to = endpointSource(params.to)
    if (from !== undefined && to !== undefined && from.frameId === to.frameId)
      return { command, params: { ...params, graphId: from.graphId,
        from: localEndpoint(params.from), to: localEndpoint(params.to),
      } }
  }
  if ((command === 'link.disconnect' || command === 'reroute.insert') && typeof params.linkId === 'string') {
    const source = scene.links.find((link) => link.id === params.linkId)?.source
    if (source !== undefined) {
      const position = params.position
      return { command, params: { ...params, graphId: source.graphId, linkId: source.id,
        ...(object(position) && typeof position.x === 'number' && typeof position.y === 'number'
          ? { position: { x: position.x - source.offsetX, y: position.y - source.offsetY } } : {}),
      } }
    }
  }
  if (command === 'graph.deleteItems') {
    const graphs = new Map<string, JsonObject>()
    const group = (graphId: string): JsonObject => {
      let items = graphs.get(graphId)
      if (items === undefined) {
        items = { ...params, graphId, nodeIds: [], linkIds: [], rerouteIds: [], netSinks: [] }
        graphs.set(graphId, items)
      }
      return items
    }
    for (const key of ['nodeIds', 'linkIds', 'rerouteIds'] as const) {
      const ids = params[key]
      if (!Array.isArray(ids)) continue
      for (const id of ids) {
        if (typeof id !== 'string') continue
        const source = key === 'nodeIds' ? sourceOf(id) : key === 'linkIds'
          ? scene.links.find((item) => item.id === id)?.source
          : scene.reroutes.find((item) => item.id === id)?.source
        const localId = source === undefined ? id : 'nodeId' in source ? source.nodeId : source.id
        const items = group(source?.graphId ?? scene.graphId)[key] as Json[]
        if (!items.includes(localId)) items.push(localId)
      }
    }
    if (Array.isArray(params.netSinks)) for (const sink of params.netSinks) {
      if (!object(sink) || typeof sink.node !== 'string') continue
      const target = targetOf(sink.node)
      const sinks = group(target.graphId).netSinks as Json[]
      sinks.push({ ...sink, node: target.nodeId })
    }
    const invocations = [...graphs.values()].map((params) => ({ command, params }))
    return invocations.length === 1 ? invocations[0]! : { command: 'batch', params: { invocations } }
  }
  if (typeof params.groupId === 'string') {
    const group = scene.groups.find((item) => item.id === params.groupId)
    const source = group?.source
    if (group === undefined || source === undefined) return invocation
    const bounds = params.bounds
    const positions = (key: 'positions' | 'reroutes' | 'groups'): JsonObject | undefined => {
      const entries = params[key]
      if (!object(entries)) return undefined
      return Object.fromEntries(Object.entries(entries).map(([id, position]) => {
        const item = key === 'positions' ? sourceOf(id) : key === 'groups'
          ? scene.groups.find((item) => item.id === id)?.source : scene.reroutes.find((item) => item.id === id)?.source
        return [item === undefined ? id : 'nodeId' in item ? item.nodeId : item.id,
          object(position) && typeof position.x === 'number' && typeof position.y === 'number'
            ? { x: position.x - (item?.offsetX ?? 0), y: position.y - (item?.offsetY ?? 0) } : position]
      }))
    }
    const routed: CommandInvocation = { command, params: { ...params, graphId: source.graphId, groupId: source.id,
      ...(object(bounds) && typeof bounds.x === 'number' && typeof bounds.y === 'number'
        ? { bounds: { ...bounds, x: bounds.x - source.offsetX, y: bounds.y - source.offsetY } } : {}),
      ...Object.fromEntries((['positions', 'reroutes', 'groups'] as const).flatMap((key) => {
        const local = positions(key)
        return local === undefined ? [] : [[key, local]]
      })),
    } }
    if ((command !== 'view.moveGroup' && command !== 'view.setGroupBounds') || !object(bounds) ||
        typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return routed
    const moves = new Map([[group.id, { dx: bounds.x - group.x, dy: bounds.y - group.y }]])
    for (const key of ['positions', 'reroutes', 'groups'] as const) {
      const entries = params[key]
      if (!object(entries)) continue
      for (const [id, position] of Object.entries(entries)) {
        const item = key === 'positions' ? scene.nodes.find((item) => item.id === id) : key === 'groups'
          ? scene.groups.find((item) => item.id === id) : scene.reroutes.find((item) => item.id === id)
        if (item !== undefined && object(position) && typeof position.x === 'number' && typeof position.y === 'number')
          moves.set(id, { dx: position.x - item.x, dy: position.y - item.y })
      }
    }
    for (const items of [scene.nodes, scene.groups, scene.reroutes]) {
      const sharedMoves = new Map<string, { dx: number; dy: number }>()
      for (const item of items) {
        const move = moves.get(item.id)
        if (move !== undefined && item.source !== undefined) sharedMoves.set(JSON.stringify([
          item.source.graphId, 'nodeId' in item.source ? item.source.nodeId : item.source.id,
        ]), move)
      }
      for (const item of items) {
        if (item.source === undefined) continue
        const move = sharedMoves.get(JSON.stringify([
          item.source.graphId, 'nodeId' in item.source ? item.source.nodeId : item.source.id,
        ]))
        if (move !== undefined) moves.set(item.id, move)
      }
    }
    const resized = typeof bounds.width === 'number' && typeof bounds.height === 'number'
      ? { ...scene, groups: scene.groups.map((item) => item.source?.graphId === source.graphId && item.source.id === source.id
        ? { ...item, width: bounds.width as number, height: bounds.height as number } : item) }
      : scene
    const invocations = [routed, ...commandsForFrameBounds(scene, frameBoundsForMoves(resized, moves))]
    return { command: 'batch', params: { invocations: invocations as unknown as Json[] } }
  }
  const movingLink = command === 'link.rewire' && typeof params.linkId === 'string'
    ? scene.links.find((link) => link.id === params.linkId && !link.boundary && link.netId === undefined) : undefined
  const fromEndpoint = movingLink?.from.kind === 'port'
    ? { node: movingLink.from.node, port: movingLink.from.port }
    : movingLink?.from.kind === 'widgetTap'
      ? { node: movingLink.from.node, tap: movingLink.from.input }
      : movingLink?.from.kind === 'reroute' ? { reroute: movingLink.from.reroute } : params.from
  const sourceLinks = command === 'link.rewireSource' && Array.isArray(params.linkIds)
    ? params.linkIds.map((id) => scene.links.find((link) => link.id === id && !link.boundary && link.netId === undefined))
    : undefined
  const connections = sourceLinks !== undefined && sourceLinks.length > 0 && sourceLinks.every(
    (link): link is SceneLink & { to: Extract<SceneLinkEnd, { kind: 'port' }> } => link?.to.kind === 'port',
  )
    ? sourceLinks.map((link) => ({ from: params.from, to: { node: link.to.node, port: link.to.port }, movingLink: link }))
    : [{ from: fromEndpoint, to: params.to, movingLink }]
  if ((command === 'link.connect' || movingLink !== undefined || sourceLinks !== undefined) &&
    connections.every((connection) => object(connection.from) && object(connection.to) &&
      (typeof connection.from.node === 'string' || typeof connection.from.reroute === 'string' || connection.from.boundary === 'inputs') &&
      (typeof connection.to.node === 'string' || typeof connection.to.reroute === 'string' || connection.to.boundary === 'outputs'))) {
    if (document !== undefined && connections.some((connection) =>
      endpointSource(connection.from as JsonObject) !== undefined ||
      endpointSource(connection.to as JsonObject) !== undefined ||
      (connection.from as JsonObject).boundary === 'inputs' || (connection.to as JsonObject).boundary === 'outputs')) {
      const ancestors = (frameId: string | undefined): string[] => {
        const ids: string[] = []
        while (frameId !== undefined) {
          ids.push(frameId)
          frameId = sourceOf(frameId)?.frameId
        }
        return ids
      }
      const invocations: CommandInvocation[] = []
      const pending = new Map<string, BoundaryItem[]>()
      const inputSources = new Map<string, string>()
      const endpointOf = (end: SceneLinkEnd): JsonObject => end.kind === 'port' ? { node: end.node, port: end.port }
        : end.kind === 'widgetTap' ? { node: end.node, tap: end.input }
          : end.kind === 'reroute' ? { reroute: end.reroute } : { boundary: end.side, item: end.item }
      const endpointKey = (end: JsonObject): string => typeof end.node === 'string' && typeof end.port === 'string'
        ? portRefKey({ node: asNodeId(end.node), port: asPortId(end.port) }) : JSON.stringify([end.node, end.tap, end.reroute, end.boundary, end.item])
      const originalSource = (end: JsonObject, visited = new Set<string>()): string => {
        const key = endpointKey(end)
        if (visited.has(key) || !scene.nodes.some((node) => node.id === end.node && node.frame !== undefined)) return key
        visited.add(key)
        const link = scene.links.find((link) => link.to.kind === 'port' && link.to.node === end.node && link.to.port === end.port)
        return link === undefined ? key : originalSource(endpointOf(link.from), visited)
      }
      const sourcePinOf = (end: JsonObject, visited = new Set<string>()): PinLayout | undefined => {
        const key = endpointKey(end)
        if (visited.has(key)) return undefined
        visited.add(key)
        if (end.boundary === 'inputs') return scene.boundaryNodes.find((node) => node.side === 'inputs')
          ?.layout.pins.find((pin) => pin.portId === end.item)
        if (typeof end.reroute === 'string') {
          const link = scene.links.find((link) => link.to.kind === 'reroute' && link.to.reroute === end.reroute)
          return link === undefined ? undefined : sourcePinOf(endpointOf(link.from), visited)
        }
        const node = scene.nodes.find((node) => node.id === end.node)
        if (node?.frame !== undefined && typeof end.port === 'string' && node.layout.pins.some((pin) =>
          pin.direction === 'in' && pin.portId === end.port)) {
          const link = scene.links.find((link) => link.to.kind === 'port' && link.to.node === end.node && link.to.port === end.port)
          return link === undefined ? undefined : sourcePinOf(endpointOf(link.from), visited)
        }
        return node?.layout.pins.find((pin) => pin.direction === 'out' &&
          (typeof end.tap === 'string' ? pin.widgetTap === true && pin.address.port === end.tap : pin.widgetTap !== true && pin.portId === end.port))
      }
      const itemsFor = (graphId: string, side: 'inputs' | 'outputs'): BoundaryItem[] => {
        return [...new Map([...boundaryItems(document.graphs[graphId]!.boundary, side), ...(pending.get(`${graphId}:${side}`) ?? [])]
          .map((item) => [item.id, item])).values()]
      }
      const disconnected = new Set<string>()
      const disconnect = (graphId: string, linkId: string): void => {
        const key = JSON.stringify([graphId, linkId])
        if (disconnected.has(key)) return
        disconnected.add(key)
        invocations.push({ command: 'link.disconnect', params: { graphId, linkId } })
      }
      const disconnectInput = (graphId: string, end: JsonObject): void => {
        const graph = document.graphs[graphId]!
        for (const link of Object.values(graph.links)) {
          if (typeof end.viaReroute === 'string'
            ? 'reroute' in link.to && link.to.reroute === end.viaReroute
            : 'node' in link.to && link.to.node === end.node && 'port' in link.to && link.to.port === end.port)
            disconnect(graphId, link.id)
        }
        if (end.viaReroute === undefined && Object.values(graph.nets).some((net) => net.sinks.some((sink) => sink.node === end.node && sink.port === end.port)))
          invocations.push({ command: 'net.disconnectInput', params: { graphId, to: end } })
      }
      const expose = (endpoint: JsonObject, frames: string[],
        side: 'inputs' | 'outputs', common: string | undefined, sourceKey?: string, sourcePin?: PinLayout,
        eachFrames?: ReadonlySet<string>): JsonObject | undefined => {
        let end = localEndpoint(endpoint)
        for (const frameId of frames) {
          if (frameId === common) break
          const frame = scene.nodes.find((node) => node.id === frameId)!
          const graphId = frame.frame!.graphId
          const graph = document.graphs[graphId]!
          if (typeof end.reroute === 'string') {
            const viaReroute = end.reroute
            const retained = side === 'inputs' ? itemsFor(graphId, side).find((item) =>
              item.binds.kind === 'unbound' && item.binds.viaReroute === viaReroute) : undefined
            if (retained !== undefined) {
              end = { node: sceneNodeTarget(scene, frame).nodeId, port: retained.id }
              continue
            }
            const source = side === 'outputs' ? rerouteOutputSource(graph, viaReroute)
              : rerouteInputTargets(graph, viaReroute)?.[0]
            if (source === undefined) {
              if (side === 'inputs') {
                if (sourcePin === undefined || frames.some((id) =>
                  scene.nodes.find((node) => node.id === id)?.node.region !== undefined)) return undefined
                let item = itemsFor(graphId, side).find((item) => item.binds.viaReroute === viaReroute)
                if (item === undefined) {
                  const taken = [...itemsFor(graphId, 'inputs'), ...itemsFor(graphId, 'outputs'), ...boundaryButtons(graph.boundary)]
                  let id = sourcePin.portId
                  for (let suffix = 2; taken.some((item) => item.id === id); suffix++) id = `${sourcePin.portId}_${suffix}`
                  const displayName = sourcePin.label ?? sourcePin.portId
                  item = { id, displayName, binds: { kind: 'unbound', type: sourcePin.type, viaReroute: asRerouteId(viaReroute) } }
                  disconnectInput(graphId, { viaReroute })
                  invocations.push({ command: 'boundary.addItem', params: { graphId, side, itemId: id,
                    displayName, kind: 'unbound', type: sourcePin.type as unknown as Json, viaReroute } })
                  pending.set(`${graphId}:${side}`, [...(pending.get(`${graphId}:${side}`) ?? []), item])
                }
                end = { node: sceneNodeTarget(scene, frame).nodeId, port: item.id }
                continue
              }
              const entering = side === 'outputs' ? rerouteBoundaryInput(graph, viaReroute) : undefined
              const pin = frame.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === entering?.id)
              if (entering === undefined || pin === undefined || frames.some((id) =>
                scene.nodes.find((node) => node.id === id)?.node.region !== undefined)) return undefined
              let item = itemsFor(graphId, 'outputs').find((item) =>
                item.binds.kind === 'unbound' && item.binds.viaReroute === viaReroute)
              if (item === undefined) {
                const taken = [...itemsFor(graphId, 'inputs'), ...itemsFor(graphId, 'outputs'), ...boundaryButtons(graph.boundary)]
                let id = entering.id
                for (let suffix = 2; taken.some((item) => item.id === id); suffix++) id = `${entering.id}_${suffix}`
                const displayName = pin.label ?? entering.displayName ?? entering.id
                item = { id, displayName, binds: { kind: 'unbound', type: pin.type, viaReroute: asRerouteId(viaReroute) } }
                invocations.push({ command: 'boundary.addItem', params: { graphId, side: 'outputs', itemId: id,
                  displayName, kind: 'unbound', type: pin.type as unknown as Json, viaReroute } })
                pending.set(`${graphId}:outputs`, [...(pending.get(`${graphId}:outputs`) ?? []), item])
              }
              end = { node: sceneNodeTarget(scene, frame).nodeId, port: item.id }
              continue
            }
            end = { ...source, viaReroute }
          }
          if (typeof end.node !== 'string') return undefined
          const items = itemsFor(graphId, side)
          const exposed = items.flatMap((item) => [item.binds, ...(item.alsoBinds ?? [])].map((binding) => ({ item, binding })))
            .find(({ binding }) =>
              (binding.kind === 'port' && binding.node === end.node && binding.port === end.port ||
              binding.kind === 'construct' && binding.node === end.node && typeof end.port === 'string' && end.port.startsWith(`${binding.port}.`) ||
              binding.kind === 'widgetTap' && binding.node === end.node && binding.tap === end.tap) &&
              (end.viaReroute === undefined || binding.viaReroute === end.viaReroute))
          let item = exposed?.item
          const inputKey = JSON.stringify([frameId, sourceKey])
          if (side === 'inputs' && sourceKey !== undefined && item === undefined) {
            const driven = scene.links.find((link) => link.to.kind === 'port' && link.to.node === frameId &&
              originalSource(endpointOf(link.from)) === sourceKey)
            const id = inputSources.get(inputKey) ?? (driven?.to.kind === 'port' ? driven.to.port : undefined)
            const shared = items.find((entry) => entry.id === id && (entry.binds.kind === 'port' ||
              entry.binds.kind === 'unbound' && entry.binds.viaReroute === undefined) && entry.wireHidden !== true)
            if (shared !== undefined && typeof end.port === 'string' && end.viaReroute === undefined) {
              disconnectInput(graphId, end)
              invocations.push({ command: 'boundary.addBinding', params: { graphId, itemId: shared.id, ...end } })
              const binding = { kind: 'port' as const, node: asNodeId(end.node), port: asPortId(end.port) }
              item = shared.binds.kind === 'unbound' ? { ...shared, binds: binding }
                : { ...shared, alsoBinds: [...(shared.alsoBinds ?? []), binding] }
              pending.set(`${graphId}:${side}`, [...(pending.get(`${graphId}:${side}`) ?? []).filter((entry) => entry.id !== item!.id), item])
            }
          }
          if (item === undefined && params.reuseEmptyPins === true) {
            const emptied = Array.isArray(params.emptiedPins) ? params.emptiedPins : []
            const emptiedHere = (entry: BoundaryItem): boolean => emptied.some((raw) => object(raw) &&
              raw.graphId === graphId && raw.side === side && raw.itemId === entry.id)
            const available = items.filter((entry) => entry.binds.kind === 'unbound' && entry.binds.viaReroute === undefined &&
              entry.wireHidden !== true && (emptiedHere(entry) || !Object.values(document.graphs).some((parent) =>
                Object.values(parent.nodes).some((use) => use.type === `#${graphId}` &&
                  (Object.values(parent.links).some((link) => [link.from, link.to].some((end) =>
                    'node' in end && end.node === use.id && 'port' in end && end.port === entry.id)) ||
                  Object.values(parent.nets).some((net) => [net.source, ...net.sinks].some((end) => end.node === use.id && end.port === entry.id)))))))
            const reusable = available.find(emptiedHere) ?? available[0]
            if (reusable !== undefined) {
              if (side === 'inputs') disconnectInput(graphId, end)
              invocations.push({ command: 'boundary.setBinding', params: { graphId, side, itemId: reusable.id, ...end } })
              const junction = typeof end.viaReroute === 'string' ? { viaReroute: asRerouteId(end.viaReroute) } : {}
              item = { ...reusable, binds: typeof end.tap === 'string'
                ? { kind: 'widgetTap', node: asNodeId(end.node), tap: asPortId(end.tap), ...junction }
                : { kind: 'port', node: asNodeId(end.node), port: asPortId(String(end.port)), ...junction } }
              pending.set(`${graphId}:${side}`, [...(pending.get(`${graphId}:${side}`) ?? []).filter((entry) => entry.id !== item!.id), item])
            }
          }
          if (item === undefined || item.wireHidden === true) {
            let id = item?.id
            if (id === undefined) {
              const base = String(end.port ?? end.tap).replaceAll('.', '_')
              const taken = [...boundaryItems(graph.boundary, 'inputs'), ...boundaryItems(graph.boundary, 'outputs'),
                ...(pending.get(`${graphId}:inputs`) ?? []), ...(pending.get(`${graphId}:outputs`) ?? []), ...boundaryButtons(graph.boundary)]
              id = base
              for (let suffix = 2; taken.some((entry) => entry.id === id); suffix++) id = `${base}_${suffix}`
            }
            if (side === 'inputs') disconnectInput(graphId, end)
            invocations.push({ command: 'boundary.addItem', params: { graphId, side, ...end,
              ...(item?.wireHidden === true ? {} : { itemId: id }),
            } })
            if (item === undefined) {
              const junction = typeof end.viaReroute === 'string' ? { viaReroute: asRerouteId(end.viaReroute) } : {}
              item = { id: asPortId(id), binds: typeof end.tap === 'string'
                ? { kind: 'widgetTap', node: asNodeId(end.node), tap: asPortId(end.tap), ...junction }
                : { kind: 'port', node: asNodeId(end.node), port: asPortId(String(end.port)), ...junction } }
              pending.set(`${graphId}:${side}`, [...(pending.get(`${graphId}:${side}`) ?? []), item])
            }
          }
          if (side === 'inputs' && frame.regionKind !== undefined && !frame.node.region?.statePorts?.includes(item.id)) {
            invocations.push({ command: 'region.setPortRole', params: {
              graphId: sceneNodeTarget(scene, frame).graphId, nodeId: sceneNodeTarget(scene, frame).nodeId,
              side: 'input', portId: item.id, role: eachFrames?.has(frameId) ? 'element' : 'broadcast',
            } })
          }
          if (side === 'inputs' && sourceKey !== undefined) inputSources.set(inputKey, item.id)
          const suffix = exposed?.binding.kind === 'construct' ? String(end.port).slice(exposed.binding.port.length) : ''
          end = { node: sceneNodeTarget(scene, frame).nodeId, port: `${item.id}${suffix}` }
        }
        return end
      }
      for (const connection of connections) {
        const fromEndpoint = connection.from as JsonObject
        const toEndpoint = connection.to as JsonObject
        const from = endpointSource(fromEndpoint)
        const to = endpointSource(toEndpoint)
        const fromFrames = ancestors(from?.frameId)
        const toFrames = ancestors(to?.frameId)
        const common = fromFrames.find((id) => toFrames.includes(id))
        const sourcePin = sourcePinOf(fromEndpoint)
        const sourceType = sourcePin?.type ?? (typeof fromEndpoint.tap === 'string' ? undefined
          : scene.nodes.find((node) => node.id === fromEndpoint.node)?.layout.rows
            .flatMap((row) => row.kind === 'section' ? row.hiddenPorts ?? [] : [])
            .find((port) => port.direction === 'out' && port.portId === fromEndpoint.port)?.type)
        const eachFrames = sourceType === undefined || typeof fromEndpoint.node !== 'string' || typeof toEndpoint.node !== 'string'
          ? undefined : frameCrossing(scene,
            typeof fromEndpoint.tap === 'string' ? { node: fromEndpoint.node, tap: fromEndpoint.tap }
              : { node: fromEndpoint.node, port: String(fromEndpoint.port) },
            { node: toEndpoint.node, port: String(toEndpoint.port) }, sourceType).eachFrames
        const fromEnd = expose(fromEndpoint, fromFrames, 'outputs', common)
        const toEnd = expose(toEndpoint, toFrames, 'inputs', common, originalSource(fromEndpoint), sourcePin, eachFrames)
        if (fromEnd === undefined || toEnd === undefined) return invocation
        const graphId = common === undefined ? scene.graphId : scene.nodes.find((node) => node.id === common)!.frame!.graphId
        for (const [end, direction] of [[fromEnd, 'out'], [toEnd, 'in']] as const) {
          const owner = scene.nodes.find((node) => {
            const drawn = sceneNodeTarget(scene, node)
            return drawn.graphId === graphId && drawn.nodeId === end.node
          })
          const pin = owner?.layout.pins.find((pin) => pin.direction === direction && pin.portId === end.port)
          if (pin?.materialize !== undefined) invocations.push({ command: 'dynamic.materialize', params: {
            graphId, nodeId: end.node!, frames: pin.materialize as unknown as Json,
          } })
        }
        const moving = connection.movingLink
        if (fromEnd.boundary === 'inputs' && typeof fromEnd.item === 'string') {
          invocations.push({ command: 'boundary.addBinding', params: { graphId, itemId: fromEnd.item, ...toEnd } })
        } else if (toEnd.boundary === 'outputs' && typeof toEnd.item === 'string') {
          invocations.push({ command: 'boundary.setBinding', params: { graphId, side: 'outputs', itemId: toEnd.item, ...fromEnd } })
        } else if (moving !== undefined) {
          const oldGraphId = moving.source?.graphId ?? scene.graphId
          const linkId = moving.source?.id ?? moving.id
          if (oldGraphId === graphId) invocations.push(command === 'link.rewireSource'
            ? { command, params: { graphId, linkIds: [linkId], from: fromEnd } }
            : { command, params: { graphId, linkId, to: toEnd } })
          else {
            disconnect(oldGraphId, linkId)
            invocations.push({ command: 'link.connect', params: { graphId, from: fromEnd, to: toEnd } })
          }
        } else invocations.push({ command, params: { ...params, graphId, from: fromEnd, to: toEnd } })
      }
      if (pending.size > 0) {
        const graphs = { ...document.graphs }
        for (const frame of scene.nodes.filter((node) => node.frame !== undefined)) {
          const id = frame.frame!.graphId
          let graph = graphs[id]!
          for (const side of ['inputs', 'outputs'] as const) {
            const items = pending.get(`${id}:${side}`)
            if (items !== undefined) graph = { ...graph, boundary: withBoundaryItems(graph.boundary, side,
              itemsFor(id, side)) }
          }
          graphs[id] = graph
        }
        const changed = new Set(scene.nodes.filter((node) => node.frame !== undefined &&
          (pending.has(`${node.frame.graphId}:inputs`) || pending.has(`${node.frame.graphId}:outputs`))).map((node) => node.id))
        invocations.push(...growFrames(scene, { ...document, graphs }, changed))
      }
      return invocations.length === 1 ? invocations[0]! : { command: 'batch', params: { invocations: invocations as unknown as Json[] } }
    }
  }
  if (typeof params.nodeId === 'string') {
    if (command === 'view.setNodeSize' && object(params.origin)) return invocation
    const source = sourceOf(params.nodeId)
    const frame = scene.nodes.find((node) => node.id === params.nodeId)?.frame
    const position = params.position
    if (source === undefined && !(command === 'view.setNodeSize' && frame !== undefined)) return invocation
    const topOffset = command === 'view.setNodeSize' && frame !== undefined ? frame.stripHeight + (frame.headerExtra ?? 0) : 0
    const target = targetOf(params.nodeId)
    return { command, params: { ...params, graphId: target.graphId, nodeId: target.nodeId,
      ...(topOffset > 0 && object(params.size) && typeof params.size.height === 'number'
        ? { size: { ...params.size, height: params.size.height - topOffset } } : {}),
      ...(object(position) && typeof position.x === 'number' && typeof position.y === 'number'
        ? { position: { x: position.x - (source?.offsetX ?? 0), y: position.y - (source?.offsetY ?? 0) + topOffset },
          ...(command === 'view.setNodeSize' && frame !== undefined
            ? { origin: { x: frame.offsetX - position.x, y: frame.offsetY - position.y - topOffset } } : {}),
        } : {}),
    } }
  }
  if (Array.isArray(params.nodeIds)) {
    const graphs = new Map<string, Set<string>>()
    for (const id of params.nodeIds) {
      if (typeof id !== 'string') continue
      const { graphId, nodeId } = targetOf(id)
      const nodes = graphs.get(graphId) ?? new Set<string>()
      nodes.add(nodeId)
      graphs.set(graphId, nodes)
    }
    const invocations = [...graphs].map(([graphId, nodes]) => ({ command, params: {
      ...params, graphId, nodeIds: [...nodes],
    } }))
    return invocations.length === 1 ? invocations[0]! : { command: 'batch', params: { invocations } }
  }
  if ((command === 'node.move' || command === 'reroute.move') && object(params.positions)) {
    const positions = params.positions
    const graphs = new Map<string, Record<string, Json>>()
    for (const [id, position] of Object.entries(positions)) {
      if (!object(position) || typeof position.x !== 'number' || typeof position.y !== 'number') continue
      const source = command === 'node.move' ? sourceOf(id) : scene.reroutes.find((item) => item.id === id)?.source
      let parent = source !== undefined && 'frameId' in source ? source.frameId : undefined
      let carried = false
      while (parent !== undefined) {
        if (Object.hasOwn(positions, parent)) { carried = true; break }
        parent = sourceOf(parent)?.frameId
      }
      if (carried) continue
      const graphId = source?.graphId ?? scene.graphId
      const group = graphs.get(graphId) ?? {}
      const localId = source === undefined ? id : 'nodeId' in source ? source.nodeId : source.id
      group[localId] = { x: position.x - (source?.offsetX ?? 0), y: position.y - (source?.offsetY ?? 0) }
      graphs.set(graphId, group)
    }
    const invocations: { command: string; params: JsonObject }[] = [...graphs].map(([graphId, positions]) => ({ command, params: { ...params, graphId, positions } }))
    if (command === 'node.move') {
      const moves = new Map<string, { dx: number; dy: number }>()
      for (const node of scene.nodes) {
        const position = positions[node.id]
        if (object(position) && typeof position.x === 'number' && typeof position.y === 'number')
          moves.set(node.id, { dx: position.x - node.x, dy: position.y - node.y })
      }
      invocations.push(...commandsForFrameBounds(scene, frameBoundsForMoves(scene, moves)))
    }
    return invocations.length === 1 ? invocations[0]! : { command: 'batch', params: { invocations } }
  }
  return invocation
}

/** Translate the inserted selection as one box, clear of the pointed frame shell. */
export function frameShellInsertionCommand(
  scene: Scene, next: Scene, destination: LinkDropContext['destination'], gap: number,
): CommandInvocation | undefined {
  if (destination === undefined) return
  const outside = destination?.outside
  const shell = scene.nodes.find((node) => node.id === outside?.frameId)
  const nodes = next.nodes.filter((node) => node.source?.frameId === destination?.frameId && !scene.nodes.some((old) => old.id === node.id))
  const groups = next.groups.filter((group) => group.source?.frameId === destination?.frameId && !scene.groups.some((old) => old.id === group.id))
  const reroutes = next.reroutes.filter((reroute) => reroute.source?.frameId === destination?.frameId && !scene.reroutes.some((old) => old.id === reroute.id))
  const boxes = [
    ...nodes.map((node) => ({ x: node.x, y: node.y, width: node.layout.width, height: node.layout.height })),
    ...groups,
    ...reroutes.map((reroute) => ({ x: reroute.x - REROUTE_RADIUS, y: reroute.y - REROUTE_RADIUS, width: REROUTE_RADIUS * 2, height: REROUTE_RADIUS * 2 })),
  ]
  if (boxes.length === 0) return
  const parent = scene.nodes.find((node) => node.id === destination?.frameId)
  const nextParent = next.nodes.find((node) => node.id === destination?.frameId)
  const rebaseX = (parent?.frame?.offsetX ?? 0) - (nextParent?.frame?.offsetX ?? 0)
  const rebaseY = (parent?.frame?.offsetY ?? 0) - (nextParent?.frame?.offsetY ?? 0)
  const left = Math.min(...boxes.map((box) => box.x)) + rebaseX
  const right = Math.max(...boxes.map((box) => box.x + box.width)) + rebaseX
  const top = Math.min(...boxes.map((box) => box.y)) + rebaseY
  const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + rebaseY
  let dx = outside?.side === 'left' && shell ? shell.x - gap - right
    : outside?.side === 'right' && shell ? shell.x + shell.layout.width + gap - left : 0
  let dy = outside?.side === 'top' && shell ? shell.y - gap - bottom
    : outside?.side === 'bottom' && shell ? shell.y + shell.layout.height + gap - top : 0
  const frames = scene.nodes.filter((node) => node.frame !== undefined && node.source?.frameId === destination.frameId)
  let direction = outside?.side
  for (let i = 0; i < frames.length; i++) {
    const obstacle = frames.find((frame) => left + dx < frame.x + frame.layout.width && right + dx > frame.x &&
      top + dy < frame.y + frame.layout.height && bottom + dy > frame.y)
    if (obstacle === undefined) break
    if (direction === undefined) {
      direction = [
        { side: 'left' as const, distance: right + dx - obstacle.x + gap },
        { side: 'right' as const, distance: obstacle.x + obstacle.layout.width + gap - left - dx },
        { side: 'top' as const, distance: bottom + dy - obstacle.y + gap },
        { side: 'bottom' as const, distance: obstacle.y + obstacle.layout.height + gap - top - dy },
      ].sort((a, b) => a.distance - b.distance)[0]!.side
    }
    if (direction === 'left') dx = obstacle.x - gap - right
    else if (direction === 'right') dx = obstacle.x + obstacle.layout.width + gap - left
    else if (direction === 'top') dy = obstacle.y - gap - bottom
    else dy = obstacle.y + obstacle.layout.height + gap - top
  }
  if (dx === 0 && dy === 0) return
  return { command: 'selection.move', params: {
    graphId: destination.graphId,
    nodes: Object.fromEntries(nodes.map((node) => [sceneNodeTarget(scene, node).nodeId, {
      x: node.x - (node.source?.offsetX ?? 0) + dx,
      y: node.y - (node.source?.offsetY ?? 0) + dy + (node.frame?.stripHeight ?? 0) + (node.frame?.headerExtra ?? 0),
    }])),
    groups: Object.fromEntries(groups.map((group) => [group.source?.id ?? group.id, {
      x: group.x - (group.source?.offsetX ?? 0) + dx, y: group.y - (group.source?.offsetY ?? 0) + dy,
    }])),
    reroutes: Object.fromEntries(reroutes.map((reroute) => [reroute.source?.id ?? reroute.id, {
      x: reroute.x - (reroute.source?.offsetX ?? 0) + dx, y: reroute.y - (reroute.source?.offsetY ?? 0) + dy,
    }])),
  } }
}

/** Grow every affected use around inserted items while retaining its body origin. */
export function frameInsertionGrowthCommands(scene: Scene, next: Scene, movingFrames: ReadonlySet<string> = new Set()): CommandInvocation[] {
  // A dragged frame and its contents already have their accepted position in next.
  const frames = new Map(scene.nodes.filter((node) => node.frame !== undefined && !movingFrames.has(node.id)).map((node) => [node.id, node]))
  const translations = new Map<string, { dx: number; dy: number }>()
  for (const node of next.nodes.filter((node) => node.frame !== undefined).sort((a, b) => a.frame!.depth - b.frame!.depth)) {
    const before = frames.get(node.id)
    translations.set(node.id, before === undefined
      ? translations.get(node.source?.frameId ?? '') ?? { dx: 0, dy: 0 }
      : { dx: before.frame!.offsetX - node.frame!.offsetX, dy: before.frame!.offsetY - node.frame!.offsetY })
  }
  const rebase = <T extends { readonly x: number; readonly y: number; readonly source?: { readonly frameId: string } }>(item: T): T => {
    const delta = translations.get(item.source?.frameId ?? '')
    return delta === undefined ? item : { ...item, x: item.x + delta.dx, y: item.y + delta.dy }
  }
  const projected = { ...next,
    nodes: next.nodes.map((node) => frames.get(node.id) ?? rebase(node)),
    groups: next.groups.map(rebase),
    reroutes: next.reroutes.map(rebase),
  }
  const bounds = frameBoundsForMoves(projected, new Map(), new Map([...frames].map(([id, node]) => {
    const before = node.frame!.padding!
    const after = next.nodes.find((node) => node.id === id)?.frame?.padding ?? before
    return [id, { x: Math.max(before.x, after.x), y: Math.max(before.y, after.y),
      bottom: Math.max(before.bottom ?? before.y, after.bottom ?? after.y) }]
  })))
  const changed = new Map([...bounds].filter(([id, box]) => {
    const before = frames.get(id)
    const after = next.nodes.find((node) => node.id === id)
    return before !== undefined && (box.x !== before.x || box.y !== before.y ||
      box.width !== before.layout.width || box.height !== before.layout.height ||
      after !== undefined && (after.layout.width < box.width || after.layout.height < box.height ||
        after.frame!.offsetX !== before.frame!.offsetX || after.frame!.offsetY !== before.frame!.offsetY))
  }))
  return commandsForFrameBounds(scene, changed)
}

function commandsForFrameBounds(scene: Scene, bounds: ReturnType<typeof frameBoundsForMoves>): Array<{ command: string; params: JsonObject }> {
  return [...bounds].map(([id, bounds]) => {
    const frame = scene.nodes.find((item) => item.id === id)!
    const topOffset = frame.frame!.stripHeight + (frame.frame!.headerExtra ?? 0)
    return { command: 'view.setNodeSize', params: {
      graphId: sceneNodeTarget(scene, frame).graphId, nodeId: sceneNodeTarget(scene, frame).nodeId,
      position: { x: bounds.x - (frame.source?.offsetX ?? 0), y: bounds.y - (frame.source?.offsetY ?? 0) + topOffset },
      size: { width: bounds.width, height: bounds.height - topOffset },
      origin: { x: frame.frame!.offsetX - bounds.x, y: frame.frame!.offsetY - bounds.y - topOffset },
    } }
  })
}

/** Lines a text box shows now, counting any resize surplus it was given. */
const visibleTextBoxLines = (row: Extract<LayoutRow, { kind: 'widget' }>, tokens: DesignTokens): number =>
  Math.max(row.rows, (row.height - multilineWidgetHeight(0, tokens)) / tokens.multilineText.lineHeight)

export interface ResizeBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Resize with the opposite edges anchored, clamping the moving edges. */
export function resizedNodeBounds(
  start: ResizeBounds,
  anchorX: number,
  anchorY: number,
  movingX: number,
  movingY: number,
  handle: ResizeHandle,
  minW: number,
  minH: number,
): ResizeBounds {
  const left = handle.includes('w') ? Math.min(movingX, anchorX - minW) : start.x
  const top = handle.includes('n') ? Math.min(movingY, anchorY - minH) : start.y
  const right = handle.includes('e') ? Math.max(movingX, anchorX + minW) : start.x + start.width
  const bottom = handle.includes('s') ? Math.max(movingY, anchorY + minH) : start.y + start.height
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** How modifiers reinterpret a regular document link grabbed at its input. */
export type ConnectedInputDragMode = 'rewire' | 'fan-out' | 'replace-candidate'

/** Shared modifier interpretation for every real or pseudo link endpoint. */
export type EndpointDragMode = 'fresh' | 'rewire' | 'fan-out' | 'replace-candidate' | 'move-source'

export function endpointDragMode(
  direction: 'in' | 'out',
  connected: boolean,
  shift: boolean,
  alt = false,
): EndpointDragMode {
  if (!connected) return 'fresh'
  if (direction === 'out') return shift ? 'move-source' : 'fresh'
  if (alt) return 'fan-out'
  if (shift) return 'replace-candidate'
  return 'rewire'
}

/**
 * Resolve connected-input modifiers in one testable place. Alt deliberately
 * wins when both keys are held because its established "reuse this driver"
 * gesture must not silently turn into Shift's "replace this driver" gesture.
 */
export function connectedInputDragMode(shift: boolean, alt: boolean): ConnectedInputDragMode {
  return endpointDragMode('in', true, shift, alt) as ConnectedInputDragMode
}

/**
 * Nodes and reroutes lying on any directed path between the current node
 * selection and `clicked`, considering both possible path directions. The two
 * multi-source reachability passes stay linear in scene vertices plus links.
 */
export function connectivityRangeSelection(
  scene: Scene,
  selected: ReadonlySet<string>,
  clicked: string,
): { nodes: Set<string>; reroutes: Set<string> } | undefined {
  const endpoints = [...selected].filter((id) => id !== clicked)
  if (endpoints.length === 0) return undefined
  const forward = new Map<string, string[]>()
  const reverse = new Map<string, string[]>()
  const add = (map: Map<string, string[]>, from: string, to: string) => {
    const next = map.get(from)
    if (next) next.push(to)
    else map.set(from, [to])
  }
  for (const link of scene.links) {
    const from = sceneEndId(link.from)
    const to = sceneEndId(link.to)
    add(forward, from, to)
    add(reverse, to, from)
  }
  const fromSelection = reachable(endpoints, forward)
  const toSelection = reachable(endpoints, reverse)
  const fromClicked = reachable([clicked], forward)
  const toClicked = reachable([clicked], reverse)
  const nodes = new Set(selected)
  const reroutes = new Set<string>()
  const onPath = (id: string) =>
    (fromSelection.has(id) && toClicked.has(id)) ||
    (fromClicked.has(id) && toSelection.has(id))
  let hasPath = false
  for (const node of scene.nodes) {
    if (onPath(node.id)) {
      nodes.add(node.id)
      hasPath = true
    }
  }
  for (const reroute of scene.reroutes) {
    if (onPath(reroute.id)) reroutes.add(reroute.id)
  }
  return hasPath ? { nodes, reroutes } : undefined
}

/** A structural port endpoint for command params: node plus flattened port id. */
interface PortEndpointJson extends JsonObject {
  readonly node: string
  readonly port: string
}

interface WidgetTapEndpointJson extends JsonObject {
  readonly node: string
  readonly tap: string
}

type BoundaryEndpointJson = (PortEndpointJson | WidgetTapEndpointJson) & { readonly viaReroute?: string }

/** Types change at Repeat walls, not at the ordinary nodes on either end. */
/**
 * Adds the type choice a new wire settles to a connect gesture: a node with a
 * multitype input, such as Crop, takes the kind of what arrives, read where
 * the wire lands after crossing any subgraph wall. Drawn in place, in its own
 * tab, or from the subgraph's outside, the same wire picks the same kind.
 */
export function connectedSlotSpecialization(scene: Scene, invocation: CommandInvocation): CommandInvocation {
  const object = (value: Json | undefined): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (!object(invocation.params)) return invocation
  const invocations = invocation.command === 'batch' && Array.isArray(invocation.params.invocations)
    ? invocation.params.invocations.filter(object) : [invocation as unknown as JsonObject]
  const connectIndex = invocations.findIndex((entry) => entry.command === 'link.connect' || entry.command === 'link.rewire')
  if (connectIndex < 0) return invocation
  const connect = invocations[connectIndex]!.params
  if (!object(connect) || !object(connect.to)) return invocation
  const to = connect.to
  const oldLink = invocations[connectIndex]!.command === 'link.rewire' ? scene.links.find((link) => link.id === connect.linkId) : undefined
  const from = oldLink?.from.kind === 'port' ? { node: oldLink.from.node, port: oldLink.from.port } : connect.from
  const pinAt = (end: Json | undefined, direction: 'in' | 'out') => {
    if (!object(end) || typeof end.node !== 'string' || typeof end.port !== 'string') return undefined
    const node = scene.nodes.find((node) => node.id === end.node)
    const pin = node?.layout.pins.find((pin) => pin.direction === direction && pin.address.port === end.port && pin.widgetTap !== true)
    return node === undefined || pin === undefined ? undefined : { node, pin }
  }
  const producer = pinAt(from, 'out')
  const target = pinAt(to, 'in')
  let slot = target?.pin.dynamicSlot
  if (producer === undefined || target === undefined || slot === undefined) return invocation
  const releasesBinding = invocations.slice(0, connectIndex).some((entry) => entry.command === 'boundary.unbind' &&
    object(entry.params) && entry.params.side === 'inputs' && entry.params.graphId === connect.graphId &&
    entry.params.node === to.node && entry.params.port === to.port)
  if (releasesBinding) {
    // The subgraph's use no longer owns the choice once this batch unbinds it.
    const origin = target.node.elaborated === undefined ? undefined
      : elabInputsOf(target.node.elaborated).find((input) => input.address.port === target.pin.address.port)?.origin
    if (origin?.kind === 'slot' && origin.variants !== undefined) slot = { construct: origin.construct, variants: origin.variants }
  }
  let type = frameCrossing(scene, { node: producer.node.id, port: producer.pin.address.port },
    { node: target.node.id, port: target.pin.address.port }, oldLink?.fromType ?? producer.pin.type).type
  const region = target.node.node.region
  const repeatInput = region !== undefined && region.countPort !== target.pin.portId &&
    target.pin.repeatControl === undefined && !region.statePorts?.includes(target.pin.portId)
  if (repeatInput && type.kind === 'list') type = type.element
  const variants = repeatInput && region.elementPorts?.includes(target.pin.portId)
    ? slot.variants.map((variant) => ({ ...variant, type: variant.type.kind === 'list' ? variant.type.element : variant.type }))
    : slot.variants
  const variant = autoSpecialization(type, variants, undefined)
  if (variant === undefined) return invocation
  const specialization = slotSpecialization(scene, target.node, slot, variant) as unknown as JsonObject
  return { command: 'batch', params: { invocations: [
    ...invocations.slice(0, connectIndex), specialization, ...invocations.slice(connectIndex),
  ] as unknown as Json[] } }
}

export function frameCrossing(scene: Scene, from: BoundaryEndpointJson, to: BoundaryEndpointJson, type: TypeExpr) {
  const ancestors = (nodeId: string): SceneNode[] => {
    const frames: SceneNode[] = []
    let parent = scene.nodes.find((node) => node.id === nodeId)?.source?.frameId
    while (parent !== undefined) {
      const frame = scene.nodes.find((node) => node.id === parent)!
      frames.push(frame)
      parent = frame.source?.frameId
    }
    return frames
  }
  const fromFrames = ancestors(from.node), toFrames = ancestors(to.node)
  const common = fromFrames.find((frame) => toFrames.includes(frame))
  let end: BoundaryEndpointJson | undefined = from
  for (const frame of fromFrames) {
    if (frame === common) break
    const endpoint: BoundaryEndpointJson | undefined = end
    const link: SceneLink | undefined = endpoint === undefined ? undefined : scene.links.find((link) => link.boundary &&
      (link.from.kind === 'port' && link.from.node === endpoint.node && link.from.port === endpoint.port ||
       link.from.kind === 'widgetTap' && link.from.node === endpoint.node && link.from.input === endpoint.tap) &&
      link.to.kind === 'port' && link.to.node === frame.id)
    const port: string | undefined = link?.to.kind === 'port' ? link.to.port : undefined
    if (frame.regionKind !== undefined) type = port === undefined ? { kind: 'list', element: type }
      : frame.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === port)!.type
    end = port === undefined ? undefined : { node: frame.id, port }
  }
  const inputs: { frame: SceneNode; port: string | undefined }[] = []
  end = to
  for (const frame of toFrames) {
    if (frame === common) break
    const endpoint: BoundaryEndpointJson | undefined = end
    const link: SceneLink | undefined = endpoint === undefined ? undefined : scene.links.find((link) => link.boundary && link.to.kind === 'port' &&
      link.to.node === endpoint.node && link.to.port === endpoint.port && link.from.kind === 'port' && link.from.node === frame.id)
    const port: string | undefined = link?.from.kind === 'port' ? link.from.port : undefined
    inputs.push({ frame, port })
    end = port === undefined ? undefined : { node: frame.id, port }
  }
  const eachFrames = new Set<string>()
  for (const { frame, port } of inputs.reverse()) {
    if (frame.regionKind === undefined) continue
    if (type.kind === 'list' && (port === undefined || !frame.node.region?.statePorts?.includes(port))) {
      type = type.element
      eachFrames.add(frame.id)
    }
  }
  return { type, eachFrames }
}

/** Unknown catalog relations retain the solver's advisory compatibility. */
const linkTypesCompatible = (scene: Scene, from: TypeExpr, to: TypeExpr, acceptsList: boolean | string | undefined = false): boolean => {
  const input = admittedInputType(to, acceptsList, cardinalityOf(from))
  return (scene.typeAcceptance === undefined ? undefined : catalogTypesCompatible(from, input, scene.typeAcceptance))
    ?? typesCompatible(from, input)
}

/** A pending dynamic.materialize for one node, batched with the gesture's command. */
export interface MaterializeStep {
  readonly nodeId: string
  readonly frames: readonly MaterializeFrame[]
}

/**
 * A fresh link drag released over EMPTY canvas: everything the host needs
 * to finish the connection after the user picks a node from the palette.
 * `seeking` names what the dragged end was looking for ('in' = the fixed
 * end is a source of `anchorType`; 'out' = the fixed end is an input).
 * The fixed end is fixedFrom/fixedInto, ready for link.connect, or an
 * entered panel's boundarySource; fixedMaterialize (when present)
 * must ride the SAME batch as the connect (hazard N3: the fixed end is a
 * synthetic ghost/min-fill pin).
 */
export interface LinkDropContext {
  readonly seeking: 'in' | 'out'
  readonly anchorType: TypeExpr
  readonly anchorTypeName?: string
  readonly listCountFact?: ListCountFact
  /** The body receiving a search result; coordinates remain on the visible canvas. */
  readonly destination?: {
    readonly graphId: string
    readonly frameId?: string
    readonly outside?: { readonly frameId: string; readonly side: 'top' | 'left' | 'right' | 'bottom' }
  }
  /** Fixed endpoint's world position - lets the host keep the dropped
   * noodle rendered (via setPaletteGhost) while its palette is open. */
  readonly anchorX: number
  readonly anchorY: number
  /** Source end of the eventual link (present when seeking 'in'). */
  readonly fixedFrom?: JsonObject
  /** Destination end of the eventual link (present when seeking 'out'). */
  readonly fixedInto?: JsonObject
  readonly fixedMaterialize?: MaterializeStep
  readonly boundarySource?: { readonly side: 'inputs' | 'outputs'; readonly item: string }
}

/** A frame's bar and wall belong to its containing surface, not its body. */
export function placementDestination(
  scene: Scene,
  point: { readonly x: number; readonly y: number },
): NonNullable<LinkDropContext['destination']> {
  const frame = scene.nodes.filter((node) => node.frame !== undefined &&
    point.x >= node.x && point.x <= node.x + node.layout.width &&
    point.y >= node.y && point.y <= node.y + node.layout.height)
    .sort((a, b) => b.frame!.depth - a.frame!.depth)[0]
  if (frame?.frame === undefined) return { graphId: scene.graphId }
  const walls = [
    { side: 'left' as const, distance: point.x - frame.x },
    { side: 'right' as const, distance: frame.x + frame.layout.width - point.x },
    { side: 'bottom' as const, distance: frame.y + frame.layout.height - point.y },
  ].sort((a, b) => a.distance - b.distance)
  const side = point.y <= frame.y + frame.layout.headerHeight ? 'top'
    : walls[0]!.distance <= PIN_HIT_RADIUS ? walls[0]!.side : undefined
  const onShell = side !== undefined
  const body = onShell
    ? scene.nodes.find((node) => node.id === frame.source?.frameId)
    : frame
  const destination = body?.frame === undefined
    ? { graphId: scene.graphId }
    : { graphId: body.frame.graphId, frameId: body.id }
  return { ...destination, ...(side === undefined ? {} : { outside: { frameId: frame.id, side } }) }
}

/** A dragged frame cannot be dropped into its own body or another use of it. */
export function nodeDropDestination(
  scene: Scene,
  point: { readonly x: number; readonly y: number },
  nodeIds: readonly string[],
): ReturnType<typeof placementDestination> | undefined {
  const destination = placementDestination({ ...scene, nodes: scene.nodes.filter((node) => {
    if (nodeIds.includes(node.id)) return false
    let parent = node.source?.frameId
    while (parent !== undefined) {
      if (nodeIds.includes(parent)) return false
      parent = scene.nodes.find((node) => node.id === parent)?.source?.frameId
    }
    return true
  }) }, point)
  let frame = scene.nodes.find((node) => node.id === destination.frameId)
  while (frame !== undefined) {
    if (nodeIds.some((id) => {
      const moving = scene.nodes.find((node) => node.id === id)
      return moving?.id === frame!.id || moving?.node.type === `#${frame!.frame!.graphId}`
    })) return undefined
    frame = scene.nodes.find((node) => node.id === frame!.source?.frameId)
  }
  return destination
}

/** A blank-edge drop belongs to the far side from its fixed end. */
export function linkDropDestination(
  scene: Scene,
  point: { readonly x: number; readonly y: number },
  fixed: JsonObject | undefined,
): NonNullable<LinkDropContext['destination']> {
  const frames = scene.nodes.filter((node) => node.frame !== undefined &&
    point.x >= node.x - PIN_HIT_RADIUS && point.x <= node.x + node.layout.width + PIN_HIT_RADIUS &&
    point.y >= node.y + node.layout.headerHeight && point.y <= node.y + node.layout.height + PIN_HIT_RADIUS)
    .sort((a, b) => b.frame!.depth - a.frame!.depth)
  let frame = frames[0]
  let fixedFrame = typeof fixed?.node === 'string'
    ? scene.nodes.find((node) => node.id === fixed.node)?.source?.frameId : undefined
  let fromInside = false
  while (fixedFrame !== undefined) {
    if (fixedFrame === frame?.id) { fromInside = true; break }
    fixedFrame = scene.nodes.find((node) => node.id === fixedFrame)?.source?.frameId
  }
  if (frame !== undefined && fromInside &&
    Math.min(Math.abs(point.x - frame.x), Math.abs(point.x - frame.x - frame.layout.width),
      Math.abs(point.y - frame.y - frame.layout.height)) <= PIN_HIT_RADIUS) {
    const parent = frame.source?.frameId
    frame = parent === undefined ? undefined : scene.nodes.find((node) => node.id === parent)
  }
  return frame?.frame === undefined
    ? { graphId: scene.graphId }
    : { graphId: frame.frame.graphId, frameId: frame.id }
}

/** Existing ordinary link double-clicked at a splice position. */
export interface LinkDoubleClickContext {
  readonly linkId: string
  readonly boundary?: true
  readonly position: { readonly x: number; readonly y: number }
  readonly fromType: TypeExpr
  readonly toType: TypeExpr
  readonly typeName?: string
  readonly listCountFact?: ListCountFact
  readonly fixedFrom: JsonObject
  readonly fixedInto: JsonObject
}

/** One payload builder for midpoint click and whole-noodle double-click. */
function linkMenuContext(link: SceneLink, position: { x: number; y: number }): LinkDoubleClickContext {
  const snap = (v: number) => Math.round(v * 100) / 100
  const endpoint = (end: SceneLinkEnd): JsonObject => {
    switch (end.kind) {
      case 'port': return { node: end.node, port: end.port }
      case 'reroute': return { reroute: end.reroute }
      case 'widgetTap': return { node: end.node, tap: end.input }
      case 'boundary': return { boundary: end.side, item: end.item }
    }
  }
  return {
    linkId: link.id,
    ...(link.boundary === true ? { boundary: true as const } : {}),
    position: { x: snap(position.x), y: snap(position.y) },
    fromType: link.fromType ?? { kind: 'wildcard' },
    toType: link.toType ?? { kind: 'wildcard' },
    ...(link.typeName === undefined ? {} : { typeName: link.typeName }),
    ...(link.listCountFact === undefined ? {} : { listCountFact: link.listCountFact }),
    fixedFrom: endpoint(link.from),
    fixedInto: endpoint(link.to),
  }
}

/** A pin's structural endpoint, from its elaborated address. */
const pinEndpoint = (nodeId: string, pin: PinLayout): PortEndpointJson => ({
  node: nodeId,
  port: pin.address.port as string,
})

/** The pin's pending materialization, when it (or an ancestor) is synthetic. */
const pinMaterialize = (nodeId: string, pin: PinLayout): MaterializeStep | undefined =>
  pin.materialize !== undefined ? { nodeId, frames: pin.materialize } : undefined

/**
 * Compose materialize steps + main ops + trailing dynamic.compact passes
 * into one invocation (a plain one when only a single op remains). Compact
 * rides the SAME batch as the edit that freed the member, so undo restores
 * both the exact endpoint identity and its connection.
 */
function composeBatch(
  graphId: string,
  steps: readonly (MaterializeStep | undefined)[],
  ops: readonly CommandInvocation[],
  compactNodes: readonly string[] = [],
): CommandInvocation {
  const real = steps.filter((s): s is MaterializeStep => s !== undefined)
  // Plain {command, params} literals (not the CommandInvocation interface)
  // so the batch params stay structurally Json - same trick as withMaterialize.
  const invocations = [
    ...real.map((s) => ({
      command: 'dynamic.materialize',
      params: {
        graphId,
        nodeId: s.nodeId,
        frames: s.frames.map((f) => ({ ...f, members: [...f.members] })),
      },
    })),
    ...ops.map((op) => ({ command: op.command, params: op.params })),
    ...[...new Set(compactNodes)].map((nodeId) => ({
      command: 'dynamic.compact',
      params: { graphId, nodeId },
    })),
  ]
  if (invocations.length === 1) return invocations[0]! as CommandInvocation
  return { command: 'batch', params: { invocations } } as CommandInvocation
}

export interface WireDropPin {
  readonly x: number
  readonly y: number
  readonly nodeTop: number
  readonly nodeBottom: number
  readonly nodeId?: string
  readonly sourceName?: string
  readonly receiverName?: string
  readonly inputName?: string
  readonly receiver?: DiagnosticRef
  readonly receiverInstancePath?: readonly string[]
}

export interface ReplacementSocket {
  readonly node: string
  readonly port: string
  /** The answer also drops the binding the socket inherits from its enclosing graph. */
  readonly replaceBinding: boolean
}

/** Sockets one legal-target scan could not decide without asking the host, and how to scan again. */
interface UncheckedTargets {
  readonly sockets: Map<string, Map<string, ReplacementSocket>>
  /** Nodes that are never under the wire, so their sockets are asked when the wire first moves. */
  readonly distant: Set<string>
  readonly asking: Map<string, Promise<void>>
  readonly scan: () => Set<string>
  /** Nodes asked about ahead of the wire, shared by every scan of one drag. */
  readonly ahead: { asked: number; waiting: boolean }
}

/**
 * The most nodes one wire drag asks about before the wire reaches them. Each
 * question can solve the graph's types again in the background, so the count
 * is fixed and does not grow with the workflow.
 */
const ASK_AHEAD_LIMIT = 24

export interface InteractionHost {
  /** Canvas and its DOM overlays share navigation gesture ownership. */
  readonly navigationSurface?: HTMLElement
  /** Resolve after the accepted picture is installed, or the command is refused. */
  dispatch(invocation: CommandInvocation, pin?: WireDropPin): { readonly ok: boolean } | Promise<{ readonly ok: boolean }>
  /**
   * Types these occupied sockets would take with their drivers removed, in the order asked;
   * no answer when the picture asked about is no longer the one shown. Each can solve the
   * graph again, so a wire drag asks only for the node under the wire.
   */
  replacementInputTypes?(scene: Scene, sockets: readonly ReplacementSocket[]): Promise<readonly (TypeExpr | undefined)[] | undefined>
  /** A lookup note's Try again: ask for its call again. Nothing is stored. */
  retryLookup?(node: SceneNode, call: LookupCallSpec): void
  /** Current wheel policy; omitted hosts retain cursor-anchored zoom. */
  wheelNavigationMode?(): WheelNavigationMode
  smoothWheelZoom?(): boolean
  /** Frozen inspection keeps navigation and layout gestures, without edit hover highlights. */
  frozen?(): boolean
  /** Plan and dispatch one drilled occurrence mutation through the injected capability. */
  dispatchOccurrenceMutation?(intention: OccurrenceLinkIntention, pin?: WireDropPin): { readonly ok: boolean } | Promise<{ readonly ok: boolean }>
  /** Report an occurrence gesture that cannot be represented atomically. */
  onOccurrenceMutationRefused?(code: string, message: string): void
  /** Resolve the same intrinsic value a registry-backed compact view paints. */
  resolveWidgetDefault?(spec: WidgetSpec): Json | undefined
  /** Read an accepted value while the displayed occurrence is rebuilding. */
  storedWidgetValue?(node: SceneNode, row: Extract<LayoutRow, { kind: 'widget' }>): { readonly value: Json | undefined } | undefined
  /** Accepted number-chain state can be newer than the displayed row. */
  numberChainClosed?(node: SceneNode, row: Extract<LayoutRow, { kind: 'widget' }>): boolean | undefined
  /** Which linked number the person edited last in this session. */
  lastEditedNumberField?(node: SceneNode, rows: readonly Extract<LayoutRow, { kind: 'widget' }>[]): string | undefined
  /** Last positive number typed before this field was set to auto. */
  lastTypedNumberValue?(node: SceneNode, row: Extract<LayoutRow, { kind: 'widget' }>): number | undefined
  /** Accepted overrides, empty for defaults and undefined for a removed target. */
  nodeView?(node: SceneNode, inputsPanel?: boolean): NodeViewState | undefined
  onSelectionChange?(
    nodes: ReadonlySet<string>,
    links: ReadonlySet<string>,
    reroutes: ReadonlySet<string>,
    groups: ReadonlySet<string>,
  ): void
  /** Click on a widget row; screen coords anchor an editor overlay. */
  onWidgetActivate?(hit: Extract<Hit, { kind: 'widget' }>, screenX: number, screenY: number): void
  /** Click on a widget row a wire drives; nothing opens, but the host may explain the row. */
  onWiredWidgetActivate?(hit: Extract<Hit, { kind: 'widget' }>): void
  /** Click on a declared button; the client point is where the press happened. */
  onButtonActivate?(hit: Extract<Hit, { kind: 'button' }>, screenX: number, screenY: number): void
  onMemberRemove?(hit: Extract<Hit, { kind: 'memberRemove' }>): void
  /** Click on the active lens's registered widget-row affordance. */
  onWidgetRowAffordanceActivate?(hit: Extract<Hit, { kind: 'widget' }>): void
  /** Click on the active lens's preview-surface affordance. */
  onPreviewSurfaceAffordanceActivate?(node: SceneNode): void
  /** Click on an after-generate icon chip; the host owns its DOM menu. */
  onControllerActivate?(hit: Extract<Hit, { kind: 'widget' }>, screenX: number, screenY: number): void
  /** Click on the subgraph mark before a field's name (row.subgraphMark): `item` is its boundary input. */
  onSubgraphMarkActivate?(item: string): void
  /** Double-click on a subgraph instance node. */
  onOpenSubgraph?(node: SceneNode): void
  /** Double-click on empty canvas: open the add-node palette here. */
  onOpenPalette?(worldX: number, worldY: number, screenX: number, screenY: number): void
  /**
   * A FRESH link drag (never a rewire - those disconnect) released over
   * empty canvas: open the compatible-node search there. The context
   * carries the fixed end so the host can commit insert + connect as one
   * batch after the pick.
   */
  onLinkDropOnEmpty?(context: LinkDropContext, worldX: number, worldY: number): void
  /** A refused pin drop leaves the document untouched, including moved ends. */
  onLinkDropRefused?(code: string, pin: WireDropPin, types?: { readonly from: TypeExpr; readonly to: TypeExpr }): void
  /** A fresh explicit pin refusal; no document edit has been dispatched. */
  onLinkTypeRefused?(context: {
    readonly fromType: TypeExpr
    readonly toType: TypeExpr
    readonly from: JsonObject
    readonly to: JsonObject
    readonly acceptsList: boolean | string
    readonly materialize: readonly MaterializeStep[]
    readonly input: WireDropPin
  }): void
  /** Double-click on an ordinary link; the host chooses reroute vs node splice. */
  onLinkDoubleClick?(context: LinkDoubleClickContext, screenX: number, screenY: number): void
  /**
   * Right-click. Selection is already adjusted (see the class doc); the host
   * resolves menu contributions and renders the overlay. screenX/screenY are
   * client coordinates.
   */
  onContextMenu?(hit: Hit, worldX: number, worldY: number, screenX: number, screenY: number): void
  /**
   * Click on a node header badge (error chip, subgraph marker, ...). Badges
   * claim the pointerdown BEFORE any other gesture, so a badge click never
   * selects or drags. `rect` is the badge's world-space rect (popover anchor).
   */
  onBadgeClick?(node: SceneNode, badge: NodeBadge, rect: BadgeRect, worldX?: number): void
  /**
   * Click on a selection-toolbox button. The toolbox claims the pointerdown
   * BEFORE any other gesture (like badges), so a button click never starts
   * a drag or changes the selection it acts on.
   */
  onToolboxAction?(button: ToolboxButtonRect): void
  /** Toolbox button under the idle pointer, or undefined after hover-off. */
  onToolboxHover?(button: ToolboxButtonRect | undefined): void
  /** Semantic target under the idle pointer, with client-space anchor. */
  onHoverTarget?(target: CanvasHoverTarget | undefined): void
  /** A motionless wire-body click after selection. */
  onLinkClick?(link: SceneLink, clientX: number, clientY: number): void
  /**
   * Live drag offsets while a move gesture is in progress, undefined when it
   * ends (commit or cancel). Fires only on change; presence egress rides it.
   */
  onDragOffsets?(offsets: ReadonlyMap<string, { readonly dx: number; readonly dy: number }> | undefined): void
  /** Semantic fixed endpoint of an active link drag, or undefined on end. */
  onLinkDragPresence?(origin: LinkDragPresenceOrigin | undefined): void
  /**
   * The node under the idle pointer changed (undefined on hover-off or when
   * the hovered node leaves the scene). Fires only on change; unlike
   * onHoverTarget this is the plain node identity - presence egress rides it.
   */
  onNodeHover?(nodeId: string | undefined): void
  /** Double-click a boundary pseudo-node pin/row: host opens a rename prompt. */
  onBoundaryRenameRequest?(side: 'inputs' | 'outputs', itemId: string, screenX: number, screenY: number): void
  /** Click (no drag) on a boundary pseudo-node row's name: host selects that boundary item. */
  onBoundaryRowSelect?(side: 'inputs' | 'outputs', itemId: string): void
}

export type LinkDragPresenceOrigin =
  | { readonly kind: 'port'; readonly node: string; readonly port: string; readonly side: 'in' | 'out' }
  | { readonly kind: 'widgetTap'; readonly node: string; readonly input: string }
  | { readonly kind: 'reroute'; readonly reroute: string; readonly side: 'in' | 'out' }

export type CanvasHoverTarget =
  | { readonly kind: 'badge'; readonly hit: BadgeHit; readonly x: number; readonly y: number }
  | { readonly kind: 'pin'; readonly hit: Extract<Hit, { kind: 'pin' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'boundary-pin'; readonly hit: Extract<Hit, { kind: 'boundary-pin' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'widgetTap'; readonly hit: Extract<Hit, { kind: 'widgetTap' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'widget'; readonly hit: Extract<Hit, { kind: 'widget' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'button'; readonly hit: Extract<Hit, { kind: 'button' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'lookupRetry'; readonly hit: Extract<Hit, { kind: 'lookupRetry' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'note'; readonly row: Extract<LayoutRow, { kind: 'note' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'memberRemove'; readonly hit: Extract<Hit, { kind: 'memberRemove' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'controller'; readonly hit: Extract<Hit, { kind: 'widget' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'subgraphMark'; readonly mark: { readonly item: string; readonly label: string }; readonly x: number; readonly y: number }
  | { readonly kind: 'header'; readonly hit: Extract<Hit, { kind: 'header' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'preview-caption'; readonly hit: Extract<Hit, { kind: 'preview-caption' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'reroute'; readonly hit: Extract<Hit, { kind: 'reroute' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'link'; readonly hit: Extract<Hit, { kind: 'link' }>; readonly x: number; readonly y: number }
  | { readonly kind: 'toolbox'; readonly button: ToolboxButtonRect; readonly x: number; readonly y: number }

type WidgetRow = Extract<LayoutRow, { kind: 'widget' }>
/** Where a link dropped on a node body lands: an input or output pin, or a field's value tap. */
type BodyDropHit = Extract<Hit, { kind: 'pin' | 'widgetTap' }>
type PinHit = Extract<Hit, { kind: 'pin' | 'widgetTap' }>

/** True when a body drop resolved to the field row's own input or value tap. */
const landsOnRow = (candidate: BodyDropHit, row: WidgetRow | undefined): row is WidgetRow =>
  row !== undefined && candidate.pin.portId === row.inputId &&
  (candidate.kind === 'widgetTap' || candidate.direction === 'in')

type Gesture =
  | { readonly kind: 'idle' }
  | {
      /** A selected noodle press, retained only to distinguish click from drag. */
      readonly kind: 'link-press'
      readonly linkId?: string
      readonly midpoint: boolean
      readonly modified: boolean
      moved: boolean
    }
  | {
      readonly kind: 'pan'
      lastX: number
      lastY: number
      moved: boolean
      /** Shift held at an empty-canvas press: a motionless click keeps the selection. */
      readonly keepSelection?: boolean
    }
  | {
      /**
       * Rubber-band selection from a Ctrl+drag on empty canvas (plain drags
       * pan). `additive` (Shift held at press) unions the sweep with the
       * existing selection rather than replacing it.
       */
      readonly kind: 'marquee'
      readonly startWX: number
      readonly startWY: number
      readonly additive: boolean
      moved: boolean
    }
  | {
      readonly kind: 'node'
      readonly nodeIds: readonly string[]
      readonly rerouteIds: readonly string[]
      readonly boundarySides: readonly ('inputs' | 'outputs')[]
      readonly groupIds: readonly string[]
      readonly netViewIds: readonly string[]
      readonly startWX: number
      readonly startWY: number
      moved: boolean
    }
  | {
      readonly kind: 'link'
      /** Fixed semantic endpoint exposed to ephemeral multiplayer presence. */
      readonly presenceOrigin?: LinkDragPresenceOrigin
      /** Fixed end of the ghost noodle (world coords). */
      readonly anchor: { x: number; y: number }
      readonly temporaryPin?: PinLayout
      /** Which end the cursor drags: 'to' seeks inputs, 'from' seeks outputs. */
      readonly seeking: 'in' | 'out'
      /** Type at the fixed end, for compatibility highlighting. */
      readonly anchorType: TypeExpr
      readonly anchorTypeName?: string
      /** Fresh drag from an input pin: connect INTO this port on drop. */
      readonly intoPort?: PortEndpointJson
      /** Fresh drag from an output pin: connect FROM this port on drop. */
      readonly fromPort?: PortEndpointJson
      /** Fresh drag from a widget tap: connect FROM the tapped input value. */
      readonly fromTap?: { readonly node: string; readonly tap: string }
      /**
       * The fixed end is a synthetic (ghost/min-fill) pin: these frames must
       * dynamic.materialize in the SAME batch as the connect (hazard N3).
       */
      readonly fixedMaterialize?: MaterializeStep
      /** Fresh drag from a reroute junction: connect FROM it on drop. */
      readonly fromReroute?: string
      /** Fresh drag from a reroute's ghost input socket: connect INTO it on
       * drop (link.connect replaces any existing driver, core semantics). */
      readonly intoReroute?: string
      /** Rewire of an existing link (grabbed at its input end). */
      readonly rewireLinkId?: string
      /**
       * Rewire of a net delivery grabbed at its sink end (collapsed or
       * expanded). Net scene links carry synthetic ids that link.rewire and
       * link.disconnect reject, so drops dispatch net commands instead: a
       * port drop moves the sink membership, a reroute drop detaches
       * the sink and connects an ordinary link from the net's source, and a
       * moved space drop just detaches the sink.
       */
      readonly netRewire?: {
        readonly netId: string
        readonly prev: PortEndpointJson
        readonly source?: PortEndpointJson
      }
      /**
       * A Shift-drag replacement candidate keeps the current input driver
       * intact. Unlike an ordinary fresh drag, an empty drop must not open
       * the palette because cancellation means exactly no change.
       */
      readonly preserveInputDriver?: boolean
      /**
       * Scene links hidden while this gesture drags: the ghost noodles ARE
       * those connections moving with the cursor. Distinct from rewireLinkId
       * because boundary rewires grab synthetic 'boundary:*' scene links that
       * never reach link.rewire/link.disconnect but still need hiding.
       */
      readonly hideLinkIds?: ReadonlySet<string>
      /**
       * Shift-grab of an output's whole fan-out: the cursor drags the shared
       * SOURCE end of every listed link; a legal drop re-sources them all in
       * one link.rewireSource transaction. `toEnds` are the fixed input-end
       * positions for the multi-noodle ghost.
       */
      readonly moveSource?: {
        readonly linkIds: readonly string[]
        readonly effectiveLinks?: readonly EffectiveLinkIdentity[]
        /**
         * Nets whose source pin is part of the grabbed fan-out: a legal drop
         * re-points each via net.setSource in the same batch as the
         * link.rewireSource of the ordinary links. Net scene link ids are
         * synthetic, so they never appear in linkIds.
         */
        readonly netIds?: readonly string[]
        readonly toEnds: readonly { readonly x: number; readonly y: number }[]
      }
      /**
       * Fresh drag FROM a boundary pseudo-node pin. `item` absent = the
       * blank "expose..." slot (drop creates a boundary item); present =
       * an existing item (inputs drop fans out, outputs drop re-points).
       */
      readonly boundarySource?: { readonly side: 'inputs' | 'outputs'; readonly item?: string; readonly choice?: true }
      readonly frameBoundary?: { readonly frameId: string; readonly side: 'inputs' | 'outputs'; readonly item: string }
      /** A wall socket changes the held wire when the pointer crosses it. */
      readonly framePinPress?: { readonly hit: Extract<Hit, { kind: 'pin' }>; readonly shift: boolean; readonly alt: boolean; readonly inward?: boolean; readonly inactive?: boolean }
      readonly frameOutputLinkId?: string
      /**
       * Shift-grab of an inputs-side boundary item's whole binding fan-out
       * (the boundary mirror of an output pin's moveSource): the cursor
       * drags the shared source end of every binding noodle; a legal drop
       * on a real output unbinds them all and link.connects that output to
       * every freed sink in ONE batch. `toEnds` mirror moveSource's ghost
       * anchor positions.
       */
      readonly boundaryMoveSource?: {
        readonly graphId?: string
        readonly item: string
        readonly sinks: readonly PortEndpointJson[]
        readonly toEnds: readonly { readonly x: number; readonly y: number }[]
      }
      /** The outputs-side item's current inner source (space-drop unbinds it). */
      readonly boundaryPrev?: BoundaryEndpointJson
      /**
       * Grabbed an existing boundary INPUT binding at its inner end: drop
       * re-points the binding (boundary commands), space-drop unbinds. The
       * synthetic 'boundary:*' link ids never reach link.disconnect.
       */
      readonly boundaryRewire?: {
        readonly item: string
        readonly prev: PortEndpointJson
        readonly prevIsPrimary: boolean
      }
      /** Shift replacement of a real input currently driven by a boundary item. */
      readonly boundaryInputReplacement?: {
        readonly item: string
        readonly prev: PortEndpointJson
      }
      dropTargets: ReadonlySet<string>
      /** Per-layout auto-slot cache. Recomputed when the hovered SceneNode or field row changes. */
      bodyCandidateNode?: SceneNode | undefined
      bodyCandidateRow?: WidgetRow | undefined
      bodyCandidate?: BodyDropHit | undefined
      moved: boolean
    }
  | {
      readonly kind: 'reroute-move'
      readonly rerouteIds: readonly string[]
      readonly startWX: number
      readonly startWY: number
      moved: boolean
    }
  | {
      readonly kind: 'widget'
      readonly hit: Extract<Hit, { kind: 'widget' }>
      moved: boolean
      /** A pin whose hit circle also covers the press: a drag starts its wire instead. */
      readonly pin?: { readonly hit: PinHit; readonly shiftKey: boolean; readonly altKey: boolean }
    }
  | {
      readonly kind: 'number-drag'
      readonly hit: Extract<Hit, { kind: 'widget' }>
      readonly start: IntegerWidgetValue
      /** World x of the row's left edge, for a slider whose value follows the pointer. */
      readonly rowLeft: number
      value: IntegerWidgetValue
    }
  | { readonly kind: 'widget-affordance'; readonly hit: Extract<Hit, { kind: 'widget' }>; moved: boolean }
  | { readonly kind: 'preview-affordance'; readonly node: SceneNode; moved: boolean }
  /** A press on a title-bar control: the minimize arrow, or the title mark when `badge` is set. */
  | { readonly kind: 'title-press'; readonly node: SceneNode; readonly badge?: BadgeHit; readonly startWX: number; readonly startWY: number }
  | { readonly kind: 'section'; readonly hit: Extract<Hit, { kind: 'section' }>; moved: boolean }
  | { readonly kind: 'line'; readonly hit: Extract<Hit, { kind: 'line' }>; moved: boolean }
  | { readonly kind: 'preview-caption'; readonly node: SceneNode; moved: boolean }
  | { readonly kind: 'growth'; readonly hit: Extract<Hit, { kind: 'growth' }>; moved: boolean }
  /** A member dragged by its grip; `index` is where a release puts it in the stored order. */
  | { readonly kind: 'grip'; readonly hit: Extract<Hit, { kind: 'grip' }>; moved: boolean; index?: number | undefined }
  | { readonly kind: 'text-scroll'; readonly move: (worldY: number) => void }
  | {
      /** Dragging a text box's bottom edge: its height follows the pointer by the pixel. */
      readonly kind: 'text-box-lines'
      readonly nodeId: string
      readonly valueKey: string
      readonly startWX: number
      readonly startWY: number
      readonly startLines: number
      lines: number
      moved: boolean
    }
  | { readonly kind: 'button'; readonly hit: Extract<Hit, { kind: 'button' }>; moved: boolean }
  | { readonly kind: 'memberRemove'; readonly hit: Extract<Hit, { kind: 'memberRemove' }>; moved: boolean }
  | {
      readonly kind: 'resize'
      readonly nodeId: string
      readonly handle: ResizeHandle
      readonly start: ResizeBounds
      /** Opposite resize edges, captured once in world coordinates. */
      readonly anchorX: number
      readonly anchorY: number
      /** Moving edge minus pointer at press, so grabbing near an edge never jumps. */
      readonly grabOffsetX: number
      readonly grabOffsetY: number
      readonly minW: number
      readonly minH: number
      /** Difference between visible height and the document size request. */
      readonly heightOffset: number
      moved: boolean
    }
  | {
      readonly kind: 'group'
      readonly groupId: string
      readonly startWX: number
      readonly startWY: number
      moved: boolean
    }
  | {
      readonly kind: 'group-resize'
      readonly groupId: string
      readonly handle: ResizeHandle
      readonly start: ResizeBounds
      readonly anchorX: number
      readonly anchorY: number
      readonly grabOffsetX: number
      readonly grabOffsetY: number
      moved: boolean
    }
  | {
      /** Dragging a boundary pseudo-node; ONE view.moveBoundaryNode on release. */
      readonly kind: 'boundary-move'
      readonly side: 'inputs' | 'outputs'
      readonly startWX: number
      readonly startWY: number
      /** The row pressed, when the press began on a row's name. */
      readonly rowItem?: string
      moved: boolean
    }

/** A row drawn and stepped as the host's number field. */
const isNumberRow = (row: Extract<LayoutRow, { kind: 'widget' }>): boolean => row.numberField === true

export class InteractionController {
  private selection = new Set<string>()
  private linkSelection = new Set<string>()
  private rerouteSelection = new Set<string>()
  private groupSelection = new Set<string>()
  private netViewSelection = new Set<string>()
  private selectionOwner: string | undefined
  private gesture: Gesture = { kind: 'idle' }
  private readonly replacementAnswers = new WeakMap<Scene, Map<string, TypeExpr | undefined>>()
  private readonly uncheckedTargets = new WeakMap<ReadonlySet<string>, UncheckedTargets>()
  private readonly drivenInputs = new WeakMap<Scene, Set<string>>()
  private unchecked: Pick<UncheckedTargets, 'sockets' | 'distant'> | undefined
  private lastLinkMove: PointerEvent | undefined
  // A click releases pointer capture, not the wire. A subsequent press can
  // navigate instead of dropping, without replacing the link gesture.
  private clickWire: { press?: { lastX: number; lastY: number; panning: boolean } } | undefined
  private linkPanTime: number | undefined
  private linkPanned = false
  private lastLinkPoint: { x: number; y: number } | undefined
  /** The pointer that owns the active gesture; all other pointers are ignored
   * until it completes or cancels. Set whenever pointer capture is taken. */
  private activePointerId: number | undefined
  /** `buttons` bit of the button that started the active gesture: missed-
   * release recovery keys off whether that exact button is still held. */
  private activeButtonMask: number | undefined
  /** `pointerType` of the active gesture's pointer: the mouseup and wheel
   * recovery signals only apply to mouse/pen gestures. */
  private activePointerType: string | undefined
  /**
   * Last position of the owning pointer, tracked so a capture loss - which
   * carries no useful coordinates - can complete a move/resize-family
   * gesture where the user last saw it. WORLD coordinates are captured at
   * move time: the viewport can change between the last move and the loss
   * (wheel navigation, camera animation), and reprojecting a stale screen
   * point through the new viewport would commit somewhere the ghost never was.
   * Set at capture, updated per owning move, cleared on commit and cancel.
   */
  private lastGesturePoint: { wx: number; wy: number; cx: number; cy: number } | undefined
  /** Graph the active gesture was started on: a commit into any OTHER graph
   * would misattribute captured ids, so mismatches abort without dispatch. */
  private gestureGraphId: string | undefined
  /** Live touch pointers, tracked by id so a second finger can start
   * two-finger navigation from current positions. Entries update on every
   * touch move and drop on pointerup/pointercancel; blur and dispose clear
   * the map outright because their releases may never arrive. */
  private readonly touchPoints = new Map<number, { cx: number; cy: number }>()
  /** The two pointer ids driving two-finger pinch-zoom/pan navigation.
   * Navigation is not a Gesture: like wheel navigation it only moves the
   * viewport, so it never captures scene state and survives scene
   * replacement. While set, all other pointers are inert. */
  private touchNav: { a: number; b: number } | undefined
  /** Graph of the last installed scene: a change stales hover ids outright. */
  private lastSceneGraphId: string | undefined
  private downX = 0
  private downY = 0
  /** Space held: empty-canvas drags pan instead of marquee-selecting. */
  private spaceDown = false
  /** Host-owned persistent ghost: keeps a dropped noodle visible while the
   * compatible-node palette is open. Merged into every overlay push (an
   * active gesture's own ghost wins) until the host clears it. */
  private paletteGhost: GhostLink | undefined
  /** Host-owned pending node preview, preserved across every interaction overlay update. */
  private placementGhost: PlacementGhost | undefined
  private fileDropTarget: { readonly nodeId: string; readonly valueKey: string } | undefined
  /** The reroute whose ghost sockets are revealed: pointer idling anywhere
   * in its socket halo (dot, either socket, or between). Renderer paints the
   * sockets; pointerdown routes socket grabs into link gestures. Ephemeral -
   * never touches the scene. */
  private hoveredReroute: string | undefined
  /** Link midpoint under the idle pointer; enlarges its clickable handle. */
  private hoveredLinkMidpoint: string | undefined
  /** Last idle pointer position over the canvas, in client coordinates.
   * Lets refreshHover re-resolve hover after a scene replacement without
   * waiting for the next pointer move. Cleared when the pointer leaves. */
  private idlePointer: { clientX: number; clientY: number } | undefined
  /** The node under the idle pointer: reveals its widget-backed input pins
   * (otherwise hidden until connected). Ephemeral overlay state. */
  private hoveredNode: string | undefined
  /** Detailed node-surface hover identities. Kept as primitives so repeated
   * pointer moves over one surface allocate nothing and trigger no repaint. */
  private hoveredPinNode: string | undefined
  private hoveredPinPort: string | undefined
  private hoveredPinDirection: 'in' | 'out' | undefined
  private hoveredPinWidgetTap: true | undefined
  private focusedTarget: OverlayState['focusedTarget']
  private hoveredWidgetNode: string | undefined
  private hoveredWidgetValue: string | undefined
  /** Text box edge under the idle pointer, and the one arrow keys size. */
  private hoveredTextEdge: { readonly nodeId: string; readonly valueKey: string } | undefined
  private hoveredPreviewCaption: string | undefined
  /** Node whose preview bar (its bottom edge) is under the idle pointer. */
  private hoveredPreviewEdge: string | undefined
  private focusedTextEdge: { readonly nodeId: string; readonly valueKey: string } | undefined
  /** The node whose preview bar was pressed last; arrow keys step its height. */
  private focusedPreviewEdge: string | undefined
  /** A box a double-click fitted to its text, with the height it had before. */
  private textBoxFit: { readonly nodeId: string; readonly valueKey: string; readonly fitted: number; readonly before: number } | undefined
  private hoveredMinimize: string | undefined
  private hoveredBadge: { readonly nodeId: string; readonly badgeId: string } | undefined
  private hoveredBoxNode: string | undefined
  private hoveredBoxId: string | undefined
  private hoveredLine: { readonly nodeId: string; readonly key: string; readonly listRow?: number } | undefined
  private lineListDirection: 'in' | 'out' = 'out'
  private lineDrop: Extract<Gesture, { kind: 'link' }> | undefined
  private hoveredGrip: { readonly nodeId: string; readonly construct: string; readonly member: string } | undefined
  private hoveredMember: { readonly nodeId: string; readonly construct: string; readonly member: string } | undefined
  private hoveredButton: { readonly nodeId: string; readonly key: string } | undefined
  private hoveredToolboxButton: string | undefined
  /** A toolbox press can synchronously remove/move the toolbox before the
   * browser emits dblclick. Remember that press briefly so its dblclick can
   * never be reinterpreted as a graph-surface action. */
  private toolboxDblClickGuard:
    | { readonly clientX: number; readonly clientY: number; readonly expiresAt: number }
    | undefined
  /** Last drag-offset map handed to the host (identity-compared in
   * pushOverlay): lets presence egress see live node-drag offsets without
   * subscribing to every overlay churn. */
  private lastDragOffsets:
    | ReadonlyMap<string, { readonly dx: number; readonly dy: number }>
    | undefined
  private lastLinkDragPresence: LinkDragPresenceOrigin | undefined
  private pendingDragMove: (() => void) | undefined
  private cachedGroupDragGeometry: {
    readonly scene: Scene
    readonly geometry: ReturnType<typeof groupItemGeometry>
    readonly membership: NonNullable<Scene['groupMembership']>
  } | undefined
  private readonly flushPendingDragMove = (): void => {
    const run = this.pendingDragMove
    this.pendingDragMove = undefined
    run?.()
  }
  private readonly pointerTrace = new PointerTrace()
  private clickPress: { pointerId: number; x: number; y: number } | undefined
  private clickMoved = false
  private previousClickMoved = false
  private readonly detach: () => void

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly renderer: CanvasRenderer,
    private readonly host: InteractionHost,
  ) {
    this.host = { ...host, dispatch: (invocation, pin) => {
      const scene = renderer.getScene()
      return host.dispatch(commandForScene(scene, connectedSlotSpecialization(scene, invocation)), pin)
    } }
    this.lastSceneGraphId = renderer.getScene().graphId
    const surface = host.navigationSurface ?? canvas
    let suppressPanClick = false
    const onNavigationDown = (e: PointerEvent) => {
      if (this.activePointerId === undefined) suppressPanClick = false
      if (e.button !== 1 && !(e.button === 0 && this.spaceDown)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      onPointerDown(e)
      suppressPanClick = this.isPanning()
    }
    const onNavigationClick = (e: MouseEvent) => {
      // Keyboard activation has no pointer press and must remain available.
      if (!suppressPanClick || e.detail === 0) return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    const controlKey = trackControlKey(window)
    const onWheel = (e: WheelEvent) => this.onWheel(e, controlKey.isDown())
    const onPointerDown = (e: PointerEvent) => {
      this.pointerTrace.recordPointer(e, false)
      // A press that contradicts the active gesture's held button recovers
      // the stale gesture FIRST, so this press starts fresh below instead of
      // being swallowed by the second-pointer guard.
      this.recoverRepressedGesture(e)
      const wasIdle = this.gesture.kind === 'idle'
      this.onPointerDown(e)
      this.renderer.setViewportGesture(this.isPanning() || this.touchNav !== undefined)
      if (wasIdle && this.gesture.kind !== 'idle')
        this.pointerTrace.recordGesture(this.gesture.kind, 'start', 'pointerdown')
      // A press that captured the pointer but started no gesture (badge
      // clicks, inert pins, failed link starts) must not retain ownership:
      // if its release is dropped, the missed-release recoveries all require
      // an active gesture, so stale ownership would swallow every later
      // press forever.
      if (this.gesture.kind === 'idle' && this.activePointerId === e.pointerId)
        this.cancelGesture()
      this.updateNavigationCursor()
    }
    const onPointerMove = (e: PointerEvent) => {
      this.pointerTrace.recordPointer(e, false)
      this.onPointerMove(e)
    }
    const onPointerUp = (e: PointerEvent) => {
      this.pointerTrace.recordPointer(e, false)
      this.onPointerUp(e)
    }
    // Safari can reject pointer capture (by throwing or by leaving capture
    // unset). Canvas-local listeners remain the fast path, while these
    // window fallbacks keep an owned gesture alive after the pointer leaves
    // the canvas. Captured events retarget to the canvas and are ignored here
    // so one physical event is never processed twice.
    const onWindowPointerMove = (e: PointerEvent) => {
      if (e.target !== canvas && this.ownsPointer(e.pointerId)) {
        this.pointerTrace.recordPointer(e, true)
        this.onPointerMove(e)
      }
    }
    const onWindowPointerUp = (e: PointerEvent) => {
      if (e.target !== canvas && this.ownsPointer(e.pointerId)) {
        this.pointerTrace.recordPointer(e, true)
        this.onPointerUp(e)
      }
    }
    const onDblClick = (e: MouseEvent) => this.onDblClick(e)
    const onContextMenu = (e: MouseEvent) => this.onContextMenu(e)
    // The pointer leaving the canvas can't hover anything on it.
    const onPointerLeave = () => {
      this.canvas.style.cursor = ''
      this.idlePointer = undefined
      this.setHover(undefined, undefined, undefined)
      this.setAffordanceHover(undefined)
      this.setLinkMidpointHover(undefined)
      this.setHoveredTextEdge(undefined)
      this.setHoveredPreviewCaption(undefined)
      this.setHoveredPreviewEdge(undefined)
    }
    // Space is tracked at the window so it works without canvas focus, but
    // never while typing or activating a focused control.
    const isEditable = (t: EventTarget | null): boolean =>
      t instanceof HTMLElement &&
      (t.isContentEditable || t.closest('input, textarea, select, button, a[href], [role="button"], [role="textbox"], [role="combobox"], [role="slider"], [role="checkbox"], [role="radio"], [role="menuitem"]') !== null)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.defaultPrevented && !isEditable(e.target)) {
        e.preventDefault()
        this.spaceDown = true
        this.updateNavigationCursor()
      }
      // Escape aborts the gesture in place: no dispatch, ghosts dropped.
      if (e.code === 'Escape') {
        this.cancelGesture('escape')
        this.setFocusedTextEdge(undefined)
        this.setFocusedPreviewEdge(undefined)
      }
      // A focused text box edge steps the box one line per arrow press, unless
      // keyboard focus has since moved to another control.
      const otherControl = e.target instanceof HTMLElement && e.target !== canvas && e.target !== e.target.ownerDocument.body
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.focusedTextEdge !== undefined &&
          this.gesture.kind === 'idle' && !otherControl) {
        e.preventDefault()
        this.stepTextBox(this.focusedTextEdge, e.key === 'ArrowDown')
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.focusedPreviewEdge !== undefined &&
          this.gesture.kind === 'idle' && !otherControl) {
        e.preventDefault()
        this.stepPreviewEdge(this.focusedPreviewEdge, e.key === 'ArrowDown')
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        this.spaceDown = false
        this.updateNavigationCursor()
      }
    }
    // Losing window focus mid-drag means the pointerup may never arrive
    // (alt-tab, dev tools, native dialogs): abort rather than strand a
    // gesture that would complete against a stale press.
    const onBlur = () => {
      this.renderer.cancelViewportAnimation()
      this.spaceDown = false
      this.cancelGesture('blur')
      this.resetTouchTracking('blur')
    }
    // Desktop pointercancel is treated as a missed release: mouse and pen
    // commit moved move/resize gestures and moved links at the last tracked
    // point with ordinary empty-drop semantics. Touch and unknown pointer
    // types retain the strict takeover policy: links commit only over a legal
    // target and every other gesture cancels. Motionless presses always
    // cancel. Capture loss keeps its separate strict policy below.
    const handlePointerCancel = (e: PointerEvent) => {
      if (this.endTouchPointer(e, 'pointercancel-cancel')) return
      if (e.pointerId !== this.activePointerId) return
      const g = this.gesture
      const last = this.lastGesturePoint
      const desktop = e.pointerType === 'mouse' || e.pointerType === 'pen'
      if (
        desktop &&
        last !== undefined &&
        'moved' in g &&
        g.moved &&
        (g.kind === 'link' || isMoveFamilyKind(g.kind))
      ) {
        this.commitGesture(
          e.pointerId,
          { x: last.wx, y: last.wy },
          last.cx,
          last.cy,
          false,
          'pointercancel-release',
        )
      } else if (!desktop && g.kind === 'link' && last !== undefined) {
        this.commitGesture(
          e.pointerId,
          { x: last.wx, y: last.wy },
          last.cx,
          last.cy,
          true,
          'pointercancel-strict-commit',
        )
      } else this.cancelGesture('pointercancel-cancel')
    }
    const onPointerCancel = (e: PointerEvent) => {
      this.pointerTrace.recordPointer(e, false)
      handlePointerCancel(e)
    }
    const onWindowPointerCancel = (e: PointerEvent) => {
      if (e.target !== canvas && this.ownsPointer(e.pointerId)) {
        this.pointerTrace.recordPointer(e, true)
        handlePointerCancel(e)
      }
    }
    // A compatibility mouseup for the initiating button while a mouse-typed
    // gesture is still active means the pointer layer dropped the release
    // (observed as stuck stationary lifts on macOS trackpads): commit with
    // full pointerup semantics at the event position, so taps select and
    // widget presses activate exactly as the user's release intended. In the
    // normal flow pointerup precedes the compatibility mouseup and the
    // gesture is already idle, making this a strict no-op. Mouse-typed only:
    // a physical mouse's mouseup is indistinguishable from a pen's
    // compatibility mouseup, so acting on one while a pen gesture is held
    // could commit a drag the pen still owns (pens recover via re-press).
    // Every physical mouse shares the browser's single mouse pointer stream,
    // so within mouse-typed gestures the button correlation is sound.
    const onWindowMouseUp = (e: MouseEvent) => {
      const pointerId = this.activePointerId
      if (pointerId === undefined || this.gesture.kind === 'idle') return
      if (this.activePointerType !== 'mouse') return
      if (buttonsBit(e.button) !== this.activeButtonMask) return
      const { sx, sy } = this.toScreen(e)
      this.commitGesture(
        pointerId,
        this.renderer.toWorld(sx, sy),
        e.clientX,
        e.clientY,
        false,
        'mouseup-fallback',
      )
    }
    // Capture loss is NOT always abnormal: macOS trackpads (and overlays
    // that steal capture) can revoke it at release without ever delivering
    // the pointerup, and RG-1 field traces showed exactly that killing node
    // drags. A moved move/resize-family gesture carries the user's work at
    // the last tracked pointer position, so complete it there instead of
    // snapping it back. Link drags use the same strict valid-target policy
    // as pointercancel; widget/section/growth presses, marquee, pan, and
    // motionless presses cancel.
    // A normal pointerup, pointercancel, or cancellation clears
    // activePointerId BEFORE releasing capture, so the lostpointercapture
    // those trigger is a no-op here. A genuine platform cancel fires
    // pointercancel FIRST (spec order), so it can never complete through
    // this path.
    const onLostPointerCapture = (e: PointerEvent) => {
      this.pointerTrace.recordPointer(e, false)
      if (e.pointerId !== this.activePointerId) {
        // Unexpected capture loss of a navigation participant is terminal
        // for that finger: its release may never be delivered. Intentional
        // releases inside endTouchNav are no-ops here because touchNav is
        // cleared first, so the other finger's tracking survives to re-pair.
        const nav = this.touchNav
        if (nav !== undefined && (e.pointerId === nav.a || e.pointerId === nav.b)) {
          this.touchPoints.delete(e.pointerId)
          this.endTouchNav('cancel', 'lostpointercapture-cancel')
        }
        return
      }
      // A touch finger whose gesture ends through capture loss is dropped
      // from touch tracking too: a stale entry would let a later single
      // touch masquerade as the second of a pair.
      this.touchPoints.delete(e.pointerId)
      const g = this.gesture
      const last = this.lastGesturePoint
      if (g.kind === 'link' && last !== undefined) {
        this.commitGesture(
          e.pointerId,
          { x: last.wx, y: last.wy },
          last.cx,
          last.cy,
          true,
          'lostpointercapture-commit',
        )
        return
      }
      const completes =
        isMoveFamilyKind(g.kind) &&
        'moved' in g &&
        g.moved &&
        last !== undefined
      if (completes)
        this.commitGesture(
          e.pointerId,
          { x: last.wx, y: last.wy },
          last.cx,
          last.cy,
          false,
          'lostpointercapture-commit',
        )
      else this.cancelGesture('lostpointercapture-cancel')
    }
    // Scene replacement mid-gesture: what survives is decided by what the
    // gesture CAPTURED. Pure viewport pans survive (they never touch the
    // scene). Marquees and the whole move/resize family survive same-graph
    // rebuilds: they carry only entity ids plus world-space press geometry,
    // and their commits re-resolve every id against the commit-time scene
    // (vanished ids are skipped, group commits no-op). Background document
    // mutations - an execution tick, a post-run seed advancement, a
    // collaboration patch - must not eat an in-flight drag. Gestures whose
    // captures ARE scene objects (link drags with pin layouts and drop-target
    // sets, widget/section/growth presses holding old rows) cancel instead of
    // committing stale captures, as does everything on a graph change.
    const detachScene = renderer.onSceneReplaced((scene) => {
      this.lineDrop = undefined
      // Hover IDs are graph-local. Prune stale targets before publishing the overlay.
      const crossGraph = scene.graphId !== this.lastSceneGraphId
      this.lastSceneGraphId = scene.graphId
      if (crossGraph) {
        this.renderer.cancelViewportAnimation()
        this.setSelection([])
      }
      const staleNode =
        this.hoveredNode !== undefined && (crossGraph || !scene.nodes.some((n) => n.id === this.hoveredNode))
      const staleReroute =
        this.hoveredReroute !== undefined &&
        (crossGraph || !scene.reroutes.some((r) => r.id === this.hoveredReroute))
      const staleLinkMidpoint =
        this.hoveredLinkMidpoint !== undefined &&
        (crossGraph || !scene.links.some((link) => link.id === this.hoveredLinkMidpoint))
      // Row and pin layouts expire even when IDs survive.
      const staleAffordance = this.hoveredPinNode !== undefined || this.hoveredWidgetNode !== undefined ||
        this.hoveredMinimize !== undefined || this.hoveredBadge !== undefined ||
        this.hoveredBoxNode !== undefined || this.hoveredLine !== undefined || this.hoveredGrip !== undefined ||
        this.hoveredMember !== undefined || this.hoveredButton !== undefined
      if (staleNode) {
        this.hoveredNode = undefined
        this.host.onNodeHover?.(undefined)
      }
      if (staleReroute) this.hoveredReroute = undefined
      if (staleLinkMidpoint) this.hoveredLinkMidpoint = undefined
      if (staleAffordance) this.clearAffordanceHoverFields()
      const g = this.gesture
      // Resolve the Choice source by item ID just like the destination on release.
      const choicePanel = g.kind === 'link' && g.boundarySource?.choice === true
        ? scene.boundaryNodes.find((node) => node.side === 'inputs') : undefined
      const choiceRow = g.kind === 'link' ? choicePanel?.layout.rows.find((row) =>
        row.kind === 'widget' && row.inputId === g.boundarySource?.item && row.selector !== undefined,
      ) : undefined
      // A pending edit can refresh the scene during the next grip drag.
      const edge = g.kind === 'text-box-lines' ? hitTest(scene, g.startWX, g.startWY, this.hitOptions()) : undefined
      // A previous fold or step can arrive between press and release. Never reuse the old row.
      let refreshedPress = false
      if (g.kind === 'section' && !g.moved && !crossGraph) {
        const point = renderer.toWorld(this.downX, this.downY)
        const hit = hitTest(scene, point.x, point.y, this.hitOptions())
        if (hit.kind === 'section' && hit.node.id === g.hit.node.id && hit.node.node.type === g.hit.node.node.type &&
            hit.bnode?.side === g.hit.bnode?.side && hit.row.sectionId === g.hit.row.sectionId &&
            !this.sectionMarkContains(g.hit, point.x, point.y) && !this.sectionMarkContains(hit, point.x, point.y)) {
          this.gesture = { ...g, hit }
          refreshedPress = true
        }
      }
      if (g.kind === 'widget' && !g.moved && !g.pin && !crossGraph) {
        const direction = this.stepDirection(g.hit)
        if (direction !== 0) {
          const point = renderer.toWorld(this.downX, this.downY)
          const hit = hitTest(scene, point.x, point.y, this.hitOptions())
          if (hit.kind === 'widget' && hit.node.id === g.hit.node.id && hit.node.node.type === g.hit.node.node.type &&
              hit.row.valueKey === g.hit.row.valueKey && hit.row.inputId === g.hit.row.inputId &&
              hit.row.familyOwner?.graphId === g.hit.row.familyOwner?.graphId &&
              hit.row.familyOwner?.nodeId === g.hit.row.familyOwner?.nodeId &&
              hit.row.familyOwner?.valueKey === g.hit.row.familyOwner?.valueKey && this.stepDirection(hit) === direction) {
            this.gesture = { ...g, hit }
            refreshedPress = true
          }
        }
      }
      const idResolved =
        refreshedPress ||
        choiceRow !== undefined ||
        (g.kind === 'text-box-lines' && edge?.kind === 'text-box-edge' &&
          edge.node.id === g.nodeId && edge.row.valueKey === g.valueKey &&
          visibleTextBoxLines(edge.row, this.renderer.getDesignTokens()) === g.startLines) ||
        g.kind === 'marquee' ||
        g.kind === 'link-press' ||
        g.kind === 'node' ||
        g.kind === 'reroute-move' ||
        g.kind === 'boundary-move' ||
        g.kind === 'group' ||
        g.kind === 'group-resize' ||
        g.kind === 'resize'
      const survives =
        g.kind === 'idle' ||
        g.kind === 'pan' ||
        (idResolved &&
          scene.graphId === this.gestureGraphId &&
          // Remeasured controls can change natural size as the resize preview
          // unwraps them. The gesture still owns its captured edges until release.
          (g.kind !== 'resize' || scene.nodes.some((node) => node.id === g.nodeId)))
      if (!survives) {
        // Cancellation publishes the pruned overlay.
        this.cancelGesture('scene-replaced')
        return
      }
      if (g.kind === 'link' && choicePanel !== undefined && choiceRow !== undefined) {
        g.anchor.x = choicePanel.x + choicePanel.layout.width
        g.anchor.y = choicePanel.y + choiceRow.y + choiceRow.height / 2
      }
      if (staleNode || staleReroute || staleLinkMidpoint || staleAffordance || g.kind === 'group' ||
          (g.kind === 'node' && g.groupIds.length > 0)) {
        // A surviving gesture keeps its transient visuals: pushOverlay
        // replaces the WHOLE overlay, so carry the live marquee, drag
        // ghosts, and resize previews through (ids stayed same-graph valid;
        // the next pointermove refreshes them anyway).
        const live = this.liveGestureOverlay()
        this.pushOverlay({
          ...live,
          ...(g.kind === 'link' && choiceRow !== undefined && live.ghostLink !== undefined ? { ghostLink: { ...live.ghostLink,
            x1: g.anchor.x, y1: g.anchor.y,
          } } : {}),
        })
      }
    })
    const detachViewport = renderer.onViewportChange?.(() => {
      // Zoom and edge pan can move a socket under a stationary wire.
      if (!this.clickWire?.press && this.lastLinkMove) this.processPointerMove(this.lastLinkMove)
    })
    surface.addEventListener('pointerdown', onNavigationDown, true)
    surface.addEventListener('click', onNavigationClick, true)
    surface.addEventListener('auxclick', onNavigationClick, true)
    surface.addEventListener('dblclick', onNavigationClick, true)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerCancel)
    canvas.addEventListener('lostpointercapture', onLostPointerCapture)
    canvas.addEventListener('dblclick', onDblClick)
    canvas.addEventListener('contextmenu', onContextMenu)
    canvas.addEventListener('pointerleave', onPointerLeave)
    window.addEventListener('pointermove', onWindowPointerMove)
    window.addEventListener('pointerup', onWindowPointerUp)
    window.addEventListener('pointercancel', onWindowPointerCancel)
    window.addEventListener('mouseup', onWindowMouseUp)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    this.detach = () => {
      this.clearPendingDragMove()
      controlKey.dispose()
      detachScene()
      detachViewport?.()
      surface.removeEventListener('pointerdown', onNavigationDown, true)
      surface.removeEventListener('click', onNavigationClick, true)
      surface.removeEventListener('auxclick', onNavigationClick, true)
      surface.removeEventListener('dblclick', onNavigationClick, true)
      if (host.navigationSurface !== undefined) delete host.navigationSurface.dataset['canvasHand']
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerCancel)
      canvas.removeEventListener('lostpointercapture', onLostPointerCapture)
      canvas.removeEventListener('dblclick', onDblClick)
      canvas.removeEventListener('contextmenu', onContextMenu)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      window.removeEventListener('pointermove', onWindowPointerMove)
      window.removeEventListener('pointerup', onWindowPointerUp)
      window.removeEventListener('pointercancel', onWindowPointerCancel)
      window.removeEventListener('mouseup', onWindowMouseUp)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }

  private isPanning(): boolean {
    return this.gesture.kind === 'pan' || this.clickWire?.press?.panning === true
  }

  private updateNavigationCursor(): void {
    const surface = this.host.navigationSurface
    const hand = this.isPanning() ? 'grabbing' : this.spaceDown ? 'grab' : undefined
    if (surface === undefined) this.canvas.style.cursor = hand ?? ''
    else if (hand === undefined) delete surface.dataset['canvasHand']
    else surface.dataset['canvasHand'] = hand
  }

  private hitOptions(options: Omit<HitOptions, 'scale' | 'detailLevel'> = {}): HitOptions {
    return {
      ...options,
      scale: this.renderer.getViewport().scale,
      detailLevel: this.renderer.getDetailLevel(),
      wireStyle: this.renderer.getWireStyle(),
      textScrollbarWidth: (id, key) => this.renderer.textBoxScroll(id, key)?.gutter ?? 0,
      ...(this.renderer.getLensCapabilities?.().widgetRowAffordance === undefined ? {} : {
        widgetContentWidth: (node, row) => this.renderer.widgetContentWidth(node, row),
      }),
    }
  }

  dispose(): void {
    this.spaceDown = false
    this.cancelGesture('dispose')
    this.resetTouchTracking('dispose')
    this.detach()
  }

  enablePointerTrace(): void {
    this.pointerTrace.enable()
  }

  disablePointerTrace(): void {
    this.pointerTrace.disable()
  }

  clearPointerTrace(): void {
    this.pointerTrace.clear()
  }

  dumpPointerTrace(): readonly PointerTraceEntry[] {
    return this.pointerTrace.dump()
  }

  /**
   * Abort the active gesture without dispatching anything: release the
   * captured pointer, drop transient overlay state (ghost noodles, marquee,
   * drag offsets), and return to idle. Idempotent - safe from any of its
   * cancellation triggers (Escape, blur, an invalid terminal event, scene
   * replacement, disposal) in any order.
   */
  private clearPendingDragMove(): void {
    this.pendingDragMove = undefined
    this.cachedGroupDragGeometry = undefined
    this.renderer.cancelBeforePaint?.(this.flushPendingDragMove)
  }

  private scheduleDragMove(apply: () => void): void {
    if (typeof requestAnimationFrame === 'function' && typeof this.renderer.scheduleBeforePaint === 'function') {
      this.pendingDragMove = apply
      this.renderer.scheduleBeforePaint(this.flushPendingDragMove)
      return
    }
    apply()
  }

  private readonly panLink = (): void => {
    const e = this.lastLinkMove
    const g = this.gesture
    const previous = this.linkPanTime
    this.linkPanTime = undefined
    if (!e || g.kind !== 'link' || previous === undefined) return
    // setViewport cancels smooth zoom. Its final frame will recheck the edge.
    if (this.renderer.hasActiveZoomAnimation()) return
    const rect = this.canvas.getBoundingClientRect()
    const axis = (position: number, size: number): number => {
      const band = Math.min(56, size / 4)
      const depth = Math.max(0, 1 - Math.min(position, size - position) / band)
      return Math.sign(size / 2 - position) * depth * depth
    }
    const dx = axis(e.clientX - rect.left, rect.width)
    const dy = axis(e.clientY - rect.top, rect.height)
    if (!dx && !dy) return
    // Capture routes moves through panels too. Only exposed canvas can pan.
    if (this.canvas.ownerDocument.elementFromPoint(e.clientX, e.clientY) !== this.canvas) return
    const now = performance.now()
    // Keep the gentle onset, adding speed near the rim up to 1200 CSS px/s.
    const speed = 800 + 400 * Math.max(Math.abs(dx), Math.abs(dy))
    const step = speed * Math.min(40, now - previous) / 1000 / Math.max(1, Math.hypot(dx, dy))
    const { x, y, scale } = this.renderer.getViewport()
    this.linkPanned = true
    this.linkPanTime = now
    this.renderer.setViewportGesture(true)
    this.renderer.setViewport({ x: x + dx * step, y: y + dy * step, scale })
  }

  private clearGesture(): void {
    this.gesture = { kind: 'idle' }
    this.gestureGraphId = undefined
    this.clickWire = undefined
    this.renderer.cancelBeforePaint?.(this.panLink)
    this.lastLinkMove = undefined
    this.linkPanTime = undefined
    this.linkPanned = false
  }

  cancelGesture(reason: PointerTraceReason = 'pointercancel-cancel'): void {
    const kind = this.gesture.kind
    this.clearGesture()
    this.clearPendingDragMove()
    this.lineDrop = undefined
    this.hoveredLine = undefined
    this.hoveredTextEdge = undefined
    this.hoveredPreviewEdge = undefined
    this.canvas.style.cursor = ''
    this.releaseGesturePointer()
    if (reason !== 'escape') this.spaceDown = false
    this.updateNavigationCursor()
    if (kind === 'idle') {
      this.pushOverlay()
      return
    }
    if (kind === 'number-drag') this.renderer.setRowDrag(undefined)
    this.pointerTrace.recordGesture(kind, 'cancel', reason)
    this.renderer.setViewportGesture(false)
    this.pushOverlay()
  }

  /**
   * A late signal proved the initiating button was released even though its
   * pointerup never arrived (dropped release, e.g. a macOS trackpad lift
   * that goes silent). Moved move/resize-family and link drags carry the
   * user's work, so complete them at the last tracked point - the pointer
   * has not moved since the release, or the buttons-zero move synthesis
   * would already have recovered. Everything else (motionless presses,
   * widget/section presses, marquee, pan) cancels rather than firing a
   * click action from a stale press. Late recovery never applies
   * empty-move-source disconnect: destructive rewire drops stay reserved
   * for releases delivered at a real-time position.
   */
  private recoverMissedRelease(reason: PointerTraceReason): void {
    const pointerId = this.activePointerId
    const g = this.gesture
    const last = this.lastGesturePoint
    if (pointerId === undefined || g.kind === 'idle') return
    if (
      last !== undefined &&
      'moved' in g &&
      g.moved &&
      (g.kind === 'link' || isMoveFamilyKind(g.kind))
    ) {
      this.commitGesture(pointerId, { x: last.wx, y: last.wy }, last.cx, last.cy, false, reason)
    } else this.cancelGesture(reason)
  }

  /**
   * A pointerdown that presses the button the active gesture believes is
   * ALREADY held - or whose buttons snapshot shows that button released -
   * can only mean the earlier release was dropped. Recover the stale
   * gesture so this press starts fresh instead of silently continuing it
   * (the "release not registered until repeated" symptom).
   */
  private recoverRepressedGesture(e: PointerEvent): void {
    if (this.activePointerId !== e.pointerId || this.gesture.kind === 'idle') return
    const mask = this.activeButtonMask
    if (mask === undefined || mask === 0) return
    if (buttonsBit(e.button) === mask || (e.buttons & mask) === 0)
      this.recoverMissedRelease('pointerdown-repress')
  }

  /**
   * Take ownership of this pointer for the gesture being started: attempt
   * capture (window listeners are the fallback), remember its id so no other
   * pointer can advance or complete the gesture, and record the graph the
   * gesture's captures belong to.
   */
  private capturePointer(e: PointerEvent): void {
    // A second click may be choosing a socket from the open folded list.
    if (!this.clickWire) this.setAffordanceHover(undefined)
    // Owned moves do not update the idle pointer, so the pre-gesture
    // position is stale by the time the gesture ends. Drop it: a scene
    // rebuild right after a commit must not re-announce hover at wherever
    // the pointer idled before the drag.
    this.idlePointer = undefined
    this.activePointerId = e.pointerId
    this.activeButtonMask = buttonsBit(e.button)
    this.activePointerType = e.pointerType
    this.gestureGraphId = this.renderer.getScene().graphId
    const { sx, sy } = this.toScreen(e)
    const w = this.renderer.toWorld(sx, sy)
    this.lastGesturePoint = { wx: w.x, wy: w.y, cx: e.clientX, cy: e.clientY }
    // Pointer capture is an optimization, not a correctness requirement.
    // Safari may throw here or silently leave capture unset; window-level
    // move/up/cancel fallbacks continue the already-owned gesture.
    try {
      this.canvas.setPointerCapture(e.pointerId)
    } catch {
      // Continue uncaptured.
    }
  }

  private releaseGesturePointer(pointerId = this.activePointerId): void {
    this.activePointerId = undefined
    this.activeButtonMask = undefined
    this.activePointerType = undefined
    this.lastGesturePoint = undefined
    this.releasePointer(pointerId)
  }

  private releasePointer(pointerId: number | undefined): void {
    if (pointerId === undefined) return
    try {
      if (this.canvas.hasPointerCapture(pointerId)) this.canvas.releasePointerCapture(pointerId)
    } catch {
      // Capture may already have been revoked by the platform.
    }
  }

  /** Window fallback events are processed only for pointers this controller
   * tracks: the gesture owner and live touch pointers (a navigation finger
   * may be uncaptured when the platform rejects setPointerCapture). */
  private ownsPointer(pointerId: number): boolean {
    return pointerId === this.activePointerId || this.touchPoints.has(pointerId)
  }

  /** Start two-finger navigation from the two live touch points. Any
   * one-finger touch gesture yields: its captures would fight the moving
   * viewport, and the strict touch policy already treats an interrupted
   * touch gesture as cancelled rather than committed. */
  private beginTouchNav(): void {
    if (this.gesture.kind !== 'idle') this.cancelGesture('touch-nav-takeover')
    this.setAffordanceHover(undefined)
    this.idlePointer = undefined
    const [a, b] = [...this.touchPoints.keys()] as [number, number]
    this.touchNav = { a, b }
    this.pointerTrace.recordGesture('touch-nav', 'start', 'pointerdown')
    for (const id of [a, b]) {
      // Capture is an optimization here exactly as for gestures: the window
      // fallbacks forward tracked touch pointers when it fails.
      try {
        this.canvas.setPointerCapture(id)
      } catch {
        // Continue uncaptured.
      }
    }
  }

  /**
   * Advance touch tracking for a move. Returns true when the event belongs
   * to two-finger navigation (participant or inert extra finger) and must
   * not fall through to gesture/hover processing. A participant move pans
   * and zooms the viewport with the pair midpoint and distance.
   */
  private handleTouchNavMove(e: PointerEvent): boolean {
    if (e.pointerType !== 'touch') return false
    const point = this.touchPoints.get(e.pointerId)
    if (point === undefined) return false
    const nav = this.touchNav
    if (nav === undefined || (e.pointerId !== nav.a && e.pointerId !== nav.b)) {
      point.cx = e.clientX
      point.cy = e.clientY
      return nav !== undefined
    }
    const other = this.touchPoints.get(e.pointerId === nav.a ? nav.b : nav.a)
    if (other === undefined) return true
    const rect = this.canvas.getBoundingClientRect()
    const prevSelf = { x: point.cx - rect.left, y: point.cy - rect.top }
    const otherPoint = { x: other.cx - rect.left, y: other.cy - rect.top }
    const nextSelf = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    point.cx = e.clientX
    point.cy = e.clientY
    this.renderer.setViewport(
      touchNavViewport(this.renderer.getViewport(), prevSelf, otherPoint, nextSelf, otherPoint),
    )
    return true
  }

  /**
   * Forget a lifted or cancelled touch pointer. Returns true when the event
   * belonged to two-finger navigation and must not fall through to gesture
   * completion: a participant lift ends navigation (the remaining finger
   * owns nothing until it lifts and a new second touch re-pairs), an extra
   * finger's lift is inert.
   */
  private endTouchPointer(e: PointerEvent, reason: PointerTraceReason): boolean {
    if (e.pointerType !== 'touch') return false
    this.touchPoints.delete(e.pointerId)
    const nav = this.touchNav
    if (nav === undefined) return false
    if (e.pointerId === nav.a || e.pointerId === nav.b)
      this.endTouchNav(reason === 'pointerup' ? 'commit' : 'cancel', reason)
    return true
  }

  private endTouchNav(event: 'commit' | 'cancel', reason: PointerTraceReason): void {
    const nav = this.touchNav
    if (nav === undefined) return
    this.touchNav = undefined
    this.renderer.setViewportGesture(false)
    this.releasePointer(nav.a)
    this.releasePointer(nav.b)
    this.pointerTrace.recordGesture('touch-nav', event, reason)
  }

  /** Drop all touch tracking: blur and dispose may swallow the releases, and
   * a stale entry would let a later single touch masquerade as a pair. */
  private resetTouchTracking(reason: PointerTraceReason): void {
    this.endTouchNav('cancel', reason)
    this.touchPoints.clear()
  }

  getSelection(): ReadonlySet<string> {
    return this.selection
  }

  /**
   * Set (or clear, with undefined) the persistent palette ghost noodle:
   * the host calls this on link-drop-on-empty so the dangling connection
   * stays visible while the user browses the compatible-node palette, and
   * clears it when the palette closes or commits.
   */
  setPaletteGhost(ghost: GhostLink | undefined): void {
    this.paletteGhost = ghost
    this.pushOverlay(this.liveGestureOverlay())
  }

  /** Set or clear the persistent paint-only preview for an armed node placement. */
  setPlacementGhost(ghost: PlacementGhost | undefined): void {
    this.placementGhost = ghost
    this.pushOverlay(this.liveGestureOverlay())
  }

  /** Set or clear the node field a file dragged in from outside would fill. */
  setFileDropTarget(target: { readonly nodeId: string; readonly valueKey: string } | undefined): void {
    if (target?.nodeId === this.fileDropTarget?.nodeId && target?.valueKey === this.fileDropTarget?.valueKey) return
    this.fileDropTarget = target
    this.pushOverlay(this.liveGestureOverlay())
  }

  /** Set or clear the paint-only keyboard-list location. */
  setFocusedTarget(target: OverlayState['focusedTarget']): void {
    if (target?.nodeId === this.focusedTarget?.nodeId &&
        target?.pin?.portId === this.focusedTarget?.pin?.portId &&
        target?.pin?.direction === this.focusedTarget?.pin?.direction &&
        target?.pin?.widgetTap === this.focusedTarget?.pin?.widgetTap) return
    this.focusedTarget = target
    this.pushOverlay(this.liveGestureOverlay())
  }

  getLinkSelection(): ReadonlySet<string> {
    return this.linkSelection
  }

  getRerouteSelection(): ReadonlySet<string> {
    return this.rerouteSelection
  }

  getGroupSelection(): ReadonlySet<string> {
    return this.groupSelection
  }

  getNetViewSelection(): ReadonlySet<string> {
    return this.netViewSelection
  }

  /** Clear selection when the app changes tab ownership without changing graph ids. */
  setSelectionOwner(owner: string): void {
    if (owner === this.selectionOwner) return
    const hadOwner = this.selectionOwner !== undefined
    this.selectionOwner = owner
    if (hadOwner) {
      if (this.gesture.kind !== 'idle') this.cancelGesture('selection-owner-changed')
      this.setSelection([])
    }
  }

  setSelection(
    nodeIds: Iterable<string>,
    linkIds: Iterable<string> = [],
    rerouteIds: Iterable<string> = [],
    groupIds: Iterable<string> = [],
    netViewIds: Iterable<string> = [],
  ): void {
    this.selection = new Set(nodeIds)
    this.linkSelection = new Set(linkIds)
    this.rerouteSelection = new Set(rerouteIds)
    this.groupSelection = new Set(groupIds)
    this.netViewSelection = new Set(netViewIds)
    this.notifySelection()
    this.pushOverlay()
  }

  /** Drop selection entries whose items left the scene (e.g. after undo). */
  pruneSelection(): void {
    const scene = this.renderer.getScene()
    const aliveNodes = new Set([...scene.nodes.map((n) => n.id), ...scene.boundaryNodes.map((n) => boundarySceneId(n.side))])
    // A hidden (collapsed-net) delivery is not a selectable item: a selection
    // taken while the net was expanded must not survive the collapse, or
    // Delete would disconnect an invisible link.
    const aliveLinks = new Set(scene.links.filter((l) => l.hidden !== true).map((l) => l.id))
    const aliveReroutes = new Set(scene.reroutes.map((r) => r.id))
    const aliveGroups = new Set(scene.groups.map((g) => g.id))
    const aliveNetViews = new Set(scene.netStubs.map((stub) => stub.id))
    const nodes = [...this.selection].filter((id) => aliveNodes.has(id))
    const links = [...this.linkSelection].filter((id) => aliveLinks.has(id))
    const reroutes = [...this.rerouteSelection].filter((id) => aliveReroutes.has(id))
    const groups = [...this.groupSelection].filter((id) => aliveGroups.has(id))
    const netViews = [...this.netViewSelection].filter((id) => aliveNetViews.has(id))
    if (
      nodes.length !== this.selection.size ||
      links.length !== this.linkSelection.size ||
      reroutes.length !== this.rerouteSelection.size ||
      groups.length !== this.groupSelection.size ||
      netViews.length !== this.netViewSelection.size
    ) {
      this.selection = new Set(nodes)
      this.linkSelection = new Set(links)
      this.rerouteSelection = new Set(reroutes)
      this.groupSelection = new Set(groups)
      this.netViewSelection = new Set(netViews)
      this.notifySelection()
      this.pushOverlay(this.liveGestureOverlay())
    } else {
      this.pushOverlay(this.liveGestureOverlay())
    }
  }

  private notifySelection(): void {
    this.host.onSelectionChange?.(
      this.selection,
      this.linkSelection,
      this.rerouteSelection,
      this.groupSelection,
    )
  }

  private selectionMoveGesture(
    scene: Scene,
    startWX: number,
    startWY: number,
  ): Extract<Gesture, { kind: 'node' }> {
    if (this.groupSelection.size) scene = this.renderer.getScene(true)
    const groups = scene.groups.filter((group) => this.groupSelection.has(group.id))
    const descendants = <T>(own: Iterable<T>, members: (group: (typeof groups)[number]) => readonly T[]): T[] =>
      [...new Set([...own, ...groups.flatMap(members)])]
    return {
      kind: 'node',
      nodeIds: descendants(scene.nodes.filter((node) => this.selection.has(node.id)).map((node) => node.id), (group) => nodesInGroup(scene, group)),
      rerouteIds: descendants(this.rerouteSelection, (group) => reroutesInGroup(scene, group)),
      boundarySides: descendants(scene.boundaryNodes.filter((node) => this.selection.has(boundarySceneId(node.side))).map((node) => node.side), (group) => boundaryNodesInGroup(scene, group)),
      groupIds: descendants(this.groupSelection, (group) => groupsInGroup(scene, group)),
      netViewIds: [...this.netViewSelection],
      startWX,
      startWY,
      moved: false,
    }
  }

  /** Whether a pressed reroute moves with other selected items. */
  private hasOtherMovableSelection(): boolean {
    return this.selection.size > 0 || this.groupSelection.size > 0 || this.netViewSelection.size > 0
  }

  /** Select every citizen projected by the current graph scene. */
  selectAll(): void {
    const scene = this.renderer.getScene()
    this.setSelection(
      [...scene.nodes.map((node) => node.id), ...scene.boundaryNodes.map((node) => boundarySceneId(node.side))],
      [],
      scene.reroutes.map((reroute) => reroute.id),
      scene.groups.map((group) => group.id),
      scene.netStubs.map((stub) => stub.id),
    )
  }

  // -- gesture entry ---------------------------------------------------------

  private onPointerDown(e: PointerEvent): void {
    if (e.button === 0) {
      this.previousClickMoved = this.clickMoved
      this.clickMoved = false
      this.clickPress = { pointerId: e.pointerId, x: e.clientX, y: e.clientY }
    }
    this.renderer.cancelViewportAnimation()
    if (e.pointerType === 'touch') {
      this.touchPoints.set(e.pointerId, { cx: e.clientX, cy: e.clientY })
      // Extra fingers during navigation are inert: they neither restart the
      // pair nor fall through to start a gesture.
      if (this.touchNav !== undefined) return
      // A second finger starts two-finger navigation when touch owns the
      // canvas (idle, or a one-finger touch gesture that yields). A gesture
      // held by mouse or pen keeps ownership; the touches stay ignored.
      if (
        this.touchPoints.size === 2 &&
        (this.gesture.kind === 'idle' || this.activePointerType === 'touch')
      ) {
        this.beginTouchNav()
        return
      }
    } else if (this.touchNav !== undefined) {
      // A mouse/pen press while two fingers navigate would fight the
      // viewport; swallow it.
      e.preventDefault()
      return
    }
    // A second pointer (other mouse button mid-drag, second touch) never
    // steals or restarts the gesture the first pointer owns.
    if (this.activePointerId !== undefined) return
    if (this.clickWire && e.pointerType !== 'mouse') this.cancelGesture('touch-nav-takeover')
    if (this.clickWire && (e.button === 0 || e.button === 1)) {
      e.preventDefault()
      this.clickWire = { press: { lastX: e.clientX, lastY: e.clientY, panning: e.button === 1 || this.spaceDown } }
      this.capturePointer(e)
      return
    }
    // Navigation outranks every hit, including expanded lists and overlays.
    if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
      e.preventDefault()
      const { sx, sy } = this.toScreen(e)
      this.downX = sx
      this.downY = sy
      this.capturePointer(e)
      this.gesture = { kind: 'pan', lastX: e.clientX, lastY: e.clientY, moved: e.button === 1, keepSelection: true }
      return
    }
    if (e.button !== 0) return
    const { sx, sy } = this.toScreen(e)
    this.downX = sx
    this.downY = sy
    const w = this.renderer.toWorld(sx, sy)
    const scene = this.renderer.getScene()

    const list = this.lineListAt(w)
    if (list !== undefined && list.row !== undefined) {
      e.preventDefault()
      this.capturePointer(e)
      if (list.row === list.line.fields.length) {
        this.lineDrop = undefined
        this.gesture = { kind: 'line', hit: { kind: 'line', node: list.node, line: list.line }, moved: false }
      } else {
        const pin = this.lineListPin(list, this.lineDrop?.seeking ?? this.lineListDirection)
        if (pin !== undefined && this.lineDrop !== undefined) {
          const pending = this.lineDrop
          this.lineDrop = undefined
          this.hoveredLine = undefined
          this.completeLink(pending, scene, w, true, false, pin)
          this.pushOverlay()
        } else if (pin !== undefined) {
          // The list remains a drop target, but disappears when starting a wire.
          const anchor = pinPosition(list.node, pin.pin.portId, pin.pin.direction, pin.kind === 'widgetTap')!
          this.beginPinGesture(scene, { ...pin, ...anchor }, e.shiftKey, e.altKey)
          this.hoveredLine = undefined
          this.pushOverlay()
        }
      }
      return
    }
    this.lineDrop = undefined
    this.hoveredLine = undefined

    // The selection toolbox floats over everything it acts on, so it claims
    // clicks first: a button fires its action; strip chrome between buttons
    // swallows the press (never a marquee/drag through the toolbox).
    const toolbox = this.renderer.getToolboxLayout()
    if (toolbox) {
      const buttonHit = hitTestToolbox(toolbox, w.x, w.y)
      if (buttonHit) {
        e.preventDefault()
        this.toolboxDblClickGuard = {
          clientX: e.clientX,
          clientY: e.clientY,
          expiresAt: e.timeStamp + 1000,
        }
        this.gesture = { kind: 'idle' }
        if (buttonHit.button.disabled !== true) this.host.onToolboxAction?.(buttonHit)
        return
      }
      if (insideToolbox(toolbox, w.x, w.y)) {
        e.preventDefault()
        this.toolboxDblClickGuard = {
          clientX: e.clientX,
          clientY: e.clientY,
          expiresAt: e.timeStamp + 1000,
        }
        this.gesture = { kind: 'idle' }
        return
      }
    }

    // Badges win over every other gesture: a badge click opens details, never
    // a selection/drag on the node underneath.
    const badgeHit = this.renderer.getDetailLevel() === 'overview'
      ? undefined
      : hitTestBadge(scene, this.renderer.getBadges(), w.x, w.y, (node) => this.renderer.getNodeBadgeLayout(node))
    if (badgeHit?.badge.placement === 'title') {
      // The title mark opens its panel on release, so a drag can move the node.
      e.preventDefault()
      this.capturePointer(e)
      this.gesture = { kind: 'title-press', node: badgeHit.node, badge: badgeHit, startWX: w.x, startWY: w.y }
      return
    }
    if (badgeHit) {
      // Cancel the pointerdown so the follow-up mousedown's default action
      // (focus change) can't blur a popover the host just opened and focused.
      e.preventDefault()
      this.gesture = { kind: 'idle' }
      this.host.onBadgeClick?.(badgeHit.node, badgeHit.badge, badgeHit.rect, w.x)
      return
    }

    // Ghost sockets are grabbable only while revealed (hovered reroute).
    const rawHit = hitTest(
      scene,
      w.x,
      w.y,
      this.hitOptions({
        ...(this.hoveredReroute !== undefined ? { rerouteSockets: this.hoveredReroute } : {}),
        widgetTaps: this.widgetTapHits(scene),
        pinRevealed: this.pinRevealed(scene),
      }),
    )
    // A kept row cannot be edited, opened or dragged: a press on it is a press on the node.
    const hit: Hit = rawHit.kind === 'widget' && rawHit.row.kept !== undefined && rawHit.bnode === undefined
      ? { kind: 'body', node: rawHit.node }
      : rawHit
    if (e.pointerType === 'touch' && (hit.kind === 'pin' || hit.kind === 'widgetTap') && this.showFoldedLine(hit)) return
    this.capturePointer(e)
    if (hit.kind !== 'text-box-edge') this.setFocusedTextEdge(undefined)
    this.setFocusedPreviewEdge(hit.kind === 'resize' && hit.handle === 's' ? hit.node.id : undefined)

    if (hit.kind === 'widget' && this.widgetRowAffordanceContains(hit)) {
      this.gesture = { kind: 'widget-affordance', hit, moved: false }
      return
    }
    if (hit.kind === 'widget' && hit.localX > hit.width) {
      this.gesture = { kind: 'idle' }
      return
    }
    // A pin's hit circle reaches over the end of its node's field rows. There
    // a click belongs to the field's control and a drag to the pin.
    if (hit.kind === 'pin' || hit.kind === 'widgetTap') {
      const under = hitTest(scene, w.x, w.y, this.hitOptions({ widgetTaps: new Set(), pinRevealed: () => false }))
      if (under.kind === 'widget' && under.node.id === hit.node.id) {
        if (this.widgetRowAffordanceContains(under)) {
          this.gesture = { kind: 'widget-affordance', hit: under, moved: false }
          return
        }
        if (under.localX <= under.width) {
          this.gesture = { kind: 'widget', hit: under, moved: false, pin: { hit, shiftKey: e.shiftKey, altKey: e.altKey } }
          return
        }
      }
    }
    if (hit.kind === 'header' && hit.minimize && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      this.gesture = { kind: 'title-press', node: hit.node, startWX: w.x, startWY: w.y }
      return
    }
    if ((hit.kind === 'body' || hit.kind === 'header' || hit.kind === 'preview-caption') &&
        this.previewSurfaceAffordanceContains(hit.node, w.x, w.y)) {
      this.gesture = { kind: 'preview-affordance', node: hit.node, moved: false }
      return
    }

    switch (hit.kind) {
      case 'empty':
        // Plain empty drag pans (the primary navigation gesture); Ctrl+drag
        // sweeps a marquee (Shift keeps it additive). A motionless plain
        // click still clears the selection; Shift-click keeps it.
        this.gesture =
          e.ctrlKey || e.metaKey
            ? { kind: 'marquee', startWX: w.x, startWY: w.y, additive: e.shiftKey, moved: false }
            : { kind: 'pan', lastX: e.clientX, lastY: e.clientY, moved: false, keepSelection: e.shiftKey }
        return
      case 'widget': {
        const move = hit.row.viewId === 'core.text' && this.renderer.textBoxScroll(hit.node.id, hit.row.valueKey)?.drag(w.x, w.y)
        this.gesture = move ? { kind: 'text-scroll', move } : { kind: 'widget', hit, moved: false }
        return
      }
      case 'text-box-edge': {
        const lines = visibleTextBoxLines(hit.row, this.renderer.getDesignTokens())
        this.gesture = {
          kind: 'text-box-lines', nodeId: hit.node.id, valueKey: hit.row.valueKey,
          startWX: w.x, startWY: w.y, startLines: lines, lines, moved: false,
        }
        this.focusedTextEdge = { nodeId: hit.node.id, valueKey: hit.row.valueKey }
        this.pushOverlay()
        return
      }
      case 'section':
        this.gesture = { kind: 'section', hit, moved: false }
        return
      case 'line':
        this.gesture = { kind: 'line', hit, moved: false }
        return
      case 'preview-caption':
        this.gesture = { kind: 'preview-caption', node: hit.node, moved: false }
        return
      case 'growth':
        this.gesture = { kind: 'growth', hit, moved: false }
        this.pushOverlay({ pressedButton: { nodeId: hit.node.id, key: `growth:${hit.row.construct}` } })
        return
      case 'button':
        this.gesture = { kind: 'button', hit, moved: false }
        this.pushOverlay({ pressedButton: { nodeId: hit.node.id, key: `button:${hit.row.buttonId}` } })
        return
      case 'memberRemove':
        this.gesture = { kind: 'memberRemove', hit, moved: false }
        return
      case 'lookupRetry':
        this.host.retryLookup?.(hit.node, hit.row.lookup!.retry!)
        return
      case 'grip':
        this.gesture = { kind: 'grip', hit, moved: false }
        return
      case 'pin':
      case 'widgetTap':
        this.beginPinGesture(scene, hit, e.shiftKey, e.altKey)
        return
      case 'netStub':
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          if (this.netViewSelection.has(hit.stub.id)) this.netViewSelection.delete(hit.stub.id)
          else this.netViewSelection.add(hit.stub.id)
        } else if (!this.netViewSelection.has(hit.stub.id)) {
          this.selection = new Set()
          this.linkSelection = new Set()
          this.rerouteSelection = new Set()
          this.groupSelection = new Set()
          this.netViewSelection = new Set([hit.stub.id])
        }
        this.notifySelection()
        this.gesture = this.selectionMoveGesture(scene, w.x, w.y)
        this.pushOverlay()
        return
      case 'boundary-pin':
        if (hit.row && !hit.regionIndex && !hit.regionUntil) {
          this.gesture = { kind: 'boundary-move', side: hit.bnode.side, startWX: w.x, startWY: w.y, rowItem: hit.item, moved: false }
          return
        }
        // Boundary pins are link-drag sources: existing items fan out
        // (inputs) or re-point (outputs); the blank slot exposes a new port.
        // Shift on a bound inputs item grabs the whole binding fan-out,
        // mirroring Shift-grab on a real output pin.
        this.gesture = this.beginBoundaryLinkGesture(scene, hit, e.shiftKey)
        this.pushOverlay()
        return
      case 'boundary-header':
      case 'boundary-body': {
        const wiredPanelMark = this.wiredPanelFieldAt(hit, w.x, w.y)
        if (wiredPanelMark !== undefined) {
          this.host.onSubgraphMarkActivate?.(wiredPanelMark.row.subgraphMark!.item)
          return
        }
        const wiredPanelField = this.wiredPanelFieldAt(hit, w.x, w.y, false)
        if (wiredPanelField !== undefined) {
          this.gesture = { kind: 'widget', hit: wiredPanelField, moved: false }
          return
        }
        const id = boundarySceneId(hit.bnode.side)
        if (e.shiftKey) {
          if (this.selection.has(id)) this.selection.delete(id)
          else this.selection.add(id)
        } else if (!this.selection.has(id)) {
          this.selection = new Set([id])
          this.linkSelection = new Set()
          this.rerouteSelection = new Set()
          this.groupSelection = new Set()
          this.netViewSelection = new Set()
        }
        this.notifySelection()
        const selectedBoundarySides = scene.boundaryNodes.filter((node) => this.selection.has(boundarySceneId(node.side))).map((node) => node.side)
        const selectedRealNodes = [...this.selection].filter((selected) => scene.nodes.some((node) => node.id === selected))
        this.gesture = selectedRealNodes.length === 0 && selectedBoundarySides.length === 1 &&
          this.rerouteSelection.size === 0 &&
          this.groupSelection.size === 0 && this.netViewSelection.size === 0
          ? { kind: 'boundary-move', side: hit.bnode.side, startWX: w.x, startWY: w.y, moved: false }
          : {
          kind: 'node',
          nodeIds: selectedRealNodes,
          rerouteIds: [...this.rerouteSelection],
          boundarySides: selectedBoundarySides,
          groupIds: [...this.groupSelection],
          netViewIds: [...this.netViewSelection],
          startWX: w.x,
          startWY: w.y,
          moved: false,
        }
        this.pushOverlay()
        return
      }
      case 'link': {
        // Click-select only; links are managed by pin drags.
        const id = hit.link.id
        if (e.shiftKey) {
          if (this.linkSelection.has(id)) this.linkSelection.delete(id)
          else this.linkSelection.add(id)
        } else {
          this.selection = new Set()
          this.linkSelection = new Set([id])
          this.rerouteSelection = new Set()
          this.groupSelection = new Set()
          this.netViewSelection = new Set()
        }
        this.notifySelection()
        this.gesture = {
          kind: 'link-press',
          linkId: hit.link.id,
          midpoint: hit.midpoint,
          modified: e.ctrlKey || e.metaKey || e.shiftKey || e.altKey,
          moved: false,
        }
        this.pushOverlay()
        return
      }
      case 'reroute': {
        const id = hit.reroute.id
        // Alt+drag pulls a new noodle FROM the junction (fan-out).
        if (e.altKey) {
          this.gesture = this.beginRerouteLinkGesture(scene, hit.reroute)
          this.pushOverlay()
          return
        }
        if (e.shiftKey) {
          if (this.rerouteSelection.has(id)) this.rerouteSelection.delete(id)
          else this.rerouteSelection.add(id)
        } else if (!this.rerouteSelection.has(id)) {
          this.selection = new Set()
          this.linkSelection = new Set()
          this.rerouteSelection = new Set([id])
          this.groupSelection = new Set()
          this.netViewSelection = new Set()
        }
        this.notifySelection()
        if (this.rerouteSelection.has(id) && this.hasOtherMovableSelection()) {
          this.gesture = this.selectionMoveGesture(scene, w.x, w.y)
          this.pushOverlay()
          return
        }
        const dragIds = this.rerouteSelection.has(id) ? [...this.rerouteSelection] : []
        this.gesture = { kind: 'reroute-move', rerouteIds: dragIds, startWX: w.x, startWY: w.y, moved: false }
        this.pushOverlay()
        return
      }
      case 'rerouteSocket': {
        // Right socket pulls a new noodle OUT of the junction (fan-out,
        // like Alt+drag); left socket seeks a producer INTO it. Both anchor
        // the ghost at the grabbed socket so the drag reads as "from here".
        this.gesture =
          hit.side === 'out'
            ? this.beginRerouteLinkGesture(scene, hit.reroute, { x: hit.x, y: hit.y }, e.shiftKey)
            : this.beginRerouteInLinkGesture(scene, hit.reroute, { x: hit.x, y: hit.y }, e.shiftKey)
        this.pushOverlay()
        return
      }
      case 'resize': {
        const l = hit.node.layout
        const west = hit.handle.includes('w')
        const north = hit.handle.includes('n')
        const movingX = west ? hit.node.x : hit.node.x + l.width
        const movingY = north ? hit.node.y : hit.node.y + l.height
        this.gesture = {
          kind: 'resize',
          nodeId: hit.node.id,
          handle: hit.handle,
          start: { x: hit.node.x, y: hit.node.y, width: l.width, height: l.height },
          // Manual sizes persist as whole world units, so canonicalize a
          // natural fractional layout once before capturing its fixed edge.
          anchorX: west ? hit.node.x + Math.round(l.width) : hit.node.x,
          anchorY: north ? hit.node.y + Math.round(l.height) : hit.node.y,
          grabOffsetX: movingX - w.x,
          grabOffsetY: movingY - w.y,
          minW: west ? hit.node.frame?.minWidthFromWest ?? l.minWidth : l.minWidth,
          minH: north ? hit.node.frame?.minHeightFromNorth ?? l.minHeight : l.minHeight,
          heightOffset: l.resizeHeightOffset ?? 0,
          moved: false,
        }
        return
      }
      case 'group-header': {
        const id = hit.group.id
        if (hit.fold) {
          this.host.dispatch({ command: 'view.toggleGroupFold', params: { graphId: scene.graphId, groupId: id } })
          return
        }
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          if (this.groupSelection.has(id)) this.groupSelection.delete(id)
          else this.groupSelection.add(id)
        } else if (!this.groupSelection.has(id)) {
          this.selection = new Set()
          this.linkSelection = new Set()
          this.rerouteSelection = new Set()
          this.groupSelection = new Set([id])
          this.netViewSelection = new Set()
        }
        this.notifySelection()
        const selectedCitizens =
          this.selection.size + this.rerouteSelection.size + this.netViewSelection.size
        if (selectedCitizens > 0 || this.groupSelection.size > 1) {
          this.gesture = this.selectionMoveGesture(scene, w.x, w.y)
          this.pushOverlay()
          return
        }
        // Moving the rectangle carries persisted descendants, not covered items.
        this.gesture = {
          kind: 'group',
          groupId: hit.group.id,
          startWX: w.x,
          startWY: w.y,
          moved: false,
        }
        return
      }
      case 'group-resize': {
        const west = hit.handle.includes('w')
        const north = hit.handle.includes('n')
        const movingX = west ? hit.group.x : hit.group.x + hit.group.width
        const movingY = north ? hit.group.y : hit.group.y + hit.group.height
        this.gesture = {
          kind: 'group-resize',
          groupId: hit.group.id,
          handle: hit.handle,
          start: { x: hit.group.x, y: hit.group.y, width: hit.group.width, height: hit.group.height },
          anchorX: west ? hit.group.x + hit.group.width : hit.group.x,
          anchorY: north ? hit.group.y + hit.group.height : hit.group.y,
          grabOffsetX: movingX - w.x,
          grabOffsetY: movingY - w.y,
          moved: false,
        }
        return
      }
      case 'header':
      case 'body':
        this.pressNode(scene, hit.node.id, e, w.x, w.y)
        return
    }
  }

  /** Starts the wire gesture a press on a node pin or a field's output pin begins; a pin that starts none leaves the gesture as it was. */
  private beginPinGesture(scene: Scene, hit: PinHit, shiftKey: boolean, altKey: boolean): void {
    if (hit.kind === 'pin') {
      const gesture = this.beginLinkGesture(scene, hit, shiftKey, altKey)
      if (gesture === undefined) return
      this.gesture = gesture.kind === 'link' && hit.node.frame !== undefined && hit.node.regionKind === undefined && hit.pin.innerX === undefined
        ? { ...gesture, framePinPress: { hit, shift: shiftKey, alt: altKey } }
        : gesture
      this.pushOverlay()
      return
    }
    const fanOut = scene.links.filter((link) =>
      link.from.kind === 'widgetTap' && link.from.node === hit.node.id && link.from.input === hit.input,
    )
    const move = endpointDragMode('out', fanOut.length > 0, shiftKey) === 'move-source'
      ? this.beginMoveSourceGesture(scene, { x: hit.x, y: hit.y }, hit.type, fanOut, hit.node.id)
      : undefined
    this.gesture = move ?? {
      kind: 'link', anchor: { x: hit.x, y: hit.y }, seeking: 'in',
      presenceOrigin: { kind: 'widgetTap', node: hit.node.id, input: hit.input },
      ...(hit.pin.lineHidden ? { temporaryPin: hit.pin } : {}),
      anchorType: hit.type,
      ...(canonicalTypeIdOf(hit.type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(hit.type)! } : {}),
      fromTap: { node: hit.node.id, tap: hit.input },
      dropTargets: this.withBoundaryTargets(
        scene,
        this.compatibleTargets(scene, hit.type, 'in', hit.node.id, undefined, false, undefined, false,
          { node: hit.node.id, tap: hit.input }),
        hit.type,
        'in',
      ),
      moved: false,
    }
    this.pushOverlay()
  }

  /** Select a pressed node by the modifier rules and arm a move of what is selected. */
  private pressNode(
    scene: Scene,
    id: string,
    e: { readonly shiftKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean },
    wx: number,
    wy: number,
  ): void {
    if (e.shiftKey) {
      const range = connectivityRangeSelection(scene, this.selection, id)
      if (range !== undefined) {
        this.selection = range.nodes
        this.rerouteSelection = new Set([...this.rerouteSelection, ...range.reroutes])
      }
      else if (this.selection.has(id)) this.selection.delete(id)
      else this.selection.add(id)
    } else if (e.ctrlKey || e.metaKey) {
      // Toggle immediately; a modifier-drag moves the resulting selection.
      if (this.selection.has(id)) this.selection.delete(id)
      else this.selection.add(id)
    } else if (!this.selection.has(id)) {
      this.selection = new Set([id])
      this.linkSelection = new Set()
      this.rerouteSelection = new Set()
      this.groupSelection = new Set()
      this.netViewSelection = new Set()
    }
    this.notifySelection()
    const dragIds = this.selection.has(id) ? [...this.selection] : []
    this.gesture = this.selection.has(id)
      ? this.selectionMoveGesture(scene, wx, wy)
      : { kind: 'node', nodeIds: dragIds, rerouteIds: [], boundarySides: [], groupIds: [], netViewIds: [], startWX: wx, startWY: wy, moved: false }
    this.pushOverlay()
  }

  private beginLinkGesture(
    scene: Scene,
    hit: Extract<Hit, { kind: 'pin' }>,
    shift = false,
    alt = false,
  ): Gesture | undefined {
    if (hit.innerFace && hit.node.frame !== undefined) {
      const frame = hit.node.frame
      const side = hit.pin.direction === 'in' ? 'inputs' : 'outputs'
      if (side === 'inputs') {
        const type = scene.links.find((link) => link.boundary && link.from.kind === 'port' &&
          link.from.node === hit.node.id && link.from.port === hit.portId)?.fromType
        if (type !== undefined) hit = { ...hit, type }
      }
      if (side === 'inputs' && shift) {
        const bindings = scene.links.filter((link) => link.boundary && link.from.kind === 'port' &&
          link.from.node === hit.node.id && link.from.port === hit.portId && link.to.kind === 'port')
        if (bindings.length > 0) return {
          kind: 'link', anchor: { x: hit.x, y: hit.y }, seeking: 'out', anchorType: hit.type,
          boundaryMoveSource: { graphId: frame.graphId, item: hit.portId,
            sinks: bindings.flatMap((link) => {
              if (link.to.kind !== 'port') return []
              const end = link.to
              const node = scene.nodes.find((node) => node.id === end.node)
              return [{ node: node === undefined ? end.node : sceneNodeTarget(scene, node).nodeId, port: end.port }]
            }),
            toEnds: bindings.map((link) => ({ x: link.x2, y: link.y2 })),
          },
          hideLinkIds: new Set(bindings.map((link) => link.id)),
          dropTargets: this.compatibleTargets(scene, hit.type, 'out', hit.node.id, undefined, false, hit.node.id),
          moved: false,
        }
      }
      const bound = side === 'outputs' ? scene.links.find((link) => link.boundary &&
        link.to.kind === 'port' && link.to.node === hit.node.id && link.to.port === hit.portId) : undefined
      const from = bound?.from
      const source = from && (from.kind === 'port' || from.kind === 'widgetTap')
        ? scene.nodes.find((node) => node.id === from.node)?.source : undefined
      const boundaryPrev = source && from && (from.kind === 'port' || from.kind === 'widgetTap')
        ? from.kind === 'port' ? { node: source.nodeId, port: from.port } : { node: source.nodeId, tap: from.input }
        : undefined
      return { kind: 'link', anchor: { x: hit.x, y: hit.y }, seeking: hit.direction === 'out' ? 'in' : 'out',
        anchorType: hit.type,
        ...(canonicalTypeIdOf(hit.type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(hit.type)! } : {}),
        frameBoundary: { frameId: hit.node.id, side, item: hit.portId },
        ...(boundaryPrev === undefined ? {} : { boundaryPrev }),
        dropTargets: this.compatibleTargets(scene, hit.type, hit.direction === 'out' ? 'in' : 'out', hit.node.id,
          undefined, false, hit.node.id), moved: false }
    }
    const fixedMaterialize = pinMaterialize(hit.node.id, hit.pin)
    if (hit.direction === 'in') {
      // Pins and link ends are both keyed by the flattened port id.
      const existing = scene.links.find(
        (l) => l.to.kind === 'port' && l.to.node === hit.node.id && l.to.port === hit.portId,
      )
      // Alt fans out from the driver and outranks Shift. A frame input is a
      // boundary source, not an output that ordinary link.connect can reuse.
      const mode = connectedInputDragMode(shift, alt)
      if (existing?.boundary && existing.from.kind === 'port' &&
          (mode === 'fan-out' || mode === 'rewire' && existing.effectiveIdentity === undefined && existing.effectiveIdentities === undefined)) {
        const from = existing.from
        const frame = scene.nodes.find((node) => node.id === from.node && node.frame !== undefined)
        const pin = frame?.layout.pins.find((pin) => pin.portId === from.port && pin.direction === 'in' &&
          (mode === 'fan-out' || pin.innerX !== undefined))
        if (frame?.frame !== undefined && pin !== undefined && hit.node.source?.frameId === frame.id) {
          const type = pin.innerType ?? pin.type
          return { kind: 'link', anchor: { x: frame.x + (pin.innerX ?? pin.x ?? 0), y: frame.y + pin.y }, seeking: 'in', anchorType: type,
            ...(canonicalTypeIdOf(type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(type)! } : {}),
            frameBoundary: { frameId: frame.id, side: 'inputs', item: from.port },
            ...(mode === 'fan-out' ? {} : {
              boundaryRewire: { item: from.port, prev: { ...pinEndpoint(hit.node.id, hit.pin), node: hit.node.source.nodeId },
                prevIsPrimary: existing.source?.id === `boundary:inputs:${from.port}` },
              hideLinkIds: new Set([existing.id]),
            }),
            dropTargets: this.compatibleTargets(scene, type, 'in', frame.id, undefined, false, frame.id), moved: false }
        }
      }
      // A synthetic boundary noodle drives this input: grab it as a boundary
      // rewire (boundary commands, never link.disconnect - its id is not a
      // document link).
      if (existing?.effectiveIdentities !== undefined && existing.effectiveIdentities.length > 1) {
        this.host.onOccurrenceMutationRefused?.(
          'occurrence.link.multipleDeliveriesUnsupported',
          'Edit this projected fan-out from its source socket.',
        )
        return undefined
      }
      // Replacing a direct boundary binding edits the shared interface, not
      // the projected exterior delivery that happens to feed this occurrence.
      if (existing?.boundary && existing.from.kind === 'boundary' && mode === 'replace-candidate' &&
          (existing.effectiveIdentity === undefined || this.enteredInputBinding(scene, hit.node.id, hit.portId) === existing.from.item))
        return this.beginBoundaryInputReplacement(scene, existing, hit, fixedMaterialize)
      if (existing?.effectiveIdentity !== undefined && mode !== 'rewire') {
        this.host.onOccurrenceMutationRefused?.(
          mode === 'fan-out' ? 'occurrence.link.fanOutUnsupported' : 'occurrence.link.replacementUnsupported',
          mode === 'fan-out'
            ? 'Create projected fan-out links from the source socket.'
            : 'Replace this projected delivery with an ordinary rewire gesture.',
        )
        return undefined
      }
      if (existing && existing.from.kind === 'boundary' && existing.effectiveIdentity === undefined && existing.effectiveIdentities === undefined) {
        return this.beginBoundaryRewire(scene, existing, hit)
      }
      // Alt-grab of a connected input: pull a NEW noodle from this input's
      // driver instead of rewiring - the "this value passes through"
      // gesture (same source, no new semantics; mirrors reroute Alt-drag).
      if (existing && mode === 'fan-out') return this.beginRewire(scene, existing, true)
      // This is intentionally the same fresh input-side candidate used by an
      // empty input. Its eventual link.connect removes the prior driver only
      // after a legal drop has supplied the replacement source.
      if (existing && mode === 'replace-candidate')
        return this.beginFreshInputGesture(scene, hit, fixedMaterialize, true)
      if (existing) return this.beginRewire(scene, existing)
      // Fresh drag from a free input: seek an output (or a reroute source,
      // or the Inputs boundary panel to expose/fan out a boundary port).
      return this.beginFreshInputGesture(scene, hit, fixedMaterialize)
    }
    // Shift-grab of a connected output: pick up the WHOLE fan-out and seek a
    // new source output; a legal drop re-sources every link atomically.
    const fanOut = scene.links.filter(
      (l) => l.from.kind === 'port' && l.from.node === hit.node.id && l.from.port === hit.portId,
    )
    if (endpointDragMode('out', fanOut.length > 0, shift) === 'move-source') {
      const move = this.beginMoveSourceGesture(scene, { x: hit.x, y: hit.y }, hit.type, fanOut, hit.node.id)
      if (move) return move
    }
    // From an output: seek inputs (or reroutes to drive, or the Outputs
    // boundary panel to expose the value).
    const targets = this.compatibleTargets(scene, hit.type, 'in', hit.node.id, undefined, false,
      hit.pin.repeatControl === 'round' ? hit.node.id : undefined, true, pinEndpoint(hit.node.id, hit.pin), true)
    return {
      kind: 'link',
      presenceOrigin: { kind: 'port', node: hit.node.id, port: hit.portId, side: 'out' },
      anchor: { x: hit.x, y: hit.y },
      seeking: 'in',
      anchorType: hit.type,
      ...(canonicalTypeIdOf(hit.type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(hit.type)! } : {}),
      fromPort: pinEndpoint(hit.node.id, hit.pin),
      ...(fixedMaterialize !== undefined ? { fixedMaterialize } : {}),
      dropTargets: hit.pin.repeatControl === 'round' ? targets : this.withBoundaryTargets(scene, targets, hit.type, 'in', false, hit.node.source === undefined),
      moved: false,
    }
  }

  /** Build the shared input-side fresh candidate used by empty and Shift-grabbed inputs. */
  private beginFreshInputGesture(
    scene: Scene,
    hit: Extract<Hit, { kind: 'pin' }>,
    fixedMaterialize: MaterializeStep | undefined,
    preserveInputDriver = false,
  ): Extract<Gesture, { kind: 'link' }> {
    return {
      kind: 'link',
      presenceOrigin: { kind: 'port', node: hit.node.id, port: hit.portId, side: 'in' },
      anchor: { x: hit.x, y: hit.y },
      ...(hit.pin.lineHidden ? { temporaryPin: hit.pin } : {}),
      seeking: 'out',
      anchorType: hit.type,
      ...(canonicalTypeIdOf(hit.type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(hit.type)! } : {}),
      intoPort: pinEndpoint(hit.node.id, hit.pin),
      ...(fixedMaterialize !== undefined ? { fixedMaterialize } : {}),
      ...(preserveInputDriver ? { preserveInputDriver: true } : {}),
      dropTargets: hit.pin.repeatControl === 'until'
        ? this.compatibleTargets(scene, hit.type, 'out', hit.node.id, undefined, false, hit.node.id)
        : this.withBoundaryTargets(
        scene,
        this.compatibleTargets(scene, hit.type, 'out', hit.node.id, undefined, hit.pin.acceptsList,
          undefined, false, pinEndpoint(hit.node.id, hit.pin), true),
        hit.type,
        'out',
        hit.pin.acceptsList,
      ),
      moved: false,
    }
  }

  /**
   * Fresh drag from a boundary pseudo-node pin. Inputs-side pins produce
   * into inner inputs (existing item = fan-out via boundary.addBinding,
   * blank slot = boundary.addItem); Outputs-side pins consume inner outputs
   * (existing item = re-point via boundary.setBinding, blank slot =
   * boundary.addItem). Reroute attachments retain a real pin as schema authority.
   */
  private beginBoundaryLinkGesture(scene: Scene, hit: Extract<Hit, { kind: 'boundary-pin' }>, shift = false): Gesture {
    if (hit.bnode.side === 'inputs') {
      const type = scene.links.find((link) => link.from.kind === 'boundary' && link.from.item === hit.item)?.fromType
      if (type !== undefined) hit = { ...hit, type }
    }
    if (hit.regionUntil) {
      const existing = scene.links.find((link) => link.to.kind === 'boundary' && link.to.item === hit.item)
      if (existing && !shift) return this.beginRewire(scene, existing)
      return { kind: 'link', anchor: { x: hit.x, y: hit.y }, seeking: 'out', anchorType: hit.type,
        anchorTypeName: 'BOOLEAN', intoPort: { node: '$region', port: 'until' },
        dropTargets: this.innerPinTargets(scene, hit.type, 'out'), moved: false }
    }
    if (hit.regionIndex) {
      return {
        kind: 'link',
        anchor: { x: hit.x, y: hit.y },
        seeking: 'in',
        anchorType: hit.type,
        anchorTypeName: 'INT',
        fromPort: { node: '$region', port: 'index' },
        dropTargets: this.innerPinTargets(scene, hit.type, 'in'),
        moved: false,
      }
    }
    const side = hit.bnode.side
    const item = hit.item === BOUNDARY_ADD_SLOT ? undefined : hit.item
    if (side === 'inputs' && item !== undefined && hit.bnode.layout.rows.some((row) =>
        row.kind === 'widget' && row.inputId === item && row.selector !== undefined)) {
      return {
        kind: 'link', anchor: { x: hit.x, y: hit.y }, seeking: 'in', anchorType: { kind: 'wildcard' },
        boundarySource: { side, item, choice: true }, dropTargets: new Set(), moved: false,
      }
    }
    // Shift-grab of a bound inputs item: pick up the WHOLE binding fan-out
    // and seek a replacement source, exactly like Shift-grab of a real
    // output pin's fan-out. A legal drop on a real output unbinds every
    // sink from the item and link.connects the new source to each, in one
    // batch. Items with no bindings fall through to the fresh drag.
    if (side === 'inputs' && item !== undefined) {
      const bindings = scene.links.filter(
        (l) => l.from.kind === 'boundary' && l.from.side === 'inputs' && l.from.item === item,
      )
      if (endpointDragMode('out', bindings.length > 0, shift) === 'move-source') {
        const sinks: PortEndpointJson[] = bindings
          .flatMap((link) => link.to.kind === 'port' ? [{ node: link.to.node, port: link.to.port }]
            : link.boundaryBinding?.kind === 'port'
              ? [{ node: link.boundaryBinding.node, port: link.boundaryBinding.port }] : [])
        // Exclude sink nodes from the targets: dropping there would self-loop.
        const sinkNodes = new Set(sinks.map((s) => s.node))
        const targets = this.innerPinTargets(scene, hit.type, 'out')
        for (const key of [...targets]) {
          if (sinkNodes.has(key.slice(0, key.indexOf(':')))) targets.delete(key)
        }
        return {
          kind: 'link',
          anchor: { x: hit.x, y: hit.y },
          seeking: 'out',
          anchorType: hit.type,
          ...(canonicalTypeIdOf(hit.type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(hit.type)! } : {}),
          boundaryMoveSource: {
            item,
            sinks,
            toEnds: bindings.map((l) => ({ x: l.x2, y: l.y2 })),
          },
          hideLinkIds: new Set(bindings.map((l) => l.id)),
          dropTargets: targets,
          moved: false,
        }
      }
    }
    const seeking = side === 'inputs' ? 'in' : 'out'
    // A wired Outputs pin picks up its existing wire, including on a blank drop.
    let boundaryPrev: BoundaryEndpointJson | undefined
    if (side === 'outputs' && item !== undefined) {
      const bound = scene.links.find((l) => l.id === `boundary:outputs:${item}`)
      if (bound) {
        if (bound.from.kind === 'port') {
          boundaryPrev = { node: bound.from.node, port: bound.from.port }
        } else if (bound.from.kind === 'widgetTap') {
          boundaryPrev = { node: bound.from.node, tap: bound.from.input }
        } else if (bound.from.kind === 'reroute') {
          boundaryPrev = this.rerouteOutputEndpoint(scene, bound.from.reroute)
        }
      }
    }
    return {
      kind: 'link',
      anchor: { x: hit.x, y: hit.y },
      seeking,
      anchorType: hit.type,
      ...(canonicalTypeIdOf(hit.type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(hit.type)! } : {}),
      boundarySource: { side, ...(item !== undefined ? { item } : {}) },
      ...(boundaryPrev !== undefined ? { boundaryPrev } : {}),
      dropTargets: this.innerPinTargets(scene, hit.type, seeking, true, true),
      moved: false,
    }
  }

  /**
   * Grab an existing boundary INPUT binding at the inner pin it drives.
   * Drop on another input re-points it; a space drop unbinds (removing the
   * item when the primary was the last binding).
   */
  private beginBoundaryRewire(
    scene: Scene,
    link: SceneLink,
    hit: Extract<Hit, { kind: 'pin' }>,
  ): Gesture {
    const from = link.from as Extract<SceneLink['from'], { kind: 'boundary' }>
    const prevIsPrimary = link.id === `boundary:${from.side}:${from.item}`
    const bnode = scene.boundaryNodes.find((b) => b.side === 'inputs')
    const pin = bnode?.layout.pins.find((p) => p.portId === from.item)
    const anchorType: TypeExpr = pin?.type ?? hit.type
    return {
      kind: 'link',
      anchor: { x: link.x1, y: link.y1 },
      seeking: 'in',
      anchorType,
      ...(canonicalTypeIdOf(anchorType) !== undefined ? { anchorTypeName: canonicalTypeIdOf(anchorType)! } : {}),
      boundaryRewire: {
        item: from.item,
        prev: pinEndpoint(hit.node.id, hit.pin),
        prevIsPrimary,
      },
      hideLinkIds: new Set([link.id]),
      dropTargets: this.innerPinTargets(scene, anchorType, 'in'),
      moved: false,
    }
  }

  /** Shift replacement candidate for an input driven by a boundary binding. */
  private beginBoundaryInputReplacement(
    scene: Scene,
    link: SceneLink,
    hit: Extract<Hit, { kind: 'pin' }>,
    fixedMaterialize: MaterializeStep | undefined,
  ): Gesture {
    const from = link.from as Extract<SceneLink['from'], { kind: 'boundary' }>
    const fresh = this.beginFreshInputGesture(scene, hit, fixedMaterialize, true)
    return {
      ...fresh,
      boundaryInputReplacement: {
        item: from.item,
        prev: pinEndpoint(hit.node.id, hit.pin),
      },
    }
  }

  /**
   * Node pins of `direction` compatible with `type`. Input boundaries land on
   * real inputs; output boundaries may also land on widget-output taps.
   */
  private innerPinTargets(scene: Scene, type: TypeExpr, direction: 'in' | 'out', includeReroutes = false, freshConnect = false): Set<string> {
    return this.scanTargets(() => this.innerPinTargetsNow(scene, type, direction, includeReroutes, freshConnect))
  }

  private innerPinTargetsNow(scene: Scene, type: TypeExpr, direction: 'in' | 'out', includeReroutes: boolean, freshConnect: boolean): Set<string> {
    const keys = new Set<string>()
    for (const node of scene.nodes) {
      for (const pin of node.layout.pins) {
        if (pin.direction !== direction) continue
        let ok = direction === 'in'
          ? pin.dynamicSlot === undefined ? linkTypesCompatible(scene, type, pin.type, pin.acceptsList)
            : pin.dynamicSlot.variants.some((variant) => linkTypesCompatible(scene, type, variant.type))
          : linkTypesCompatible(scene, pin.type, type)
        if (!ok && freshConnect && direction === 'in' && pin.matchVariable !== undefined) {
          const replacement = this.replacementType(scene, node, pin.portId,
            this.enteredInputBinding(scene, node.id, pin.portId) !== undefined)
          ok = replacement !== undefined && linkTypesCompatible(scene, type, replacement, pin.acceptsList)
        }
        if (ok) keys.add(dropTargetKey(node.id, pin.portId, pin.direction, pin.widgetTap === true))
      }
    }
    if (includeReroutes) for (const reroute of scene.reroutes) {
      const endpoint = direction === 'out'
        ? this.rerouteOutputEndpoint(scene, reroute.id)
        : this.rerouteInputEndpoint(scene, reroute.id, keys)
      if (endpoint !== undefined) keys.add(rerouteTargetKey(reroute.id))
    }
    return keys
  }

  private rerouteInputEndpoint(scene: Scene, reroute: string, targets?: ReadonlySet<string>): BoundaryEndpointJson | undefined {
    const visited = new Set<string>()
    const pending = [reroute]
    let endpoint: PortEndpointJson | undefined
    const pins: PinLayout[] = []
    while (pending.length > 0) {
      const id = pending.pop()!
      if (visited.has(id)) continue
      visited.add(id)
      const links = scene.links.filter((link) => link.from.kind === 'reroute' && link.from.reroute === id)
      if (links.length === 0) return undefined
      for (const link of links) {
        if (link.to.kind === 'reroute') pending.push(link.to.reroute)
        else if (link.to.kind === 'port' && (targets === undefined || targets.has(dropTargetKey(link.to.node, link.to.port, 'in')))) {
          const to = link.to
          const pin = scene.nodes.find((node) => node.id === to.node)?.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === to.port)
          if (pin === undefined) return undefined
          pins.push(pin)
          endpoint ??= { node: link.to.node, port: link.to.port }
        } else return undefined
      }
    }
    if (pins.some((pin) => !linkTypesCompatible(scene, pins[0]!.type, pin.type, pin.acceptsList))) return undefined
    return endpoint === undefined ? undefined : { ...endpoint, viaReroute: reroute }
  }

  private rerouteOutputEndpoint(scene: Scene, reroute: string): BoundaryEndpointJson | undefined {
    const visited = new Set<string>()
    let id = reroute
    while (!visited.has(id)) {
      visited.add(id)
      const link = scene.links.find((link) => link.to.kind === 'reroute' && link.to.reroute === id)
      const from = link?.from
      if (link?.boundary && from?.kind === 'port' && from.node === link.source?.frameId) return undefined
      if (from?.kind === 'port') return { node: from.node, port: from.port, viaReroute: reroute }
      if (from?.kind === 'widgetTap') return { node: from.node, tap: from.input, viaReroute: reroute }
      if (from?.kind !== 'reroute') return undefined
      id = from.reroute
    }
    return undefined
  }

  private rerouteBoundarySource(scene: Scene, reroute: string): SceneLink | undefined {
    const visited = new Set<string>()
    let id = reroute
    while (!visited.has(id)) {
      visited.add(id)
      const link = scene.links.find((link) => link.to.kind === 'reroute' && link.to.reroute === id)
      if (link?.boundary && (link.from.kind === 'boundary' && link.from.side === 'inputs' ||
          link.from.kind === 'port' && link.from.node === link.source?.frameId)) return link
      if (link?.from.kind !== 'reroute') return undefined
      id = link.from.reroute
    }
    return undefined
  }

  /**
   * Union boundary pseudo-node pins into a fresh port drag's targets:
   * seeking 'in' (drag from an inner output) may land on the Outputs panel
   * (any type - re-pointing/exposing replaces the derived type); seeking
   * 'out' (drag from an inner input) may land on the Inputs panel when the
   * item's type is compatible, or on its blank slot always.
   */
  private withBoundaryTargets(
    scene: Scene,
    keys: Set<string>,
    type: TypeExpr,
    seeking: 'in' | 'out',
    acceptsList: boolean | string | undefined = false,
    allowCarry = false,
  ): Set<string> {
    if (allowCarry && seeking === 'in' && scene.occurrence?.region !== undefined && scene.occurrence.parentGraph !== undefined) {
      const region = scene.occurrence.region
      const entering = scene.boundaryNodes.find((node) => node.side === 'inputs')
      for (const pin of entering?.layout.pins ?? []) {
        if (pin.portId !== BOUNDARY_ADD_SLOT && pin.portId !== region.countPort && !pin.regionIndex && !region.elementPorts?.includes(pin.portId) &&
            linkTypesCompatible(scene, type, pin.type)) keys.add(boundaryTargetKey('inputs', pin.portId))
      }
    }
    const side = seeking === 'in' ? 'outputs' : 'inputs'
    const bnode = scene.boundaryNodes.find((b) => b.side === side)
    if (!bnode) return keys
    for (const pin of bnode.layout.pins) {
      if (pin.regionUntil && !linkTypesCompatible(scene, type, pin.type)) continue
      if (pin.portId === BOUNDARY_ADD_SLOT || side === 'outputs' || linkTypesCompatible(scene, pin.type, type, acceptsList)) {
        keys.add(boundaryTargetKey(side, pin.portId))
      }
    }
    return keys
  }

  /** Build the shared Shift move-source gesture for any output endpoint kind. */
  private beginMoveSourceGesture(
    scene: Scene,
    anchor: { readonly x: number; readonly y: number },
    type: TypeExpr,
    fanOut: readonly SceneLink[],
    sourceNode = '',
  ): Gesture | undefined {
    if (fanOut.length === 0) return undefined
    // Net deliveries in the fan-out move via net.setSource (their scene link
    // ids are synthetic); ordinary links move via link.rewireSource. One
    // batch commits both.
    const docLinks = fanOut.filter((link) => link.netId === undefined)
    const netIds = [...new Set(fanOut.flatMap((link) => (link.netId !== undefined ? [link.netId] : [])))]
    // Boundary wires edit their definition binding, even when the scene also
    // projects parent deliveries through that binding.
    const effectiveLinks = fanOut.filter((link) => !link.boundary).flatMap((link) => link.effectiveIdentities ?? (link.effectiveIdentity === undefined ? [] : [link.effectiveIdentity]))
    // A fan-out mixing occurrence-owned and definition-owned links cannot be
    // re-sourced atomically by either command path; an all-definition fan-out
    // stays on the ordinary link.rewireSource path even while drilled.
    if (
      scene.occurrence !== undefined && effectiveLinks.length > 0 &&
      fanOut.some((link) => link.effectiveIdentity === undefined && link.effectiveIdentities === undefined)
    ) return undefined
    const sinkNodes = new Set(fanOut.flatMap((link) => link.to.kind === 'port' ? [link.to.node] : []))
    const sinkEnds: PortEndpointJson[] = fanOut.flatMap((link) =>
      link.to.kind === 'port'
        ? [{ node: link.to.node, port: link.to.port }]
        : [],
    )
    const first = fanOut[0]?.from
    const firstTo = fanOut[0]?.to
    const round = (first?.kind === 'port' ? this.repeatFrame(scene, { node: first.node, port: first.port }) : undefined)
      ?? (firstTo?.kind === 'port' ? this.repeatFrame(scene, { node: firstTo.node, port: firstTo.port }, 'until') : undefined)
    const targets = this.compatibleTargets(scene, type, 'out', sourceNode, undefined, false, round?.id)
    for (const key of [...targets]) {
      if (sinkNodes.has(key.slice(0, key.indexOf(':')))) targets.delete(key)
    }
    // A net's source must be a real node output port: when the fan-out
    // carries net membership, reroutes and widget taps cannot receive the
    // drop.
    if (netIds.length > 0) {
      const portKeys = new Set<string>()
      for (const node of scene.nodes) {
        for (const pin of node.layout.pins) {
          if (pin.direction === 'out' && pin.widgetTap !== true) portKeys.add(dropTargetKey(node.id, pin.portId, 'out'))
        }
      }
      for (const key of [...targets]) {
        if (!portKeys.has(key)) targets.delete(key)
      }
    }
    return {
      kind: 'link',
      anchor,
      seeking: 'out',
      anchorType: type,
      ...(canonicalTypeIdOf(type) !== undefined ? { anchorTypeName: canonicalTypeIdOf(type)! } : {}),
      moveSource: {
        linkIds: docLinks.map((link) => link.id),
        ...(effectiveLinks.length > 0 ? { effectiveLinks } : {}),
        ...(netIds.length > 0 ? { netIds } : {}),
        toEnds: fanOut.map((link) => ({ x: link.x2, y: link.y2 })),
      },
      hideLinkIds: new Set(fanOut.map((link) => link.id)),
      dropTargets: targets,
      moved: false,
    }
  }

  /**
   * Alt+drag from a reroute dot or grab of its ghost OUTPUT socket: pull a
   * new noodle out of the junction (fan-out). `anchor` defaults to the dot
   * center (Alt+drag); socket grabs anchor at the socket.
   */
  private beginRerouteLinkGesture(
    scene: Scene,
    reroute: SceneReroute,
    anchor?: { x: number; y: number },
    shift = false,
  ): Gesture {
    const anchorType: TypeExpr = reroute.typeName
      ? { kind: 'concrete', name: reroute.typeName }
      : { kind: 'wildcard' }
    const fanOut = scene.links.filter((link) => link.from.kind === 'reroute' && link.from.reroute === reroute.id)
    if (endpointDragMode('out', fanOut.length > 0, shift) === 'move-source') {
      const move = this.beginMoveSourceGesture(scene, anchor ?? { x: reroute.x, y: reroute.y }, anchorType, fanOut)
      if (move) return move
    }
    return {
      kind: 'link',
      presenceOrigin: { kind: 'reroute', reroute: reroute.id, side: 'out' },
      anchor: anchor ?? { x: reroute.x, y: reroute.y },
      seeking: 'in',
      anchorType,
      ...(reroute.typeName ? { anchorTypeName: reroute.typeName } : {}),
      fromReroute: reroute.id,
      dropTargets: this.rerouteOutputEndpoint(scene, reroute.id) === undefined && this.rerouteBoundarySource(scene, reroute.id) === undefined
        ? this.compatibleTargets(scene, anchorType, 'in', '', reroute.id)
        : this.withBoundaryTargets(scene, this.compatibleTargets(scene, anchorType, 'in', '', reroute.id), anchorType, 'in'),
      moved: false,
    }
  }

  /**
   * Grab of a reroute's ghost INPUT socket: seek a producer for the
   * junction. The drop connects INTO the reroute; link.connect's ordinary
   * semantics replace any existing driver (one undo step).
   */
  private beginRerouteInLinkGesture(
    scene: Scene,
    reroute: SceneReroute,
    anchor: { x: number; y: number },
    shift = false,
  ): Gesture {
    const anchorType: TypeExpr = reroute.typeName
      ? { kind: 'concrete', name: reroute.typeName }
      : { kind: 'wildcard' }
    const connected = scene.links.some((link) => link.to.kind === 'reroute' && link.to.reroute === reroute.id)
    return {
      kind: 'link',
      presenceOrigin: { kind: 'reroute', reroute: reroute.id, side: 'in' },
      anchor,
      seeking: 'out',
      anchorType,
      ...(reroute.typeName ? { anchorTypeName: reroute.typeName } : {}),
      intoReroute: reroute.id,
      ...(endpointDragMode('in', connected, shift) === 'replace-candidate' ? { preserveInputDriver: true } : {}),
      dropTargets: this.compatibleTargets(scene, anchorType, 'out', '', reroute.id),
      moved: false,
    }
  }

  /**
   * Grab an existing link at its input end; the ghost hangs off its source
   * end. `fanOut` keeps the grabbed link INTACT and drags a fresh noodle
   * from the same driver instead (Alt-grab: fan the value out).
   */
  private beginRewire(scene: Scene, link: SceneLink, fanOut = false): Gesture {
    let anchor = { x: link.x1, y: link.y1 }
    let anchorType: TypeExpr = link.typeName ? { kind: 'concrete', name: link.typeName } : { kind: 'wildcard' }
    let excludeNode = ''
    let excludeReroute: string | undefined
    const from = link.from // const binding: narrowing survives the closures below
    const presenceOrigin: LinkDragPresenceOrigin | undefined =
      from.kind === 'port'
        ? { kind: 'port', node: from.node, port: from.port, side: 'out' }
        : from.kind === 'reroute'
          ? { kind: 'reroute', reroute: from.reroute, side: 'out' }
          : from.kind === 'widgetTap'
            ? { kind: 'widgetTap', node: from.node, input: from.input }
            : undefined
    if (from.kind === 'port') {
      const fromKey = from.port
      const fromNode = scene.nodes.find((n) => n.id === from.node)
      // Real output only: a widget tap shares its input's port id on the
      // 'out' side, so an unguarded lookup would anchor/type off the widget
      // row when an output uses the same id.
      const fromPin = fromNode?.layout.pins.find((p) => p.direction === 'out' && p.portId === fromKey && p.widgetTap !== true)
      anchor = (fromNode && pinPosition(fromNode, fromKey, 'out')) ?? anchor
      if (fromPin) anchorType = fromPin.type
      excludeNode = from.node
    } else if (from.kind === 'reroute') {
      const fromReroute = scene.reroutes.find((r) => r.id === from.reroute)
      if (fromReroute) anchor = { x: fromReroute.x, y: fromReroute.y }
      excludeReroute = from.reroute
    } else if (from.kind === 'widgetTap') {
      const fromNode = scene.nodes.find((n) => n.id === from.node)
      const fromPin = fromNode?.layout.pins.find((p) => p.widgetTap === true && p.address.port === from.input)
      if (fromNode && fromPin) {
        anchor = pinPosition(fromNode, fromPin.portId, 'out', true) ?? anchor
        anchorType = fromPin.type
      }
      excludeNode = from.node
    }
    // 'boundary' ends never reach here: boundary noodles are excluded from
    // link hit-testing, so a rewire gesture cannot grab one.
    const round = this.repeatFrame(scene, from.kind === 'port' ? { node: from.node, port: from.port } : {})
    const until = link.to.kind === 'port' ? this.repeatFrame(scene, { node: link.to.node, port: link.to.port }, 'until') : undefined
    const targets = this.compatibleTargets(scene, anchorType, 'in', excludeNode, excludeReroute, false, round?.id ?? until?.id,
      false, from.kind === 'port' ? { node: from.node, port: from.port }
        : from.kind === 'widgetTap' ? { node: from.node, tap: from.input } : undefined, fanOut)
    if (until !== undefined && link.to.kind === 'port') targets.add(dropTargetKey(until.id, link.to.port, 'in'))
    const to = link.to
    if (to.kind === 'boundary' && scene.boundaryNodes.some((node) =>
      node.layout.pins.some((pin) => pin.portId === to.item && pin.regionUntil))) {
      targets.add(boundaryTargetKey(to.side, to.item))
    }
    if (fanOut) {
      // Fresh drag FROM the driver: the grabbed link stays; a drop creates
      // a NEW link via the same completion path as an output-pin drag.
      const source =
        from.kind === 'port'
          ? { fromPort: { node: from.node, port: from.port } }
          : from.kind === 'reroute'
            ? { fromReroute: from.reroute }
            : from.kind === 'widgetTap'
              ? { fromTap: { node: from.node, tap: from.input } }
              : {}
      return {
        kind: 'link',
        ...(presenceOrigin !== undefined ? { presenceOrigin } : {}),
        anchor,
        seeking: 'in',
        anchorType,
        ...(canonicalTypeIdOf(anchorType) !== undefined ? { anchorTypeName: canonicalTypeIdOf(anchorType)! } : {}),
        ...source,
        dropTargets: round === undefined && (from.kind === 'port' || from.kind === 'widgetTap')
          ? this.withBoundaryTargets(scene, targets, anchorType, 'in')
          : targets,
        moved: false,
      }
    }
    // A net delivery grabbed at its sink: same gesture surface as a link
    // rewire, but the drop dispatches net commands (the synthetic scene link
    // id never reaches link.rewire/link.disconnect).
    if (link.netId !== undefined && link.to.kind === 'port') {
      return {
        kind: 'link',
        ...(presenceOrigin !== undefined ? { presenceOrigin } : {}),
        anchor,
        seeking: 'in',
        anchorType,
        ...(canonicalTypeIdOf(anchorType) !== undefined ? { anchorTypeName: canonicalTypeIdOf(anchorType)! } : {}),
        netRewire: {
          netId: link.netId,
          prev: { node: link.to.node, port: link.to.port },
          ...(from.kind === 'port'
            ? { source: { node: from.node, port: from.port } }
            : {}),
        },
        hideLinkIds: new Set([link.id]),
        dropTargets: targets,
        moved: false,
      }
    }
    return {
      kind: 'link',
      ...(presenceOrigin !== undefined ? { presenceOrigin } : {}),
      anchor,
      seeking: 'in',
      anchorType,
      ...(canonicalTypeIdOf(anchorType) !== undefined ? { anchorTypeName: canonicalTypeIdOf(anchorType)! } : {}),
      rewireLinkId: link.id,
      hideLinkIds: new Set([link.id]),
      dropTargets: targets,
      moved: false,
    }
  }

  /**
   * A scan leaves out sockets whose answer the host has not given yet; it
   * records them so the wire can ask when it reaches their node.
   */
  private scanTargets(scan: () => Set<string>): Set<string> {
    const outer = this.unchecked
    const unchecked = { sockets: new Map<string, Map<string, ReplacementSocket>>(), distant: new Set<string>() }
    this.unchecked = unchecked
    try {
      const keys = scan()
      if (unchecked.sockets.size > 0) this.uncheckedTargets.set(keys, { ...unchecked, asking: new Map(), scan, ahead: { asked: 0, waiting: false } })
      return keys
    } finally {
      this.unchecked = outer
    }
  }

  private replacementType(scene: Scene, node: SceneNode, port: string, replaceBinding: boolean, distant = false): TypeExpr | undefined {
    const local = replacementInputType(node, port, replaceBinding)
    if (local !== undefined || this.host.replacementInputTypes === undefined) return local
    const key = JSON.stringify([node.id, port, replaceBinding])
    const answers = this.replacementAnswers.get(scene)
    if (answers?.has(key)) return answers.get(key)
    // An empty socket has no driver to remove, so its shown type is already the answer.
    let driven = this.drivenInputs.get(scene)
    if (driven === undefined) {
      this.drivenInputs.set(scene, driven = new Set(scene.links.flatMap(({ to }) => to.kind === 'port' ? [JSON.stringify([to.node, to.port])] : [])))
    }
    if (this.unchecked !== undefined && (replaceBinding || driven.has(JSON.stringify([node.id, port])))) {
      let sockets = this.unchecked.sockets.get(node.id)
      if (sockets === undefined) this.unchecked.sockets.set(node.id, sockets = new Map())
      sockets.set(key, { node: node.id, port, replaceBinding })
      if (distant) this.unchecked.distant.add(node.id)
    }
    return undefined
  }

  /**
   * Ask about the unchecked sockets of one node. Until the answer arrives
   * they stay ordinary sockets; an answer that admits the wire adds them to
   * the gesture's targets. Undefined when there is nothing left to ask.
   */
  private askReplacements(g: Extract<Gesture, { kind: 'link' }>, scene: Scene, nodeId: string): Promise<void> | undefined {
    const unchecked = this.uncheckedTargets.get(g.dropTargets)
    const sockets = unchecked?.sockets.get(nodeId)
    if (unchecked === undefined || sockets === undefined || this.host.replacementInputTypes === undefined) return undefined
    const asking = unchecked.asking.get(nodeId)
    if (asking !== undefined) return asking
    const asked = [...sockets.values()]
    const answer = this.host.replacementInputTypes(scene, asked).then((types) => {
      unchecked.asking.delete(nodeId)
      if (types === undefined || this.renderer.getScene() !== scene) return
      let answers = this.replacementAnswers.get(scene)
      if (answers === undefined) this.replacementAnswers.set(scene, answers = new Map())
      asked.forEach((socket, index) => answers.set(JSON.stringify([socket.node, socket.port, socket.replaceBinding]), types[index]))
      // An earlier answer may have replaced the targets this question started from.
      const targets = g.dropTargets
      if (this.uncheckedTargets.get(targets)?.asking !== unchecked.asking) return
      const scanned = this.scanTargets(unchecked.scan)
      const next = new Set([...targets, ...scanned])
      const remaining = this.uncheckedTargets.get(scanned)
      if (remaining !== undefined) this.uncheckedTargets.set(next, { ...remaining, asking: unchecked.asking, ahead: unchecked.ahead })
      for (const gesture of new Set([g, this.gesture])) {
        if (gesture.kind !== 'link' || gesture.dropTargets !== targets) continue
        gesture.dropTargets = next
        gesture.bodyCandidateNode = undefined
      }
      if (this.gesture.kind === 'link' && this.gesture.dropTargets === next && this.lastLinkMove !== undefined) {
        this.processPointerMove(this.lastLinkMove)
      }
    }, () => { unchecked.asking.delete(nodeId) })
    unchecked.asking.set(nodeId, answer)
    return answer
  }

  /**
   * While a wire is dragged, ask about the unchecked nodes on screen, nearest
   * the pointer first and one question at a time, so a question about the
   * node under the wire never waits behind more than one of these.
   */
  private askAhead(g: Extract<Gesture, { kind: 'link' }>, scene: Scene, w: { x: number; y: number }): void {
    const unchecked = this.uncheckedTargets.get(g.dropTargets)
    if (unchecked === undefined || unchecked.ahead.waiting || unchecked.ahead.asked >= ASK_AHEAD_LIMIT) return
    const from = this.renderer.toWorld(0, 0)
    const to = this.renderer.toWorld(this.canvas.clientWidth, this.canvas.clientHeight)
    let nearest: { readonly id: string; readonly distance: number } | undefined
    for (const node of scene.nodes) {
      if (!unchecked.sockets.has(node.id) || unchecked.asking.has(node.id)) continue
      if (!(node.x < to.x && node.x + node.layout.width > from.x && node.y < to.y && node.y + node.layout.height > from.y)) continue
      const distance = Math.hypot(node.x + node.layout.width / 2 - w.x, node.y + node.layout.height / 2 - w.y)
      if (nearest === undefined || distance < nearest.distance) nearest = { id: node.id, distance }
    }
    const asking = nearest === undefined ? undefined : this.askReplacements(g, scene, nearest.id)
    if (asking === undefined) return
    const { ahead } = unchecked
    ahead.asked += 1
    ahead.waiting = true
    void asking.then(() => {
      ahead.waiting = false
      const current = this.gesture
      if (current.kind === 'link' && this.uncheckedTargets.get(current.dropTargets)?.ahead === ahead && this.renderer.getScene() === scene) {
        this.askAhead(current, scene, this.lastLinkPoint ?? w)
      }
    })
  }

  /** The node whose sockets a wire at this point could land on. */
  private nodeUnderWire(g: Extract<Gesture, { kind: 'link' }>, scene: Scene, w: { x: number; y: number }): string | undefined {
    const hit = hitTest(scene, w.x, w.y, this.hitOptions({
      widgetTaps: this.widgetTapHits(scene, g.dropTargets),
      pinRevealed: this.pinRevealed(scene, g.dropTargets),
    }))
    return (hit.kind === 'pin' || hit.kind === 'widgetTap' ? hit.node : this.nodeOfBodyHit(hit))?.id ?? hoveredNodeAt(scene, w.x, w.y)?.id
  }

  /**
   * All legal drop targets for a link drag: pins of `direction` (excluding
   * `excludeNode`) type-compatible with `type`, plus reroute junctions.
   * Seeking 'in', a reroute accepts a new driver when its current effective
   * type matches (or it is undriven); seeking 'out', a reroute is a valid
   * source under the same rule. Cycle-forming drops are rejected by the core
   * command, not predicted here.
   *
   * Catalog admission is checked before advisory TypeExpr compatibility,
   * just as it is for saved wires.
   */
  private compatibleTargets(
    scene: Scene,
    type: TypeExpr,
    direction: 'in' | 'out',
    excludeNode: string,
    excludeReroute?: string,
    acceptsList: boolean | string | undefined = false,
    insideFrame?: string,
    allowCarry = false,
    originEndpoint?: BoundaryEndpointJson,
    freshConnect = false,
  ): Set<string> {
    return this.scanTargets(() => this.compatibleTargetsNow(scene, type, direction, excludeNode, excludeReroute, acceptsList,
      insideFrame, allowCarry, originEndpoint, freshConnect))
  }

  private compatibleTargetsNow(
    scene: Scene,
    type: TypeExpr,
    direction: 'in' | 'out',
    excludeNode: string,
    excludeReroute: string | undefined,
    acceptsList: boolean | string | undefined,
    insideFrame: string | undefined,
    allowCarry: boolean,
    originEndpoint: BoundaryEndpointJson | undefined,
    freshConnect: boolean,
  ): Set<string> {
    const keys = new Set<string>()
    const origin = scene.nodes.find((node) => node.id === excludeNode)
    const compatible = (node: SceneNode, port: string, targetType: TypeExpr, targetAcceptsList: boolean | string | undefined = false, widgetTap = false): boolean => {
      const candidate = widgetTap ? { node: node.id, tap: port } : { node: node.id, port }
      const from = direction === 'in' ? originEndpoint : candidate
      const to = direction === 'in' ? candidate : originEndpoint
      const crossed = from === undefined || to === undefined || insideFrame !== undefined || origin?.source?.frameId === node.id
        ? (direction === 'in' ? type : targetType)
        : frameCrossing(scene, from, to, direction === 'in' ? type : targetType).type
      const target = to === undefined ? undefined : scene.nodes.find((node) => node.id === to.node)
      const pin = target?.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === to?.port)
      if (target?.regionKind !== undefined && pin !== undefined && target.node.region?.countPort !== pin.portId &&
          pin.repeatControl === undefined && !target.node.region?.statePorts?.includes(pin.portId) && crossed !== undefined) {
        if (pin.dynamicSlot !== undefined) {
          return pin.dynamicSlot.variants.some((variant) => linkTypesCompatible(scene,
            crossed.kind === 'list' ? crossed.element : crossed,
            target.node.region?.elementPorts?.includes(pin.portId) && variant.type.kind === 'list'
              ? variant.type.element : variant.type))
        }
        const declared = target.elaborated === undefined ? pin.type
          : elabInputsOf(target.elaborated).find((input) => input.address.port === pin.portId)?.spec.type ?? pin.type
        const inner = target.node.region?.elementPorts?.includes(pin.portId) && declared.kind === 'list'
          ? declared.element : declared
        return linkTypesCompatible(scene, crossed.kind === 'list' ? crossed.element : crossed, inner, targetAcceptsList)
      }
      if (pin?.dynamicSlot !== undefined && crossed !== undefined) {
        return pin.dynamicSlot.variants.some((variant) => linkTypesCompatible(scene, crossed, variant.type))
      }
      if (target?.source !== undefined && origin?.source?.frameId !== target.source.frameId &&
          scene.nodes.some((frame) => frame.id === target.source!.frameId && frame.regionKind !== undefined) &&
          target.elaborated !== undefined && crossed !== undefined) {
        if (pin?.matchVariable !== undefined) {
          const replacement = this.replacementType(scene, target, pin.portId, true)
          return replacement !== undefined && linkTypesCompatible(scene, crossed, replacement, targetAcceptsList)
        }
        const declared = elabInputsOf(target.elaborated).find((input) => input.address.port === to?.port)?.spec.type
        if (declared !== undefined) return linkTypesCompatible(scene, crossed, declared, targetAcceptsList)
      }
      if (crossed === undefined) return false
      const list = direction === 'in' ? targetAcceptsList : acceptsList
      if (linkTypesCompatible(scene, crossed, direction === 'in' ? targetType : type, list)) return true
      if (!target || !pin) return false
      if (pin.matchVariable === undefined) return false
      const inherited = freshConnect && origin?.source === undefined && target.source === undefined &&
        this.enteredInputBinding(scene, target.id, pin.portId) !== undefined
      const replacement = this.replacementType(scene, target, pin.portId, inherited, target.id === excludeNode)
      return replacement !== undefined && linkTypesCompatible(scene, crossed, replacement, list)
    }
    for (const node of scene.nodes) {
      if (node.id === excludeNode) continue
      if (insideFrame !== undefined && node.source?.frameId !== insideFrame) continue
      for (const pin of node.layout.pins) {
        if (direction === 'in' && origin?.source?.frameId === node.id && node.regionKind !== undefined &&
            pin.direction === 'in' && pin.repeatControl === undefined) {
          if (allowCarry && !node.node.region?.elementPorts?.includes(pin.portId) &&
              linkTypesCompatible(scene, type, pin.innerType ?? pin.type)) {
            keys.add(dropTargetKey(node.id, pin.portId, 'in'))
            keys.add(dropTargetKey(node.id, pin.portId, 'out'))
          }
          continue
        }
        if (node.frame !== undefined && origin?.source?.frameId === node.id && pin.direction !== direction) {
          const innerType = pin.innerType ?? pin.type
          const ok = direction === 'in' ? linkTypesCompatible(scene, type, innerType)
            : linkTypesCompatible(scene, innerType, type, acceptsList)
          if (ok) keys.add(dropTargetKey(node.id, pin.portId, direction))
        }
        if (pin.direction !== direction) continue
        if (pin.repeatControl === 'round' && origin?.source?.frameId !== node.id) continue
        if (pin.repeatControl === 'until' && origin?.source?.frameId !== node.id) continue
        const ok = compatible(node, pin.portId, pin.type, pin.acceptsList, pin.widgetTap === true)
        if (ok) keys.add(dropTargetKey(node.id, pin.portId, direction, pin.widgetTap === true))
      }
      // A closed box takes a wire for a port it hides.
      for (const row of node.layout.rows) {
        if (row.kind !== 'section') continue
        for (const port of row.hiddenPorts ?? []) {
          if (port.direction !== direction) continue
          const ok = compatible(node, port.portId, port.type, port.acceptsList)
          if (ok) keys.add(dropTargetKey(node.id, port.portId, direction))
        }
      }
    }
    if (freshConnect && direction === 'in') {
      // Crossing an existing input binding replaces the wall's driver. Both
      // the wall and its inner socket must admit that replacement.
      for (const link of scene.links) {
        const { from, to } = link
        if (!link.boundary || link.drivesValue === false || from.kind !== 'port' ||
            !keys.has(dropTargetKey(from.node, from.port, 'in'))) continue
        const frame = scene.nodes.find((node) => node.id === from.node)
        if (!frame?.frame || frame.node.region || frame.source?.frameId !== origin?.source?.frameId) continue
        const binding = link.boundaryBinding
        const target = to.kind === 'port' ? { node: to.node, port: to.port }
          : binding?.kind === 'port' ? { node: scopedSceneId(frame.id, 'node', binding.node), port: binding.port } : undefined
        if (target === undefined) continue
        const inner = scene.nodes.find((node) => node.id === target.node && node.source?.frameId === frame.id)
        const pin = inner?.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === target.port)
        if (!inner || pin?.matchVariable === undefined) continue
        const replacement = this.replacementType(scene, inner, target.port, true)
        if (replacement && linkTypesCompatible(scene, type, replacement, pin.acceptsList))
          keys.add(dropTargetKey(target.node, target.port, 'in'))
      }
    }
    for (const r of scene.reroutes) {
      if (insideFrame !== undefined) continue
      if (r.id === excludeReroute) continue
      const rType: TypeExpr = r.typeName ? { kind: 'concrete', name: r.typeName } : { kind: 'wildcard' }
      const ok = direction === 'in' ? linkTypesCompatible(scene, type, rType) : linkTypesCompatible(scene, rType, type, acceptsList)
      if (ok) keys.add(rerouteTargetKey(r.id))
    }
    return keys
  }

  /**
   * Deterministically choose a node-body drop slot. A field row under the
   * pointer takes the link itself when it fits, occupied or not, exactly as
   * a drop on its pin would: its input when the drag seeks an input, its
   * value tap when the drag seeks an output. Otherwise inputs with no driver
   * rank before driven inputs; outputs fan out, so every output is free.
   * Within a rank, the fields on the pointer's line come first, then layout
   * pin order, which is the declared/elaborated order. The legal-target set
   * is the same structural compatibility decision used by explicit pin
   * drops. Iterating all ranked pins avoids stopping at an early slot that
   * fails that full drag-specific validation.
   */
  private bodyDropCandidate(
    g: Extract<Gesture, { kind: 'link' }>,
    scene: Scene,
    node: SceneNode,
    row?: WidgetRow,
  ): BodyDropHit | undefined {
    if (g.bodyCandidateNode === node && g.bodyCandidateRow === row) return g.bodyCandidate
    g.bodyCandidateNode = node
    g.bodyCandidateRow = row
    g.bodyCandidate = undefined
    const legal = (pin: PinLayout): boolean =>
      g.dropTargets.has(dropTargetKey(node.id, pin.portId, pin.direction, pin.widgetTap === true))
    const hitOf = (pin: PinLayout): BodyDropHit | undefined => {
      const position = pinPosition(node, pin.portId, pin.direction, pin.widgetTap === true)
      if (!position) return undefined
      return pin.widgetTap === true
        ? { kind: 'widgetTap', node, input: pin.address.port as string, x: position.x, y: position.y, type: pin.type, pin }
        : { kind: 'pin', node, pin, portId: pin.portId, direction: pin.direction, x: position.x, y: position.y, type: pin.type }
    }
    if (row !== undefined) {
      // Seeking an output, a field offers its value tap; seeking an input, its input pin.
      const own = node.layout.pins.find((pin) =>
        pin.portId === row.inputId && pin.direction === g.seeking &&
        (pin.widgetTap === true) === (g.seeking === 'out') &&
        pin.collapsedSection === undefined && legal(pin),
      )
      g.bodyCandidate = own && hitOf(own)
      if (g.bodyCandidate || node.frame !== undefined ||
          node.layout.lines?.some((line) => line.fields.some((field) => field.portId === row.inputId))) return g.bodyCandidate
    }
    // Widget taps are excluded from the ranking: a body drop away from a
    // field lands on real ports only.
    const pins = node.layout.pins.filter((pin) => pin.direction === g.seeking && pin.widgetTap !== true &&
      !pin.lineHidden && !(node.layout.minimized && pin.direction === 'in' && pin.kept !== undefined))
    // Links hidden by the gesture (the grabbed rewire or net delivery) do
    // not occupy their sink: the drag is moving them off it.
    const isOccupied = (pin: PinLayout): boolean =>
      pin.direction === 'in' && scene.links.some((link) =>
        link.id !== g.rewireLinkId && g.hideLinkIds?.has(link.id) !== true &&
        link.to.kind === 'port' && link.to.node === node.id && link.to.port === pin.portId,
      )
    const line = new Set(row === undefined ? [] : node.layout.rows.flatMap((other) =>
      other.kind === 'widget' && other.y === row.y ? [other.inputId] : []))
    const lineFirst = (group: PinLayout[]): PinLayout[] =>
      [...group.filter((pin) => line.has(pin.portId)), ...group.filter((pin) => !line.has(pin.portId))]
    const ranked = [...lineFirst(pins.filter((pin) => !isOccupied(pin))), ...lineFirst(pins.filter(isOccupied))]
    for (const pin of ranked) {
      if (!legal(pin)) continue
      // Replacing a wire with a different type needs a drop on its socket or
      // field. A body drop must not displace it on behalf of another field.
      if (isOccupied(pin) && !linkTypesCompatible(scene, g.anchorType, pin.type, pin.acceptsList)) continue
      g.bodyCandidate = hitOf(pin)
      if (g.bodyCandidate) break
    }
    return g.bodyCandidate
  }

  private showFoldedLine(hit: Hit): boolean {
    if (!('node' in hit) || this.host.frozen?.()) return false
    if ((hit.kind === 'pin' || hit.kind === 'widgetTap') && !hit.pin.pressed) return false
    const port = hit.kind === 'widget' ? hit.row.inputId
      : hit.kind === 'pin' ? hit.portId : hit.kind === 'widgetTap' ? hit.input : undefined
    const line = hit.node.layout.lines?.find((candidate) => candidate.folded && candidate.fields.some((field) => field.portId === port))
    if (line === undefined) return false
    this.hoveredLine = { nodeId: hit.node.id, key: line.key }
    this.lineListDirection = hit.kind === 'pin' ? hit.direction : 'out'
    this.pushOverlay()
    return true
  }

  private lineListAt(w: { x: number; y: number }, bridge = false) {
    if (this.hoveredLine === undefined) return undefined
    const layout = this.renderer.getLineListLayout()
    if (layout === undefined) return undefined
    if (bridge && w.x >= layout.node.x && w.x < layout.x) {
      const row = layout.node.layout.rows[layout.line.first]!
      const progress = (w.x - layout.node.x) / (layout.x - layout.node.x)
      const top = layout.node.y + row.y
      const bottom = top + row.height
      if (w.y >= top + (layout.y - top) * progress &&
          w.y <= bottom + (layout.y + layout.height - bottom) * progress) return { ...layout, row: undefined }
    }
    if (w.x <= layout.node.x + layout.node.layout.width - this.renderer.getDesignTokens().rowGeometry.fieldInsetX ||
        w.x > layout.x + layout.width || w.y < layout.y || w.y > layout.y + layout.height) return undefined
    const t = canvasPaintTokens.node.line.list
    const index = Math.floor((w.y - layout.y - t.padY) / t.rowHeight)
    const row = w.x >= layout.x && index >= 0 && index <= layout.line.fields.length ? index : undefined
    return { ...layout, ...(row !== undefined ? { row } : {}) }
  }

  private lineListPin(list: NonNullable<ReturnType<InteractionController['lineListAt']>>, direction: 'in' | 'out'): PinHit | undefined {
    const field = list.row !== undefined ? list.line.fields[list.row] : undefined
    const pin = field && list.node.layout.pins.find((candidate) => candidate.portId === field.portId && candidate.direction === direction &&
      (candidate.widgetTap === true) === (direction === 'out'))
    if (pin === undefined) return undefined
    const x = list.x + canvasPaintTokens.node.line.list.padX + canvasPaintTokens.node.line.list.pinSize / 2
    const y = list.y + canvasPaintTokens.node.line.list.padY + (list.row! + 0.5) * canvasPaintTokens.node.line.list.rowHeight
    return pin.widgetTap === true
      ? { kind: 'widgetTap', node: list.node, input: pin.address.port as string, pin, x, y, type: pin.type }
      : { kind: 'pin', node: list.node, portId: pin.portId, direction, pin, x, y, type: pin.type }
  }

  /**
   * Links hidden by the gesture (the grabbed rewire or net delivery) do not
   * occupy their sink: the drag is moving them off it. Outputs fan out, so
   * an output is never occupied.
   */
  private dropOccupied(
    g: Extract<Gesture, { kind: 'link' }>,
    scene: Scene,
    nodeId: string,
    port: { readonly portId: string; readonly direction: 'in' | 'out' },
  ): boolean {
    return port.direction === 'in' && scene.links.some((link) =>
      link.id !== g.rewireLinkId && g.hideLinkIds?.has(link.id) !== true &&
      link.to.kind === 'port' && link.to.node === nodeId && link.to.port === port.portId,
    )
  }

  /**
   * A wire held over a closed box takes the first port inside that fits, in
   * declared order, a free input before an occupied one; the box stays
   * closed and the wire meets the node's edge at its row.
   */
  private closedBoxDropCandidate(
    g: Extract<Gesture, { kind: 'link' }>,
    scene: Scene,
    hit: Hit,
  ): Extract<Hit, { kind: 'pin' }> | undefined {
    if (hit.kind !== 'section' || !hit.row.collapsed) return undefined
    const { node, row } = hit
    const fits = (row.hiddenPorts ?? []).filter((port) =>
      port.direction === g.seeking && g.dropTargets.has(dropTargetKey(node.id, port.portId, port.direction)))
    const port = fits.find((candidate) => !this.dropOccupied(g, scene, node.id, candidate)) ?? fits[0]
    if (port === undefined) return undefined
    const y = (row.top + row.y + row.height) / 2
    return {
      kind: 'pin', node, pin: { ...port, y }, portId: port.portId, direction: port.direction,
      x: node.x + (port.direction === 'in' ? 0 : node.layout.width), y: node.y + y, type: port.type,
    }
  }

  /**
   * Ordinary body autosnap stays out of the narrow socket lanes. Geometry is
   * derived from the current SceneNode layout: the side depth shares the pin
   * hit radius, while the first/last visible real pin centers bound a band
   * that includes compact between-socket gaps. Explicit pin hits are resolved
   * before this helper and remain unchanged.
   */
  private bodyDropEligible(
    g: Extract<Gesture, { kind: 'link' }>,
    scene: Scene,
    node: SceneNode,
    w: { x: number; y: number },
    row?: WidgetRow,
  ): boolean {
    if (this.clickWire) return false
    // A frame takes a wire only on its own fields, as a node's field does.
    if (node.frame !== undefined) return row !== undefined
    if (node.layout.minimized) return true
    const localX = w.x - node.x
    const localY = w.y - node.y
    const coordinateTolerance = POINTER_COORDINATE_TOLERANCE_PX /
      Math.max(this.renderer.getViewport().scale, Number.EPSILON)
    const pinRevealed = this.pinRevealed(scene, g.dropTargets)
    const inRenderedPinBand = (direction: 'in' | 'out'): boolean => {
      let minY = Infinity
      let maxY = -Infinity
      for (const pin of node.layout.pins) {
        if (
          pin.direction === direction &&
          pin.widgetTap !== true &&
          !pin.lineHidden &&
          pinRevealed(node, pin)
        ) {
          minY = Math.min(minY, pin.y)
          maxY = Math.max(maxY, pin.y)
        }
      }
      if (minY === Infinity) return false
      const nearSide = direction === 'in'
        ? localX >= 0 && localX <= PIN_HIT_RADIUS + coordinateTolerance
        : localX >= node.layout.width - PIN_HIT_RADIUS - coordinateTolerance && localX <= node.layout.width
      return nearSide &&
        localY >= minY - PIN_HIT_RADIUS - coordinateTolerance &&
        localY <= maxY + PIN_HIT_RADIUS + coordinateTolerance
    }
    return !inRenderedPinBand('in') && !inRenderedPinBand('out')
  }

  private nodeOfBodyHit(hit: Hit): SceneNode | undefined {
    if (hit.kind === 'widget' && hit.bnode !== undefined) return undefined
    return hit.kind === 'body' || hit.kind === 'header' || hit.kind === 'widget' ||
      hit.kind === 'section' || hit.kind === 'line' || hit.kind === 'growth' || hit.kind === 'button' || hit.kind === 'resize' || hit.kind === 'text-box-edge' ||
      hit.kind === 'preview-caption'
      ? hit.node
      : undefined
  }

  /** The boundary panel under a body-like hit; a field on the Inputs panel counts as its body. */
  private boundaryOfBodyHit(hit: Hit): SceneBoundaryNode | undefined {
    if (this.clickWire) return undefined
    return hit.kind === 'boundary-body' || hit.kind === 'boundary-header' || hit.kind === 'widget' ? hit.bnode : undefined
  }

  /** Boundary-panel counterpart of bodyDropCandidate. Existing rows keep
   * declared order, free inputs rank before occupied inputs, and the trailing
   * expose slot is considered last. The explicit-pin legal-target set remains
   * the single validator for both preview and commit. */
  private boundaryBodyDropCandidate(
    g: Extract<Gesture, { kind: 'link' }>,
    scene: Scene,
    bnode: SceneBoundaryNode,
  ): Extract<Hit, { kind: 'boundary-pin' }> | undefined {
    const direction = bnode.side === 'inputs' ? 'out' : 'in'
    if (direction !== g.seeking) return undefined
    const pins = bnode.layout.pins.filter((pin) => pin.direction === direction)
    const occupied = (item: string): boolean => scene.links.some((link) =>
      link.from.kind === 'boundary' && link.from.side === bnode.side && link.from.item === item ||
      link.to.kind === 'boundary' && link.to.side === bnode.side && link.to.item === item,
    )
    const existing = pins.filter((pin) => pin.portId !== BOUNDARY_ADD_SLOT)
    const ranked = direction === 'in'
      ? [...existing.filter((pin) => !occupied(pin.portId)), ...existing.filter((pin) => occupied(pin.portId))]
      : existing
    ranked.push(...pins.filter((pin) => pin.portId === BOUNDARY_ADD_SLOT))
    for (const pin of ranked) {
      if (!g.dropTargets.has(boundaryTargetKey(bnode.side, pin.portId))) continue
      return {
        kind: 'boundary-pin', bnode, item: pin.portId, direction,
        x: direction === 'in' ? bnode.x : bnode.x + bnode.layout.width,
        y: bnode.y + pin.y, type: pin.type, ...(pin.regionIndex ? { regionIndex: true } : {}), ...(pin.regionUntil ? { regionUntil: true } : {}),
      }
    }
    return undefined
  }

  toggleShapePair(nodeId: string, inputId: string): void {
    const scene = this.renderer.getScene()
    const node = scene.nodes.find((node) => node.id === nodeId)
    const first = node?.layout.rows.find((row) => row.kind === 'widget' && row.inputId === inputId)
    if (node === undefined || first?.kind !== 'widget' || first.shapeChain === undefined) return
    const chain = first.spec.chain!
    const members = chain.members.map(id => node.layout.rows.find(row => row.kind === 'widget' && row.inputId === id))
      .filter((row): row is Extract<LayoutRow, { kind: 'widget' }> => row?.kind === 'widget')
    const editable = first.shapeChain.unwired === undefined ? members : members.filter(row => row.inputId === first.shapeChain!.unwired)
    if (members.length !== chain.members.length || editable.some(row => row.readOnly || row.disabled || row.inert)) return
    if (first.shapeChain.unwired !== undefined) {
      const row = editable[0]!
      const current = this.numberRowValue({ node, row })
      const value = current === 0 ? row.spec.options['autoValue'] ?? this.host.lastTypedNumberValue?.(node, row)
        ?? row.spec.default ?? this.host.resolveWidgetDefault?.(row.spec) : 0
      if (typeof value !== 'number' || !Number.isFinite(value)) return
      const p = rowValueCommand(row, scene.graphId, node.id, value).params as JsonObject
      this.host.dispatch({ command: 'node.setValues', params: { graphId: p.graphId!, nodeId: p.nodeId!,
        values: { [p.inputId as string]: p.value! } } })
      return
    }
    const last = this.host.lastEditedNumberField?.(node, members)
    if (chain.behavior !== 'follow_picture') {
      const p = rowValueCommand(first, scene.graphId, node.id, 0).params as JsonObject
      const target = { graphId: p.graphId!, nodeId: p.nodeId!, inputId: p.inputId! }
      if (this.host.numberChainClosed?.(node, first) ?? first.shapeChain.closed) {
        this.host.dispatch({ command: 'node.setNumberChain', params: { ...target, state: null } })
        return
      }
      const values = members.map(row => this.numberRowValue({ node, row }))
      if (!values.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) return
      const state = chain.behavior === 'keep_ratio' && values.every(value => value > 0) ? { ratio: values } : {}
      const close: CommandInvocation = { command: 'node.setNumberChain', params: { ...target, state } }
      if (chain.behavior === 'keep_ratio') this.host.dispatch(close)
      else {
        const winner = members.findIndex(row => row.valueKey === last)
        const index = winner < 0 ? 0 : winner
        this.host.dispatch({ command: 'batch', params: { invocations: [close as unknown as Json,
          rowValueCommand(members[index]!, scene.graphId, node.id, values[index]!) as unknown as Json] } })
      }
      return
    }
    const second = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === first.shapeChain!.peer)
    if (second?.kind !== 'widget' || first.readOnly || second.readOnly || first.disabled || second.disabled || first.inert || second.inert) return
    const a = this.numberRowValue({ node, row: first })
    const b = this.numberRowValue({ node, row: second })
    if (typeof a !== 'number' || typeof b !== 'number') return
    const closed = (a === 0) !== (b === 0)
    const known = (row: typeof first, fallback: number): number =>
      typeof row.spec.options['autoValue'] === 'number' ? row.spec.options['autoValue'] : fallback
    const values = closed ? [a === 0 ? known(first, b) : a, b === 0 ? known(second, a) : b]
      : (a !== 0 || b !== 0) && last === second.valueKey ? [0, b || known(second, Number(second.spec.default))]
        : [a || known(first, Number(first.spec.default)), 0]
    const p = rowValueCommand(first, scene.graphId, node.id, values[0]!).params as JsonObject
    const q = rowValueCommand(second, scene.graphId, node.id, values[1]!).params as JsonObject
    this.host.dispatch({ command: 'node.setValues', params: { graphId: p.graphId!, nodeId: p.nodeId!,
      values: { [p.inputId as string]: p.value!, [q.inputId as string]: q.value! } } })
  }

  private stepDirection(hit: Extract<Hit, { kind: 'widget' }>): -1 | 0 | 1 {
    const { row, localX, width } = hit
    if (!isNumberRow(row) || row.derivedValue !== undefined || row.ghost || row.readOnly || row.disabled || row.inert || hit.shapeChain) return 0
    const zone = this.renderer.widgetRowStepperZone(hit.node, row, hit.bnode?.fields?.wired[row.valueKey])
    return zone === 0 ? 0 : localX <= zone ? -1 : localX >= width - zone ? 1 : 0
  }

  /** The value a number row's stepper or drag starts from: stored, else declared, else intrinsic default. */
  private numberRowValue(hit: Pick<Extract<Hit, { kind: 'widget' }>, 'node' | 'row'>): IntegerWidgetValue | undefined {
    const row = hit.row
    // An automatic field steps and drags from the value it has in use.
    const current = this.host.storedWidgetValue?.(hit.node, row)
    const stored = (current === undefined ? hit.node.node.values[row.valueKey] : current.value) ?? row.automatic?.value
    const intrinsic = this.host.resolveWidgetDefault?.(row.spec)
    return widgetValueOf(row.spec) === 'integer'
      ? isIntegerWidgetValue(stored)
        ? stored
        : isIntegerWidgetValue(row.spec.default)
          ? row.spec.default
          : isIntegerWidgetValue(intrinsic) ? intrinsic : undefined
      : typeof stored === 'number'
        ? stored
        : typeof row.spec.default === 'number'
          ? row.spec.default
          : typeof intrinsic === 'number' ? intrinsic : undefined
  }

  /**
   * A sideways drag on a closed number row under in-row editing changes its
   * value; nothing opens. Not on touch, where a drag moves the canvas, and
   * not on a row a wire drives or that shows a derived value.
   */
  private numberDragStart(hit: Extract<Hit, { kind: 'widget' }>, pointerType: string): Extract<Gesture, { kind: 'number-drag' }> | undefined {
    if (hit.shapeChain) return undefined
    if (this.renderer.getDesignTokens().widgetEditing !== 'in-row' || pointerType === 'touch') return undefined
    const row = hit.row
    if (row.numberField !== true) return undefined
    if (row.derivedValue !== undefined || row.ghost || row.readOnly || row.disabled || row.inert) return undefined
    if (Object.hasOwn(hit.bnode?.fields?.wired ?? {}, row.valueKey)) return undefined
    const scene = this.renderer.getScene()
    if (scene.links.some((link) => link.drivesValue !== false && link.to.kind === 'port' && link.to.node === hit.node.id && link.to.port === row.inputId)) return undefined
    const start = this.numberRowValue(hit)
    if (start === undefined) return undefined
    return { kind: 'number-drag', hit, start, rowLeft: hit.node.x + row.inset, value: start }
  }

  /** A slider's value follows the pointer along the row; a plain number moves by the drag distance. */
  private updateNumberDrag(g: Extract<Gesture, { kind: 'number-drag' }>, sx: number, fast: boolean): void {
    const row = g.hit.row
    const constraints = numericStepConstraints({ widgetType: row.spec.widgetType, options: row.spec.options ?? {} })
    const min = row.spec.options['min']
    const max = row.spec.options['max']
    const slider = row.spec.options['display'] === 'slider' && typeof min === 'number' && typeof max === 'number' &&
      Number.isFinite(min) && Number.isFinite(max) && max > min
    if (slider) {
      const worldX = this.renderer.toWorld(sx, this.downY).x
      const fraction = Math.min(1, Math.max(0, (worldX - g.rowLeft) / Math.max(1, g.hit.width)))
      const step = constraints.integer ? Number(constraints.step) : constraints.step
      const raw = min + Math.round((fraction * (max - min)) / step) * step
      const snapped = constraints.integer ? raw : Number(raw.toFixed(
        Math.max(numericStepPrecision(Math.abs(min)), numericStepPrecision(step)),
      ))
      const clamped = Math.min(max, Math.max(min, snapped))
      g.value = constraints.integer ? Math.round(clamped) : clamped
    } else {
      g.value = dragNumericValue(g.start, sx - this.downX, constraints, fast)
    }
    this.renderer.setRowDrag({ nodeId: g.hit.node.id, valueKey: row.valueKey, value: g.value })
  }

  private controllerChipContains(hit: Extract<Hit, { kind: 'widget' }>): boolean {
    const { row } = hit
    // In-row editing draws a number's mode as an icon before its value and no
    // chip, so the whole row opens the field and its side part sets the mode.
    if (this.renderer.getDesignTokens().widgetEditing === 'in-row' && isNumberRow(row)) return false
    return controllerChipContains(hit.localX, hit.localY, hit.width, row.height, this.renderer.getDesignTokens().rowGeometry)
  }

  /** Same square the painter draws the mark in (subgraphMarkRect). */
  private subgraphMarkContains(hit: Extract<Hit, { kind: 'widget' }>): boolean {
    if (hit.row.subgraphMark === undefined) return false
    const tokens = this.renderer.getDesignTokens()
    const display = this.renderer.widgetPaintState(hit.node, hit.row, hit.bnode?.fields?.wired[hit.row.valueKey])
    const arriving = display.companion !== undefined && !drawsPassedValueAsEditor(hit.row, display.companion, tokens)
    const rect = subgraphMarkRect(hit.row, hit.width, tokens.rowHeight, tokens, arriving, isNumberRow(hit.row),
      this.renderer.widgetRowStepperZone(hit.node, hit.row, hit.bnode?.fields?.wired[hit.row.valueKey]))
    return hit.localX >= rect.x && hit.localX <= rect.x + rect.size && hit.localY >= rect.y && hit.localY <= rect.y + rect.size
  }

  private sectionMarkContains(hit: Extract<Hit, { kind: 'section' }>, wx: number, wy: number): boolean {
    if (hit.row.subgraphMark === undefined) return false
    const rect = sectionSubgraphMarkRect(hit.row, hit.node.layout.width, this.renderer.getDesignTokens(), (text) => this.renderer.measureWidgetText(text))
    return wx >= hit.node.x + rect.x && wx <= hit.node.x + rect.x + rect.size &&
      wy >= hit.node.y + rect.y && wy <= hit.node.y + rect.y + rect.size
  }

  /**
   * An Inputs panel field wired outside the subgraph hits as panel body, but
   * its subgraph mark still names and selects its input. The rest of its row
   * opens inspection without allowing a value edit.
   */
  private wiredPanelFieldAt(hit: Hit | undefined, wx: number, wy: number, markOnly = true): Extract<Hit, { kind: 'widget' }> | undefined {
    if (hit?.kind !== 'boundary-body' || hit.bnode.fields === undefined) return undefined
    const { bnode } = hit
    const face = boundaryFieldNode(bnode)
    if (face === undefined) return undefined
    const tokens = this.renderer.getDesignTokens()
    for (const row of bnode.layout.rows) {
      const driven = row.kind === 'widget' && Object.hasOwn(bnode.fields!.wired, row.valueKey) ? bnode.fields!.wired[row.valueKey] : undefined
      if (row.kind !== 'widget' || (markOnly && row.subgraphMark === undefined) || driven === undefined) continue
      const width = row.width ?? bnode.layout.width - row.inset * 2
      const localX = wx - bnode.x - row.inset
      const localY = wy - bnode.y - row.y
      if (!markOnly) {
        if (localX >= 0 && localX <= width && localY >= 0 && localY <= row.height)
          return { kind: 'widget', node: face, row, bnode, x: bnode.x + row.inset, y: bnode.y + row.y, width, height: row.height, localX, localY }
        continue
      }
      const arriving = driven.value !== undefined && !drawsPassedValueAsEditor(row, { value: driven.value }, tokens)
      const rect = subgraphMarkRect(row, width, tokens.rowHeight, tokens, arriving, isNumberRow(row))
      if (localX >= rect.x && localX <= rect.x + rect.size && localY >= rect.y && localY <= rect.y + rect.size)
        return { kind: 'widget', node: face, row, bnode, x: bnode.x + row.inset, y: bnode.y + row.y, width, height: row.height, localX, localY }
    }
    return undefined
  }

  /** A row with a lens tick box is its target as a whole: its field is not edited in that lens. */
  private widgetRowAffordanceContains(hit: Extract<Hit, { kind: 'widget' }>): boolean {
    const affordance = this.renderer.getLensCapabilities?.()?.widgetRowAffordance?.(hit.node, hit.row)
    return affordance !== undefined && affordance.disabled !== true
  }

  private previewSurfaceAffordanceContains(node: SceneNode, worldX: number, worldY: number): boolean {
    const affordance = this.renderer.getLensCapabilities?.().previewSurfaceAffordance?.(node)
    if (affordance === undefined || affordance.disabled === true) return false
    const rect = previewSurfaceAffordanceRect(node)
    if (rect === undefined) return false
    const localX = worldX - node.x
    const localY = worldY - node.y
    return localX >= rect.x && localX <= rect.x + rect.width &&
      localY >= rect.y && localY <= rect.y + rect.height
  }

  // -- gesture progress ------------------------------------------------------

  private panByPointer(pan: { lastX: number; lastY: number }, e: PointerEvent): void {
    const { x, y, scale } = this.renderer.getViewport()
    this.renderer.setViewport({ x: x + e.clientX - pan.lastX, y: y + e.clientY - pan.lastY, scale })
    pan.lastX = e.clientX
    pan.lastY = e.clientY
  }

  private onPointerMove(e: PointerEvent): void {
    this.trackClickMovement(e)
    if (this.handleTouchNavMove(e)) return
    const ownedGesture =
      this.activePointerId === e.pointerId && this.gesture.kind !== 'idle'
    const press = this.clickWire?.press
    if (ownedGesture && press && (press.panning || this.clickMoved)) {
      if (!press.panning) {
        press.panning = true
        this.renderer.setViewportGesture(true)
        this.updateNavigationCursor()
      }
      this.panByPointer(press, e)
    }
    this.processPointerMove(e)
    if (
      ownedGesture &&
      e.buttons === 0 &&
      this.activePointerId === e.pointerId &&
      this.gesture.kind !== 'idle'
    ) {
      const { sx, sy } = this.toScreen(e)
      this.commitGesture(
        e.pointerId,
        this.renderer.toWorld(sx, sy),
        e.clientX,
        e.clientY,
        false,
        'synthetic-buttons0',
      )
    }
  }

  /**
   * Re-resolve idle hover (and its onHoverTarget announcement) at the last
   * known pointer position. Scene replacements prune stale hover state but
   * produce no pointer event, so a tooltip pending or visible under a
   * stationary pointer would otherwise vanish until the next real move.
   */
  refreshHover(): void {
    if (this.gesture.kind !== 'idle' || this.idlePointer === undefined) return
    this.updateIdleHover(this.idlePointer.clientX, this.idlePointer.clientY, true)
  }

  /**
   * Idle motion only tracks hover reveals (reroute ghost sockets,
   * widget-backed pins on the hovered node). No scene rebuild: both are
   * pure overlay state.
   */
  private updateIdleHover(clientX: number, clientY: number, announce = false): void {
    const rect = this.canvas.getBoundingClientRect()
    const w = this.renderer.toWorld(clientX - rect.left, clientY - rect.top)
    const scene = this.renderer.getScene()
    const list = this.lineListAt(w, true)
    if (list !== undefined) {
      this.hoveredLine = { nodeId: list.node.id, key: list.line.key, ...(list.row !== undefined ? { listRow: list.row } : {}) }
      this.canvas.style.cursor = list.row !== undefined ? 'pointer' : ''
      this.pushOverlay()
      return
    }
    const toolbox = this.renderer.getToolboxLayout()
    const toolboxButton = toolbox ? hitTestToolbox(toolbox, w.x, w.y) : undefined
    const toolboxInside = toolbox !== undefined && insideToolbox(toolbox, w.x, w.y)
    const overview = this.renderer.getDetailLevel() === 'overview'
    // Hover state updates BEFORE the hit test: the reveal contracts
    // (widget-backed pins on the hovered node, ghost sockets on the
    // hovered reroute) must see THIS event's hover, not the previous
    // event's - a single-jump move onto a widget-backed pin has to hit
    // it, and clearing a departed hover here (setHover emits the
    // onHoverTarget(undefined)) before announcing the new target below
    // avoids the show-then-clear flicker of the old order (SH2).
    // Sockets reveal on APPROACH: the whole halo (dot, either socket,
    // the stems between) triggers, so aiming straight at a socket
    // position works without first crossing the dot.
    const hoveredNode = toolboxInside ? undefined : hoveredNodeAt(scene, w.x, w.y)
    this.setHover(
      toolboxInside || overview ? undefined : hitTestRerouteRevealZone(scene, w.x, w.y)?.id,
      hoveredNode?.id,
      toolboxButton,
      announce,
    )
    const badge = toolboxInside || overview
      ? undefined
      : hitTestBadge(scene, this.renderer.getBadges(), w.x, w.y, (node) => this.renderer.getNodeBadgeLayout(node))
    const hit = toolboxInside || badge ? undefined : hitTest(scene, w.x, w.y, this.hitOptions({
      ...(this.hoveredReroute ? { rerouteSockets: this.hoveredReroute } : {}),
      widgetTaps: this.widgetTapHits(scene),
      pinRevealed: this.pinRevealed(scene),
    }))
    const removal = hoveredNode === undefined || overview ? undefined : memberRemovalAt(hoveredNode.layout, w.y - hoveredNode.y)
    this.setAffordanceHover(hit, {
      ...(hit?.kind === 'header' && hit.minimize ? { minimize: hit.node.id } : {}),
      ...(removal !== undefined ? { member: { nodeId: hoveredNode!.id, ...removal } } : {}),
      ...(badge !== undefined ? { badge: { nodeId: badge.node.id, badgeId: badge.badge.id } } : {}),
    })
    if (hit !== undefined && this.renderer.getDetailLevel() !== 'overview') this.showFoldedLine(hit)
    this.setLinkMidpointHover(hit?.kind === 'link' && hit.midpoint ? hit.link.id : undefined)
    this.setHoveredTextEdge(hit?.kind === 'text-box-edge' ? { nodeId: hit.node.id, valueKey: hit.row.valueKey } : undefined)
    this.setHoveredPreviewCaption(hit?.kind === 'preview-caption' ? hit.node.id : undefined)
    this.setHoveredPreviewEdge(hit?.kind === 'resize' && hit.handle === 's' ? hit.node.id : undefined)
    this.canvas.style.cursor = hit?.kind === 'resize' && hit.handle === 's'
      ? 'ns-resize'
      : hit?.kind === 'resize' || hit?.kind === 'group-resize'
      ? hit.handle === 'nw' || hit.handle === 'se'
        ? 'nwse-resize'
        : 'nesw-resize'
      : hit?.kind === 'text-box-edge' ? 'ns-resize'
      : hit?.kind === 'line' || (hit?.kind === 'header' && hit.minimize) || (hit?.kind === 'group-header' && hit.fold) ? 'pointer'
      : hit?.kind === 'grip' && hit.grip.alone !== true ? 'grab' : ''
    const controllerChip = hit?.kind === 'widget' && hit.row.controllerMode !== undefined
      && this.controllerChipContains(hit)
    const wiredPanelMark = this.wiredPanelFieldAt(hit, w.x, w.y)
    const subgraphMark = hit?.kind === 'widget' && this.subgraphMarkContains(hit) ? hit.row.subgraphMark
      : hit?.kind === 'section' && this.sectionMarkContains(hit, w.x, w.y) ? hit.row.subgraphMark
      : wiredPanelMark?.row.subgraphMark
    const note = !overview && hit?.kind === 'body' ? hit.node.layout.rows.find((row): row is Extract<LayoutRow, { kind: 'note' }> =>
      row.kind === 'note' && row.text !== '' &&
      w.y >= hit.node.y + row.y && w.y < hit.node.y + row.y + row.height &&
      w.x >= hit.node.x + row.inset && w.x < hit.node.x + row.inset + (row.width ?? hit.node.layout.width - row.inset * 2)) : undefined
    let framePin: Extract<Hit, { kind: 'pin' }> | undefined
    if (!overview && !toolboxInside && badge === undefined && !scene.boundaryNodes.some((panel) =>
      w.x >= panel.x && w.x <= panel.x + panel.layout.width &&
      w.y >= panel.y && w.y <= panel.y + panel.layout.height)) {
      const tokens = this.renderer.getDesignTokens()
      const nodes = scenePaintOrder(scene).nodes
      for (let i = nodes.length - 1; i >= 0 && framePin === undefined; i--) {
        const node = nodes[i]!
        if (node.frame === undefined || frameOccludedAt(scene, node, w.x, w.y)) continue
        for (const pin of node.layout.pins) {
          if (pin.label === undefined) continue
          const x = node.x + (pin.direction === 'in' ? 0 : node.layout.width)
          const y = node.y + pin.y
          const width = Math.min(tokens.nodeMinWidth, this.renderer.measureWidgetText(pin.label))
          const left = pin.direction === 'in' ? x + tokens.padX : x - tokens.padX - width
          if (w.x >= left && w.x <= left + width && Math.abs(w.y - y + tokens.fontSize) <= tokens.fontSize / 2) {
            framePin = { kind: 'pin', node, pin, portId: pin.portId, direction: pin.direction, x, y, type: pin.type }
            break
          }
        }
      }
    }
    this.host.onHoverTarget?.(toolboxButton
      ? { kind: 'toolbox', button: toolboxButton, x: clientX, y: clientY }
      : badge
        ? { kind: 'badge', hit: badge, x: clientX, y: clientY }
      : controllerChip
        ? { kind: 'controller', hit, x: clientX, y: clientY }
      : subgraphMark
        ? { kind: 'subgraphMark', mark: subgraphMark, x: clientX, y: clientY }
      : note
        ? { kind: 'note', row: note, x: clientX, y: clientY }
      : framePin
        ? { kind: 'pin', hit: framePin, x: clientX, y: clientY }
      : hit && (hit.kind === 'pin' || hit.kind === 'boundary-pin' && hit.item !== BOUNDARY_ADD_SLOT || hit.kind === 'widgetTap' || hit.kind === 'widget' && !hit.row.inert || hit.kind === 'button' || hit.kind === 'lookupRetry' || hit.kind === 'memberRemove' || hit.kind === 'header' || hit.kind === 'reroute' ||
        hit.kind === 'link' || hit.kind === 'preview-caption')
        ? { kind: hit.kind, hit, x: clientX, y: clientY } as CanvasHoverTarget
        : undefined)
  }

  private processPointerMove(e: PointerEvent): void {
    // Only the pointer that owns the gesture advances it; other pointers
    // (a stray touch during a mouse drag) neither move it nor update hover.
    if (this.activePointerId !== undefined && e.pointerId !== this.activePointerId) return
    let g = this.gesture
    if (g.kind === 'idle') {
      this.idlePointer = { clientX: e.clientX, clientY: e.clientY }
      this.updateIdleHover(e.clientX, e.clientY)
      return
    }
    const { sx, sy } = this.toScreen(e)
    {
      const lw = this.renderer.toWorld(sx, sy)
      this.lastGesturePoint = { wx: lw.x, wy: lw.y, cx: e.clientX, cy: e.clientY }
    }
    const passed = Math.hypot(sx - this.downX, sy - this.downY) >= DRAG_THRESHOLD
    if (g.kind === 'widget' && g.pin !== undefined && passed) {
      // A pin that starts no wire leaves the row's own drag.
      this.gesture = { kind: 'widget', hit: g.hit, moved: false }
      this.beginPinGesture(this.renderer.getScene(), g.pin.hit, g.pin.shiftKey, g.pin.altKey)
      this.processPointerMove(e)
      return
    }
    if (g.kind === 'link' && g.framePinPress !== undefined && (passed || this.clickWire)) {
      g = this.wallFaceAt(g, this.renderer.getScene(), this.renderer.toWorld(sx, sy))
      this.gesture = g
    }

    switch (g.kind) {
      case 'pan': {
        this.panByPointer(g, e)
        if (passed) g.moved = true
        return
      }
      case 'marquee': {
        if (!passed && !g.moved) return
        g.moved = true
        const w = this.renderer.toWorld(sx, sy)
        this.pushOverlay({
          marquee: {
            x1: Math.min(g.startWX, w.x),
            y1: Math.min(g.startWY, w.y),
            x2: Math.max(g.startWX, w.x),
            y2: Math.max(g.startWY, w.y),
          },
        })
        return
      }
      case 'link-press':
        if (passed) g.moved = true
        return
      case 'node': {
        if (!passed && !g.moved) return
        g.moved = true
        this.scheduleDragMove(() => {
          if (this.gesture !== g) return
          const w = this.renderer.toWorld(sx, sy)
          this.pushOverlay(this.nodeDragOverlay(g, w))
        })
        return
      }
      case 'reroute-move': {
        if (!passed && !g.moved) return
        g.moved = true
        this.scheduleDragMove(() => {
          if (this.gesture !== g) return
          const w = this.renderer.toWorld(sx, sy)
          const dx = w.x - g.startWX
          const dy = w.y - g.startWY
          this.pushOverlay({ dragOffsets: new Map(g.rerouteIds.map((id) => [id, { dx, dy }])) })
        })
        return
      }
      case 'boundary-move': {
        if (!passed && !g.moved) return
        g.moved = true
        this.scheduleDragMove(() => {
          if (this.gesture !== g) return
          const w = this.renderer.toWorld(sx, sy)
          const dx = w.x - g.startWX
          const dy = w.y - g.startWY
          this.pushOverlay({ dragOffsets: new Map([[boundarySceneId(g.side), { dx, dy }]]) })
        })
        return
      }
      case 'link': {
        if (passed) g.moved = true
        if (g.framePinPress?.inactive) {
          this.renderer.cancelBeforePaint?.(this.panLink)
          this.pushOverlay({ ghostLinks: [], dropTargets: new Set(), hiddenLinkIds: new Set() })
          return
        }
        const w = this.renderer.toWorld(sx, sy)
        const scene = this.renderer.getScene()
        this.lastLinkMove = e
        const unchecked = this.uncheckedTargets.get(g.dropTargets)
        for (const node of unchecked?.distant ?? []) void this.askReplacements(g, scene, node)
        // Fresh and moved wires reveal the field sockets under the pointer.
        const hovered = hoveredNodeAt(scene, w.x, w.y)?.id
        this.setHover(undefined, hovered, undefined)
        const fanMove = g.moveSource ?? g.boundaryMoveSource
        if (!this.clickWire && g.moved && (e.buttons & (this.activeButtonMask ?? 0)) !== 0) {
          this.linkPanTime ??= performance.now()
          this.renderer.scheduleBeforePaint?.(this.panLink)
        }
        if (fanMove !== undefined) {
          // The cursor drags the shared source end; every sink stays fixed.
          const ghosts: GhostLink[] = fanMove.toEnds.map((t) => ({
            x1: w.x,
            y1: w.y,
            x2: t.x,
            y2: t.y,
            ...(g.anchorTypeName ? { typeName: g.anchorTypeName } : {}),
          }))
          this.pushOverlay({
            ghostLinks: ghosts,
            dropTargets: g.dropTargets,
            ...(g.hideLinkIds !== undefined ? { hiddenLinkIds: g.hideLinkIds } : {}),
          })
          return
        }
        // The same hit test as the drop, so a field's output pin under the
        // pointer takes the wire's end at its center like any output pin.
        const list = this.lineListAt(w, !!this.clickWire)
        const hit = this.frameBindingHit(scene, (list !== undefined ? this.lineListPin(list, g.seeking) : undefined) ?? hitTest(scene, w.x, w.y, this.hitOptions({
          widgetTaps: this.widgetTapHits(scene, g.dropTargets),
          pinRevealed: this.pinRevealed(scene, g.dropTargets),
        })), g)
        if (unchecked !== undefined) {
          const under = (hit.kind === 'pin' || hit.kind === 'widgetTap' ? hit.node : this.nodeOfBodyHit(hit))?.id ?? hovered
          if (under !== undefined) void this.askReplacements(g, scene, under)
          this.lastLinkPoint = w
          this.askAhead(g, scene, w)
        }
        const wire = g
        if (list !== undefined) this.hoveredLine = { nodeId: list.node.id, key: list.line.key, ...(list.row !== undefined ? { listRow: list.row } : {}) }
        else if (hit.kind === 'pin' || hit.kind === 'widgetTap') this.showFoldedLine(hit)
        else this.hoveredLine = undefined
        const explicitPin = hit.kind === 'pin' &&
          (hit.direction === wire.seeking || hit.innerFace && hit.pin.direction === 'in' && wire.fromPort !== undefined) &&
          wire.dropTargets.has(dropTargetKey(hit.node.id, hit.portId, hit.direction))
          ? hit
          : hit.kind === 'widgetTap' && wire.seeking === 'out' &&
            wire.dropTargets.has(dropTargetKey(hit.node.id, hit.pin.portId, 'out', true))
            ? hit
            : undefined
        if (explicitPin) {
          this.renderer.cancelBeforePaint?.(this.panLink)
          this.linkPanTime = undefined
        }
        const rawBodyNode = explicitPin ? undefined : this.nodeOfBodyHit(hit)
        const hitRow = rawBodyNode !== undefined && hit.kind === 'widget' && hit.row.kept === undefined ? hit.row : undefined
        const bodyNode = rawBodyNode && this.bodyDropEligible(wire, scene, rawBodyNode, w, hitRow) ? rawBodyNode : undefined
        const boundaryBody = explicitPin ? undefined : this.boundaryOfBodyHit(hit)
        const boundaryCandidate = boundaryBody ? this.boundaryBodyDropCandidate(wire, scene, boundaryBody) : undefined
        const fieldRow = bodyNode === undefined ? undefined : hitRow
        const closedBox = explicitPin ? undefined : this.closedBoxDropCandidate(wire, scene, hit)
        const nodeCandidate = explicitPin ?? closedBox ?? (bodyNode ? this.bodyDropCandidate(wire, scene, bodyNode, fieldRow) : undefined)
        const candidate = nodeCandidate ?? boundaryCandidate
        const wall = candidate === undefined ? frameWireTarget(scene, hit, w, wire) : undefined
        const dropRow = nodeCandidate && !explicitPin && landsOnRow(nodeCandidate, fieldRow) ? fieldRow : undefined
        this.canvas.style.cursor = fieldRow !== undefined && candidate === undefined ? 'not-allowed' : ''
        if (!bodyNode) {
          wire.bodyCandidateNode = undefined
          wire.bodyCandidateRow = undefined
          wire.bodyCandidate = undefined
        }
        const end = candidate ?? w
        const from = wire.seeking === 'in' ? wire.anchor : end
        const to = wire.seeking === 'in' ? end : wire.anchor
        this.pushOverlay({
          ghostLink: {
            x1: from.x, y1: from.y, x2: to.x, y2: to.y,
            ...(wire.anchorTypeName ? { typeName: wire.anchorTypeName } : {}),
            ...(wire.temporaryPin ? { temporaryPin: wire.temporaryPin } : {}),
          },
          dropTargets: nodeCandidate
            ? new Set([dropTargetKey(nodeCandidate.node.id, nodeCandidate.pin.portId, nodeCandidate.pin.direction, nodeCandidate.pin.widgetTap === true)])
            : boundaryCandidate ? new Set([boundaryTargetKey(boundaryCandidate.bnode.side, boundaryCandidate.item)]) : wire.dropTargets,
          // The field under the pointer shows that it takes the wire; any
          // other body drop outlines the node whose ranked slot it takes.
          ...(bodyNode && dropRow ? { dropRow: { nodeId: bodyNode.id, valueKey: dropRow.valueKey } } : {}),
          ...(bodyNode && nodeCandidate && !dropRow ? { bodyDropNode: bodyNode.id } : {}),
          ...(wall && { bodyDropNode: wall.frame.id }),
          ...(boundaryBody && boundaryCandidate ? { bodyDropNode: boundarySceneId(boundaryBody.side) } : {}),
          // The closed row names the field the wire would reach.
          ...(closedBox && hit.kind === 'section'
            ? { hoveredBox: { nodeId: hit.node.id, boxId: hit.row.sectionId, target: closedBox.pin.label ?? closedBox.portId } }
            : {}),
          ...(wire.hideLinkIds !== undefined ? { hiddenLinkIds: wire.hideLinkIds } : {}),
        })
        return
      }
      case 'widget':
        if (passed && !g.moved) {
          g.moved = true
          if (g.hit.bnode?.side === 'inputs' && g.hit.row.selector !== undefined) {
            this.gesture = {
              kind: 'link',
              anchor: { x: g.hit.bnode.x + g.hit.bnode.layout.width, y: g.hit.bnode.y + g.hit.row.y + g.hit.row.height / 2 },
              seeking: 'in', anchorType: { kind: 'wildcard' },
              boundarySource: { side: 'inputs', item: g.hit.row.inputId, choice: true },
              dropTargets: new Set(), moved: true,
            }
            this.processPointerMove(e)
            return
          }
          const drag = this.numberDragStart(g.hit, e.pointerType)
          if (drag !== undefined) {
            this.gesture = drag
            this.updateNumberDrag(drag, sx, e.shiftKey)
          }
        }
        return
      case 'number-drag':
        this.updateNumberDrag(g, sx, e.shiftKey)
        return
      case 'widget-affordance':
      case 'preview-affordance':
      case 'section':
      case 'line':
      case 'preview-caption':
        if (passed) g.moved = true
        return
      case 'growth':
      case 'button':
      case 'memberRemove':
        // A press that moves away does not add or press: the button stops looking pressed.
        if (passed && !g.moved) {
          g.moved = true
          this.pushOverlay()
        }
        return
      case 'grip': {
        if (!passed && !g.moved) return
        g.moved = true
        if (g.hit.grip.alone === true) return
        this.canvas.style.cursor = 'grabbing'
        const w = this.renderer.toWorld(sx, sy)
        const drop = memberDropAt(g.hit.node, g.hit.grip, w.x, w.y)
        g.index = drop?.index
        this.pushOverlay({
          memberDrag: {
            nodeId: g.hit.node.id, construct: g.hit.grip.construct, member: g.hit.grip.member,
            ...(drop !== undefined ? { line: drop.line } : {}),
          },
        })
        return
      }
      case 'text-scroll':
        g.move(this.renderer.toWorld(sx, sy).y)
        return
      case 'text-box-lines': {
        if (!passed && !g.moved) return
        g.moved = true
        const w = this.renderer.toWorld(sx, sy)
        const step = this.renderer.getDesignTokens().multilineText.lineHeight
        // Whole pixels keep the stored lines short and the node height whole.
        g.lines = clampTextBoxLines(Math.round(g.startLines * step + w.y - g.startWY) / step)
        this.pushOverlay({ textBoxLines: { nodeId: g.nodeId, valueKey: g.valueKey, lines: g.lines } })
        return
      }
      case 'title-press':
        // Dragging a title-bar control moves the node like the rest of the title bar.
        if (!passed) return
        this.pressNode(this.renderer.getScene(), g.node.id, { shiftKey: false, ctrlKey: false, metaKey: false }, g.startWX, g.startWY)
        this.processPointerMove(e)
        return
      case 'resize': {
        if (!passed && !g.moved) return
        g.moved = true
        this.scheduleDragMove(() => {
          if (this.gesture !== g) return
          const w = this.renderer.toWorld(sx, sy)
          const bounds = resizedNodeBounds(
            g.start,
            g.anchorX, g.anchorY, w.x + g.grabOffsetX, w.y + g.grabOffsetY,
            g.handle, g.minW, g.minH,
          )
          this.pushOverlay({ resizePreview: { nodeId: g.nodeId, ...bounds } })
        })
        return
      }
      case 'group': {
        if (!passed && !g.moved) return
        g.moved = true
        this.scheduleDragMove(() => {
          if (this.gesture !== g) return
          const w = this.renderer.toWorld(sx, sy)
          const dx = w.x - g.startWX
          const dy = w.y - g.startWY
          this.pushOverlay(this.groupDragOverlay(g.groupId, dx, dy))
        })
        return
      }
      case 'group-resize': {
        if (!passed && !g.moved) return
        g.moved = true
        this.scheduleDragMove(() => {
          if (this.gesture !== g) return
          const w = this.renderer.toWorld(sx, sy)
          const bounds = resizedNodeBounds(
            g.start,
            g.anchorX, g.anchorY, w.x + g.grabOffsetX, w.y + g.grabOffsetY,
            g.handle, GROUP_MIN_SIZE, GROUP_MIN_SIZE,
          )
          this.pushOverlay({ groupResizeGhost: { groupId: g.groupId, ...bounds } })
        })
        return
      }
    }
  }

  // -- gesture completion ----------------------------------------------------

  private onPointerUp(e: PointerEvent): void {
    this.trackClickMovement(e)
    if (this.clickPress?.pointerId === e.pointerId) this.clickPress = undefined
    if (this.endTouchPointer(e, 'pointerup')) return
    // Only the owning pointer can complete the gesture.
    if (this.activePointerId !== undefined && e.pointerId !== this.activePointerId) return
    if (this.clickWire && !this.clickWire.press) return
    if (this.gesture.kind === 'link' && this.activePointerType === 'mouse') {
      const keepWire = this.clickWire
        ? this.clickWire.press?.panning || this.clickMoved
        : !this.gesture.moved && !this.clickMoved
      if (keepWire) {
        this.clickWire = {}
        this.releaseGesturePointer()
        this.renderer.setViewportGesture(false)
        this.updateNavigationCursor()
        this.processPointerMove(e)
        return
      }
    }
    const { sx, sy } = this.toScreen(e)
    this.commitGesture(
      e.pointerId,
      this.renderer.toWorld(sx, sy),
      e.clientX,
      e.clientY,
      false,
      'pointerup',
    )
  }

  /**
   * Complete the in-flight gesture at world position w: the ordinary
   * pointerup path (which projects the release event through the current
   * viewport), and the completion point for a capture loss that ends a
   * move/resize-family gesture (which supplies the last TRACKED world
   * position, because a lostpointercapture event carries no useful
   * coordinates and the viewport may have changed since the last move).
   * Client coordinates anchor activation popups (editor cards, menus).
   */
  private commitGesture(
    pointerId: number,
    w: { x: number; y: number },
    clientX: number,
    clientY: number,
    requireLegalLinkTarget = false,
    reason: PointerTraceReason = 'pointerup',
  ): void {
    this.flushPendingDragMove()
    const g = this.gesture
    const click = this.clickWire
    if (click && reason !== 'pointerup') {
      this.cancelGesture(reason)
      return
    }
    // After auto-pan the camera, not the user, may have moved a target under
    // the pointer. Never infer a drop from capture loss or platform cancel.
    if (this.linkPanned && (requireLegalLinkTarget || reason === 'pointercancel-release' ||
        this.canvas.ownerDocument.elementFromPoint(clientX, clientY) !== this.canvas)) {
      this.cancelGesture(reason === 'lostpointercapture-commit' ? 'lostpointercapture-cancel' : 'pointercancel-cancel')
      return
    }
    const gestureGraphId = this.gestureGraphId
    if (!click) this.clearGesture()
    this.renderer.setViewportGesture(false)
    this.releaseGesturePointer(pointerId)
    this.updateNavigationCursor()
    if (g.kind === 'idle') return
    const scene = this.renderer.getScene(g.kind === 'group' || (g.kind === 'node' && g.groupIds.length > 0))
    // Belt-and-braces behind the scene-replacement hook: captured ids must
    // never commit into a graph other than the one they were captured on.
    if (g.kind !== 'pan' && gestureGraphId !== undefined && scene.graphId !== gestureGraphId) {
      if (click) this.clearGesture()
      this.pointerTrace.recordGesture(g.kind, 'cancel', 'scene-replaced')
      this.pushOverlay()
      return
    }

    if (g.kind !== 'link') this.pointerTrace.recordGesture(g.kind, 'commit', reason)

    switch (g.kind) {
      case 'pan':
        if (!g.moved && g.keepSelection !== true) this.setSelection([])
        return
      case 'link-press':
        if (!g.moved && g.linkId !== undefined) {
          const link = scene.links.find((candidate) => candidate.id === g.linkId)
          if (link === undefined) return
          if (!g.modified && g.midpoint && link.hidden !== true && link.netId === undefined)
            this.host.onLinkDoubleClick?.(linkMenuContext(link, w), clientX, clientY)
          else this.host.onLinkClick?.(link, clientX, clientY)
        }
        return
      case 'marquee': {
        if (!g.moved) {
          // Motionless empty click: clear (Shift-click on empty keeps).
          if (!g.additive) this.setSelection([])
          this.pushOverlay()
          return
        }
        const x1 = Math.min(g.startWX, w.x)
        const y1 = Math.min(g.startWY, w.y)
        const x2 = Math.max(g.startWX, w.x)
        const y2 = Math.max(g.startWY, w.y)
        const overlaps = (bx: number, by: number, bw: number, bh: number): boolean =>
          bx < x2 && bx + bw > x1 && by < y2 && by + bh > y1
        const nodes = scene.nodes.filter((n) => overlaps(n.x, n.y, n.layout.width, n.layout.height)).map((n) => n.id)
        const boundaries = scene.boundaryNodes.filter((n) => {
          const cx = n.x + n.layout.width / 2
          const cy = n.y + n.layout.height / 2
          return cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2
        }).map((n) => boundarySceneId(n.side))
        const reroutes = scene.reroutes.filter((r) => r.x >= x1 && r.x <= x2 && r.y >= y1 && r.y <= y2).map((r) => r.id)
        const netViews = scene.netStubs.filter((stub) => overlaps(stub.x, stub.y, stub.width, stub.height)).map((stub) => stub.id)
        const groups = scene.groups.filter((group) => {
          const cx = group.x + group.width / 2
          const cy = group.y + group.height / 2
          return cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2
        }).map((group) => group.id)
        if (g.additive) {
          this.setSelection(
            [...this.selection, ...nodes, ...boundaries],
            this.linkSelection,
            [...this.rerouteSelection, ...reroutes],
            [...this.groupSelection, ...groups],
            [...this.netViewSelection, ...netViews],
          )
        } else {
          this.setSelection([...nodes, ...boundaries], [], reroutes, groups, netViews)
        }
        return
      }
      case 'widget':
        this.pushOverlay()
        if (!g.moved) {
          if (g.hit.row.inert) return
          if (g.hit.shapeChain) {
            this.toggleShapePair(g.hit.node.id, g.hit.row.inputId)
            return
          }
          // Boundary bindings on a DynamicCombo row forward the construct, not a
          // value: the row stays the occurrence-local editor (edits route to
          // the owning instance), so only real links make it inert.
          if (this.subgraphMarkContains(g.hit)) {
            this.host.onSubgraphMarkActivate?.(g.hit.row.subgraphMark!.item)
            return
          }
          if (g.hit.row.readOnly && g.hit.row.familyOwner !== undefined) return
          const bindingOk = (link: SceneLink) => link.drivesValue !== false && (g.hit.row.selector === undefined || link.boundary !== true)
          const connected = Object.hasOwn(g.hit.bnode?.fields?.wired ?? {}, g.hit.row.valueKey) || scene.links.some(
            (link) => bindingOk(link) && link.to.kind === 'port' && link.to.node === g.hit.node.id && link.to.port === g.hit.row.inputId,
          )
          // Folding changes the view, not the value the wire supplies.
          if (connected) {
            if (IN_NODE_EDITORS[g.hit.row.viewId] !== undefined) this.host.onWidgetActivate?.(g.hit, clientX, clientY)
            else this.host.onWiredWidgetActivate?.(g.hit)
            return
          }
          const row = g.hit.row
          if (row.readOnly || row.disabled) {
            this.host.onWidgetActivate?.(g.hit, clientX, clientY)
            return
          }
          // Paint and interaction share the same row-local chip rectangle;
          // the rightmost numeric stepper remains outside it.
          if (row.controllerMode !== undefined && this.controllerChipContains(g.hit)) {
            this.host.onControllerActivate?.(g.hit, clientX, clientY)
            return
          }
          const direction = this.stepDirection(g.hit)
          if (direction !== 0) {
            const current = this.numberRowValue(g.hit)
            if (current !== undefined) {
              // Shared with controller advancement (core numeric-step): the
              // stepper and queue-time advancement must not drift.
              const constraints = numericStepConstraints({ widgetType: row.spec.widgetType, options: row.spec.options ?? {} })
              this.host.dispatch(rowValueCommand(row, scene.graphId, g.hit.node.id, stepNumericValue(current, direction, constraints)))
            }
            // A numeric edge zone is an independent control even if an
            // unknown extension kind cannot resolve a starting value. It
            // never falls through and opens the body editor.
            return
          }
          this.host.onWidgetActivate?.(g.hit, clientX, clientY)
        }
        return
      case 'number-drag': {
        this.renderer.setRowDrag(undefined)
        this.pushOverlay()
        // A drag that ends where it began stores nothing and leaves no undo step.
        if (String(g.value) === String(g.start)) return
        const row = g.hit.row
        const precision = row.spec.options['precision']
        if (row.spec.options['display'] === 'slider' && typeof g.value === 'number'
          && typeof precision === 'number' && Number.isInteger(precision) && precision >= 0 && precision <= 100) {
          const constraints = numericStepConstraints(row.spec)
          if (!constraints.integer && Number.isFinite(constraints.min) && Number.isFinite(constraints.max) && constraints.max > constraints.min) {
            const rounded = precision === 0 ? Math.round(g.value) : Number(g.value.toFixed(precision))
            g.value = Math.min(constraints.max, Math.max(constraints.min, rounded))
          }
        }
        if (String(g.value) === String(g.start)) return
        this.host.dispatch(rowValueCommand(g.hit.row, scene.graphId, g.hit.node.id, g.value))
        return
      }
      case 'widget-affordance':
        this.pushOverlay()
        const affordance = this.renderer.getLensCapabilities().widgetRowAffordance?.(g.hit.node, g.hit.row)
        if (!g.moved && affordance !== undefined && affordance.disabled !== true) {
          this.host.onWidgetRowAffordanceActivate?.(g.hit)
        }
        return
      case 'title-press':
        this.pushOverlay()
        if (g.badge !== undefined) this.host.onBadgeClick?.(g.badge.node, g.badge.badge, g.badge.rect)
        else this.toggleMinimized(scene, g.node)
        return
      case 'preview-affordance': {
        this.pushOverlay()
        const affordance = this.renderer.getLensCapabilities().previewSurfaceAffordance?.(g.node)
        if (!g.moved && affordance !== undefined && affordance.disabled !== true) {
          this.host.onPreviewSurfaceAffordanceActivate?.(g.node)
        }
        return
      }
      case 'preview-caption':
        this.pushOverlay()
        if (!g.moved) {
          const view = this.host.nodeView?.(g.node)
          if (this.host.nodeView && !view) return
          const folded = !view ? previewFoldedOf(g.node)
            : view.collapsed === true ? view.minimizedPreviewOpen !== true : view.previewFolded ?? previewFoldedOf(g.node)
          this.host.dispatch({
            command: 'view.setPreviewFolded',
            params: { graphId: scene.graphId, nodeId: g.node.id, folded: !folded },
          })
        }
        return
      case 'section':
        this.pushOverlay()
        if (!g.moved) {
          if (this.sectionMarkContains(g.hit, w.x, w.y)) {
            this.host.onSubgraphMarkActivate?.(g.hit.row.subgraphMark!.item)
            return
          }
          const view = this.host.nodeView?.(g.hit.node, g.hit.bnode !== undefined)
          if (this.host.nodeView && !view) return
          const collapsed = !view ? g.hit.row.collapsed
            : view.sections?.[g.hit.row.sectionId]?.collapsed ?? g.hit.row.collapsedByDefault === true
          this.host.dispatch({
            command: 'view.setSectionCollapsed',
            params: {
              graphId: scene.graphId,
              ...(g.hit.bnode !== undefined ? { inputsPanel: true } : { nodeId: g.hit.node.id }),
              sectionId: g.hit.row.sectionId,
              collapsed: !collapsed,
            },
          })
        }
        return
      case 'line':
        this.hoveredLine = undefined
        this.pushOverlay()
        if (!g.moved) {
          const view = this.host.nodeView?.(g.hit.node)
          if (this.host.nodeView && !view) return
          const folded = view ? view.lines?.[g.hit.line.key]?.folded ?? true : g.hit.line.folded
          this.host.dispatch({
            command: 'view.setLineFolded',
            params: { graphId: scene.graphId, nodeId: g.hit.node.id, lineKey: g.hit.line.key, folded: !folded },
          })
        }
        return
      case 'grip':
        this.pushOverlay()
        if (g.index !== undefined) {
          this.host.dispatch({
            command: 'dynamic.moveMember',
            params: {
              graphId: g.hit.grip.owner?.graphId ?? scene.graphId,
              nodeId: g.hit.grip.owner?.nodeId ?? g.hit.node.id,
              construct: g.hit.grip.owner?.construct ?? g.hit.grip.construct,
              member: g.hit.grip.ownerMember ?? g.hit.grip.member,
              index: Math.max(0, g.index - (g.hit.grip.ownerOffset ?? 0)),
            },
          })
        }
        return
      case 'growth':
        // Click-to-add: persist the offered member (plus min-fill siblings)
        // so its inner families elaborate - the affordance for a nested-only
        // template whose ghost has no slot to connect or edit.
        this.pushOverlay()
        if (!g.moved) {
          this.host.dispatch({
            command: 'dynamic.materialize',
            params: {
              graphId: g.hit.row.editOwner?.graphId ?? scene.graphId,
              nodeId: g.hit.row.editOwner?.nodeId ?? g.hit.node.id,
              frames: g.hit.row.frames.map((f) => ({ ...f, members: [...f.members] })),
            },
          })
        }
        return
      case 'button':
        this.pushOverlay()
        if (!g.moved) this.host.onButtonActivate?.(g.hit, clientX, clientY)
        return
      case 'memberRemove':
        this.pushOverlay()
        if (!g.moved) this.host.onMemberRemove?.(g.hit)
        return
      case 'node': {
        if (!g.moved) {
          this.pushOverlay()
          return
        }
        if (g.groupIds.length > 0) Object.assign(g,
          this.selectionMoveGesture(scene, g.startWX, g.startWY), { moved: g.moved })
        if (
          g.nodeIds.length > 0 || g.rerouteIds.length > 0 ||
          g.boundarySides.length > 0 || g.groupIds.length > 0 || g.netViewIds.length > 0
        ) {
          const dx = w.x - g.startWX
          const dy = w.y - g.startWY
          // Round to 0.01 world units: screen->world transforms produce
          // float noise that would otherwise pollute the serialized document.
          const snap = (v: number) => Math.round(v * 100) / 100
          const positions: Record<string, { x: number; y: number }> = {}
          for (const id of g.nodeIds) {
            const node = scene.nodes.find((n) => n.id === id)
            if (node) positions[id] = { x: snap(node.x + dx), y: snap(node.y + dy + (node.frame?.stripHeight ?? 0) + (node.frame?.headerExtra ?? 0)) }
          }
          const moved = <T extends { id: string; x: number; y: number }>(items: readonly T[], ids: readonly string[]) => {
            const out: Record<string, { x: number; y: number }> = {}
            for (const id of ids) {
              const item = items.find((candidate) => candidate.id === id)
              if (item) out[id] = { x: snap(item.x + dx), y: snap(item.y + dy) }
            }
            return out
          }
          const reroutes = moved(scene.reroutes, g.rerouteIds)
          const netViews = g.netViewIds.flatMap((id) => {
            const stub = scene.netStubs.find((candidate) => candidate.id === id)
            if (stub === undefined) return []
            const position = { x: snap(stub.x + dx), y: snap(stub.y + dy) }
            return [{
              netId: stub.netId,
              role: stub.role,
              ...(scene.nodes.find((node) => node.id === stub.nodeId)?.source === undefined ? {} : { node: stub.nodeId }),
              ...(stub.role === 'sink' ? {
                to: { node: stub.nodeId, port: stub.portId },
              } : {}),
              position,
            }]
          })
          const groups = Object.fromEntries(g.groupIds.flatMap((id) => {
            const group = scene.groups.find((candidate) => candidate.id === id)
            return group ? [[id, { x: snap(group.x + dx), y: snap(group.y + dy) }]] : []
          }))
          const boundary: Partial<Record<'inputs' | 'outputs', { x: number; y: number }>> = {}
          for (const side of g.boundarySides) {
            const node = scene.boundaryNodes.find((candidate) => candidate.side === side)
            if (node) boundary[side] = { x: snap(node.x + dx), y: snap(node.y + dy) }
          }
          const kindCount = [positions, reroutes, boundary, groups].filter((map) => Object.keys(map).length > 0).length + (netViews.length > 0 ? 1 : 0)
          const boundaryEntries = Object.entries(boundary) as ['inputs' | 'outputs', { x: number; y: number }][]
          const soloBoundary = boundaryEntries.length === 1 ? boundaryEntries[0] : undefined
          const onlyNodes = Object.keys(positions).length > 0 &&
            [reroutes, boundary, groups].every((map) => Object.keys(map).length === 0) && netViews.length === 0
          if (kindCount === 0) {
            // Every captured id vanished during the drag (same-graph rebuild
            // deleted them): there is nothing to move, so dispatch nothing.
            this.pushOverlay()
            return
          }
          this.host.dispatch(
            kindCount === 1 && soloBoundary
              ? {
                  command: 'view.moveBoundaryNode',
                  params: { graphId: scene.graphId, side: soloBoundary[0], position: soloBoundary[1] },
                }
              : Object.keys(positions).length > 0 && scene.nodes.some((node) => node.frame !== undefined)
                ? { command: 'node.drop', params: { graphId: scene.graphId, positions, point: w,
                    ...(Object.keys(reroutes).length ? { reroutes } : {}),
                    ...(Object.keys(groups).length ? { groups } : {}),
                    ...(Object.keys(boundary).length ? { boundary } : {}),
                    ...(netViews.length ? { netViews } : {}),
                  } }
              : !onlyNodes
              ? {
                  command: 'selection.move',
                  params: {
                    graphId: scene.graphId,
                    nodes: positions,
                    ...(Object.keys(reroutes).length ? { reroutes } : {}),
                    ...(Object.keys(boundary).length ? { boundary } : {}),
                    ...(Object.keys(groups).length ? { groups } : {}),
                    ...(netViews.length ? { netViews } : {}),
                  },
                }
              : scene.nodes.some((node) => node.frame !== undefined)
                ? { command: 'node.drop', params: { graphId: scene.graphId, positions, point: w } }
                : { command: 'node.move', params: { graphId: scene.graphId, positions } },
          )
        }
        this.pushOverlay() // drop transient offsets; scene rebuild follows commit
        return
      }
      case 'reroute-move': {
        if (g.moved && g.rerouteIds.length > 0) {
          const dx = w.x - g.startWX
          const dy = w.y - g.startWY
          const snap = (v: number) => Math.round(v * 100) / 100
          const positions: Record<string, { x: number; y: number }> = {}
          for (const id of g.rerouteIds) {
            const r = scene.reroutes.find((sr) => sr.id === id)
            if (r) positions[id] = { x: snap(r.x + dx), y: snap(r.y + dy) }
          }
          // ONE undoable command for the whole drag, however many dots moved.
          // Nothing survived a mid-drag rebuild: nothing to move, no dispatch.
          if (Object.keys(positions).length > 0)
            this.host.dispatch({
              command: 'reroute.move',
              params: { graphId: scene.graphId, positions },
            })
        }
        this.pushOverlay() // drop transient offsets; scene rebuild follows commit
        return
      }
      case 'boundary-move': {
        if (!g.moved && g.rowItem !== undefined) this.host.onBoundaryRowSelect?.(g.side, g.rowItem)
        if (g.moved) {
          const bnode = scene.boundaryNodes.find((b) => b.side === g.side)
          if (bnode) {
            const snap = (v: number) => Math.round(v * 100) / 100
            this.host.dispatch({
              command: 'view.moveBoundaryNode',
              params: {
                graphId: scene.graphId,
                side: g.side,
                position: { x: snap(bnode.x + (w.x - g.startWX)), y: snap(bnode.y + (w.y - g.startWY)) },
              },
            })
          }
        }
        this.pushOverlay() // drop transient offsets; scene rebuild follows commit
        return
      }
      case 'link': {
        if (click) delete click.press
        const finish = (): void => {
          const allowEmptyMoveSourceDisconnect =
            !click && (reason === 'pointerup' || reason === 'synthetic-buttons0' || reason === 'mouseup-fallback')
          const strictRejected = this.completeLink(g, scene, w, !!click || requireLegalLinkTarget, allowEmptyMoveSourceDisconnect) === false
          if (click) {
            if (strictRejected) {
              if (this.lastLinkMove) this.processPointerMove(this.lastLinkMove)
              return
            }
            this.clearGesture()
          }
          if (strictRejected) {
            this.pointerTrace.recordGesture(
              g.kind,
              'cancel',
              reason === 'pointercancel-strict-commit'
                ? 'pointercancel-cancel'
                : 'lostpointercapture-cancel',
            )
          } else this.pointerTrace.recordGesture(g.kind, 'commit', reason)
          this.idlePointer = { clientX, clientY }
          this.refreshHover()
          this.pushOverlay()
        }
        // A wire released on a socket that is still being asked about lands once the answer is in.
        const under = this.uncheckedTargets.has(g.dropTargets) ? this.nodeUnderWire(g, scene, w) : undefined
        const asking = under === undefined ? undefined : this.askReplacements(g, scene, under)
        if (asking === undefined) finish()
        else void asking.then(() => {
          // A newer click or Escape supersedes a pending socket check.
          if ((click ? this.clickWire === click : this.gesture.kind === 'idle') && this.renderer.getScene() === scene) finish()
          else this.pointerTrace.recordGesture(g.kind, 'cancel', 'scene-replaced')
        })
        return
      }
      case 'text-scroll':
        g.move(w.y)
        return
      case 'text-box-lines':
        if (g.moved) {
          this.textBoxFit = undefined
          this.commitTextBoxLines(scene, g.nodeId, g.valueKey, g.lines)
        }
        this.idlePointer = { clientX, clientY }
        this.refreshHover()
        this.pushOverlay() // drop the preview; scene rebuild follows commit
        return
      case 'resize': {
        // Same-graph rebuilds mid-drag keep the gesture alive, so the node
        // may have been deleted underneath it: commit only if it survived
        // (matching how move commits skip vanished ids).
        const node = scene.nodes.find((n) => n.id === g.nodeId)
        if (g.moved && node) {
          // Round to whole world units: manual sizes are user-visible document
          // state and sub-pixel float noise has no meaning there.
          const bounds = resizedNodeBounds(
            g.start,
            g.anchorX, g.anchorY, w.x + g.grabOffsetX, w.y + g.grabOffsetY,
            g.handle, g.minW, g.minH,
          )
          const width = Math.round(bounds.width)
          const visibleHeight = Math.round(bounds.height)
          const height = Math.round(bounds.height - g.heightOffset)
          // Derive the moving-side position from the captured edge and the
          // rounded size. The persisted opposite edge is therefore exactly
          // the captured world anchor, without feeding layout float noise
          // into the node position.
          const x = g.handle.includes('w') ? g.anchorX - width : g.anchorX
          const y = g.handle.includes('n') ? g.anchorY - visibleHeight : g.anchorY
          // The preview absorbs any change in the body's measured height,
          // keeping the captured outer bounds when controls unwrap mid-drag.
          const previewHeight = node.layout.preview === undefined ? undefined
            : node.layout.preview.height - (node.layout.resizeHeightOffset ?? 0) + visibleHeight - node.layout.height
          this.host.dispatch({
            command: 'view.setNodeSize',
            params: { graphId: scene.graphId, nodeId: g.nodeId, size: { width, height }, position: { x, y },
              ...(previewHeight === undefined ? {} : { previewHeight: Math.max(1, Math.round(previewHeight)) }) },
          })
        }
        this.idlePointer = { clientX, clientY }
        this.refreshHover()
        this.pushOverlay() // drop the preview; scene rebuild follows commit
        return
      }
      case 'group': {
        if (g.moved) {
          const group = scene.groups.find((sg) => sg.id === g.groupId)
          if (group) {
            const dx = w.x - g.startWX
            const dy = w.y - g.startWY
            const snap = (v: number) => Math.round(v * 100) / 100
            const positions: Record<string, { x: number; y: number }> = {}
            const reroutes: Record<string, { x: number; y: number }> = {}
            const boundary: Partial<Record<'inputs' | 'outputs', { x: number; y: number }>> = {}
            const groups: Record<string, { x: number; y: number }> = {}
            for (const id of nodesInGroup(scene, group)) {
              const node = scene.nodes.find((n) => n.id === id)
              if (node) positions[id] = { x: snap(node.x + dx), y: snap(node.y + dy) }
            }
            for (const id of reroutesInGroup(scene, group)) {
              const reroute = scene.reroutes.find((r) => r.id === id)
              if (reroute) reroutes[id] = { x: snap(reroute.x + dx), y: snap(reroute.y + dy) }
            }
            for (const id of groupsInGroup(scene, group)) {
              const child = scene.groups.find((item) => item.id === id)
              if (child) groups[id] = { x: snap(child.x + dx), y: snap(child.y + dy) }
            }
            for (const side of boundaryNodesInGroup(scene, group)) {
              const node = scene.boundaryNodes.find((b) => b.side === side)
              if (node) boundary[side] = { x: snap(node.x + dx), y: snap(node.y + dy) }
            }
            // ONE undoable command: the rectangle plus every item it carried.
            this.host.dispatch({
              command: 'view.moveGroup',
              params: {
                graphId: scene.graphId,
                groupId: g.groupId,
                bounds: { x: snap(group.x + dx), y: snap(group.y + dy) },
                positions,
                ...(Object.keys(groups).length ? { groups } : {}),
                ...(Object.keys(reroutes).length ? { reroutes } : {}),
                ...(Object.keys(boundary).length ? { boundary } : {}),
              },
            })
          }
        }
        this.pushOverlay() // drop transient offsets; scene rebuild follows commit
        return
      }
      case 'group-resize': {
        if (g.moved) {
          const group = scene.groups.find((sg) => sg.id === g.groupId)
          if (group) {
            const resized = resizedNodeBounds(
              g.start,
              g.anchorX, g.anchorY, w.x + g.grabOffsetX, w.y + g.grabOffsetY,
              g.handle, GROUP_MIN_SIZE, GROUP_MIN_SIZE,
            )
            const width = Math.round(resized.width)
            const height = Math.round(resized.height)
            const x = g.handle.includes('w') ? g.anchorX - width : g.anchorX
            const y = g.handle.includes('n') ? g.anchorY - height : g.anchorY
            this.host.dispatch({
              command: 'view.setGroupBounds',
              params: {
                graphId: scene.graphId,
                groupId: g.groupId,
                bounds: { x, y, width, height },
              },
            })
          }
        }
        this.pushOverlay() // drop the ghost; scene rebuild follows commit
        return
      }
    }
  }

  private wallFaceAt(g: Extract<Gesture, { kind: 'link' }>, scene: Scene, point: { x: number; y: number }): Extract<Gesture, { kind: 'link' }> {
    const press = g.framePinPress
    if (press === undefined) return g
    const { hit, shift, alt } = press
    const inward = point.x > hit.node.x && point.x < hit.node.x + hit.node.layout.width &&
      point.y > hit.node.y + hit.node.layout.headerHeight && point.y < hit.node.y + hit.node.layout.height
    if (press.inward === inward) return g
    let next: Gesture | undefined
    if (!shift && !alt && (hit.direction === 'in' ? !inward : inward)) {
      const link = scene.links.find((link) => link.to.kind === 'port' &&
        link.to.node === hit.node.id && link.to.port === hit.portId && (link.boundary === true) === inward)
      if (link !== undefined) {
        next = this.beginRewire(scene, link)
        if (inward && next.kind === 'link') next = { ...next, frameOutputLinkId: link.id,
          dropTargets: this.compatibleTargets(scene, next.anchorType, 'in',
            'node' in link.from ? link.from.node : '', undefined, false, hit.node.id),
        }
      }
    } else {
      const face = inward ? { ...hit, innerFace: true, type: hit.pin.innerType ?? hit.type,
        direction: hit.direction === 'in' ? 'out' as const : 'in' as const } : hit
      next = this.beginLinkGesture(scene, face, shift, alt)
    }
    return { ...(next?.kind === 'link' ? next : { kind: 'link' as const, anchor: { x: hit.x, y: hit.y },
      seeking: 'in' as const, anchorType: hit.type, dropTargets: new Set<string>() }),
      moved: g.moved, framePinPress: { ...press, inward, inactive: next?.kind !== 'link' },
    }
  }

  private frameBindingHit(scene: Scene, hit: Hit, g: Extract<Gesture, { kind: 'link' }>): Hit {
    if (hit.kind !== 'pin' || hit.node.frame === undefined || hit.pin.innerX !== undefined || hit.node.regionKind !== undefined) return hit
    const fixed = g.intoPort ?? g.fromPort ?? g.fromTap
    if (fixed === undefined || scene.nodes.find((node) => node.id === fixed.node)?.source?.frameId !== hit.node.id) return hit
    return { ...hit, innerFace: true, direction: hit.pin.direction === 'in' ? 'out' : 'in', type: hit.pin.innerType ?? hit.type }
  }

  private restoreBoundaryInput(scene: Scene, item: string | undefined, end: BoundaryEndpointJson, frame?: SceneNode, pin?: WireDropPin): boolean {
    if (!('port' in end)) return false
    const occurrence = frame?.frame?.occurrence ?? scene.occurrence
    const source = scene.nodes.find((node) => node.id === end.node)?.source
    const node = frame === undefined ? end.node : source?.nodeId
    const identity = occurrence?.suppressedInputs?.find((identity) => {
      const leg = identity.route.at(-1)
      return leg !== undefined && (item === undefined || leg.boundaryId === item) && leg.binding.node === node && leg.binding.port === end.port
    })
    if (identity !== undefined && occurrence !== undefined) {
      this.host.dispatchOccurrenceMutation?.({ kind: 'restore', owner: occurrence.owner, bodyGraph: occurrence.bodyGraph, link: identity }, pin)
      return true
    }
    return scene.links.some((link) => link.boundary && link.hidden !== true &&
      (link.to.kind === 'port' && link.to.node === end.node && link.to.port === end.port ||
        link.boundaryBinding?.kind === 'port' && link.boundaryBinding.node === node && link.boundaryBinding.port === end.port) &&
      (frame === undefined ? link.from.kind === 'boundary' && (item === undefined || link.from.item === item)
        : link.from.kind === 'port' && link.from.node === frame.id && (item === undefined || link.from.port === item)))
  }

  private specializeBoundaryInput(scene: Scene, item: string | undefined, end: BoundaryEndpointJson, frame?: SceneNode): CommandInvocation[] {
    if (item === undefined || !('port' in end)) return []
    const node = scene.nodes.find((node) => node.id === end.node)
    const slot = node?.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === end.port)?.dynamicSlot
    if (node === undefined || slot === undefined) return []
    const type = scene.links.find((link) => frame === undefined
      ? link.from.kind === 'boundary' && link.from.side === 'inputs' && link.from.item === item
      : link.from.kind === 'port' && link.from.node === frame.id && link.from.port === item)?.fromType
    if (type === undefined) return []
    const variant = autoSpecialization(type, slot.variants, slot.selected)
    return variant === undefined ? [] : [slotSpecialization(scene, node, slot, variant)]
  }

  private completeLink(
    g: Extract<Gesture, { kind: 'link' }>,
    scene: Scene,
    w: { x: number; y: number },
    requireLegalTarget = false,
    allowEmptyMoveSourceDisconnect = false,
    selectedPin?: PinHit,
  ): false | void {
    g = this.wallFaceAt(g, scene, w)
    if (g.framePinPress?.inactive) return false
    // ONE hitTest resolves the drop with the SAME priority as hover (pins
    // and node bodies beat reroute dots): a junction hidden behind a node
    // can never silently steal a drop aimed at the visible surface.
    const list = this.lineListAt(w)
    this.setHover(undefined, hoveredNodeAt(scene, w.x, w.y)?.id, undefined)
    const rawHit = this.frameBindingHit(scene, selectedPin ?? (list !== undefined ? this.lineListPin(list, g.seeking) : undefined) ?? hitTest(scene, w.x, w.y, this.hitOptions({
      widgetTaps: this.widgetTapHits(scene, g.dropTargets),
      pinRevealed: this.pinRevealed(scene, g.dropTargets),
    })), g)
    if (g.boundarySource?.choice === true) {
      if (rawHit.kind === 'widget' && rawHit.bnode === undefined && rawHit.row.selector !== undefined &&
          (rawHit.node.source === undefined || rawHit.node.source.graphId === scene.graphId)) {
        this.host.dispatch({ command: 'boundary.addBinding', params: {
          graphId: scene.graphId, itemId: g.boundarySource.item!,
          node: sceneNodeTarget(scene, rawHit.node).nodeId, port: rawHit.row.selector.construct,
        } })
      } else return false
      return
    }
    if (selectedPin === undefined && list?.row === undefined &&
        ((rawHit.kind === 'pin' && rawHit.direction === g.seeking) || (rawHit.kind === 'widgetTap' && g.seeking === 'out')) &&
        this.showFoldedLine(rawHit)) {
      if (this.clickWire) return false
      this.lineDrop = g
      return
    }
    this.hoveredLine = undefined
    this.canvas.style.cursor = ''
    // Explicit pin hit-testing always wins. Only otherwise may a regular
    // node surface resolve to its cached ranked slot. Boundary pseudo-nodes
    // retain their specialized explicit-pin behavior.
    const rawBodyNode = rawHit.kind === 'pin' ? undefined : this.nodeOfBodyHit(rawHit)
    const hitRow = rawBodyNode !== undefined && rawHit.kind === 'widget' && rawHit.row.kept === undefined ? rawHit.row : undefined
    const bodyNode = rawBodyNode && this.bodyDropEligible(g, scene, rawBodyNode, w, hitRow) ? rawBodyNode : undefined
    if (!bodyNode) {
      g.bodyCandidateNode = undefined
      g.bodyCandidateRow = undefined
      g.bodyCandidate = undefined
    }
    const boundaryBody = this.boundaryOfBodyHit(rawHit)
    const fieldRow = bodyNode === undefined ? undefined : hitRow
    const hit: Hit = boundaryBody
      ? (this.boundaryBodyDropCandidate(g, scene, boundaryBody) ?? rawHit)
      : this.closedBoxDropCandidate(g, scene, rawHit) ??
        (bodyNode ? (this.bodyDropCandidate(g, scene, bodyNode, fieldRow) ?? rawHit) : rawHit)
    const rerouteLegal = hit.kind === 'reroute' && g.dropTargets.has(rerouteTargetKey(hit.reroute.id))
    const pinLegal =
      hit.kind === 'pin' &&
      (hit.direction === g.seeking || hit.innerFace && hit.pin.direction === 'in' && g.fromPort !== undefined) &&
      g.dropTargets.has(dropTargetKey(hit.node.id, hit.portId, hit.direction))
    const tapLegal = hit.kind === 'widgetTap' && g.seeking === 'out' &&
      g.dropTargets.has(dropTargetKey(hit.node.id, hit.pin.portId, 'out', true))

    /** Where the dragged end landed, as a STRUCTURAL link endpoint (or nowhere legal). */
    const regionIndexLegal = hit.kind === 'boundary-pin' && hit.regionIndex === true &&
      g.seeking === 'out' && g.dropTargets.has(boundaryTargetKey(hit.bnode.side, hit.item))
    const regionUntilLegal = hit.kind === 'boundary-pin' && hit.regionUntil === true &&
      g.seeking === 'in' && g.dropTargets.has(boundaryTargetKey(hit.bnode.side, hit.item))
    const dropEnd = regionUntilLegal
      ? { node: '$region', port: 'until' }
      : regionIndexLegal
      ? { node: '$region', port: 'index' }
      : rerouteLegal
        ? { reroute: hit.reroute.id }
      : pinLegal
        ? pinEndpoint(hit.node.id, hit.pin)
        : tapLegal
          ? { node: hit.node.id, tap: hit.input }
          : undefined
    // A drop on a synthetic (ghost/min-fill) pin materializes in the same batch.
    const dropMaterialize = pinLegal ? pinMaterialize(hit.node.id, hit.pin) : undefined
    const boundaryLegal =
      hit.kind === 'boundary-pin' && hit.regionIndex !== true && hit.regionUntil !== true && g.dropTargets.has(boundaryTargetKey(hit.bnode.side, hit.item))
    if (requireLegalTarget && dropEnd === undefined && !boundaryLegal) return false
    const previousSource = g.rewireLinkId === undefined ? undefined : scene.links.find((link) => link.id === g.rewireLinkId)?.from
    const sourceNodeId = g.fromPort?.node ?? g.fromTap?.node ?? g.netRewire?.source?.node ??
      (previousSource !== undefined && 'node' in previousSource ? previousSource.node : undefined)
    const sourceNode = g.seeking === 'out' && (hit.kind === 'pin' || hit.kind === 'widgetTap') ? hit.node
      : scene.nodes.find((node) => node.id === sourceNodeId)
    const receiverNode = g.seeking === 'in' && hit.kind === 'pin' ? hit.node
      : scene.nodes.find((node) => node.id === g.intoPort?.node)
    const receiverPin = g.seeking === 'in' && hit.kind === 'pin' ? hit.pin
      : receiverNode?.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === g.intoPort?.port)
    const sourceBoundary = g.seeking === 'out' && hit.kind === 'boundary-pin' ? hit.bnode
      : g.boundaryRewire !== undefined ? scene.boundaryNodes.find((node) => node.side === 'inputs')
      : g.boundarySource?.side === 'inputs' || previousSource?.kind === 'boundary' && previousSource.side === 'inputs'
        ? scene.boundaryNodes.find((node) => node.side === 'inputs') : undefined
    const receiverBoundary = g.seeking === 'in' && hit.kind === 'boundary-pin' ? hit.bnode
      : g.boundarySource?.side === 'outputs' ? scene.boundaryNodes.find((node) => node.side === 'outputs') : undefined
    const boundaryReceiverPin = receiverBoundary?.layout.pins.find((candidate) => candidate.portId ===
      (g.seeking === 'in' && hit.kind === 'boundary-pin' ? hit.item : g.boundarySource?.item))
    const sourceName = sourceNode?.layout.title ?? sourceBoundary?.layout.title
    const receiverName = receiverNode?.layout.title ?? receiverBoundary?.layout.title
    const inputName = receiverPin?.label ?? boundaryReceiverPin?.label
    const names = {
      ...(sourceName === undefined ? {} : { sourceName }),
      ...(receiverName === undefined ? {} : { receiverName }),
      ...(inputName === undefined ? {} : { inputName }),
      ...(receiverNode?.source === undefined ? {} : { receiverInstancePath: receiverNode.source.instancePath }),
      ...(receiverNode === undefined ? {} : { receiver: {
        graphId: sceneNodeTarget(scene, receiverNode).graphId, nodeId: sceneNodeTarget(scene, receiverNode).nodeId,
        ...(receiverPin === undefined ? {} : { portId: receiverPin.portId, direction: 'input' as const }),
      } }),
    }
    const pin: WireDropPin | undefined = hit.kind === 'pin' || hit.kind === 'widgetTap'
      ? { ...names, nodeId: hit.node.id, x: hit.x, y: hit.y, nodeTop: hit.node.y, nodeBottom: hit.node.y + hit.node.layout.height }
      : hit.kind === 'boundary-pin'
        ? { ...names, x: hit.x, y: hit.y, nodeTop: hit.bnode.y, nodeBottom: hit.bnode.y + hit.bnode.layout.height }
        : undefined
    if (g.moved && pin !== undefined && dropEnd === undefined && !boundaryLegal) {
      if (g.fromTap !== undefined && hit.kind === 'boundary-pin' && hit.bnode.side === 'inputs') {
        this.host.onLinkDropRefused?.('wire.fieldThroughOutputs', pin)
        return
      }
      if (g.fromReroute !== undefined && hit.kind === 'boundary-pin' && hit.bnode.side === 'outputs' && hit.item === BOUNDARY_ADD_SLOT) {
        this.host.onLinkDropRefused?.('wire.rerouteUnfed', pin)
        return
      }
      const direction = hit.kind === 'widgetTap' ? 'out' : hit.kind === 'pin' || hit.kind === 'boundary-pin' ? hit.direction : undefined
      if (direction !== g.seeking) {
        this.host.onLinkDropRefused?.('wire.direction', pin)
        return
      }
      const fixedNode = g.fromPort?.node ?? g.fromTap?.node ?? g.intoPort?.node ??
        (g.presenceOrigin?.kind === 'port' || g.presenceOrigin?.kind === 'widgetTap' ? g.presenceOrigin.node : undefined)
      if ((hit.kind === 'pin' || hit.kind === 'widgetTap') && hit.node.id === fixedNode) {
        this.host.onLinkDropRefused?.('link.selfLoop', pin)
        return
      }
    }
    if (g.moved && g.rewireLinkId === undefined && g.netRewire === undefined &&
        g.boundarySource === undefined && g.boundaryRewire === undefined && g.moveSource === undefined &&
        hit.kind === 'pin' && hit.direction === g.seeking && !pinLegal) {
      const inputNode = g.seeking === 'in' ? hit.node : scene.nodes.find((node) => node.id === g.intoPort?.node)
      const input = g.seeking === 'in' ? hit.pin : inputNode?.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === g.intoPort?.port)
      const fromType = g.seeking === 'in' ? g.anchorType : hit.type
      const toType = g.seeking === 'in' ? hit.type : g.anchorType
      const from = g.seeking === 'in' ? g.fromPort ?? g.fromTap : pinEndpoint(hit.node.id, hit.pin)
      const to = g.seeking === 'in' ? pinEndpoint(hit.node.id, hit.pin) : g.intoPort
      if (input !== undefined && inputNode !== undefined && from !== undefined && to !== undefined &&
          !linkTypesCompatible(scene, fromType, toType, input.acceptsList)) {
        this.host.onLinkTypeRefused?.({
          fromType, toType, from: { ...from }, to: { ...to }, acceptsList: input.acceptsList ?? false,
          materialize: [g.fixedMaterialize, pinMaterialize(hit.node.id, hit.pin)].filter((step): step is MaterializeStep => step !== undefined),
          input: { ...names, nodeId: inputNode.id, x: inputNode.x, y: inputNode.y + input.y, nodeTop: inputNode.y, nodeBottom: inputNode.y + inputNode.layout.height },
        })
        return
      }
    }
    if (g.moved && pin !== undefined && dropEnd === undefined && !boundaryLegal) {
      const from = g.seeking === 'in' ? g.anchorType : hit.kind === 'pin' || hit.kind === 'widgetTap' || hit.kind === 'boundary-pin' ? hit.type : g.anchorType
      const to = g.seeking === 'out' ? g.anchorType : hit.kind === 'pin' || hit.kind === 'widgetTap' || hit.kind === 'boundary-pin' ? hit.type : g.anchorType
      const fixedInput = g.intoPort === undefined ? undefined : scene.nodes
        .find((node) => node.id === g.intoPort!.node)?.layout.pins
        .find((pin) => pin.direction === 'in' && pin.portId === g.intoPort!.port)
      const acceptsList = (g.seeking === 'in' && hit.kind === 'pin' ? hit.pin : fixedInput)?.acceptsList
      const input = admittedInputType(to, acceptsList, cardinalityOf(from))
      this.host.onLinkDropRefused?.(linkTypesCompatible(scene, from, input) ? 'wire.refused' : 'wire.typeRefused', pin, { from, to: input })
      return
    }
    // The drop owns its location across asynchronous command/planner outcomes.
    const dispatch = (invocation: CommandInvocation) => this.host.dispatch(invocation, pin)
    const dispatchOccurrence = (intention: OccurrenceLinkIntention) => this.host.dispatchOccurrenceMutation?.(intention, pin)
    const graphId = scene.graphId
    if (pinLegal && hit.node.regionKind !== undefined && hit.node.frame !== undefined &&
        hit.pin.direction === 'in' && hit.pin.repeatControl === undefined && g.fromPort !== undefined) {
      const source = scene.nodes.find((node) => node.id === g.fromPort!.node)?.source
      if (source?.frameId === hit.node.id) {
        dispatch(composeBatch(scene.graphId, [g.fixedMaterialize], [{ command: 'region.setCarriedPair', params: {
          graphId: sceneNodeTarget(scene, hit.node).graphId, nodeId: sceneNodeTarget(scene, hit.node).nodeId,
          inputId: hit.portId, carried: true, from: { node: source.nodeId, port: g.fromPort.port },
        } }]))
        return
      }
    }

    if (g.frameOutputLinkId !== undefined) {
      if (!g.moved || requireLegalTarget && !pinLegal && !rerouteLegal) return
      const old = scene.links.find((link) => link.id === g.frameOutputLinkId)
      const empty = hit.kind === 'empty' || (hit.kind === 'body' || hit.kind === 'resize') && hit.node.frame !== undefined
      if (old === undefined || dropEnd === undefined && (!empty || !allowEmptyMoveSourceDisconnect)) return
      const from = old.from.kind === 'port' ? { node: old.from.node, port: old.from.port }
        : old.from.kind === 'widgetTap' ? { node: old.from.node, tap: old.from.input }
        : old.from.kind === 'reroute' ? { reroute: old.from.reroute } : undefined
      if (from === undefined || old.boundaryBinding === undefined) return
      dispatch(composeBatch(scene.graphId, [dropMaterialize], [
        { command: 'boundary.unbind', params: { graphId: old.source?.graphId ?? scene.graphId,
          side: 'outputs', itemId: g.framePinPress!.hit.portId, ...old.boundaryBinding, keepItem: true } },
        ...(dropEnd === undefined ? [] : [{ command: 'link.connect', params: { graphId: scene.graphId, from, to: dropEnd } } as CommandInvocation]),
      ]))
      return
    }
    const frameBoundary = g.frameBoundary ?? (pinLegal && hit.innerFace ? {
      frameId: hit.node.id, side: hit.pin.direction === 'in' ? 'inputs' as const : 'outputs' as const, item: hit.portId,
    } : undefined)
    const frame = frameBoundary && scene.nodes.find((node) => node.id === frameBoundary.frameId)
    if (frameBoundary !== undefined && frame?.frame !== undefined) {
      if (requireLegalTarget && !pinLegal && !tapLegal) return false
      const { side, item: itemId } = frameBoundary
      const endpoint = g.frameBoundary !== undefined
        ? pinLegal ? pinEndpoint(hit.node.id, hit.pin) : tapLegal ? { node: hit.node.id, tap: hit.input } : undefined
        : side === 'inputs' ? g.intoPort : g.fromPort ?? g.fromTap
      const source = endpoint && scene.nodes.find((node) => node.id === endpoint.node)?.source
      if (endpoint !== undefined && source?.frameId === frame.id) {
        if (side === 'inputs' && this.restoreBoundaryInput(scene, itemId, endpoint, frame, pin)) return
        if (g.boundaryRewire !== undefined && source.nodeId === g.boundaryRewire.prev.node &&
            'port' in endpoint && endpoint.port === g.boundaryRewire.prev.port) return
        const params = { graphId: frame.frame.graphId, side, itemId, ...endpoint, node: source.nodeId }
        const ops: CommandInvocation[] = g.boundaryRewire !== undefined && !g.boundaryRewire.prevIsPrimary
          ? [{ command: 'boundary.removeBinding', params: { graphId: frame.frame.graphId, itemId, ...g.boundaryRewire.prev } },
            { command: 'boundary.addBinding', params }]
          : [{ command: side === 'outputs' || g.boundaryRewire !== undefined ? 'boundary.setBinding' : 'boundary.addBinding', params }]
        if (side === 'inputs') ops.unshift(...this.specializeBoundaryInput(scene, itemId, endpoint, frame))
        dispatch(composeBatch(scene.graphId, [g.fixedMaterialize, dropMaterialize], ops))
      } else if (allowEmptyMoveSourceDisconnect && g.frameBoundary !== undefined && g.moved &&
        (hit.kind === 'empty' || hit.kind === 'body' && hit.node.frame !== undefined) &&
        (g.boundaryPrev !== undefined || g.boundaryRewire !== undefined)) {
        dispatch({ command: 'boundary.unbind', params: {
          graphId: frame.frame.graphId, side, itemId, ...(g.boundaryPrev ?? g.boundaryRewire!.prev), keepItem: true,
        } })
      } else if (side === 'inputs' && g.frameBoundary !== undefined && g.boundaryRewire === undefined && g.moved &&
        (hit.kind === 'empty' || (hit.kind === 'body' || hit.kind === 'resize') && hit.node.id === frame.id)) {
        this.host.onLinkDropOnEmpty?.({ seeking: 'in', anchorType: g.anchorType,
          ...(g.anchorTypeName === undefined ? {} : { anchorTypeName: g.anchorTypeName }),
          anchorX: g.anchor.x, anchorY: g.anchor.y,
          boundarySource: { side: 'inputs', item: itemId },
          destination: { graphId: frame.frame.graphId, frameId: frame.id },
        }, w.x, w.y)
      }
      return
    }

    if (boundaryLegal && hit.bnode.side === 'inputs' && g.seeking === 'in' && g.fromPort !== undefined &&
        scene.occurrence?.region !== undefined && scene.occurrence.parentGraph !== undefined) {
      dispatch(composeBatch(scene.graphId, [g.fixedMaterialize], [{ command: 'region.setCarriedPair', params: {
        graphId: scene.occurrence.parentGraph, nodeId: scene.occurrence.owner.node,
        inputId: hit.item, carried: true, from: g.fromPort,
      } }]))
      return
    }
    const crossesFrame = (pinLegal || rerouteLegal) &&
      scene.reroutes.find((dot) => dot.id === g.fromReroute)?.source?.frameId !==
        (pinLegal ? hit.node.source?.frameId : rerouteLegal ? hit.reroute.source?.frameId : undefined)
    if (g.moved && g.fromReroute !== undefined && crossesFrame &&
        this.rerouteOutputEndpoint(scene, g.fromReroute) === undefined && this.rerouteBoundarySource(scene, g.fromReroute) === undefined) {
      this.host.onLinkDropRefused?.('wire.rerouteUnfed', {
        x: w.x, y: w.y,
        nodeTop: pinLegal ? hit.node.y : w.y,
        nodeBottom: pinLegal ? hit.node.y + hit.node.layout.height : w.y,
      })
      return
    }
    if (g.moved && g.fromReroute !== undefined && hit.kind === 'boundary-pin' && hit.bnode.side === 'outputs' &&
        this.rerouteOutputEndpoint(scene, g.fromReroute) === undefined && this.rerouteBoundarySource(scene, g.fromReroute) === undefined) {
      this.host.onLinkDropRefused?.('wire.rerouteUnfed', {
        x: hit.x, y: hit.y, nodeTop: hit.bnode.y, nodeBottom: hit.bnode.y + hit.bnode.layout.height,
      })
      return
    }
    const sameEnd = (a: PortEndpointJson, b: PortEndpointJson): boolean =>
      a.node === b.node && a.port === b.port
    const endParams = (end: BoundaryEndpointJson): JsonObject =>
      'tap' in end
        ? { node: end.node, tap: end.tap, ...(end.viaReroute !== undefined ? { viaReroute: end.viaReroute } : {}) }
        : { node: end.node, port: end.port, ...(end.viaReroute !== undefined ? { viaReroute: end.viaReroute } : {}) }

    // Shift fan-out move: a legal drop re-sources every grabbed link in one
    // link.rewireSource transaction. A committed empty-canvas drop disconnects
    // the whole fan-out in one batch; cancellation still snaps it back.
    if (g.moveSource !== undefined) {
      const first = scene.links.find((link) => link.id === g.moveSource!.linkIds[0])
      const round = (first?.from.kind === 'port'
        ? this.repeatFrame(scene, { node: first.from.node, port: first.from.port }) : undefined)
        ?? (first?.to.kind === 'port' ? this.repeatFrame(scene, { node: first.to.node, port: first.to.port }, 'until') : undefined)
      if (round?.frame !== undefined && g.moveSource.effectiveLinks !== undefined) {
        const source = dropEnd && typeof dropEnd.node === 'string'
          ? scene.nodes.find((node) => node.id === dropEnd.node)?.source : undefined
        if (source?.frameId === round.id && dropEnd !== undefined) dispatchOccurrence({
          kind: 'rewireSource', bodyGraph: asGraphDefId(round.frame.graphId), links: g.moveSource.effectiveLinks,
          owner: { instancePath: round.frame.instancePath.slice(0, -1).map(asNodeId),
            node: asNodeId(round.frame.instancePath.at(-1)!) },
          from: this.occurrenceEndpoint({ ...dropEnd, node: source.nodeId }),
        })
        return
      }
      if (dropEnd) {
        if (scene.occurrence !== undefined && g.moveSource.effectiveLinks !== undefined) {
          dispatchOccurrence({
            kind: 'rewireSource',
            owner: scene.occurrence.owner,
            bodyGraph: scene.occurrence.bodyGraph,
            links: g.moveSource.effectiveLinks,
            from: this.occurrenceEndpoint(dropEnd),
          })
          return
        }
        const moveOps: CommandInvocation[] = [
          ...(g.moveSource.linkIds.length > 0
            ? [
                {
                  command: 'link.rewireSource',
                  params: { graphId, linkIds: [...g.moveSource.linkIds], from: dropEnd },
                } as CommandInvocation,
              ]
            : []),
          ...(g.moveSource.netIds ?? []).map(
            (netId) =>
              ({
                command: 'net.setSource',
                params: { graphId, netId, source: dropEnd },
              }) as CommandInvocation,
          ),
        ]
        if (moveOps.length > 0) dispatch(composeBatch(graphId, [dropMaterialize], moveOps))
      } else if (allowEmptyMoveSourceDisconnect && g.moved && hit.kind === 'empty') {
        if (scene.occurrence !== undefined && g.moveSource.effectiveLinks !== undefined) {
          if (g.moveSource.effectiveLinks.length === 1) {
            dispatchOccurrence({
              kind: 'disconnect',
              owner: scene.occurrence.owner,
              bodyGraph: scene.occurrence.bodyGraph,
              link: g.moveSource.effectiveLinks[0]!,
            })
          } else {
            this.host.onOccurrenceMutationRefused?.(
              'occurrence.link.bulkDisconnectUnsupported',
              'Disconnect occurrence fan-out links separately.',
            )
          }
          return
        }
        // Boundary wires unbind rather than naming synthetic ids as document
        // links. A net always has a source, so its deliveries snap back.
        if (g.moveSource.linkIds.length === 0) return
        const moved = new Set(g.moveSource.linkIds)
        const freedNodes = scene.links.flatMap((link) =>
          moved.has(link.id) && !link.boundary && link.to.kind === 'port' ? [link.to.node] : [],
        )
        dispatch(
          composeBatch(
            graphId,
            [],
            g.moveSource.linkIds.map((linkId): CommandInvocation => {
              const link = scene.links.find((link) => link.id === linkId)!
              const { from, to } = link
              if (link.boundary && (from.kind === 'port' || from.kind === 'widgetTap')) {
                const itemId = to.kind === 'boundary' ? to.item : to.kind === 'port' ? to.port : undefined
                const bound = sceneNodeTarget(scene, scene.nodes.find((node) => node.id === from.node) ?? { id: from.node })
                if (itemId !== undefined) return {
                  command: 'boundary.unbind',
                  params: { graphId: link.source?.graphId ?? graphId, side: 'outputs', itemId,
                    node: bound.nodeId,
                    ...(from.kind === 'widgetTap' ? { tap: from.input } : { port: from.port }),
                    keepItem: true,
                  },
                }
              }
              return { command: 'link.disconnect', params: { graphId, linkId } }
            }),
            freedNodes,
          ),
        )
      }
      return
    }

    // Boundary fan-out move (Shift-grab of an inputs-side item's bindings):
    // a legal drop on a real output unbinds every sink from the item and
    // connects the dropped output to each, in ONE batch - the boundary
    // mirror of link.rewireSource. Anything else snaps the noodles back.
    if (g.boundaryMoveSource !== undefined) {
      const bms = g.boundaryMoveSource
      const graphId = bms.graphId ?? scene.graphId
      if (pinLegal && hit.direction === 'out' && dropEnd) {
        const from = bms.graphId === undefined ? dropEnd : { ...dropEnd, node: sceneNodeTarget(scene, hit.node).nodeId }
        const ops: CommandInvocation[] = [
          ...bms.sinks.map(
            (sink) =>
              ({
                command: 'boundary.unbind',
                params: { graphId, side: 'inputs', itemId: bms.item, ...endParams(sink), keepItem: true },
              }) as CommandInvocation,
          ),
          ...bms.sinks.map(
            (sink) =>
              ({
                command: 'link.connect',
                params: { graphId, from, to: endParams(sink) },
              }) as CommandInvocation,
          ),
        ]
        dispatch(composeBatch(graphId, [dropMaterialize], ops))
      } else if (allowEmptyMoveSourceDisconnect && g.moved &&
        (hit.kind === 'empty' || hit.kind === 'body' && hit.node.id === g.framePinPress?.hit.node.id)) {
        dispatch(composeBatch(graphId, [], bms.sinks.map((sink) => ({
          command: 'boundary.unbind',
          params: { graphId, side: 'inputs', itemId: bms.item, ...endParams(sink), keepItem: true },
        }))))
      }
      return
    }

    // Boundary rewire: an existing boundary INPUT binding grabbed at its
    // inner end. Drop re-points it; a moved space-drop unbinds it. The old
    // destination compacts in the same transaction when no reference remains.
    if (g.boundaryRewire !== undefined) {
      const br = g.boundaryRewire
      if (hit.kind === 'reroute') return
      if (pinLegal && hit.direction === 'in') {
        const end = pinEndpoint(hit.node.id, hit.pin)
        if (sameEnd(end, br.prev)) return
        const ops: CommandInvocation[] = br.prevIsPrimary
          ? [
              {
                command: 'boundary.setBinding',
                params: { graphId, side: 'inputs', itemId: br.item, ...endParams(end) },
              } as CommandInvocation,
            ]
          : [
              {
                command: 'boundary.removeBinding',
                params: { graphId, itemId: br.item, ...endParams(br.prev) },
              } as CommandInvocation,
              {
                command: 'boundary.addBinding',
                params: { graphId, itemId: br.item, ...endParams(end) },
              } as CommandInvocation,
            ]
        ops.unshift(...this.specializeBoundaryInput(scene, br.item, end))
        dispatch(composeBatch(graphId, [dropMaterialize], ops, [br.prev.node]))
      } else if (g.moved) {
        const unbind: CommandInvocation = { command: 'boundary.unbind', params: { graphId, side: 'inputs', itemId: br.item, ...endParams(br.prev), keepItem: true } }
        dispatch(composeBatch(graphId, [], [unbind], [br.prev.node]))
      }
      return
    }


    // Shift replacement of a boundary-driven real input: cancellation keeps
    // the binding; a legal source atomically unbinds it and connects the new
    // producer to the same input.
    if (g.boundaryInputReplacement !== undefined) {
      const replacement = g.boundaryInputReplacement
      if (dropEnd) {
        dispatch(
          composeBatch(graphId, [g.fixedMaterialize, dropMaterialize], [
            {
              command: 'boundary.unbind',
              params: { graphId, side: 'inputs', itemId: replacement.item, ...endParams(replacement.prev), keepItem: true },
            } as CommandInvocation,
            {
              command: 'link.connect',
              params: { graphId, from: dropEnd, to: endParams(replacement.prev) },
            } as CommandInvocation,
          ]),
        )
      } else if (
        hit.kind === 'boundary-pin' &&
        hit.bnode.side === 'inputs' &&
        g.dropTargets.has(boundaryTargetKey('inputs', hit.item)) &&
        hit.item !== replacement.item
      ) {
        const bind: CommandInvocation = hit.item === BOUNDARY_ADD_SLOT
          ? {
              command: 'boundary.addItem',
              params: { graphId, side: 'inputs', ...endParams(replacement.prev) },
            } as CommandInvocation
          : {
              command: 'boundary.addBinding',
              params: { graphId, itemId: hit.item, ...endParams(replacement.prev) },
            } as CommandInvocation
        dispatch(
          composeBatch(graphId, [g.fixedMaterialize], [
            {
              command: 'boundary.unbind',
              params: { graphId, side: 'inputs', itemId: replacement.item, ...endParams(replacement.prev), keepItem: true },
            } as CommandInvocation,
            bind,
          ]),
        )
      }
      return
    }
    // Fresh drag FROM a boundary pseudo-node pin: exposure edits on drop.
    if (g.boundarySource !== undefined) {
      const bs = g.boundarySource
      const rerouteEnd = !rerouteLegal ? undefined : bs.side === 'outputs'
        ? this.rerouteOutputEndpoint(scene, hit.reroute.id)
        : this.rerouteInputEndpoint(scene, hit.reroute.id)
      const end: BoundaryEndpointJson | undefined = rerouteEnd ?? (bs.side === 'outputs' && tapLegal
          ? { node: hit.node.id, tap: hit.input }
          : pinLegal ? pinEndpoint(hit.node.id, hit.pin) : undefined)
      if (end !== undefined) {
        if (bs.side === 'inputs' && this.restoreBoundaryInput(scene, bs.item, end, undefined, pin)) return
        const op: CommandInvocation =
          bs.side === 'inputs'
            ? bs.item === undefined
              ? ({ command: 'boundary.addItem', params: { graphId, side: 'inputs', ...endParams(end) } } as CommandInvocation)
              : ({ command: 'boundary.addBinding', params: { graphId, itemId: bs.item, ...endParams(end) } } as CommandInvocation)
            : bs.item === undefined
              ? ({ command: 'boundary.addItem', params: { graphId, side: 'outputs', ...endParams(end) } } as CommandInvocation)
              : ({
                  command: 'boundary.setBinding',
                  params: { graphId, side: 'outputs', itemId: bs.item, ...endParams(end) },
                } as CommandInvocation)
        const removeDrivers: CommandInvocation[] = []
        if (bs.side === 'inputs' && typeof end.port === 'string' && end.viaReroute === undefined) {
          const itemId = this.enteredInputBinding(scene, end.node, end.port)
          if (itemId !== undefined && itemId !== bs.item) removeDrivers.push({
            command: 'boundary.unbind', params: { graphId, side: 'inputs', itemId, ...endParams(end), keepItem: true },
          })
        }
        if (bs.side === 'inputs' && end.viaReroute !== undefined) {
          for (const link of scene.links) {
            if (link.to.kind !== 'reroute' || link.to.reroute !== end.viaReroute) continue
            if (link.from.kind === 'boundary') {
              if (link.from.item === bs.item) return
              const binding = link.boundaryBinding
              if (binding?.kind !== 'port') return
              removeDrivers.push({ command: 'boundary.unbind', params: {
                graphId, side: 'inputs', itemId: link.from.item, node: binding.node, port: binding.port,
                keepItem: true,
                ...(binding.viaReroute === undefined ? {} : { viaReroute: binding.viaReroute }),
              } } as CommandInvocation)
            } else removeDrivers.push({ command: 'link.disconnect', params: { graphId, linkId: link.id } } as CommandInvocation)
          }
        }
        const specialize = bs.side === 'inputs' ? this.specializeBoundaryInput(scene, bs.item, end) : []
        dispatch(composeBatch(graphId, [dropMaterialize], [...removeDrivers, ...specialize, op]))
        return
      }
      if (bs.side === 'outputs' && g.boundaryPrev !== undefined) {
        if (allowEmptyMoveSourceDisconnect && g.moved && hit.kind === 'empty' && bs.item !== undefined) {
          dispatch(composeBatch(graphId, [], [{
            command: 'boundary.unbind',
            params: { graphId, side: 'outputs', itemId: bs.item, ...endParams(g.boundaryPrev), keepItem: true },
          } as CommandInvocation]))
        }
        return
      }
      if (!g.moved || hit.kind !== 'empty' || bs.item === undefined) return
    }

    // A fresh port drag dropped ON a boundary pseudo-node pin: expose the
    // fixed end (blank slot) or attach it to an existing boundary item.
    if (boundaryLegal && hit.kind === 'boundary-pin' && g.rewireLinkId === undefined) {
      if (hit.bnode.side === 'inputs' && g.seeking === 'out' && g.intoPort !== undefined) {
        if (this.restoreBoundaryInput(scene, hit.item === BOUNDARY_ADD_SLOT ? undefined : hit.item, g.intoPort, undefined, pin)) return
        const specialize = hit.item === BOUNDARY_ADD_SLOT ? [] : this.specializeBoundaryInput(scene, hit.item, g.intoPort)
        const op: CommandInvocation =
          hit.item === BOUNDARY_ADD_SLOT
            ? ({ command: 'boundary.addItem', params: { graphId, side: 'inputs', ...endParams(g.intoPort) } } as CommandInvocation)
            : ({ command: 'boundary.addBinding', params: { graphId, itemId: hit.item, ...endParams(g.intoPort) } } as CommandInvocation)
        dispatch(composeBatch(graphId, [g.fixedMaterialize], [...specialize, op]))
      } else if (hit.bnode.side === 'outputs' && g.seeking === 'in') {
        const entering = g.fromReroute === undefined ? undefined : this.rerouteBoundarySource(scene, g.fromReroute)
        if (entering?.from.kind === 'boundary' && hit.item === BOUNDARY_ADD_SLOT) {
          const sourceItem = entering.from.item
          const panel = scene.boundaryNodes.find((panel) => panel.side === 'inputs')
          const pin = panel?.layout.pins.find((pin) => pin.portId === sourceItem)
          const taken = scene.boundaryNodes.flatMap((panel) => panel.layout.pins.map((pin) => pin.portId))
          let itemId = sourceItem
          for (let suffix = 2; taken.includes(itemId); suffix++) itemId = `${sourceItem}_${suffix}`
          this.host.dispatch({ command: 'boundary.addItem', params: { graphId, side: 'outputs', kind: 'unbound',
            itemId, displayName: pin?.label ?? sourceItem, type: g.anchorType as unknown as Json,
            viaReroute: g.fromReroute!,
          } })
          return
        }
        const source = g.fromPort ?? g.fromTap ?? (g.fromReroute === undefined ? undefined : this.rerouteOutputEndpoint(scene, g.fromReroute))
        if (source === undefined) return
        const junctionOwner = scene.reroutes.find((dot) => dot.id === g.fromReroute)?.occurrenceOwner
        const op: CommandInvocation =
          hit.item === BOUNDARY_ADD_SLOT
            ? ({ command: 'boundary.addItem', params: { graphId, side: 'outputs', ...endParams(source),
                ...(junctionOwner === undefined ? {} : { occurrenceOwner: junctionOwner as unknown as Json }),
              } } as CommandInvocation)
            : ({
                command: 'boundary.setBinding',
                params: { graphId, side: 'outputs', itemId: hit.item, ...endParams(source) },
              } as CommandInvocation)
        dispatch(composeBatch(graphId, [g.fixedMaterialize], [op]))
      }
      return
    }

    // A net delivery grabbed at its sink end. A port drop moves the sink
    // membership (net.connectInput replaces the target's driver, then the
    // old sink detaches - one batch, one undo step). A reroute drop cannot stay a net delivery, so the sink detaches and an ordinary
    // link connects the net's source to the drop. A moved space drop just
    // detaches the sink. The freed node compacts in the same transaction.
    if (g.netRewire !== undefined) {
      const nr = g.netRewire
      if (dropEnd) {
        if ('node' in dropEnd && 'port' in dropEnd) {
          const end = dropEnd as PortEndpointJson
          if (sameEnd(end, nr.prev)) return
          dispatch(
            composeBatch(
              graphId,
              [dropMaterialize],
              [
                {
                  command: 'net.connectInput',
                  params: { graphId, netId: nr.netId, to: endParams(end) },
                } as CommandInvocation,
                {
                  command: 'net.disconnectInput',
                  params: { graphId, to: endParams(nr.prev) },
                } as CommandInvocation,
              ],
              [nr.prev.node],
            ),
          )
        } else if (nr.source !== undefined) {
          dispatch(
            composeBatch(
              graphId,
              [],
              [
                {
                  command: 'net.disconnectInput',
                  params: { graphId, to: endParams(nr.prev) },
                } as CommandInvocation,
                {
                  command: 'link.connect',
                  params: { graphId, from: endParams(nr.source), to: dropEnd },
                } as CommandInvocation,
              ],
              [nr.prev.node],
            ),
          )
        }
      } else if (g.moved) {
        dispatch(
          composeBatch(
            graphId,
            [],
            [
              {
                command: 'net.disconnectInput',
                params: { graphId, to: endParams(nr.prev) },
              } as CommandInvocation,
            ],
            [nr.prev.node],
          ),
        )
      }
      return
    }

    if (g.rewireLinkId !== undefined) {
      const oldLink = scene.links.find((link) => link.id === g.rewireLinkId)
      if (regionUntilLegal && oldLink?.to.kind === 'boundary' && oldLink.to.item === hit.item) return
      // A binding end edits the shared interface, even when a parent wire feeds it.
      if (oldLink?.boundary && oldLink.boundaryBinding !== undefined && oldLink.to.kind === 'port') {
        const frame = scene.nodes.find((node) => node.id === oldLink.source?.frameId && node.frame !== undefined)
        const item = oldLink.from.kind === 'boundary' && oldLink.from.side === 'inputs' ? oldLink.from.item
          : oldLink.from.kind === 'port' && oldLink.from.node === frame?.id ? oldLink.from.port : undefined
        if (item !== undefined && g.moved && dropEnd === undefined && hit.kind === 'empty') {
          dispatch({ command: 'boundary.unbind', params: {
            graphId: oldLink.source?.graphId ?? graphId, side: 'inputs', itemId: item,
            ...oldLink.boundaryBinding, keepItem: true,
          } })
          return
        }
        if (item !== undefined && pinLegal && hit.direction === 'in' &&
            (frame === undefined ? hit.node.source === undefined : hit.node.source?.frameId === frame.id)) {
          const end = pinEndpoint(hit.node.id, hit.pin)
          if (sameEnd(end, oldLink.to)) return
          const target = { ...endParams(end), node: sceneNodeTarget(scene, hit.node).nodeId }
          const bindingGraph = oldLink.source?.graphId ?? graphId
          const params = { graphId: bindingGraph, side: 'inputs', itemId: item, ...target }
          const primary = (oldLink.source?.id ?? oldLink.id) === `boundary:inputs:${item}`
          const ops: CommandInvocation[] = primary
            ? [{ command: 'boundary.setBinding', params }]
            : [{ command: 'boundary.removeBinding', params: { graphId: bindingGraph, itemId: item, ...oldLink.boundaryBinding } },
              { command: 'boundary.addBinding', params }]
          dispatch(composeBatch(scene.graphId, [dropMaterialize], ops))
          return
        }
      }
      const round = (oldLink?.from.kind === 'port'
        ? this.repeatFrame(scene, { node: oldLink.from.node, port: oldLink.from.port }) : undefined)
        ?? (oldLink?.to.kind === 'port' ? this.repeatFrame(scene, { node: oldLink.to.node, port: oldLink.to.port }, 'until') : undefined)
      const owningFrame = round ?? (oldLink?.boundary ? scene.nodes.find((node) => node.id === oldLink.source?.frameId) : undefined)
      if (owningFrame?.frame !== undefined && oldLink?.effectiveIdentity !== undefined) {
        const source = dropEnd && typeof dropEnd.node === 'string'
          ? scene.nodes.find((node) => node.id === dropEnd.node)?.source : undefined
        const owner = { instancePath: owningFrame.frame.instancePath.slice(0, -1).map(asNodeId),
          node: asNodeId(owningFrame.frame.instancePath.at(-1)!) }
        if (source?.frameId === owningFrame.id && dropEnd !== undefined) dispatchOccurrence({
          kind: 'rewire', owner, bodyGraph: asGraphDefId(owningFrame.frame.graphId), link: oldLink.effectiveIdentity,
          to: this.occurrenceEndpoint({ ...dropEnd, node: source.nodeId }),
        })
        else if (g.moved && dropEnd === undefined) dispatchOccurrence({
          kind: 'disconnect', owner, bodyGraph: asGraphDefId(owningFrame.frame.graphId), link: oldLink.effectiveIdentity,
        })
        return
      }
      const freedNodes = oldLink !== undefined && oldLink.to.kind === 'port'
        ? [oldLink.to.node]
        : []
      if (dropEnd) {
        if (scene.occurrence !== undefined && oldLink?.effectiveIdentity !== undefined) {
          dispatchOccurrence({
            kind: 'rewire',
            owner: scene.occurrence.owner,
            bodyGraph: scene.occurrence.bodyGraph,
            link: oldLink.effectiveIdentity,
            to: this.occurrenceEndpoint(dropEnd),
          })
          return
        }
        dispatch(
          composeBatch(
            graphId,
            [dropMaterialize],
            [
              {
                command: 'link.rewire',
                params: { graphId, linkId: g.rewireLinkId, to: dropEnd },
              } as CommandInvocation,
            ],
            freedNodes,
          ),
        )
      } else if (g.moved) {
        if (scene.occurrence !== undefined && oldLink?.effectiveIdentity !== undefined) {
          dispatchOccurrence({
            kind: 'disconnect',
            owner: scene.occurrence.owner,
            bodyGraph: scene.occurrence.bodyGraph,
            link: oldLink.effectiveIdentity,
          })
          return
        }
        // Dropped in space: detach and compact the freed destination together.
        dispatch(
          composeBatch(
            graphId,
            [],
            [
              {
                command: 'link.disconnect',
                params: { graphId, linkId: g.rewireLinkId },
              } as CommandInvocation,
            ],
            freedNodes,
          ),
        )
      }
      return
    }
    // seeking 'in': the fixed end is the source (out-pin or reroute); the drop
    // is the destination. seeking 'out': the fixed end is an input; the drop
    // is the source (out-pin or reroute).
    const fixedFrom =
      g.fromPort ??
      g.fromTap ??
      (g.fromReroute !== undefined ? { reroute: g.fromReroute } : undefined)
    const fixedInto =
      g.intoPort ??
      (g.intoReroute !== undefined ? { reroute: g.intoReroute } : undefined)
    if (!dropEnd) {
      const wall = frameWireTarget(scene, hit, w, g)
      if (wall && !wall.inside) {
        const slot = { node: wall.frame.id, port: BOUNDARY_ADD_SLOT }
        dispatch(composeBatch(scene.graphId, [g.fixedMaterialize], [{ command: 'link.connect', params: {
          graphId: scene.graphId, from: fixedFrom ?? slot, to: fixedInto ?? slot,
        } }]))
        return
      }
      const junction = g.fromReroute === undefined ? undefined : scene.reroutes.find((dot) => dot.id === g.fromReroute)
      const frame = wall?.frame
      if (junction?.source !== undefined && frame !== undefined &&
          (this.rerouteOutputEndpoint(scene, junction.id) !== undefined || this.rerouteBoundarySource(scene, junction.id) !== undefined)) {
        const endpoint = this.rerouteOutputEndpoint(scene, junction.id)
        const source = endpoint && scene.nodes.find((node) => node.id === endpoint.node)?.source
        if (endpoint !== undefined && source !== undefined) {
          this.host.dispatch({ command: 'boundary.addItem', params: {
            graphId: junction.source.graphId, side: 'outputs', ...endParams(endpoint),
            node: source.nodeId, viaReroute: junction.source.id,
            ...(junction.occurrenceOwner === undefined ? {} : { occurrenceOwner: junction.occurrenceOwner as unknown as Json }),
          } })
          return
        }
        const entering = this.rerouteBoundarySource(scene, junction.id)!
        const sourceItem = entering.from.kind === 'port' ? entering.from.port : 'value'
        const pin = frame.layout.pins.find((pin) => pin.portId === sourceItem)
        this.host.dispatch({ command: 'boundary.addItem', params: {
          graphId: junction.source.graphId, side: 'outputs', kind: 'unbound', displayName: pin?.label ?? sourceItem,
          type: g.anchorType as unknown as Json, viaReroute: junction.source.id,
        } })
        return
      }
      const fixed = g.seeking === 'in' ? g.fromPort ?? g.fromTap : g.intoPort
      const source = fixed && scene.nodes.find((node) => node.id === fixed.node)?.source
      const side = g.seeking === 'in' ? 'outputs' : 'inputs'
      if (fixed !== undefined && source !== undefined && frame?.frame !== undefined) {
        if (side === 'inputs' && this.restoreBoundaryInput(scene, undefined, fixed, frame, pin)) return
        dispatch(composeBatch(scene.graphId, [g.fixedMaterialize], [{
          command: 'boundary.addItem',
          params: { graphId: frame.frame.graphId, side, ...fixed, node: source.nodeId },
        }]))
        return
      }
      // A MOVED fresh drag released over truly empty canvas opens the
      // compatible-node search; any other miss (node body, incompatible
      // pin, unmoved click) stays a no-op. Rewires never reach here.
      const frameSurface = (hit.kind === 'body' || hit.kind === 'resize') && hit.node.frame !== undefined
      const empty = hit.kind === 'empty' || frameSurface
      let destination: LinkDropContext['destination']
      if (empty && scene.nodes.some((node) => node.frame !== undefined)) {
        destination = linkDropDestination(scene, w, g.seeking === 'in' ? fixedFrom : fixedInto)
      }
      if (
        g.moved &&
        empty &&
        !g.preserveInputDriver &&
        ((g.seeking === 'in' ? fixedFrom : fixedInto) !== undefined || g.boundarySource?.item !== undefined)
      ) {
        this.host.onLinkDropOnEmpty?.(
          {
            seeking: g.seeking,
            anchorType: g.anchorType,
            ...(g.boundarySource?.item === undefined ? {} : { boundarySource: {
              side: g.boundarySource.side, item: g.boundarySource.item,
            } }),
            ...(destination === undefined ? {} : { destination }),
            ...(g.anchorTypeName !== undefined ? { anchorTypeName: g.anchorTypeName } : {}),
            anchorX: g.anchor.x,
            anchorY: g.anchor.y,
            ...(fixedFrom !== undefined ? { fixedFrom } : {}),
            ...(fixedInto !== undefined ? { fixedInto } : {}),
            ...(g.fixedMaterialize !== undefined ? { fixedMaterialize: g.fixedMaterialize } : {}),
          },
          w.x,
          w.y,
        )
      }
      return
    }
    const from = g.seeking === 'in' ? fixedFrom : dropEnd
    const to = g.seeking === 'in' ? dropEnd : fixedInto
    if (!from || !to) return
    const localDot = scene.reroutes.find((dot) => dot.occurrenceOwner !== undefined &&
      ('reroute' in from && dot.id === from.reroute || 'reroute' in to && dot.id === to.reroute))
    if (localDot?.occurrenceOwner !== undefined) {
      const endpoint = (end: JsonObject): OccurrenceLinkEndpoint | undefined => {
        if (typeof end.reroute === 'string') {
          const dot = scene.reroutes.find((dot) => dot.id === end.reroute)
          return dot !== undefined && dot.source?.frameId === localDot.source?.frameId &&
            (dot.occurrenceOwner === undefined || JSON.stringify(dot.occurrenceOwner) === JSON.stringify(localDot.occurrenceOwner))
            ? this.occurrenceEndpoint({ reroute: dot.source?.id ?? dot.id }) : undefined
        }
        if (this.repeatFrame(scene, end, 'until')?.id === localDot.source?.frameId && localDot.source !== undefined)
          return this.occurrenceEndpoint({ node: '$region', port: 'until' })
        if (this.repeatFrame(scene, end)?.id === localDot.source?.frameId && localDot.source !== undefined)
          return this.occurrenceEndpoint({ node: '$region', port: 'index' })
        const node = scene.nodes.find((node) => node.id === end.node)
        if (node === undefined || node.source?.frameId !== localDot.source?.frameId) return
        return this.occurrenceEndpoint({ ...end, node: sceneNodeTarget(scene, node).nodeId })
      }
      const localFrom = endpoint(from)
      const localTo = endpoint(to)
      if (localFrom !== undefined && localTo !== undefined) this.host.dispatchOccurrenceMutation?.({
        kind: 'connect', owner: localDot.occurrenceOwner,
        bodyGraph: asGraphDefId(localDot.source?.graphId ?? scene.graphId), from: localFrom, to: localTo,
      })
      return
    }
    const until = this.repeatFrame(scene, to, 'until')
    if (until?.frame !== undefined) {
      const source = 'node' in from ? scene.nodes.find((node) => node.id === from.node)?.source : undefined
      if (source?.frameId !== until.id) return
      dispatchOccurrence({ kind: 'connect', bodyGraph: asGraphDefId(until.frame.graphId),
        owner: { instancePath: until.frame.instancePath.slice(0, -1).map(asNodeId), node: asNodeId(until.frame.instancePath.at(-1)!) },
        from: this.occurrenceEndpoint({ ...from, node: source.nodeId }),
        to: this.occurrenceEndpoint({ node: '$region', port: 'until' }),
      })
      return
    }
    const round = this.repeatFrame(scene, from)
    if (round?.frame !== undefined) {
      const source = 'node' in to ? scene.nodes.find((node) => node.id === to.node)?.source : undefined
      if (source?.frameId !== round.id) return
      dispatchOccurrence({
        kind: 'connect', bodyGraph: asGraphDefId(round.frame.graphId),
        owner: { instancePath: round.frame.instancePath.slice(0, -1).map(asNodeId),
          node: asNodeId(round.frame.instancePath.at(-1)!) },
        from: this.occurrenceEndpoint({ node: '$region', port: 'index' }),
        to: this.occurrenceEndpoint({ ...to, node: source.nodeId }),
      })
      return
    }
    const occurrence = scene.occurrence
    if (occurrence !== undefined) {
      const occurrenceFrom = this.occurrenceEndpoint(from)
      const occurrenceTo = this.occurrenceEndpoint(to)
      if (occurrenceFrom.kind === 'boundary' || occurrenceTo.kind === 'boundary' ||
          'node' in from && 'port' in from && from.node === '$region' && from.port === 'index' ||
          'node' in to && 'port' in to && to.node === '$region' && to.port === 'until') {
        dispatchOccurrence({
          kind: 'connect',
          owner: occurrence.owner,
          bodyGraph: occurrence.bodyGraph,
          from: occurrenceFrom,
          to: occurrenceTo,
        })
        return
      }
    }
    const ops: CommandInvocation[] = []
    if (occurrence && 'node' in from && 'port' in to && scene.nodes.some((node) => node.id === from.node && node.source === undefined)) {
      const itemId = this.enteredInputBinding(scene, to.node, to.port)
      if (itemId !== undefined) ops.push({ command: 'boundary.unbind', params: { graphId, side: 'inputs', itemId, ...to, keepInput: true } })
    }
    ops.push({ command: 'link.connect', params: { graphId, from, to } })
    dispatch(composeBatch(graphId, [g.fixedMaterialize, dropMaterialize], ops))
  }

  private enteredInputBinding(scene: Scene, node: string, port: string): string | undefined {
    const driver = scene.links.find((link) => link.from.kind === 'boundary' && link.from.side === 'inputs' &&
      link.boundaryBinding?.kind === 'port' && link.boundaryBinding.node === node && link.boundaryBinding.port === port &&
      link.drivesValue !== false)
    return driver?.from.kind === 'boundary' ? driver.from.item : undefined
  }

  private occurrenceEndpoint(endpoint: JsonObject): OccurrenceLinkEndpoint {
    return { kind: 'body', endpoint: endpoint as unknown as LinkEndpoint }
  }

  private repeatFrame(scene: Scene, endpoint: JsonObject, control: 'round' | 'until' = 'round'): SceneNode | undefined {
    return scene.nodes.find((node) => node.id === endpoint.node && node.frame !== undefined &&
      node.layout.pins.some((pin) => pin.portId === endpoint.port && pin.repeatControl === control))
  }

  /**
   * The document identity a context-menu Hit targets, independent of the
   * scene objects carrying it. Used to decide whether a re-resolved hit
   * (after a selection notification replaced the scene) still means the
   * thing the user clicked. Identities are exhaustive per kind: two pins on
   * the same node, two widget rows, two sections, or two boundary items are
   * DIFFERENT menu targets (the app builds materially different menus from
   * pin addresses, widget input ids, and section ids), so a re-hit that
   * drifted to a sibling must not be accepted. The field tuple is
   * JSON-encoded: identifiers are arbitrary strings (see core ids.ts), so
   * no delimiter join is injective - JSON escaping is.
   */
  private menuTargetIdentity(hit: Hit): string | undefined {
    const j = (...parts: readonly string[]): string => JSON.stringify(parts)
    switch (hit.kind) {
      case 'pin':
        return j('pin', hit.node.id, hit.direction, hit.pin.address.port)
      case 'widgetTap':
        return j('widgetTap', hit.node.id, hit.input)
      case 'widget':
      case 'text-box-edge':
        return j('widget', hit.node.id, hit.row.inputId)
      case 'section':
        return j('section', hit.node.id, hit.row.sectionId)
      case 'line':
        return j('line', hit.node.id, hit.line.key)
      case 'growth':
        return j('growth', hit.node.id, hit.row.construct)
      case 'lookupRetry':
        return j('lookupRetry', hit.node.id, hit.row.noteId)
      case 'grip':
        return j('grip', hit.node.id, hit.grip.construct, hit.grip.member)
      case 'memberRemove':
        return j('memberRemove', hit.node.id, hit.remove.construct, hit.remove.member)
      case 'button':
        return j('button', hit.node.id, hit.row.buttonId)
      case 'header':
      case 'body':
      case 'preview-caption':
        return j('node', hit.node.id)
      case 'resize':
        return j('resize', hit.node.id, hit.handle)
      case 'link':
        return j('link', hit.link.id)
      case 'reroute':
        return j('reroute', hit.reroute.id)
      case 'rerouteSocket':
        return j('rerouteSocket', hit.reroute.id, hit.side)
      case 'netStub':
        return j('net', hit.stub.netId, hit.stub.role, hit.stub.nodeId, hit.stub.portId)
      case 'group-header':
        return j('group', hit.group.id)
      case 'group-resize':
        return j('group-resize', hit.group.id, hit.handle)
      case 'boundary-header':
      case 'boundary-body':
        return j('boundary', hit.bnode.side)
      case 'boundary-pin':
        return j('boundary-pin', hit.bnode.side, hit.item, hit.direction)
      case 'empty':
        return undefined
    }
    // Exhaustiveness: a new Hit kind MUST be given an identity above, or
    // two unrelated instances would compare equal (undefined === undefined)
    // and a drifted re-hit would be accepted as the menu target.
    const exhaustive: never = hit
    return exhaustive
  }

  /**
   * Right-click: adjust selection like a primary click would (an unselected
   * item becomes THE selection; an already-selected item keeps the existing
   * multi-selection; empty space preserves it), then hand off to the host.
   */
  private onContextMenu(e: MouseEvent): void {
    e.preventDefault()
    // Every input except the navigating fingers is inert while two-finger
    // navigation owns the canvas.
    if (this.touchNav !== undefined) return
    // macOS maps Ctrl+left-click to contextmenu and may report the eventual
    // release with secondary-button semantics. End any canvas gesture before
    // opening the menu so that sequence cannot leave a half-owned drag or
    // activate the press on a later pointerup.
    this.cancelGesture('contextmenu')
    const { sx, sy } = this.toScreen(e)
    const w = this.renderer.toWorld(sx, sy)
    const scene = this.renderer.getScene()
    const toolbox = this.renderer.getToolboxLayout()
    if (toolbox && insideToolbox(toolbox, w.x, w.y)) return
    const menuHitAt = (scene: Scene, x: number, y: number): Hit => {
      const hit = hitTest(scene, x, y, this.hitOptions({ pinRevealed: this.pinRevealed(scene) }))
      const bnode = hit.kind === 'boundary-body' ? hit.bnode : undefined
      const node = hit.kind === 'body' ? hit.node : bnode === undefined ? undefined : boundaryFieldNode(bnode)
      if (node === undefined) return hit
      if (hit.kind === 'body') {
        const index = node.layout.rows.findIndex((row) => row.kind === 'note' &&
          y >= node.y + row.y && y <= node.y + row.y + row.height &&
          x >= node.x + row.inset && x <= node.x + row.inset + (row.width ?? node.layout.width - row.inset * 2))
        const line = node.layout.lines?.find((line) => index >= line.first && index <= line.last)
        if (line !== undefined) return { kind: 'line', node, line }
      }
      const space = node.layout.rows.find((row) => row.kind === 'editorSpace' &&
        y >= node.y + row.y && y <= node.y + row.y + row.height &&
        x >= node.x + row.inset && x <= node.x + row.inset + (row.width ?? node.layout.width - row.inset * 2))
      if (space?.kind !== 'editorSpace') return hit
      const row = node.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === space.valueKey)
      if (row?.kind !== 'widget') return hit
      return { kind: 'widget', node, row, ...(bnode === undefined ? {} : { bnode }),
        x: node.x + row.inset, y: node.y + row.y, width: row.width ?? node.layout.width - row.inset * 2,
        height: row.height, localX: x - node.x - row.inset, localY: y - node.y - row.y }
    }
    const hit = menuHitAt(scene, w.x, w.y)
    switch (hit.kind) {
      case 'header':
      case 'body':
      case 'resize':
      case 'widget':
      case 'text-box-edge':
      case 'preview-caption':
      case 'section':
      case 'line':
      case 'growth':
      case 'button':
      case 'pin':
        if (!this.selection.has(hit.node.id)) {
          this.selection = new Set([hit.node.id])
          this.linkSelection = new Set()
          this.rerouteSelection = new Set()
          this.groupSelection = new Set()
          this.netViewSelection = new Set()
          this.notifySelection()
          this.pushOverlay()
        }
        break
      case 'link':
        if (!this.linkSelection.has(hit.link.id)) {
          this.selection = new Set()
          this.linkSelection = new Set([hit.link.id])
          this.rerouteSelection = new Set()
          this.groupSelection = new Set()
          this.netViewSelection = new Set()
          this.notifySelection()
          this.pushOverlay()
        }
        break
      case 'reroute':
        if (!this.rerouteSelection.has(hit.reroute.id)) {
          this.selection = new Set()
          this.linkSelection = new Set()
          this.rerouteSelection = new Set([hit.reroute.id])
          this.groupSelection = new Set()
          this.netViewSelection = new Set()
          this.notifySelection()
          this.pushOverlay()
        }
        break
      case 'group-header':
      case 'group-resize':
        if (!this.groupSelection.has(hit.group.id)) {
          this.selection = new Set()
          this.linkSelection = new Set()
          this.rerouteSelection = new Set()
          this.groupSelection = new Set([hit.group.id])
          this.netViewSelection = new Set()
          this.notifySelection()
          this.pushOverlay()
        }
        break
      case 'netStub':
        if (!this.netViewSelection.has(hit.stub.id)) {
          this.selection = new Set()
          this.linkSelection = new Set()
          this.rerouteSelection = new Set()
          this.groupSelection = new Set()
          this.netViewSelection = new Set([hit.stub.id])
          this.notifySelection()
          this.pushOverlay()
        }
        break
      case 'empty':
        break
    }
    // notifySelection is a synchronous host callback: it may replace the
    // scene AND the viewport (lens change, selection-driven rebuild, graph
    // switch) before the menu opens. A Hit into the pre-notification scene
    // would hand the host stale objects, so when the scene changed:
    // re-derive the world point from the ORIGINAL screen point under the
    // CURRENT viewport, re-hit, and only accept a target that still means
    // what the user clicked - the same kind on the same identity, in the
    // SAME graph (cross-graph id collisions are unrelated entities, so a
    // graph switch always degrades to empty). A same-graph hit whose
    // meaning changed (a sibling pin under a moved viewport) degrades to
    // the clicked node's body when that node survived, else to empty
    // space - never to a menu for something the user did not aim at.
    const current = this.renderer.getScene()
    let menuHit = hit
    let mx = w.x
    let my = w.y
    if (current !== scene) {
      const w2 = this.renderer.toWorld(sx, sy)
      mx = w2.x
      my = w2.y
      if (current.graphId !== scene.graphId) {
        // A graph switch replaces the world wholesale: an identical id in
        // the new graph may name an unrelated entity, so neither the re-hit
        // nor the clicked node's body can be trusted - no menu opens.
        menuHit = { kind: 'empty' }
      } else {
        const re = menuHitAt(current, w2.x, w2.y)
        if (hit.kind === re.kind && this.menuTargetIdentity(hit) === this.menuTargetIdentity(re)) {
          menuHit = re
        } else {
          const owner = 'node' in hit ? hit.node.id : undefined
          const node = owner === undefined ? undefined : current.nodes.find((n) => n.id === owner)
          menuHit = node === undefined ? { kind: 'empty' } : { kind: 'body', node }
        }
      }
    }
    if (menuHit.kind === 'pin' && menuHit.innerFace) menuHit = { ...menuHit, direction: menuHit.pin.direction }
    this.host.onContextMenu?.(menuHit, mx, my, e.clientX, e.clientY)
  }

  private trackClickMovement(e: PointerEvent): void {
    const press = this.clickPress
    if (press?.pointerId === e.pointerId &&
      Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG_THRESHOLD) this.clickMoved = true
  }

  private onDblClick(e: MouseEvent): void {
    // Every input except the navigating fingers is inert while two-finger
    // navigation owns the canvas.
    if (this.touchNav !== undefined || this.clickWire) {
      e.preventDefault()
      return
    }
    const { sx, sy } = this.toScreen(e)
    const w = this.renderer.toWorld(sx, sy)
    // Canvas-drawn chrome is not part of hitTest's graph surface. Claim it
    // before resolving graph hits so a rapid toolbox action cannot leak its
    // second click into the empty-canvas palette action below.
    const toolbox = this.renderer.getToolboxLayout()
    const guard = this.toolboxDblClickGuard
    this.toolboxDblClickGuard = undefined
    const guardedToolboxPress =
      guard !== undefined &&
      e.timeStamp <= guard.expiresAt &&
      Math.hypot(e.clientX - guard.clientX, e.clientY - guard.clientY) <= DRAG_THRESHOLD
    if (guardedToolboxPress || (toolbox && insideToolbox(toolbox, w.x, w.y))) {
      e.preventDefault()
      return
    }
    const scene = this.renderer.getScene()
    // Badges are their own targets: a double-click on the subgraph mark
    // enters the subgraph, and one on any other badge does nothing.
    const badgeHit = this.renderer.getDetailLevel() === 'overview'
      ? undefined
      : hitTestBadge(scene, this.renderer.getBadges(), w.x, w.y, (node) => this.renderer.getNodeBadgeLayout(node))
    if (badgeHit) {
      if (badgeHit.badge.id === SUBGRAPH_BADGE.id) this.host.onOpenSubgraph?.(badgeHit.node)
      return
    }
    const hit = hitTest(scene, w.x, w.y, this.hitOptions({ pinRevealed: this.pinRevealed(scene) }))
    // Each click on the minimize arrow already toggled.
    if (hit.kind === 'header' && hit.minimize) return
    if (hit.kind === 'header') {
      this.toggleMinimized(scene, hit.node)
    } else if (hit.kind === 'text-box-edge') {
      this.fitTextBox(scene, hit.node, hit.row)
    } else if (hit.kind === 'boundary-pin' && hit.item !== BOUNDARY_ADD_SLOT && !hit.regionIndex && !hit.regionUntil) {
      // Double-click a boundary slot: rename its exposed port.
      this.host.onBoundaryRenameRequest?.(hit.bnode.side, hit.item, e.clientX, e.clientY)
    } else if (hit.kind === 'link' && hit.link.netId === undefined) {
      // Boundary bindings support bends, but not node splicing.
      this.host.onLinkDoubleClick?.(linkMenuContext(hit.link, w), e.clientX, e.clientY)
    } else if ((hit.kind === 'empty' || hit.kind === 'body' && hit.node.frame !== undefined &&
      placementDestination(scene, w).frameId === hit.node.id) && !this.clickMoved && !this.previousClickMoved) {
      this.host.onOpenPalette?.(w.x, w.y, e.clientX, e.clientY)
    }
  }

  private onWheel(e: WheelEvent, controlKeyDown: boolean): void {
    e.preventDefault()
    // Chromium can report wheel.buttons === 0 during a held wire. Leave
    // release recovery to pointer/mouse events for links, as for pen drags.
    if (this.gesture.kind !== 'idle' && this.gesture.kind !== 'link' && this.activePointerType === 'mouse' && e.buttons === 0)
      this.recoverMissedRelease('wheel-buttons0')
    const { sx, sy } = this.toScreen(e)
    const mode = this.host.wheelNavigationMode?.() ?? 'zoom'
    const input = {
      screenX: sx,
      screenY: sy,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      deltaMode: e.deltaMode,
      pageWidth: this.canvas.clientWidth,
      pageHeight: this.canvas.clientHeight,
      ctrlKey: e.ctrlKey,
      controlKeyDown,
    }
    const update = (viewport: ReturnType<CanvasRenderer['getViewport']>) => wheelNavigationViewport(viewport, input, mode)
    if (mode === 'zoom' || e.ctrlKey) {
      if (this.host.smoothWheelZoom?.() === true) this.renderer.animateViewport(update)
      else this.renderer.setViewport(update(this.renderer.getViewport()), { interactiveZoom: true })
    } else {
      this.renderer.setViewport(update(this.renderer.getViewport()))
    }
  }

  // -- helpers ---------------------------------------------------------------

  private toScreen(e: MouseEvent): { sx: number; sy: number } {
    const rect = this.canvas.getBoundingClientRect()
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top }
  }

  private nodeDragOverlay(g: Extract<Gesture, { kind: 'node' }>, w: { x: number; y: number }) {
    const dx = w.x - g.startWX
    const dy = w.y - g.startWY
    const ids = [...g.nodeIds, ...g.rerouteIds, ...g.boundarySides.map(boundarySceneId), ...g.groupIds, ...g.netViewIds]
    const offsets = new Map(ids.map((id) => [id, { dx, dy }]))
    const scene = this.renderer.getScene()
    for (const node of scene.nodes) {
      let parent = node.source?.frameId
      while (parent !== undefined) {
        if (offsets.has(parent)) { offsets.set(node.id, { dx, dy }); break }
        parent = scene.nodes.find((candidate) => candidate.id === parent)?.source?.frameId
      }
    }
    let receivingGroups: Set<string>
    if (scene.groups.length === 0) {
      receivingGroups = new Set()
    } else {
      let cached = this.cachedGroupDragGeometry
      if (cached?.scene !== scene) {
        const geometry = groupItemGeometry(scene)
        const membership = scene.groupMembership ?? initialGroupMembership(geometry)
        cached = { scene, geometry, membership }
        this.cachedGroupDragGeometry = cached
      }
      const { geometry, membership } = cached
      const snap = (v: number) => Math.round(v * 100) / 100
      const preview = geometry.map((item) => (item.kind === 'nodes' && g.nodeIds.includes(item.id)) || (item.kind === 'groups' && g.groupIds.includes(item.id))
        ? { ...item, x: snap(item.x + dx), y: snap(item.y + dy) } : item)
      receivingGroups = new Set(preview.flatMap((item) => {
        if (item.kind !== 'nodes' || !g.nodeIds.includes(item.id) ||
          g.groupIds.some((group) => belongsToGroup(membership, 'nodes', item.id, group))) return []
        const parent = containingGroup(item, preview, membership)
        return parent === undefined ? [] : [parent]
      }))
    }
    const destination = nodeDropDestination(scene, w, g.nodeIds)
    return { dragOffsets: offsets, receivingGroups,
      ...(destination?.frameId === undefined ? {} : { receivingFrame: destination.frameId }) }
  }

  private groupDragOverlay(groupId: string, dx: number, dy: number) {
    const scene = this.renderer.getScene(true)
    const group = scene.groups.find((group) => group.id === groupId)
    if (group === undefined) return {}
    const ids = [
      ...nodesInGroup(scene, group), ...reroutesInGroup(scene, group), ...groupsInGroup(scene, group),
      ...boundaryNodesInGroup(scene, group).map(boundarySceneId),
    ]
    return {
      dragOffsets: new Map(ids.map((id) => [id, { dx, dy }])),
      groupDragOffset: { groupId, dx, dy },
    }
  }

  private liveGestureOverlay(): Partial<OverlayState> {
    if (this.gesture.kind === 'idle') return {}
    const live = this.renderer.getOverlay()
    const g = this.gesture
    const delta = live.dragOffsets?.values().next().value
    if (g.kind === 'node' && g.groupIds.length > 0 && delta !== undefined) {
      Object.assign(g, this.selectionMoveGesture(this.renderer.getScene(), g.startWX, g.startWY), { moved: g.moved })
      return this.nodeDragOverlay(g, { x: g.startWX + delta.dx, y: g.startWY + delta.dy })
    }
    return {
      ...(live.marquee !== undefined ? { marquee: live.marquee } : {}),
      ...(live.dragOffsets !== undefined ? { dragOffsets: live.dragOffsets } : {}),
      ...(live.receivingGroups !== undefined ? { receivingGroups: live.receivingGroups } : {}),
      ...(live.receivingFrame !== undefined ? { receivingFrame: live.receivingFrame } : {}),
      ...(live.resizePreview !== undefined ? { resizePreview: live.resizePreview } : {}),
      ...(live.textBoxLines !== undefined ? { textBoxLines: live.textBoxLines } : {}),
      ...(live.groupDragOffset !== undefined ? { groupDragOffset: live.groupDragOffset } : {}),
      ...(live.groupResizeGhost !== undefined ? { groupResizeGhost: live.groupResizeGhost } : {}),
      ...(live.ghostLink !== undefined ? { ghostLink: live.ghostLink } : {}),
      ...(live.ghostLinks !== undefined ? { ghostLinks: live.ghostLinks } : {}),
      ...(live.hiddenLinkIds !== undefined ? { hiddenLinkIds: live.hiddenLinkIds } : {}),
      ...(live.dropTargets !== undefined ? { dropTargets: live.dropTargets } : {}),
      ...(live.memberDrag !== undefined ? { memberDrag: live.memberDrag } : {}),
      ...(live.pressedButton !== undefined ? { pressedButton: live.pressedButton } : {}),
      ...(this.gesture.kind === 'group' && live.groupDragOffset !== undefined
        ? this.groupDragOverlay(live.groupDragOffset.groupId, live.groupDragOffset.dx, live.groupDragOffset.dy) : {}),
    }
  }

  private pushOverlay(
    extra: {
      dragOffsets?: ReadonlyMap<string, { dx: number; dy: number }>
      receivingGroups?: ReadonlySet<string>
      ghostLink?: GhostLink
      ghostLinks?: readonly GhostLink[]
      hiddenLinkIds?: ReadonlySet<string>
      dropTargets?: ReadonlySet<string>
      marquee?: { x1: number; y1: number; x2: number; y2: number }
      resizePreview?: { nodeId: string; x: number; y: number; width: number; height: number }
      textBoxLines?: { nodeId: string; valueKey: string; lines: number }
      groupDragOffset?: { groupId: string; dx: number; dy: number }
      groupResizeGhost?: { groupId: string; x: number; y: number; width: number; height: number }
      bodyDropNode?: string
      dropRow?: { nodeId: string; valueKey: string }
      memberDrag?: NonNullable<OverlayState['memberDrag']>
      pressedButton?: NonNullable<OverlayState['pressedButton']>
    } = {},
  ): void {
    const ghost = extra.ghostLink ?? this.paletteGhost
    this.renderer.setOverlay({
      selection: new Set(this.selection),
      linkSelection: new Set(this.linkSelection),
      rerouteSelection: new Set(this.rerouteSelection),
      groupSelection: new Set(this.groupSelection),
      netViewSelection: new Set(this.netViewSelection),
      ...(this.hoveredReroute !== undefined ? { hoveredReroute: this.hoveredReroute } : {}),
      ...(this.hoveredLinkMidpoint !== undefined ? { hoveredLinkMidpoint: this.hoveredLinkMidpoint } : {}),
      ...(this.hoveredNode !== undefined ? { hoveredNode: this.hoveredNode } : {}),
      ...(this.hoveredToolboxButton !== undefined ? { hoveredToolboxButton: this.hoveredToolboxButton } : {}),
      ...(this.hoveredPinNode !== undefined ? {
        hoveredPin: {
          nodeId: this.hoveredPinNode,
          portId: this.hoveredPinPort!,
          direction: this.hoveredPinDirection!,
          ...(this.hoveredPinWidgetTap === true ? { widgetTap: true as const } : {}),
        },
      } : {}),
      ...(this.focusedTarget !== undefined ? { focusedTarget: this.focusedTarget } : {}),
      ...(this.hoveredWidgetNode !== undefined ? {
        hoveredWidget: { nodeId: this.hoveredWidgetNode, valueKey: this.hoveredWidgetValue! },
      } : {}),
      ...(this.activeTextEdge() !== undefined ? { textBoxEdge: this.activeTextEdge()! } : {}),
      ...(this.pictureHeightPreview !== undefined ? { pictureHeight: this.pictureHeightPreview } : {}),
      ...(this.hoveredPreviewCaption !== undefined ? { hoveredPreviewCaption: this.hoveredPreviewCaption } : {}),
      ...(this.activePreviewEdge() !== undefined ? { previewEdge: this.activePreviewEdge()! } : {}),
      ...(this.hoveredMinimize !== undefined ? { hoveredMinimize: this.hoveredMinimize } : {}),
      ...(this.hoveredBadge !== undefined ? { hoveredBadge: this.hoveredBadge } : {}),
      ...(this.hoveredBoxNode !== undefined ? {
        hoveredBox: { nodeId: this.hoveredBoxNode, boxId: this.hoveredBoxId! },
      } : {}),
      ...(this.hoveredLine !== undefined ? { hoveredLine: this.hoveredLine } : {}),
      ...(this.hoveredGrip !== undefined ? { hoveredGrip: this.hoveredGrip } : {}),
      ...(this.hoveredMember !== undefined ? { hoveredMember: this.hoveredMember } : {}),
      ...(this.hoveredButton !== undefined ? { hoveredButton: this.hoveredButton } : {}),
      ...extra,
      ...(ghost !== undefined ? { ghostLink: ghost } : {}),
      ...(this.placementGhost !== undefined ? { placementGhost: this.placementGhost } : {}),
      ...(this.fileDropTarget !== undefined ? { bodyDropNode: this.fileDropTarget.nodeId, dropRow: this.fileDropTarget } : {}),
    })
    // Announce drag-offset changes AFTER the overlay is installed, by map
    // identity: each move builds a fresh map (fires), the graph-churn
    // carry-through reuses the live one (silent), a push without offsets
    // ends the stream with one undefined (commit or cancel alike).
    if (extra.dragOffsets !== this.lastDragOffsets) {
      this.lastDragOffsets = extra.dragOffsets
      this.host.onDragOffsets?.(extra.dragOffsets)
    }
    const linkPresence = this.gesture.kind === 'link' ? this.gesture.presenceOrigin : undefined
    const sameLinkPresence =
      linkPresence === this.lastLinkDragPresence || (
        linkPresence !== undefined && this.lastLinkDragPresence !== undefined &&
        linkPresence.kind === this.lastLinkDragPresence.kind &&
        (linkPresence.kind === 'port' && this.lastLinkDragPresence.kind === 'port'
          ? linkPresence.node === this.lastLinkDragPresence.node &&
            linkPresence.port === this.lastLinkDragPresence.port &&
            linkPresence.side === this.lastLinkDragPresence.side
          : linkPresence.kind === 'widgetTap' && this.lastLinkDragPresence.kind === 'widgetTap'
            ? linkPresence.node === this.lastLinkDragPresence.node &&
              linkPresence.input === this.lastLinkDragPresence.input
          : linkPresence.kind === 'reroute' && this.lastLinkDragPresence.kind === 'reroute' &&
            linkPresence.reroute === this.lastLinkDragPresence.reroute &&
            linkPresence.side === this.lastLinkDragPresence.side)
      )
    if (!sameLinkPresence) {
      this.lastLinkDragPresence = linkPresence
      this.host.onLinkDragPresence?.(linkPresence)
    }
  }

  /**
   * Mirror of the renderer's pin paint suppression (drawNode): a
   * widget-backed input pin paints only when connected, its node is
   * hovered, or it is a legal drop target - so only then may it
   * take hits. Keeps invisible pins from swallowing clicks aimed at what IS
   * painted there (a widget row edge, a neighboring node's body).
   */
  private pinRevealed(
    scene: Scene,
    dropTargets?: ReadonlySet<string>,
  ): (node: SceneNode, pin: PinLayout) => boolean {
    let connected: Set<string> | undefined
    let wireless: Set<string> | undefined
    return (node, pin) => {
      if (pin.widgetBacked !== true || pin.direction !== 'in') return true
      if (dropTargets?.has(dropTargetKey(node.id, pin.portId, pin.direction)) === true) return true
      // A field driven by an input drawn without its wire has no pin to grab.
      wireless ??= new Set(
        scene.links
          .filter((link) => link.boundary === true && link.hidden === true && link.to.kind === 'port')
          .map((link) => {
            const to = link.to as Extract<SceneLink['to'], { kind: 'port' }>
            return `${to.node}\u0000${to.port}`
          }),
      )
      if (wireless.has(`${node.id}\u0000${pin.portId}`)) return false
      if (this.hoveredNode === node.id) return true
      // Lazily derive connectivity the way the renderer does each paint.
      connected ??= new Set(
        scene.links
          .filter((link) => link.to.kind === 'port')
          .map((link) => {
            const to = link.to as Extract<SceneLink['to'], { kind: 'port' }>
            return `${to.node}\u0000${to.port}`
          }),
      )
      return connected.has(`${node.id}\u0000${pin.portId}`)
    }
  }

  /** Tap hits obey the same connected/hovered/legal-target reveal contract as paint. */
  private widgetTapHits(scene: Scene, targets?: ReadonlySet<string>): Set<string> {
    const keys = new Set<string>(targets)
    for (const link of scene.links) {
      if (link.from.kind === 'widgetTap') keys.add(dropTargetKey(link.from.node, link.from.input, 'out', true))
    }
    if (this.hoveredNode !== undefined) {
      const node = scene.nodes.find((n) => n.id === this.hoveredNode)
      for (const pin of node?.layout.pins ?? [])
        if (pin.widgetTap === true) keys.add(dropTargetKey(node!.id, pin.portId, 'out', true))
    }
    return keys
  }

  /** Update hover reveals on change or when the host asks to re-announce the current hit. */
  private setHover(
    rerouteId: string | undefined,
    nodeId: string | undefined,
    toolboxButton: ToolboxButtonRect | undefined,
    announce = false,
  ): void {
    const toolboxButtonId = toolboxButton?.button.id
    if (
      !announce &&
      rerouteId === this.hoveredReroute &&
      nodeId === this.hoveredNode &&
      toolboxButtonId === this.hoveredToolboxButton
    ) return
    if (nodeId !== this.hoveredNode) this.host.onNodeHover?.(nodeId)
    this.hoveredReroute = rerouteId
    this.hoveredNode = nodeId
    this.hoveredToolboxButton = toolboxButtonId
    this.host.onToolboxHover?.(toolboxButton)
    if (rerouteId === undefined && nodeId === undefined && toolboxButton === undefined) this.host.onHoverTarget?.(undefined)
    this.pushOverlay()
  }

  private setLinkMidpointHover(linkId: string | undefined): void {
    if (linkId === this.hoveredLinkMidpoint) return
    this.hoveredLinkMidpoint = linkId
    this.pushOverlay()
  }

  /** The edge drawn hot: the one being dragged, else the hovered one. */
  private activeTextEdge(): { readonly nodeId: string; readonly valueKey: string } | undefined {
    const g = this.gesture
    if (g.kind === 'text-box-lines') return { nodeId: g.nodeId, valueKey: g.valueKey }
    return this.hoveredTextEdge
  }

  private setHoveredTextEdge(edge: { readonly nodeId: string; readonly valueKey: string } | undefined): void {
    if (edge?.nodeId === this.hoveredTextEdge?.nodeId && edge?.valueKey === this.hoveredTextEdge?.valueKey) return
    this.hoveredTextEdge = edge
    this.pushOverlay()
  }

  /** The node whose preview bar is drawn hot: the one being dragged, else the hovered one. */
  private activePreviewEdge(): string | undefined {
    const g = this.gesture
    if (g.kind === 'resize' && g.handle === 's') return g.nodeId
    return this.hoveredPreviewEdge
  }

  private setFocusedPreviewEdge(nodeId: string | undefined): void {
    if (nodeId === this.focusedPreviewEdge) return
    this.focusedPreviewEdge = nodeId
    this.pushOverlay()
  }

  /** Step the height of a node's open preview from its bar: a picture by `keyStep`, a text result by one row. */
  private stepPreviewEdge(nodeId: string, down: boolean): void {
    const scene = this.renderer.getScene()
    const node = scene.nodes.find((candidate) => candidate.id === nodeId)
    if (node === undefined || !previewEdgeShown(node)) {
      this.setFocusedPreviewEdge(undefined)
      return
    }
    const l = node.layout
    const step = l.textOutput !== undefined ? this.renderer.getDesignTokens().rowHeight : canvasPaintTokens.node.previewEdge.keyStep
    const height = Math.max(l.minHeight, l.height + (down ? step : -step))
    if (height === l.height) return
    this.host.dispatch({
      command: 'view.setNodeSize',
      params: {
        graphId: scene.graphId,
        nodeId,
        size: { width: Math.round(l.width), height: Math.round(height - (l.resizeHeightOffset ?? 0)) },
        ...(l.preview === undefined ? {} : { previewHeight: Math.round(l.preview.height + height - l.height) }),
      },
    })
  }

  private setHoveredPreviewEdge(nodeId: string | undefined): void {
    if (nodeId === this.hoveredPreviewEdge) return
    this.hoveredPreviewEdge = nodeId
    this.pushOverlay()
  }

  private setHoveredPreviewCaption(nodeId: string | undefined): void {
    if (nodeId === this.hoveredPreviewCaption) return
    this.hoveredPreviewCaption = nodeId
    this.pushOverlay()
  }

  private pictureHeightPreview: { readonly nodeId: string; readonly valueKey: string; readonly height: number } | undefined

  /**
   * Paint an unfolded editor's picture at `height` while its bottom edge is
   * dragged, without storing it; `undefined` drops the preview.
   */
  previewPictureHeight(preview: { readonly nodeId: string; readonly valueKey: string; readonly height: number } | undefined): void {
    this.pictureHeightPreview = preview
    this.pushOverlay()
  }

  /**
   * Store one unfolded editor's picture height. Every other row keeps its
   * height: a node with a manual size moves its stored height by the same
   * amount in the same undo step.
   */
  commitPictureHeight(nodeId: string, valueKey: string, height: number): void {
    const scene = this.renderer.getScene()
    const node = scene.nodes.find((candidate) => candidate.id === nodeId)
    if (node === undefined) return
    const projected = projectPictureHeight(node.layout, valueKey, height)
    if (projected === node.layout) return
    const space = projected.rows.find((row) => row.kind === 'editorSpace' && row.valueKey === valueKey)
    const setHeight: CommandInvocation = {
      command: 'view.setPictureHeight',
      params: { graphId: scene.graphId, nodeId, valueKey, height: space?.kind === 'editorSpace' ? space.picture?.height ?? null : null },
    }
    const size = node.layout.sizeOverride
    this.host.dispatch(composeBatch(scene.graphId, [], size === undefined ? [setHeight] : [setHeight, {
      command: 'view.setNodeSize',
      params: {
        graphId: scene.graphId,
        nodeId,
        size: { width: size.width, height: Math.max(0, Math.round(size.height + projected.height - node.layout.height)) },
      },
    }]))
  }

  private setFocusedTextEdge(edge: { readonly nodeId: string; readonly valueKey: string } | undefined): void {
    if (edge?.nodeId === this.focusedTextEdge?.nodeId && edge?.valueKey === this.focusedTextEdge?.valueKey) return
    this.focusedTextEdge = edge
    this.pushOverlay()
  }

  /**
   * Store one text box's height in lines. Every other row, the preview, and
   * the text output keep their heights: a node with a manual size moves its
   * stored height by the same amount in the same undo step, and the node's
   * resize surplus on this box gives way to the lines it now has.
   */
  private commitTextBoxLines(scene: Scene, nodeId: string, valueKey: string, lines: number): void {
    const node = scene.nodes.find((candidate) => candidate.id === nodeId)
    if (node === undefined) return
    const projected = projectTextBoxLines(node.layout, valueKey, lines, this.renderer.getDesignTokens())
    if (projected === node.layout) return
    const setLines: CommandInvocation = {
      command: 'view.setTextBoxLines',
      params: { graphId: scene.graphId, nodeId, inputId: valueKey, lines },
    }
    const size = node.layout.sizeOverride
    this.host.dispatch(composeBatch(scene.graphId, [], size === undefined ? [setLines] : [setLines, {
      command: 'view.setNodeSize',
      params: {
        graphId: scene.graphId,
        nodeId,
        size: { width: size.width, height: Math.max(0, Math.round(size.height + projected.height - node.layout.height)) },
      },
    }]))
  }

  private stepTextBox(edge: { readonly nodeId: string; readonly valueKey: string }, down: boolean): void {
    const scene = this.renderer.getScene()
    const row = scene.nodes.find((node) => node.id === edge.nodeId)?.layout.rows.find((candidate) =>
      candidate.kind === 'widget' && candidate.viewId === 'core.text' && candidate.valueKey === edge.valueKey)
    if (row?.kind !== 'widget') {
      this.setFocusedTextEdge(undefined)
      return
    }
    this.textBoxFit = undefined
    const step = canvasPaintTokens.widget.textBoxEdge.keyStepLines
    this.commitTextBoxLines(scene, edge.nodeId, edge.valueKey,
      clampTextBoxLines(visibleTextBoxLines(row, this.renderer.getDesignTokens()) + (down ? step : -step)))
  }

  /** Fit a box to its wrapped text; the same double-click again restores the height before. */
  private fitTextBox(scene: Scene, node: SceneNode, row: Extract<LayoutRow, { kind: 'widget' }>): void {
    const current = visibleTextBoxLines(row, this.renderer.getDesignTokens())
    const fit = this.textBoxFit
    if (fit !== undefined && fit.nodeId === node.id && fit.valueKey === row.valueKey && fit.fitted === current) {
      this.textBoxFit = undefined
      this.commitTextBoxLines(scene, node.id, row.valueKey, fit.before)
      return
    }
    const fitted = clampTextBoxLines(this.renderer.textBoxContentLines(node, row))
    this.textBoxFit = { nodeId: node.id, valueKey: row.valueKey, fitted, before: current }
    this.commitTextBoxLines(scene, node.id, row.valueKey, fitted)
  }


  /** Keep scene ids for routing across frames, but skip targets removed since paint. */
  minimizeTargets(scene: Scene, ids: ReadonlySet<string>): { id: string; collapsed: boolean }[] {
    return scene.nodes.flatMap(node => {
      if (!ids.has(node.id)) return []
      const view = this.host.nodeView ? this.host.nodeView(node) : { collapsed: node.layout.minimized }
      return view ? [{ id: node.id, collapsed: view.collapsed === true }] : []
    })
  }

  /**
   * Minimize or restore from a node's title bar. A selected node acts for the
   * whole selection (any open node minimizes all); otherwise the node alone.
   */
  private toggleMinimized(scene: Scene, node: SceneNode): void {
    const nodes = this.minimizeTargets(scene, this.selection.has(node.id) ? this.selection : new Set([node.id]))
    if (!nodes.some(candidate => candidate.id === node.id)) return
    this.host.dispatch({
      command: 'view.setNodeCollapsed',
      params: {
        graphId: scene.graphId,
        nodeIds: nodes.map((candidate) => candidate.id),
        collapsed: nodes.some(candidate => candidate.collapsed !== true),
      },
    })
  }

  /**
   * Track one pin or widget row, the minimize arrow, a badge and the
   * removable member under the pointer; repeated moves on them are repaint-free.
   */
  private setAffordanceHover(
    hit: Hit | undefined,
    titleControl: {
      readonly minimize?: string
      readonly badge?: { readonly nodeId: string; readonly badgeId: string }
      readonly member?: { readonly nodeId: string; readonly construct: string; readonly member: string }
    } = {},
  ): void {
    const frozen = this.host.frozen?.() === true
    if (frozen && hit?.kind !== 'button' && hit?.kind !== 'growth') hit = undefined
    const member = frozen ? undefined : titleControl.member
    const pin = hit?.kind === 'pin' || hit?.kind === 'widgetTap' ? hit : undefined
    const widget = hit?.kind === 'widget' ? hit : undefined
    const boxNode = hit?.kind === 'section' ? hit.node.id : undefined
    const boxId = hit?.kind === 'section' ? hit.row.sectionId : undefined
    const line = hit?.kind === 'line' ? { nodeId: hit.node.id, key: hit.line.key } : undefined
    const grip = hit?.kind === 'grip' && hit.grip.alone !== true
      ? { nodeId: hit.node.id, construct: hit.grip.construct, member: hit.grip.member }
      : undefined
    const button = hit?.kind === 'growth' ? { nodeId: hit.node.id, key: `growth:${hit.row.construct}` }
      : hit?.kind === 'button' ? { nodeId: hit.node.id, key: `button:${hit.row.buttonId}` }
      : hit?.kind === 'lookupRetry' ? { nodeId: hit.node.id, key: `lookup:${hit.row.noteId}` } : undefined
    const pinNode = pin?.node.id
    const pinPort = pin?.kind === 'widgetTap' ? pin.pin.portId : pin?.portId
    const pinDirection = pin?.kind === 'widgetTap' ? 'out' : pin?.direction
    const pinWidgetTap = pin?.kind === 'widgetTap' ? true : undefined
    const widgetNode = widget?.node.id
    const widgetValue = widget?.row.valueKey
    if (
      pinNode === this.hoveredPinNode &&
      pinPort === this.hoveredPinPort &&
      pinDirection === this.hoveredPinDirection &&
      pinWidgetTap === this.hoveredPinWidgetTap &&
      widgetNode === this.hoveredWidgetNode &&
      widgetValue === this.hoveredWidgetValue &&
      titleControl.minimize === this.hoveredMinimize &&
      titleControl.badge?.nodeId === this.hoveredBadge?.nodeId &&
      titleControl.badge?.badgeId === this.hoveredBadge?.badgeId &&
      boxNode === this.hoveredBoxNode &&
      boxId === this.hoveredBoxId &&
      line?.nodeId === this.hoveredLine?.nodeId &&
      line?.key === this.hoveredLine?.key &&
      grip?.nodeId === this.hoveredGrip?.nodeId &&
      grip?.construct === this.hoveredGrip?.construct &&
      grip?.member === this.hoveredGrip?.member &&
      member?.nodeId === this.hoveredMember?.nodeId &&
      member?.construct === this.hoveredMember?.construct &&
      member?.member === this.hoveredMember?.member &&
      button?.nodeId === this.hoveredButton?.nodeId &&
      button?.key === this.hoveredButton?.key
    ) return
    this.hoveredPinNode = pinNode
    this.hoveredPinPort = pinPort
    this.hoveredPinDirection = pinDirection
    this.hoveredPinWidgetTap = pinWidgetTap
    this.hoveredWidgetNode = widgetNode
    this.hoveredWidgetValue = widgetValue
    this.hoveredMinimize = titleControl.minimize
    this.hoveredBadge = titleControl.badge
    this.hoveredBoxNode = boxNode
    this.hoveredBoxId = boxId
    this.hoveredLine = line
    this.hoveredGrip = grip
    this.hoveredMember = member
    this.hoveredButton = button
    this.pushOverlay()
  }

  private clearAffordanceHoverFields(): void {
    this.hoveredPinNode = undefined
    this.hoveredPinPort = undefined
    this.hoveredPinDirection = undefined
    this.hoveredPinWidgetTap = undefined
    this.hoveredWidgetNode = undefined
    this.hoveredWidgetValue = undefined
    this.hoveredMinimize = undefined
    this.hoveredBadge = undefined
    this.hoveredBoxNode = undefined
    this.hoveredBoxId = undefined
    this.hoveredLine = undefined
    this.hoveredGrip = undefined
    this.hoveredMember = undefined
    this.hoveredButton = undefined
  }
}

/**
 * Where releasing a dragged member at world (`wx`, `wy`) puts it: the gap
 * between members nearest the pointer while it is over the group, as the
 * member's new index in the stored order and the node-local line that marks
 * it. The two gaps beside the member itself would leave it in place, so they
 * give none.
 */
export function memberDropAt(
  node: SceneNode,
  grip: MemberGrip,
  wx: number,
  wy: number,
): { readonly index: number; readonly line: { readonly x: number; readonly y: number; readonly width: number } } | undefined {
  const spans = memberSpans(node.layout, grip.construct)
  const from = spans.findIndex((span) => span.member === grip.member)
  if (from < 0) return undefined
  const x = wx - node.x
  const y = wy - node.y
  const group = node.layout.boxes?.find((candidate) => candidate.id === groupBoxKey(grip.construct))
  const top = group?.y ?? spans[0]!.top
  const bottom = group === undefined ? spans.at(-1)!.bottom : group.y + group.height
  const left = group?.x ?? 0
  const right = group === undefined ? node.layout.width : group.x + group.width
  if (x < left || x > right || y < top || y > bottom) return undefined
  const half = spans.length > 1 ? (spans[1]!.top - spans[0]!.bottom) / 2 : 0
  const gaps = spans.map((span, index) => index === 0 ? span.top - half : (spans[index - 1]!.bottom + span.top) / 2)
  gaps.push(spans.at(-1)!.bottom + half)
  let gap = 0
  for (const [index, gy] of gaps.entries()) if (Math.abs(gy - y) < Math.abs(gaps[gap]! - y)) gap = index
  if (gap === from || gap === from + 1) return undefined
  const dragged = spans[from]!
  return { index: gap > from ? gap - 1 : gap, line: { x: dragged.x, y: gaps[gap]!, width: dragged.width } }
}
