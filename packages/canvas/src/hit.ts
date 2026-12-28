/**
 * Hit testing. Pure functions over the Scene: world point -> what is
 * under it. The interaction controller translates hits + gestures into
 * command invocations; nothing here mutates anything.
 */

import type { TypeExpr } from '@dinkster/core'
import type { LayoutLine, LayoutRow, MemberGrip, MemberRemoval, PinLayout } from './layout.js'
import { canvasPaintTokens, defaultTokens, type CanvasDetailLevel } from './tokens.js'
import { linkControlOffset, wireSegments, type WireStyle } from './wire-route.js'
export { linkControlOffset } from './wire-route.js'
import { noteLookupRetryRect, shapeChainRect } from './layout.js'
import {
  boundaryFieldNode,
  frameContentOccludedAt,
  frameOccludedAt,
  netNameRect,
  scenePaintOrder,
  GROUP_HEADER_HEIGHT,
  REROUTE_RADIUS,
  REROUTE_SOCKET_OFFSET,
  REROUTE_SOCKET_RADIUS,
  type Scene,
  type SceneBoundaryNode,
  type SceneGroup,
  type SceneLink,
  type SceneNetStub,
  type SceneNode,
  type SceneReroute,
} from './scene.js'

/** World-space pin grab radius (generous: pins are small targets). */
export const PIN_HIT_RADIUS: number = canvasPaintTokens.hit.pinRadius

/** Only blank surfaces take a new socket. Pins, loop controls and fields own their hits. */
export function frameWireTarget(scene: Scene, hit: Hit, point: { x: number; y: number },
  wire: { moved: boolean; fromPort?: { node: string }; fromTap?: { node: string }; intoPort?: { node: string }; fromReroute?: string },
) {
  if (!wire.moved || !(hit.kind === 'body' || hit.kind === 'resize' || hit.kind === 'empty' ||
    hit.kind === 'header' && !hit.minimize)) return
  const fixed = wire.fromPort ?? wire.fromTap ?? wire.intoPort
  if (fixed === undefined && wire.fromReroute === undefined || !scenePaintOrder(scene).hasFrames) return
  const candidates = hit.kind === 'empty' ? scenePaintOrder(scene).nodes : [hit.node]
  for (let i = candidates.length - 1; i >= 0; i--) {
    const frame = candidates[i]!
    if (frame.frame === undefined || fixed?.node === frame.id) continue
    const x = point.x - frame.x, y = point.y - frame.y
    const { width, height, headerHeight } = frame.layout
    if (y < 0 || y > height || x < -PIN_HIT_RADIUS || x > width + PIN_HIT_RADIUS) continue
    const owner = fixed === undefined ? scene.reroutes.find(dot => dot.id === wire.fromReroute)?.source?.frameId
      : scene.nodes.find(node => node.id === fixed.node)?.source?.frameId
    const inside = owner === frame.id
    if (frame.regionKind !== undefined && x >= 0 && x <= width) {
      const { wallWidth, footHeight } = canvasPaintTokens.region
      if (x > wallWidth && x < width - wallWidth && y > headerHeight + frame.frame.stripHeight && y < height - footHeight) continue
    } else {
      // Plain frames and the outer grab margin retain their directional edges.
      if (y <= headerHeight || y >= height || (!inside && wire.intoPort !== undefined)) continue
      const edge = inside && wire.intoPort === undefined ? width : 0
      if (Math.abs(x - edge) > PIN_HIT_RADIUS) continue
    }
    // A descendant cannot be treated as a source outside its own ancestor.
    let parent = owner
    while (parent !== undefined && parent !== frame.id) parent = scene.nodes.find(node => node.id === parent)?.source?.frameId
    if (!inside && parent === frame.id) return
    return { frame, inside }
  }
}

/** Screen-space extent of each corner resize target. */
export const RESIZE_HIT_SIZE = canvasPaintTokens.hit.resizeSize

/** A node corner, or `s`: the bottom edge of a node whose preview is open, which sizes only its height. */
export type ResizeHandle = 'nw' | 'ne' | 'se' | 'sw' | 's'

/** World-space distance from a link's curve that still counts as a hit. */
export const LINK_HIT_RADIUS: number = canvasPaintTokens.hit.linkRadius

/**
 * Generous grab radius around a link's rendered midpoint dot: the dot is the
 * advertised click/split handle, so it forgives more than the thin curve.
 */
export const LINK_MIDPOINT_HIT_RADIUS = canvasPaintTokens.hit.linkMidpointRadius

/** World-space grab radius around a reroute dot (generous, like pins). */
export const REROUTE_HIT_RADIUS = REROUTE_RADIUS + canvasPaintTokens.hit.reroutePadding

/** World-space grab radius around a revealed reroute ghost socket. */
export const REROUTE_SOCKET_HIT_RADIUS = REROUTE_SOCKET_RADIUS + canvasPaintTokens.hit.rerouteSocketPadding

export type Hit =
  | { readonly kind: 'line'; readonly node: SceneNode; readonly line: LayoutLine }
  | {
      readonly kind: 'pin'
      readonly node: SceneNode
      /** Flattened port id (view lookup). Document identity is pin.address. */
      readonly portId: string
      readonly direction: 'in' | 'out'
      readonly innerFace?: boolean
      /** Pin center, world coords. */
      readonly x: number
      readonly y: number
      readonly type: TypeExpr
      /** The full pin layout: address (document identity), ghost, materialize. */
      readonly pin: PinLayout
    }
  | {
      readonly kind: 'widgetTap'
      readonly node: SceneNode
      readonly input: string
      readonly x: number
      readonly y: number
      readonly type: TypeExpr
      readonly pin: PinLayout
    }
  | {
      readonly kind: 'widget'
      readonly node: SceneNode
      readonly row: Extract<LayoutRow, { kind: 'widget' }>
      /** Row rect, world coords. */
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
      /** Pointer offset from the row origin, used by compact controls. */
      readonly localX: number
      readonly localY: number
      readonly shapeChain?: true
      /** Set for a field on a subgraph's Inputs panel; `node` is the panel's face (boundaryFieldNode). */
      readonly bnode?: SceneBoundaryNode
    }
  | {
      readonly kind: 'section'
      readonly node: SceneNode
      readonly row: Extract<LayoutRow, { kind: 'section' }>
      readonly bnode?: SceneBoundaryNode
    }
  | {
      /** A declared button; a click presses it. The rect is the button in world space. */
      readonly kind: 'button'
      readonly node: SceneNode
      readonly row: Extract<LayoutRow, { kind: 'button' }>
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
      /** Pointer offset from the button's left edge. */
      readonly localX: number
    }
  | {
      /** Grow-family affordance row: click materializes the offered member. */
      readonly kind: 'growth'
      readonly node: SceneNode
      readonly row: Extract<LayoutRow, { kind: 'growth' }>
    }
  /** A member's grip: dragging it moves the member within its group. */
  | {
      readonly kind: 'grip'
      readonly node: SceneNode
      readonly grip: MemberGrip
    }
  | {
      readonly kind: 'memberRemove'
      readonly node: SceneNode
      readonly remove: MemberRemoval
    }
  /** A lookup note's Try again: asks for the note's call again. */
  | {
      readonly kind: 'lookupRetry'
      readonly node: SceneNode
      readonly row: Extract<LayoutRow, { kind: 'note' }>
    }
  /** The bottom edge of a multiline text box: dragging it sets the box's height in lines. */
  | {
      readonly kind: 'text-box-edge'
      readonly node: SceneNode
      readonly row: Extract<LayoutRow, { kind: 'widget' }>
    }
  /** The caption row of a preview or text result that folds it. */
  | { readonly kind: 'preview-caption'; readonly node: SceneNode }
  | { readonly kind: 'header'; readonly node: SceneNode; readonly minimize?: true }
  | { readonly kind: 'body'; readonly node: SceneNode }
  | { readonly kind: 'resize'; readonly node: SceneNode; readonly handle: ResizeHandle }
  | {
      readonly kind: 'link'
      readonly link: SceneLink
      /** Pointer is inside the midpoint handle's generous grab radius. */
      readonly midpoint: boolean
    }
  | { readonly kind: 'reroute'; readonly reroute: SceneReroute }
  /**
   * A revealed ghost socket beside a hovered reroute dot: 'in' floats left
   * (drag seeks a producer for the junction), 'out' floats right (drag pulls
   * a new consumer noodle out of it). Only surfaced when the caller names
   * the hovered reroute - unhovered junctions never trap nearby clicks.
   */
  | {
      readonly kind: 'rerouteSocket'
      readonly reroute: SceneReroute
      readonly side: 'in' | 'out'
      /** Socket center, world coords. */
      readonly x: number
      readonly y: number
    }
  | { readonly kind: 'netStub'; readonly stub: SceneNetStub }
  /** A group's title band: drag handle + menu surface. */
  | { readonly kind: 'group-header'; readonly group: SceneGroup; readonly fold?: true }
  /** One of a group's four invisible corner resize targets. */
  | { readonly kind: 'group-resize'; readonly group: SceneGroup; readonly handle: ResizeHandle }
  /**
   * A boundary pseudo-node's pin. Boundary pins are anchors for derived
   * binding noodles, not (yet) link-drag sources; exposure editing lives in
   * boundary commands.
   */
  | {
      readonly kind: 'boundary-pin'
      readonly bnode: SceneBoundaryNode
      /** Boundary item id (opaque - never split). */
      readonly item: string
      readonly direction: 'in' | 'out'
      readonly x: number
      readonly y: number
      readonly type: TypeExpr
      readonly regionIndex?: true
      readonly regionUntil?: true
      /** True when the label row, rather than the physical pin, was hit. */
      readonly row?: true
    }
  /** A boundary pseudo-node's header band (drag handle). */
  | { readonly kind: 'boundary-header'; readonly bnode: SceneBoundaryNode }
  /** A boundary pseudo-node's body (also a drag handle; rows are inert). */
  | { readonly kind: 'boundary-body'; readonly bnode: SceneBoundaryNode }
  | { readonly kind: 'empty' }

export interface HitOptions {
  readonly wireStyle?: WireStyle
  /**
   * The reroute whose ghost sockets are currently revealed (hover state,
   * owned by the interaction controller). Only THAT junction's sockets are
   * hit-testable: hitTest stays pure while reveal-before-grab is preserved.
   */
  readonly rerouteSockets?: string
  /** Revealed tap keys (`nodeId:portId:out:tap`), including connected/hovered taps. */
  readonly widgetTaps?: ReadonlySet<string>
  /** Viewport scale; keeps node resize targets a constant screen-space size. */
  readonly scale?: number
  /** Renderer-owned density tier; overview omits row-level pointer targets. */
  readonly detailLevel?: CanvasDetailLevel
  /**
   * Whether a normally-hidden widget-backed input pin is currently revealed
   * (connected, node hovered, or a legal drop target) - the caller
   * mirrors the renderer's paint suppression so an invisible pin never
   * swallows a hit aimed at what's actually painted there. Absent: every
   * pin is hit-testable (pure-geometry callers, tests).
   */
  readonly pinRevealed?: (node: SceneNode, pin: PinLayout) => boolean
  /** Editor width inside a row that also contains a lens control. */
  readonly widgetContentWidth?: (node: SceneNode, row: Extract<LayoutRow, { kind: 'widget' }>) => number
  readonly textScrollbarWidth?: (nodeId: string, valueKey: string) => number
}

const overviewHitRadius = (
  worldRadius: number,
  screenRadius: number,
  options: HitOptions | undefined,
): number => options?.detailLevel === 'overview'
  ? Math.max(worldRadius, screenRadius / Math.max(options.scale ?? 1, Number.EPSILON))
  : worldRadius

/** Invisible four-corner resize targets, expressed in screen pixels. */
export function nodeResizeHandle(
  node: SceneNode,
  wx: number,
  wy: number,
  scale = 1,
): ResizeHandle | undefined {
  if (node.layout.minimized) return undefined
  const screenScale = Math.max(scale, Number.EPSILON)
  const corner = RESIZE_HIT_SIZE / screenScale
  const left = node.x
  const top = node.y
  const right = left + node.layout.width
  const bottom = top + node.layout.height
  if (Math.abs(wx - left) <= corner && Math.abs(wy - top) <= corner) return 'nw'
  if (Math.abs(wx - right) <= corner && Math.abs(wy - top) <= corner) return 'ne'
  if (Math.abs(wx - right) <= corner && Math.abs(wy - bottom) <= corner) return 'se'
  if (Math.abs(wx - left) <= corner && Math.abs(wy - bottom) <= corner) return 'sw'
  if (previewEdgeShown(node) && wx >= left && wx <= right) {
    const edge = canvasPaintTokens.node.previewEdge
    if (wy >= bottom - edge.hitAbove && wy <= bottom + edge.hitBelow) return 's'
  }
  return undefined
}

/**
 * True when a node's bottom edge carries the bar that sizes its open preview:
 * the preview has its picture area, or its text result is open, and the node
 * is not minimized.
 */
export function previewEdgeShown(node: SceneNode): boolean {
  const l = node.layout
  if (l.minimized === true || node.audioPreview === true) return false
  return l.preview !== undefined ? l.preview.compact !== true : l.textOutput !== undefined && l.textOutput.folded !== true
}

/** The text box whose bottom-edge band holds the point, if any. */
export function textBoxEdgeAt(
  node: SceneNode,
  wx: number,
  wy: number,
  widgetContentWidth?: HitOptions['widgetContentWidth'],
  textScrollbarWidth?: HitOptions['textScrollbarWidth'],
): Extract<LayoutRow, { kind: 'widget' }> | undefined {
  const edge = canvasPaintTokens.widget.textBoxEdge
  for (const row of node.layout.rows) {
    if (row.kind !== 'widget' || row.viewId !== 'core.text' || row.inactive === true || row.ghost === true) continue
    const width = widgetContentWidth?.(node, row) ?? row.width ?? node.layout.width - row.inset * 2
    if (wx < node.x + row.inset || wx > node.x + row.inset + width) continue
    const bottom = node.y + row.y + row.height
    if (wy < bottom - edge.hitAbove || wy > bottom + edge.hitBelow) continue
    // A thumb at the end of its travel overlaps the resize band.
    if (wy < bottom && wx > node.x + row.inset + width - (textScrollbarWidth?.(node.id, row.valueKey) ?? 0)) continue
    return row
  }
  return undefined
}

/** The member grip whose box, across its row's full height, holds the point. */
export function gripAt(node: SceneNode, wx: number, wy: number): MemberGrip | undefined {
  const half = canvasPaintTokens.node.box.grip.hit / 2
  for (const row of node.layout.rows) {
    if ((row.kind !== 'member' && row.kind !== 'widget' && row.kind !== 'ports') || row.reorder === undefined) continue
    const ry = node.y + row.y
    if (wy < ry || wy > ry + row.height) continue
    // The target stops at a field's edge, so the field keeps its own end.
    if (row.kind === 'widget' && wx >= node.x + row.inset) continue
    if (Math.abs(wx - node.x - row.reorder.gripX) <= half) return row.reorder
  }
  return undefined
}

/** The remove cross at a member line's end or in its box header. */
function memberRemoveAt(node: SceneNode, wx: number, wy: number): MemberRemoval | undefined {
  const box = canvasPaintTokens.node.box
  for (const row of node.layout.rows) {
    if ((row.kind !== 'member' && row.kind !== 'widget' && row.kind !== 'ports' && row.kind !== 'button') || row.crossInset === undefined || row.remove === undefined) continue
    const right = node.x + node.layout.width - row.crossInset
    const cy = node.y + (row.kind === 'member'
      ? row.top + (defaultTokens.rowHeight - defaultTokens.rowGeometry.fieldInsetY * 2) / 2
      : row.y + defaultTokens.rowHeight / 2)
    if (wx >= right - box.cross.size - box.cross.fieldGap / 2 && wx <= right + box.cross.fieldGap / 2 && Math.abs(wy - cy) <= defaultTokens.rowHeight / 2) return row.remove
  }
  return undefined
}

/** The minimize arrow's square target at the left end of a node's title bar. */
export function minimizeArrowRect(node: SceneNode): { x: number; y: number; width: number; height: number } {
  const { left, target } = canvasPaintTokens.node.minimizeArrow
  const size = Math.min(target, node.layout.headerHeight)
  const inset = node.frame !== undefined && node.regionKind !== undefined ? canvasPaintTokens.region.inset : 0
  return { x: node.x + (node.frame?.header?.x ?? 0) + left + inset,
    y: node.y + (node.layout.headerHeight - size) / 2, width: size, height: size }
}

/**
 * True when the point is on the caption row that folds a node's preview or
 * text result. A capable node can set its preference before a result arrives.
 */
export function previewCaptionAt(node: SceneNode, wx: number, wy: number): boolean {
  const l = node.layout
  const region = l.preview !== undefined
    ? node.previewCapable || l.preview.compact !== true || l.preview.folded === true ? l.preview : undefined
    : l.textOutput
  if (region === undefined) return false
  const x = node.x + region.x
  const y = node.y + region.y
  return wx >= x && wx <= x + region.width &&
    wy >= y && wy <= y + Math.min(region.height, defaultTokens.previewCaptionHeight)
}

/**
 * Topmost hit at a world point. Scene order is draw order, so scan nodes in
 * reverse. Pins are checked across ALL nodes first (they overhang node edges
 * and must win against a neighboring node's body).
 */
export function hitTest(scene: Scene, wx: number, wy: number, opts?: HitOptions): Hit {
  const nodes = scenePaintOrder(scene).nodes
  const contentDetail = opts?.detailLevel !== 'overview'
  const pinHitRadius = overviewHitRadius(PIN_HIT_RADIUS, canvasPaintTokens.hit.overviewPinRadius, opts)
  const linkHitRadius = overviewHitRadius(LINK_HIT_RADIUS, canvasPaintTokens.hit.overviewLinkRadius, opts)
  const rerouteHitRadius = overviewHitRadius(REROUTE_HIT_RADIUS, canvasPaintTokens.hit.overviewRerouteRadius, opts)
  // Pin passes run in reverse paint order (boundary nodes paint above
  // nodes), so where pins overlap across layers the topmost painted pin wins.

  // Boundary pseudo-node pins overhang like node pins do.
  const bPin = hitTestBoundaryPin(scene, wx, wy, pinHitRadius)
  if (bPin) return bPin

  // Pins pressed together on a closed box's row overlap: the nearest center
  // wins, and a field's output pin wins a tie.
  let tap: Extract<Hit, { kind: 'widgetTap' }> | undefined
  let tapDistance = pinHitRadius
  for (let i = nodes.length - 1; i >= 0 && tap === undefined; i--) {
    const node = nodes[i]!
    if (node.layout.minimized || frameOccludedAt(scene, node, wx, wy)) continue
    for (const pin of node.layout.pins) {
      // A kept row's pin keeps its wire; no wire starts or ends on it.
      if (pin.widgetTap !== true || pin.stacked === true || pin.lineHidden === true || pin.kept !== undefined || !opts?.widgetTaps?.has(`${node.id}:${pin.portId}:out:tap`)) continue
      const x = node.x + node.layout.width
      const y = node.y + pin.y
      const distance = Math.hypot(wx - x, wy - y)
      if (distance <= tapDistance && (tap === undefined || distance < tapDistance)) {
        tapDistance = distance
        tap = { kind: 'widgetTap', node, input: pin.address.port as string, x, y, type: pin.type, pin }
      }
    }
  }
  const pin = hitTestPin(scene, wx, wy, opts?.pinRevealed, pinHitRadius)
  if (pin && (tap === undefined || Math.hypot(wx - pin.x, wy - pin.y) < tapDistance)) return pin
  if (tap) return tap

  // Boundary pseudo-nodes draw ABOVE regular nodes, so they hit first.
  for (let i = scene.boundaryNodes.length - 1; i >= 0; i--) {
    const bnode = scene.boundaryNodes[i]!
    const l = bnode.layout
    if (wx < bnode.x || wx > bnode.x + l.width || wy < bnode.y || wy > bnode.y + l.height) continue
    if (wy <= bnode.y + l.headerHeight) return { kind: 'boundary-header', bnode }
    if (contentDetail) {
      const face = boundaryFieldNode(bnode)
      const grip = face === undefined ? undefined : gripAt(face, wx, wy)
      if (grip !== undefined) return { kind: 'grip', node: face!, grip }
      for (const row of l.rows) {
        if (face !== undefined && wy >= bnode.y + row.y && wy <= bnode.y + row.y + row.height) {
          if (row.kind === 'section' && wx >= bnode.x + row.inset && wx <= bnode.x + l.width - row.inset)
            return { kind: 'section', node: face, row, bnode }
          if (row.kind === 'growth') return { kind: 'growth', node: face, row }
        }
        // A field wired outside the subgraph is not edited here: it is body.
        if (row.kind === 'widget' && face !== undefined && !Object.hasOwn(bnode.fields!.wired, row.valueKey)) {
          const ry = bnode.y + row.y
          const width = row.width ?? l.width - row.inset * 2
          if (wy < ry || wy > ry + row.height || wx < bnode.x + row.inset || wx > bnode.x + row.inset + width) continue
          return {
            kind: 'widget', node: face, row, bnode,
            x: bnode.x + row.inset, y: ry, width: opts?.widgetContentWidth?.(face, row) ?? width,
            height: row.height, localX: wx - bnode.x - row.inset, localY: wy - ry,
          }
        }
        if (row.kind !== 'ports') continue
        const slot = row.input ?? row.output
        if (slot && row.editOwner === undefined && slot.portId !== '__add__' && wy >= bnode.y + row.y && wy <= bnode.y + row.y + row.height) {
          const direction = bnode.side === 'inputs' ? 'out' : 'in'
          return {
            kind: 'boundary-pin',
            bnode,
            item: slot.portId,
            direction,
            x: direction === 'in' ? bnode.x : bnode.x + l.width,
            y: bnode.y + row.y + row.height / 2,
            type: slot.type,
            row: true,
            ...(slot.regionIndex ? { regionIndex: true } : {}),
            ...(slot.regionUntil ? { regionUntil: true } : {}),
          }
        }
      }
    }
    return { kind: 'boundary-body', bnode }
  }

  // Net stub tags overhang node edges; like pins they beat node bodies.
  const stub = hitTestNetStub(scene, wx, wy)
  if (stub) return { kind: 'netStub', stub }

  let frameBody: SceneNode | undefined
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (frameOccludedAt(scene, node, wx, wy)) continue
    const l = node.layout
    const right = node.x + l.width
    const bottom = node.y + l.height
    const minimizedProxy = l.minimized === true &&
      Math.abs(wy - (node.y + l.headerHeight / 2)) <= pinHitRadius &&
      (Math.abs(wx - node.x) <= pinHitRadius || Math.abs(wx - right) <= pinHitRadius)
    const inside = wx >= node.x && wx <= right && wy >= node.y && wy <= bottom
    // Row controls are boundary affordances too: edge steppers and sockets
    // must remain usable where they meet the resize band.
    if (inside && contentDetail) {
      // The screen-sized corner grows over the title control as zoom decreases.
      if (wy <= node.y + l.headerHeight) {
        const rect = minimizeArrowRect(node)
        if (wx >= rect.x && wx <= rect.x + rect.width && wy >= rect.y && wy <= rect.y + rect.height) {
          return { kind: 'header', node, minimize: true }
        }
      }
      // The node's corners stay resizable where a text box edge meets them.
      const edge = textBoxEdgeAt(node, wx, wy, opts?.widgetContentWidth, opts?.textScrollbarWidth)
      if (edge !== undefined && nodeResizeHandle(node, wx, wy, opts?.scale) === undefined) {
        return { kind: 'text-box-edge', node, row: edge }
      }
      if (previewCaptionAt(node, wx, wy) && nodeResizeHandle(node, wx, wy, opts?.scale) === undefined) {
        return { kind: 'preview-caption', node }
      }
      const remove = memberRemoveAt(node, wx, wy)
      if (remove !== undefined) return { kind: 'memberRemove', node, remove }
      for (const line of l.lines ?? []) {
        if (line.folded || line.railInset === undefined) continue
        const first = l.rows[line.first]!
        const last = l.rows[line.last]!
        if (wx >= node.x + line.railInset && wx <= node.x + line.railInset + canvasPaintTokens.node.line.railWidth &&
          wy >= node.y + first.y && wy <= node.y + last.y + last.height) return { kind: 'line', node, line }
      }
      const grip = gripAt(node, wx, wy)
      if (grip !== undefined) return { kind: 'grip', node, grip }
      for (const row of l.rows) {
        const chain = row.kind === 'widget' ? shapeChainRect(l, row) : undefined
        if (row.kind === 'widget' && chain !== undefined && wx >= node.x + chain.x && wx <= node.x + chain.x + chain.size &&
          wy >= node.y + chain.y && wy <= node.y + chain.y + chain.size) return {
          kind: 'widget', node, row, shapeChain: true, x: node.x + chain.x, y: node.y + chain.y,
          width: chain.size, height: chain.size, localX: wx - node.x - chain.x, localY: wy - node.y - chain.y,
        }
        if (row.kind === 'note' && row.lookup?.retry !== undefined) {
          const retry = noteLookupRetryRect(row, l.width)!
          if (wy >= node.y + retry.y && wy <= node.y + retry.y + retry.height && wx >= node.x + retry.x && wx <= node.x + retry.x + retry.width) {
            return { kind: 'lookupRetry', node, row }
          }
        }
        if (row.kind === 'ports' || row.kind === 'fallback' || row.kind === 'note' || row.kind === 'member') continue
        const ry = node.y + row.y
        if (wy < ry || wy > ry + row.height) continue
        if (row.kind === 'section') {
          // The header, closed row or tab spans the box, not the node's margin.
          if (wx < node.x + row.inset || wx > node.x + l.width - row.inset) continue
          return { kind: 'section', node, row }
        }
        if (row.kind === 'growth') return { kind: 'growth', node, row }
        // An unfolded editor's own controls lie over its space; the rest of it is the node's body.
        if (row.kind === 'editorSpace' || row.kind === 'fieldStatus') continue
        const width = row.width ?? l.width - row.inset * 2
        if (wx < node.x + row.inset || wx > node.x + row.inset + width) continue
        if (row.kind === 'button') {
          return { kind: 'button', node, row, x: node.x + row.inset, y: ry, width, height: row.height, localX: wx - node.x - row.inset }
        }
        return {
          kind: 'widget', node, row,
          x: node.x + row.inset, y: ry, width: opts?.widgetContentWidth?.(node, row) ?? width,
          height: row.height, localX: wx - node.x - row.inset, localY: wy - ry,
        }
      }
    }
    // Check each node in draw order before its body. This lets a top node's
    // strict body beat a lower node's outset while preserving corner reach.
    const resize = contentDetail ? nodeResizeHandle(node, wx, wy, opts?.scale) : undefined
    if (resize) {
      // A child's invisible corner must not reach over its frame's header or exterior corners.
      const parent = node.source === undefined ? undefined : nodes.find((candidate) => candidate.id === node.source!.frameId)
      if (parent === undefined || wx >= parent.x && wx <= parent.x + parent.layout.width &&
        wy >= parent.y + parent.layout.headerHeight + (parent.frame?.stripHeight ?? 0) && wy <= parent.y + parent.layout.height) {
        return { kind: 'resize', node, handle: resize }
      }
    }
    if (!inside && !minimizedProxy) continue
    if (wy <= node.y + l.headerHeight) return { kind: 'header', node }
    if (contentDetail) {
      const remove = memberRemoveAt(node, wx, wy)
      if (remove !== undefined) return { kind: 'memberRemove', node, remove }
      const grip = gripAt(node, wx, wy)
      if (grip !== undefined) return { kind: 'grip', node, grip }
      for (const row of l.rows) {
        if (row.kind === 'note' && row.lookup?.retry !== undefined) {
          const retry = noteLookupRetryRect(row, l.width)!
          if (wy >= node.y + retry.y && wy <= node.y + retry.y + retry.height && wx >= node.x + retry.x && wx <= node.x + retry.x + retry.width) {
            return { kind: 'lookupRetry', node, row }
          }
        }
        if (row.kind === 'ports' || row.kind === 'fallback' || row.kind === 'note' || row.kind === 'member') continue
        const ry = node.y + row.y
        if (wy < ry || wy > ry + row.height) continue
        if (row.kind === 'section') {
          // The header, closed row or tab spans the box, not the node's margin.
          if (wx < node.x + row.inset || wx > node.x + l.width - row.inset) continue
          return { kind: 'section', node, row }
        }
        if (row.kind === 'growth') return { kind: 'growth', node, row }
        // An unfolded editor's own controls lie over its space; the rest of it is the node's body.
        if (row.kind === 'editorSpace' || row.kind === 'fieldStatus') continue
        const width = row.width ?? l.width - row.inset * 2
        if (wx < node.x + row.inset || wx > node.x + row.inset + width) continue
        if (row.kind === 'button') {
          return { kind: 'button', node, row, x: node.x + row.inset, y: ry, width, height: row.height, localX: wx - node.x - row.inset }
        }
        return {
          kind: 'widget',
          node,
          row,
          x: node.x + row.inset,
          y: ry,
          width: opts?.widgetContentWidth?.(node, row) ?? width,
          height: row.height,
          localX: wx - node.x - row.inset,
          localY: wy - ry,
        }
      }
    }
    if (node.frame !== undefined) frameBody ??= node
    else return { kind: 'body', node }
  }

  // Reroute dots sit ON the noodles, so they win against the links they join.
  // The central dot beats its own ghost sockets where their radii overlap:
  // moving the junction stays the primary gesture.
  const reroute = hitTestReroute(scene, wx, wy, rerouteHitRadius)
  if (reroute) return { kind: 'reroute', reroute }

  // Revealed ghost sockets (hovered reroute only) also sit on the noodles.
  if (contentDetail && opts?.rerouteSockets !== undefined) {
    const hovered = scene.reroutes.find((r) => r.id === opts.rerouteSockets &&
      !frameContentOccludedAt(scene, r.source?.frameId, wx, wy))
    const side = hovered && rerouteSocketAt(hovered, wx, wy)
    if (hovered && side) {
      const x = hovered.x + (side === 'in' ? -REROUTE_SOCKET_OFFSET : REROUTE_SOCKET_OFFSET)
      return { kind: 'rerouteSocket', reroute: hovered, side, x, y: hovered.y }
    }
  }

  const link = hitTestLink(scene, wx, wy, contentDetail, linkHitRadius, opts?.wireStyle)
  if (link) {
    // Net delivery noodles advertise no midpoint handle (no dot is painted),
    // so their curve hits never carry the midpoint flag.
    const midpoint = contentDetail && link.netId === undefined &&
      Math.hypot(wx - (link.x1 + link.x2) / 2, wy - (link.y1 + link.y2) / 2) <= LINK_MIDPOINT_HIT_RADIUS
    return { kind: 'link', link, midpoint }
  }

  // Groups draw UNDER everything, so they hit last. Only the title band and
  // the resize corners are interactive; the body falls through to 'empty'
  // (pan/click-through), so a group never traps canvas gestures.
  const group = hitTestGroup(scene, wx, wy, opts?.scale, contentDetail)
  if (group) return group

  if (frameBody !== undefined) return { kind: 'body', node: frameBody }
  return { kind: 'empty' }
}

/** Topmost group whose header band or resize corner contains the point. */
export function hitTestGroup(
  scene: Scene,
  wx: number,
  wy: number,
  scale = 1,
  resizeEnabled = true,
): Extract<Hit, { kind: 'group-header' | 'group-resize' }> | undefined {
  const corner = RESIZE_HIT_SIZE / Math.max(scale, Number.EPSILON)
  for (let i = scene.groups.length - 1; i >= 0; i--) {
    const g = scene.groups[i]!
    if (frameContentOccludedAt(scene, g.source?.frameId, wx, wy)) continue
    const right = g.x + g.width
    const bottom = g.y + g.height
    // The visible fold control wins where the screen-sized resize corner overlaps it.
    if (resizeEnabled && wx >= g.x && wx <= Math.min(right, g.x + GROUP_HEADER_HEIGHT) &&
      wy >= g.y && wy <= Math.min(bottom, g.y + GROUP_HEADER_HEIGHT)) {
      return { kind: 'group-header', group: g, fold: true }
    }
    let handle: ResizeHandle | undefined
    if (Math.abs(wx - g.x) <= corner && Math.abs(wy - g.y) <= corner) handle = 'nw'
    else if (Math.abs(wx - right) <= corner && Math.abs(wy - g.y) <= corner) handle = 'ne'
    else if (Math.abs(wx - right) <= corner && Math.abs(wy - bottom) <= corner) handle = 'se'
    else if (Math.abs(wx - g.x) <= corner && Math.abs(wy - bottom) <= corner) handle = 'sw'
    if (resizeEnabled && !g.folded && handle) return { kind: 'group-resize', group: g, handle }
    if (wx < g.x || wx > right || wy < g.y || wy > bottom) continue
    if (wy <= g.y + GROUP_HEADER_HEIGHT) return { kind: 'group-header', group: g }
  }
  return undefined
}

/**
 * Which of a reroute's ghost sockets contains the point, if either: 'in' is
 * the left socket, 'out' the right. Pure geometry - the caller decides
 * whether the sockets are revealed at all (hover state lives above).
 */
export function rerouteSocketAt(r: SceneReroute, wx: number, wy: number): 'in' | 'out' | undefined {
  if (Math.hypot(wx - (r.x - REROUTE_SOCKET_OFFSET), wy - r.y) <= REROUTE_SOCKET_HIT_RADIUS) return 'in'
  if (Math.hypot(wx - (r.x + REROUTE_SOCKET_OFFSET), wy - r.y) <= REROUTE_SOCKET_HIT_RADIUS) return 'out'
  return undefined
}

/**
 * Reveal radius for a reroute's ghost sockets: the whole halo spanning the
 * dot, both sockets, and the stems between them. Larger than the dot's grab
 * radius on purpose - approaching a socket position directly must reveal it
 * without first passing over the dot.
 */
export const REROUTE_REVEAL_RADIUS = REROUTE_SOCKET_OFFSET + REROUTE_SOCKET_HIT_RADIUS

/**
 * Nearest reroute whose ghost-socket halo contains the point (reveal zone,
 * NOT grab zone: grabbing the dot or a socket keeps its own tighter radius).
 */
export function hitTestRerouteRevealZone(scene: Scene, wx: number, wy: number): SceneReroute | undefined {
  let best: SceneReroute | undefined
  let bestDist = REROUTE_REVEAL_RADIUS
  for (const r of scene.reroutes) {
    if (frameContentOccludedAt(scene, r.source?.frameId, wx, wy)) continue
    const d = Math.hypot(wx - r.x, wy - r.y)
    if (d <= bestDist) {
      bestDist = d
      best = r
    }
  }
  return best
}

/**
 * Topmost node whose bounds (padded by the pin grab radius on the left and
 * right edges, where pins protrude) contain the point. Hover affordances
 * only - real gestures resolve through hitTest.
 */
export function hoveredNodeAt(scene: Scene, wx: number, wy: number): SceneNode | undefined {
  const nodes = scenePaintOrder(scene).nodes
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (frameOccludedAt(scene, node, wx, wy)) continue
    const l = node.layout
    if (
      wx >= node.x - PIN_HIT_RADIUS &&
      wx <= node.x + l.width + PIN_HIT_RADIUS &&
      wy >= node.y &&
      wy <= node.y + l.height
    ) {
      return node
    }
  }
  return undefined
}

/** Nearest reroute dot within REROUTE_HIT_RADIUS of the point. */
export function hitTestReroute(
  scene: Scene,
  wx: number,
  wy: number,
  hitRadius = REROUTE_HIT_RADIUS,
): SceneReroute | undefined {
  let best: SceneReroute | undefined
  let bestDist = hitRadius
  for (const r of scene.reroutes) {
    if (frameContentOccludedAt(scene, r.source?.frameId, wx, wy)) continue
    const d = Math.hypot(wx - r.x, wy - r.y)
    if (d <= bestDist) {
      bestDist = d
      best = r
    }
  }
  return best
}

/** Topmost net stub tag containing the point (rects precomputed in the scene). */
export function hitTestNetStub(scene: Scene, wx: number, wy: number): SceneNetStub | undefined {
  for (let i = scene.netStubs.length - 1; i >= 0; i--) {
    const s = scene.netStubs[i]!
    const owner = scene.nodes.find(node => node.id === s.nodeId)?.source?.frameId
    if (frameContentOccludedAt(scene, owner, wx, wy)) continue
    if (wx >= s.x && wx <= s.x + s.width && wy >= s.y && wy <= s.y + s.height) return s
  }
  return undefined
}

/**
 * Conservative world-space bounds of a link's cubic: the control hull. The
 * control points sit at (x1+dx, y1) and (x2-dx, y2), so a long REVERSE link
 * (x2 < x1) bulges well past both endpoints horizontally; y stays within
 * [y1, y2] because the control ys equal the endpoint ys.
 * The opt-in routes also stay inside this hull: their exits are shorter
 * than the minimum cubic handle and their turns stay between endpoint ys.
 */
export function linkBounds(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const dx = linkControlOffset(x1, x2)
  return {
    minX: Math.min(x1, x2 - dx),
    maxX: Math.max(x1 + dx, x2),
    minY: Math.min(y1, y2),
    maxY: Math.max(y1, y2),
  }
}

/** Distance from point (px, py) to segment (ax, ay)-(bx, by). Overflow-safe
 * for all finite inputs: the projection is computed on the segment scaled by
 * its largest component, so squaring never overflows to Infinity (which
 * would make t NaN, poison Math.min-folded accumulators, and defeat
 * NaN-always-false pruning comparisons downstream). */
function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const m = Math.max(Math.abs(dx), Math.abs(dy))
  if (m === 0) return Math.hypot(px - ax, py - ay)
  const ux = dx / m
  const uy = dy / m
  const lenSq = ux * ux + uy * uy // in [1, 2], never overflows
  const t = Math.max(0, Math.min(1, (((px - ax) / m) * ux + ((py - ay) / m) * uy) / lenSq))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** Curve-to-chord error bound below which a cubic span counts as a segment.
 * Measured distances are accurate to within this bound, so a hit/miss
 * verdict can only differ from the exact curve within 0.5 world units of
 * the LINK_HIT_RADIUS boundary - well inside a noodle's visual width. */
const CUBIC_FLATNESS = 0.5

/** Unit in the last place of |v|: the spacing of representable doubles at
 * that magnitude. Conservative to within one binade at power-of-two
 * boundaries (Math.log2 rounding), which only widens the stagnation guard
 * by at most 2x - never below one actual ulp. */
function ulpOf(v: number): number {
  const a = Math.abs(v)
  if (a === 0) return Number.MIN_VALUE
  return 2 ** Math.max(Math.floor(Math.log2(a)) - 52, -1074)
}

/** Overflow-safe midpoint: halves are exact, and the rounded sum always
 * lies within [min(a,b), max(a,b)], so subdivision hulls nest. */
function mid(a: number, b: number): number {
  return a / 2 + b / 2
}

/**
 * Distance from a point to a cubic bezier, by adaptive De Casteljau
 * flattening over an explicit work stack: a span whose control points sit
 * within CUBIC_FLATNESS of its endpoint chord measures as one segment;
 * anything else splits at t=0.5. There is NO fixed depth or sample cap:
 * subdivision runs until the flatness test succeeds or float subdivision
 * reaches its representation floor (span hull within a few ulps of its
 * coordinates, or a split that reproduces its parent bitwise). Error is
 * therefore bounded by CUBIC_FLATNESS down to that float floor - the same
 * floor the painted curve's own evaluation has, so no representable
 * geometry is measured coarser than the budget. Non-finite inputs (e.g. an
 * overflowed control offset) fail closed as a miss. `limit` prunes: the
 * curve lies inside its control-point bounding box, so a span whose box is
 * farther than the best distance so far cannot improve it.
 */
function cubicDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x2: number,
  y2: number,
  limit: number,
): number {
  if (
    !Number.isFinite(px) || !Number.isFinite(py) ||
    !Number.isFinite(x1) || !Number.isFinite(y1) ||
    !Number.isFinite(c1x) || !Number.isFinite(c1y) ||
    !Number.isFinite(c2x) || !Number.isFinite(c2y) ||
    !Number.isFinite(x2) || !Number.isFinite(y2)
  ) {
    return Infinity
  }
  let best = Infinity
  // LIFO stack of spans, 8 numbers each: p1, q1 (control), q2 (control), p2.
  // All midpoints below use overflow-safe halving, so every span stays
  // finite and every child hull nests inside its parent hull.
  const stack: number[] = [x1, y1, c1x, c1y, c2x, c2y, x2, y2]
  while (stack.length > 0) {
    const p2y = stack.pop()!
    const p2x = stack.pop()!
    const q2y = stack.pop()!
    const q2x = stack.pop()!
    const q1y = stack.pop()!
    const q1x = stack.pop()!
    const p1y = stack.pop()!
    const p1x = stack.pop()!
    const minX = Math.min(p1x, q1x, q2x, p2x)
    const maxX = Math.max(p1x, q1x, q2x, p2x)
    const minY = Math.min(p1y, q1y, q2y, p2y)
    const maxY = Math.max(p1y, q1y, q2y, p2y)
    const bx = Math.max(0, Math.max(minX - px, px - maxX))
    const by = Math.max(0, Math.max(minY - py, py - maxY))
    if (Math.hypot(bx, by) > Math.min(limit, best)) continue
    // Terminate when the whole hull fits the flatness budget (the chord is
    // then within CUBIC_FLATNESS of every curve point; covers zero-length
    // chords), or when the hull extent is within a few ulps of its
    // coordinates - float subdivision cannot resolve finer geometry there.
    const spanX = maxX - minX
    const spanY = maxY - minY
    if (
      Math.hypot(spanX, spanY) <= CUBIC_FLATNESS ||
      (spanX <= 4 * ulpOf(Math.max(Math.abs(minX), Math.abs(maxX))) &&
        spanY <= 4 * ulpOf(Math.max(Math.abs(minY), Math.abs(maxY))))
    ) {
      best = Math.min(best, segmentDistance(px, py, p1x, p1y, p2x, p2y))
      continue
    }
    // Flat when both controls are near the chord LINE and the hull does not
    // extend past the chord along it (deviation covers the perpendicular;
    // the projection check covers control overhang past endpoints, which
    // reverse links have at the top level).
    const chordLen = Math.hypot(p2x - p1x, p2y - p1y)
    if (chordLen > 0) {
      const nx = (p2y - p1y) / chordLen
      const ny = (p1x - p2x) / chordLen
      const d1 = Math.abs((q1x - p1x) * nx + (q1y - p1y) * ny)
      const d2 = Math.abs((q2x - p1x) * nx + (q2y - p1y) * ny)
      // Each factor is pre-divided by chordLen so the products never
      // overflow to Infinity (which would make t1/t2 NaN and silently
      // disable flat detection at huge coordinate scales).
      const t1 = ((q1x - p1x) / chordLen) * ((p2x - p1x) / chordLen) + ((q1y - p1y) / chordLen) * ((p2y - p1y) / chordLen)
      const t2 = ((q2x - p1x) / chordLen) * ((p2x - p1x) / chordLen) + ((q2y - p1y) / chordLen) * ((p2y - p1y) / chordLen)
      if (d1 <= CUBIC_FLATNESS && d2 <= CUBIC_FLATNESS && t1 >= 0 && t1 <= 1 && t2 >= 0 && t2 <= 1) {
        best = Math.min(best, segmentDistance(px, py, p1x, p1y, p2x, p2y))
        continue
      }
    }
    // De Casteljau split at t = 0.5.
    const ax = mid(p1x, q1x), ay = mid(p1y, q1y)
    const bx2 = mid(q1x, q2x), by2 = mid(q1y, q2y)
    const cx = mid(q2x, p2x), cy = mid(q2y, p2y)
    const dx2 = mid(ax, bx2), dy2 = mid(ay, by2)
    const ex = mid(bx2, cx), ey = mid(by2, cy)
    const mx = mid(dx2, ex), my = mid(dy2, ey)
    // Stagnation backstop: a child bitwise-identical to its parent would
    // recurse forever - subdivision has hit the representation floor, so
    // the chord is the finest measurable answer. (Curve midpoints merely
    // touching an endpoint - loops, cusps - do NOT trigger this; their
    // children differ from the parent and keep subdividing.)
    const leftIsParent =
      ax === q1x && ay === q1y && dx2 === q2x && dy2 === q2y && mx === p2x && my === p2y
    const rightIsParent =
      mx === p1x && my === p1y && ex === q1x && ey === q1y && cx === q2x && cy === q2y
    if (leftIsParent || rightIsParent) {
      best = Math.min(best, segmentDistance(px, py, p1x, p1y, p2x, p2y))
      continue
    }
    stack.push(p1x, p1y, ax, ay, dx2, dy2, mx, my)
    stack.push(mx, my, ex, ey, cx, cy, p2x, p2y)
  }
  return best
}

/**
 * Nearest link within LINK_HIT_RADIUS of the point. Links render as cubic
 * beziers with horizontal control offsets (renderer.drawLink); this measures
 * a bounded-error curve-distance approximation via adaptive flattening
 * (cubicDistance, error <= CUBIC_FLATNESS), so noodles of ANY length have
 * no unhittable painted stretches. Links draw UNDER nodes, so callers must
 * test nodes first.
 */
export function hitTestLink(
  scene: Scene,
  wx: number,
  wy: number,
  midpointHandle = true,
  hitRadius = LINK_HIT_RADIUS,
  wireStyle: WireStyle = 'curves',
): SceneLink | undefined {
  let best: SceneLink | undefined
  let bestDist = hitRadius
  for (const link of scene.links) {
    if (frameContentOccludedAt(scene, link.source?.frameId, wx, wy)) continue
    // A collapsed net's noodle is not painted, so it cannot be hit; its
    // endpoint tags are the interactive surface.
    if (link.hidden === true || link.foldedEndpoint) continue
    const name = midpointHandle ? netNameRect(link) : undefined
    if (name !== undefined && wx >= name.x && wx <= name.x + name.width &&
        wy >= name.y && wy <= name.y + name.height) return link
    // Boundary binding noodles hit like any other noodle: selection and
    // delete are legal (delete lowers to boundary.unbind, never
    // link.disconnect - the host routes on link.boundary). Only gestures
    // that require a document link id (reroute insertion) exclude them.
    // The midpoint dot is the advertised handle: its wider grab ring maps
    // onto the curve-distance scale so the nearest link still wins ties.
    // Net delivery noodles paint no dot, so they get no widened ring; only
    // the curve itself is their hit surface.
    const midDist = Math.hypot(wx - (link.x1 + link.x2) / 2, wy - (link.y1 + link.y2) / 2)
    if (midpointHandle && link.netId === undefined && midDist <= LINK_MIDPOINT_HIT_RADIUS) {
      const scaled = midDist * (hitRadius / LINK_MIDPOINT_HIT_RADIUS)
      if (scaled < bestDist) {
        bestDist = scaled
        best = link
      }
    }
    const bounds = linkBounds(link.x1, link.y1, link.x2, link.y2)
    if (
      wx < bounds.minX - hitRadius ||
      wx > bounds.maxX + hitRadius ||
      wy < bounds.minY - hitRadius ||
      wy > bounds.maxY + hitRadius
    ) {
      continue
    }
    let d: number
    if (wireStyle === 'curves') {
      const dx = linkControlOffset(link.x1, link.x2)
      d = cubicDistance(wx, wy, link.x1, link.y1, link.x1 + dx, link.y1,
        link.x2 - dx, link.y2, link.x2, link.y2, bestDist)
    } else {
      d = Infinity
      for (const { from, to, controls } of wireSegments(link.x1, link.y1, link.x2, link.y2, wireStyle)) {
        d = Math.min(d, controls === undefined
          ? segmentDistance(wx, wy, ...from, ...to)
          : cubicDistance(wx, wy, ...from, ...controls[0], ...controls[1], ...to, bestDist))
      }
    }
    if (d <= bestDist) {
      bestDist = d
      best = link
    }
  }
  return best
}

export function hitTestPin(
  scene: Scene,
  wx: number,
  wy: number,
  pinRevealed?: (node: SceneNode, pin: PinLayout) => boolean,
  hitRadius = PIN_HIT_RADIUS,
): Extract<Hit, { kind: 'pin' }> | undefined {
  let best: Extract<Hit, { kind: 'pin' }> | undefined
  let bestDist = hitRadius
  const nodes = scenePaintOrder(scene).nodes
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (node.layout.minimized || frameOccludedAt(scene, node, wx, wy)) continue
    for (const pin of node.layout.pins) {
      if (pin.widgetTap === true || pin.stacked === true || pin.lineHidden === true) continue
      if (pin.kept !== undefined && (node.frame === undefined || pin.direction !== 'in')) continue
      if (pinRevealed && !pinRevealed(node, pin)) continue
      const px = node.x + (pin.x ?? (pin.direction === 'in' ? 0 : node.layout.width))
      const py = node.y + pin.y
      if (pin.innerX !== undefined) {
        const innerX = node.x + pin.innerX
        const d = Math.hypot(wx - innerX, wy - py)
        if (d <= bestDist && (best === undefined || d < bestDist)) {
          bestDist = d
          best = { kind: 'pin', node, portId: pin.portId, innerFace: true,
            direction: pin.direction === 'in' ? 'out' : 'in', x: innerX, y: py, type: pin.innerType ?? pin.type, pin }
        }
      }
      if (pin.kept !== undefined && pin.innerX !== undefined) continue
      const d = Math.hypot(wx - px, wy - py)
      if (d <= bestDist && (best === undefined || d < bestDist)) {
        bestDist = d
        best = { kind: 'pin', node, portId: pin.portId, direction: pin.direction, x: px, y: py, type: pin.type, pin }
      }
    }
  }
  return best
}

/** Nearest boundary pseudo-node pin within PIN_HIT_RADIUS of the point. */
export function hitTestBoundaryPin(
  scene: Scene,
  wx: number,
  wy: number,
  hitRadius = PIN_HIT_RADIUS,
): Extract<Hit, { kind: 'boundary-pin' }> | undefined {
  let best: Extract<Hit, { kind: 'boundary-pin' }> | undefined
  let bestDist = hitRadius
  for (let i = scene.boundaryNodes.length - 1; i >= 0; i--) {
    const bnode = scene.boundaryNodes[i]!
    for (const pin of bnode.layout.pins) {
      const px = pin.direction === 'in' ? bnode.x : bnode.x + bnode.layout.width
      const py = bnode.y + pin.y
      const d = Math.hypot(wx - px, wy - py)
      if (d <= bestDist) {
        bestDist = d
        best = { kind: 'boundary-pin', bnode, item: pin.portId, direction: pin.direction, x: px, y: py, type: pin.type, ...(pin.regionIndex ? { regionIndex: true } : {}), ...(pin.regionUntil ? { regionUntil: true } : {}) }
      }
    }
  }
  return best
}

/**
 * Pin center in world coords, or undefined if the port has no pin. Resolves
 * REAL ports only: a widget tap deliberately shares its input's port id on
 * the 'out' side, so an id+direction lookup would otherwise grab the widget
 * row when a real output uses the same id (LoadImage: widget input 'image'
 * + real output 'image'). Pass `widgetTap: true` to resolve the tap pin.
 */
export function pinPosition(
  node: SceneNode,
  portId: string,
  direction: 'in' | 'out',
  widgetTap = false,
): { x: number; y: number } | undefined {
  const pin = node.layout.pins.find((p) => p.portId === portId && p.direction === direction && (p.widgetTap === true) === widgetTap)
  if (!pin) return undefined
  return { x: node.x + (pin.x ?? (direction === 'in' ? 0 : node.layout.width)), y: node.y + pin.y }
}
